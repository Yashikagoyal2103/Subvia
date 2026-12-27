
import { describe, expect, it, vi } from "vitest";
import { addBillingInterval } from "../../src/modules/billing/billing-interval.js";
import { calculateProration } from "../../src/modules/billing/proration/proration.service.js";
import { calculateTax } from "../../src/modules/billing/tax/tax.service.js";
import { applyCredit } from "../../src/modules/credits/credit.service.js";
import { signWebhookPayload } from "../../src/modules/webhooks/webhook.service.js";

describe("Billing interval boundaries", () => {
  it.each([
    ["2025-01-31T10:00:00Z", "MONTHLY", "2025-02-28T10:00:00.000Z"],
    ["2024-01-31T10:00:00Z", "MONTHLY", "2024-02-29T10:00:00.000Z"],
    ["2024-02-29T10:00:00Z", "YEARLY", "2025-02-28T10:00:00.000Z"],
    ["2025-05-15T10:30:00Z", "YEARLY", "2026-05-15T10:30:00.000Z"],
  ] as const)("calculates %s + %s correctly", (date, interval, expected) => {
    expect(addBillingInterval(new Date(date), interval)).toEqual(new Date(expected));
  });
});

describe("Proration edge cases", () => {
  const period = {
    billingPeriodStart: new Date("2026-08-01T00:00:00Z"),
    billingPeriodEnd: new Date("2026-09-01T00:00:00Z"),
  };

  it("rounds prorated amounts to the nearest minor currency unit", () => {
    const result = calculateProration({
      ...period,
      oldPlanPrice: 1001,
      newPlanPrice: 2001,
      changeTime: new Date("2026-08-16T00:00:00Z"),
    });

    expect(result.oldPlanCredit).toBe(517);
    expect(result.newPlanCharge).toBe(1033);
    expect(result.netAmount).toBe(516);
  });

  it("rejects a zero-length billing period", () => {
    expect(() => calculateProration({
      oldPlanPrice: 1000,
      newPlanPrice: 2000,
      billingPeriodStart: period.billingPeriodStart,
      billingPeriodEnd: period.billingPeriodStart,
      changeTime: new Date("2026-08-10T00:00:00Z"),
    })).toThrow("INVALID_BILLING_PERIOD");
  });

  it.each([
    period.billingPeriodStart,
    period.billingPeriodEnd,
  ])("rejects a change at a billing boundary", (changeTime) => {
    expect(() => calculateProration({
      ...period,
      oldPlanPrice: 1000,
      newPlanPrice: 2000,
      changeTime,
    })).toThrow("INVALID_CHANGE_TIME");
  });
});

describe("Tax calculation", () => {
  it("calculates tax and total correctly", () => {
    expect(calculateTax(1000, 18)).toEqual({
      taxRate: 18,
      taxAmount: 180,
      total: 1180,
    });
  });

  it("rounds tax to the nearest minor currency unit", () => {
    expect(calculateTax(1001, 18).taxAmount).toBe(180);
  });

  it("supports zero tax", () => {
    expect(calculateTax(1000, 0).total).toBe(1000);
  });

  it.each([-1, 101])("rejects invalid tax rate %s", (rate) => {
    expect(() => calculateTax(1000, rate)).toThrow("INVALID_TAX_RATE");
  });

  it("rejects a negative subtotal", () => {
    expect(() => calculateTax(-1, 18)).toThrow("INVALID_TAX_SUBTOTAL");
  });
});

describe("Credit application", () => {
  const input = {
    customerProfileId: "customer-1",
    invoiceId: "invoice-1",
    currency: "INR" as const,
    amount: 1000,
  };

  function transaction(entries: Array<{ amount: number; type: "CREDIT" | "DEBIT" }> = []) {
    return {
      $executeRaw: vi.fn().mockResolvedValue(1),
      creditLedger: {
        findMany: vi.fn().mockResolvedValue(entries),
        create: vi.fn().mockResolvedValue({}),
      },
    };
  }

  it("rejects a negative invoice amount", async () => {
    const tx = transaction();

    await expect(applyCredit(tx as never, { ...input, amount: -1 }))
      .rejects.toThrow("INVALID_CREDIT_AMOUNT");

    expect(tx.creditLedger.findMany).not.toHaveBeenCalled();
  });

  it("does not query or consume credit for a zero invoice", async () => {
    const tx = transaction();

    await expect(applyCredit(tx as never, { ...input, amount: 0 }))
      .resolves.toEqual({ creditApplied: 0, remainingAmount: 0 });

    expect(tx.creditLedger.findMany).not.toHaveBeenCalled();
    expect(tx.creditLedger.create).not.toHaveBeenCalled();
  });

  it("applies available credit and records a debit", async () => {
    const tx = transaction([{ amount: 700, type: "CREDIT" }]);

    await expect(applyCredit(tx as never, input))
      .resolves.toEqual({ creditApplied: 700, remainingAmount: 300 });

    expect(tx.creditLedger.create).toHaveBeenCalledWith({
      data: {
        customerProfileId: input.customerProfileId,
        invoiceId: input.invoiceId,
        amount: 700,
        currency: "INR",
        type: "DEBIT",
        description: "Credit applied to invoice.",
      },
    });
  });

  it("never applies more credit than the invoice amount", async () => {
    const tx = transaction([{ amount: 1500, type: "CREDIT" }]);

    await expect(applyCredit(tx as never, input))
      .resolves.toEqual({ creditApplied: 1000, remainingAmount: 0 });

    expect(tx.creditLedger.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ amount: 1000, type: "DEBIT" }),
    });
  });

  it("subtracts previously consumed credit from the balance", async () => {
    const tx = transaction([
      { amount: 800, type: "CREDIT" },
      { amount: 300, type: "DEBIT" },
    ]);

    await expect(applyCredit(tx as never, input))
      .resolves.toEqual({ creditApplied: 500, remainingAmount: 500 });
  });

  it("leaves the invoice amount unchanged when no credit exists", async () => {
    const tx = transaction();

    await expect(applyCredit(tx as never, input))
      .resolves.toEqual({ creditApplied: 0, remainingAmount: 1000 });

    expect(tx.creditLedger.create).not.toHaveBeenCalled();
  });
});

describe("Webhook signatures", () => {
  const payload = { event: "subscription.created", id: "sub-1" };

  it("generates a deterministic signature for the same payload, secret and timestamp", () => {
    const first = signWebhookPayload(payload, "test-secret", "1780000000");
    const second = signWebhookPayload(payload, "test-secret", "1780000000");

    expect(first).toBe(second);
    expect(first).toMatch(/^[a-f0-9]{64}$/);
  });

  it("changes the signature when the payload changes", () => {
    const first = signWebhookPayload(payload, "test-secret", "1780000000");
    const second = signWebhookPayload({ ...payload, id: "sub-2" }, "test-secret", "1780000000");

    expect(first).not.toBe(second);
  });

  it("changes the signature when the secret or timestamp changes", () => {
    const signature = signWebhookPayload(payload, "test-secret", "1780000000");

    expect(signWebhookPayload(payload, "other-secret", "1780000000")).not.toBe(signature);
    expect(signWebhookPayload(payload, "test-secret", "1780000001")).not.toBe(signature);
  });
});
