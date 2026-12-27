
import crypto from "node:crypto";
import { describe, expect, it } from "vitest";
import { prisma } from "../src/config/prisma.js";
import {
  createActiveSubscription,
  createBusiness,
  createPlan,
  createService,
  registerAndLogin,
  request,
} from "./helpers.js";

async function fixture() {
  const auth = await registerAndLogin();
  const business = await createBusiness(auth.accessToken);
  const service = await createService(auth.accessToken, business.id);

  const starter = await createPlan(
    auth.accessToken,
    business.id,
    service.id,
    { name: "Starter", price: 3000 }
  );

  const pro = await createPlan(
    auth.accessToken,
    business.id,
    service.id,
    { name: "Pro", price: 6000 }
  );

  return { auth, business, starter, pro };
}

function authHeaders(accessToken: string, key: string) {
  return {
    authorization: `Bearer ${accessToken}`,
    "Idempotency-Key": key,
  };
}

describe("Billing concurrency regressions", () => {
  it("does not allow a second subscription when the existing one is PAST_DUE", async () => {
    const { auth, business, starter, pro } = await fixture();

    const active = await createActiveSubscription(
      auth.accessToken,
      business.id,
      starter.id
    );

    await prisma.subscription.update({
      where: { id: active.subscription.id },
      data: { status: "PAST_DUE" },
    });

    const response = await request(
      `/api/v1/businesses/${business.id}/subscriptions`,
      {
        method: "POST",
        headers: authHeaders(
          auth.accessToken,
          `past-due-${crypto.randomUUID()}`
        ),
        body: JSON.stringify({
          planId: pro.id,
          currency: "INR",
        }),
      }
    );

    expect(response.status).toBe(409);
    expect((await response.json()).error.code).toBe(
      "ACTIVE_SUBSCRIPTION_EXISTS"
    );

    expect(
      await prisma.subscription.count({
        where: {
          customerProfileId: active.subscription.customerProfileId,
        },
      })
    ).toBe(1);
  });

  it("voids an unpaid upgrade invoice and rejects its payment after immediate cancellation", async () => {
    const { auth, business, starter, pro } = await fixture();

    const active = await createActiveSubscription(
      auth.accessToken,
      business.id,
      starter.id
    );

    const upgrade = await request(
      `/api/v1/businesses/${business.id}/subscriptions/${active.subscription.id}/upgrade`,
      {
        method: "POST",
        headers: authHeaders(
          auth.accessToken,
          `upgrade-${crypto.randomUUID()}`
        ),
        body: JSON.stringify({ planId: pro.id }),
      }
    );

    expect(upgrade.status).toBe(201);
    const upgradeData = (await upgrade.json()).data;

    const cancellation = await request(
      `/api/v1/businesses/${business.id}/subscriptions/${active.subscription.id}/cancel`,
      {
        method: "POST",
        headers: authHeaders(
          auth.accessToken,
          `cancel-${crypto.randomUUID()}`
        ),
        body: JSON.stringify({ mode: "IMMEDIATE" }),
      }
    );

    expect(cancellation.status).toBe(200);

    const cancelledSubscription =
      await prisma.subscription.findUniqueOrThrow({
        where: { id: active.subscription.id },
      });

    expect(cancelledSubscription.status).toBe("CANCELLED");
    expect(cancelledSubscription.pendingPlanId).toBeNull();

    const upgradeInvoice = await prisma.invoice.findUniqueOrThrow({
      where: { id: upgradeData.invoice.id },
    });

    expect(upgradeInvoice.status).toBe("VOID");

    const payment = await request(
      `/api/v1/businesses/${business.id}/payments`,
      {
        method: "POST",
        headers: authHeaders(
          auth.accessToken,
          `cancelled-payment-${crypto.randomUUID()}`
        ),
        body: JSON.stringify({
          invoiceId: upgradeInvoice.id,
          paymentMethod: "DEMO",
          result: "SUCCESS",
        }),
      }
    );

    expect(payment.status).toBe(400);
    expect((await payment.json()).error.code).toBe(
      "INVOICE_NOT_PAYABLE"
    );

    expect(
      await prisma.payment.count({
        where: { invoiceId: upgradeInvoice.id },
      })
    ).toBe(0);
  });

  it("does not create duplicate upgrade invoices for concurrent upgrade requests", async () => {
    const { auth, business, starter, pro } = await fixture();

    const active = await createActiveSubscription(
      auth.accessToken,
      business.id,
      starter.id
    );

    const path =
      `/api/v1/businesses/${business.id}/subscriptions/${active.subscription.id}/upgrade`;

    const [first, second] = await Promise.all([
      request(path, {
        method: "POST",
        headers: authHeaders(
          auth.accessToken,
          `upgrade-a-${crypto.randomUUID()}`
        ),
        body: JSON.stringify({ planId: pro.id }),
      }),
      request(path, {
        method: "POST",
        headers: authHeaders(
          auth.accessToken,
          `upgrade-b-${crypto.randomUUID()}`
        ),
        body: JSON.stringify({ planId: pro.id }),
      }),
    ]);

    expect([first.status, second.status].sort()).toEqual([201, 409]);

    expect(
      await prisma.invoice.count({
        where: {
          subscriptionId: active.subscription.id,
          status: "OPEN",
        },
      })
    ).toBe(1);

    const subscription = await prisma.subscription.findUniqueOrThrow({
      where: { id: active.subscription.id },
    });

    expect(subscription.pendingPlanId).toBe(pro.id);
  });

  it("creates cancellation credit only once for concurrent immediate cancellations", async () => {
    const { auth, business, starter } = await fixture();

    const active = await createActiveSubscription(
      auth.accessToken,
      business.id,
      starter.id
    );

    const before = await prisma.creditLedger.count({
      where: {
        customerProfileId: active.subscription.customerProfileId,
      },
    });

    const path =
      `/api/v1/businesses/${business.id}/subscriptions/${active.subscription.id}/cancel`;

    const [first, second] = await Promise.all([
      request(path, {
        method: "POST",
        headers: authHeaders(
          auth.accessToken,
          `cancel-a-${crypto.randomUUID()}`
        ),
        body: JSON.stringify({ mode: "IMMEDIATE" }),
      }),
      request(path, {
        method: "POST",
        headers: authHeaders(
          auth.accessToken,
          `cancel-b-${crypto.randomUUID()}`
        ),
        body: JSON.stringify({ mode: "IMMEDIATE" }),
      }),
    ]);

    expect([first.status, second.status].filter(
      (status) => status === 200
    )).toHaveLength(1);

    expect([first.status, second.status].every(
      (status) => status === 200 || status === 404
    )).toBe(true);

    const after = await prisma.creditLedger.count({
      where: {
        customerProfileId: active.subscription.customerProfileId,
      },
    });

    expect(after - before).toBeLessThanOrEqual(1);

    const subscription = await prisma.subscription.findUniqueOrThrow({
      where: { id: active.subscription.id },
    });

    expect(subscription.status).toBe("CANCELLED");
  });
});
