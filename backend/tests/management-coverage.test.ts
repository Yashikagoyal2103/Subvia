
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

describe("Business management", () => {
  it("creates a business and assigns its creator as BUSINESS_ADMIN", async () => {
    const admin = await registerAndLogin();
    const business = await createBusiness(admin.accessToken);

    const membership = await prisma.businessMember.findUniqueOrThrow({
      where: {
        userId_businessId: {
          userId: admin.userId,
          businessId: business.id,
        },
      },
    });

    expect(membership.role).toBe("BUSINESS_ADMIN");
  });

  it("returns only businesses belonging to the authenticated admin", async () => {
    const first = await registerAndLogin();
    const second = await registerAndLogin();

    const own = await createBusiness(first.accessToken, "First Business");
    await createBusiness(second.accessToken, "Second Business");

    const response = await request("/api/v1/businesses/my", {
      headers: { authorization: `Bearer ${first.accessToken}` },
    });

    expect(response.status).toBe(200);
    const businesses = (await response.json()).data;

    expect(businesses.map((business: { id: string }) => business.id))
      .toEqual([own.id]);
  });

  it("updates business name and tax rate", async () => {
    const admin = await registerAndLogin();
    const business = await createBusiness(admin.accessToken);

    const response = await request(`/api/v1/businesses/${business.id}`, {
      method: "PATCH",
      headers: { authorization: `Bearer ${admin.accessToken}` },
      body: JSON.stringify({ name: "Updated Business", taxRate: 18 }),
    });

    expect(response.status).toBe(200);
    expect((await response.json()).data).toMatchObject({
      name: "Updated Business",
      taxRate: 18,
    });
  });

  it("rejects an empty business update", async () => {
    const admin = await registerAndLogin();
    const business = await createBusiness(admin.accessToken);

    const response = await request(`/api/v1/businesses/${business.id}`, {
      method: "PATCH",
      headers: { authorization: `Bearer ${admin.accessToken}` },
      body: JSON.stringify({}),
    });

    expect(response.status).toBe(400);
  });

  it("rejects an invalid tax rate", async () => {
    const admin = await registerAndLogin();
    const business = await createBusiness(admin.accessToken);

    const response = await request(`/api/v1/businesses/${business.id}`, {
      method: "PATCH",
      headers: { authorization: `Bearer ${admin.accessToken}` },
      body: JSON.stringify({ taxRate: 101 }),
    });

    expect(response.status).toBe(400);
  });

  it("does not allow another admin to update a business", async () => {
    const owner = await registerAndLogin();
    const outsider = await registerAndLogin();
    const business = await createBusiness(owner.accessToken);

    const response = await request(`/api/v1/businesses/${business.id}`, {
      method: "PATCH",
      headers: { authorization: `Bearer ${outsider.accessToken}` },
      body: JSON.stringify({ name: "Unauthorized Update" }),
    });

    expect(response.status).toBe(403);
  });
});

describe("Service and plan management", () => {
  it("trims service names before saving", async () => {
    const admin = await registerAndLogin();
    const business = await createBusiness(admin.accessToken);

    const response = await request(
      `/api/v1/businesses/${business.id}/services`,
      {
        method: "POST",
        headers: { authorization: `Bearer ${admin.accessToken}` },
        body: JSON.stringify({ name: "  Analytics  " }),
      },
    );

    expect(response.status).toBe(201);
    expect((await response.json()).data.name).toBe("Analytics");
  });

  it("rejects service names shorter than two characters", async () => {
    const admin = await registerAndLogin();
    const business = await createBusiness(admin.accessToken);

    const response = await request(
      `/api/v1/businesses/${business.id}/services`,
      {
        method: "POST",
        headers: { authorization: `Bearer ${admin.accessToken}` },
        body: JSON.stringify({ name: "A" }),
      },
    );

    expect(response.status).toBe(400);
  });

  it("rejects duplicate service names ignoring case", async () => {
    const admin = await registerAndLogin();
    const business = await createBusiness(admin.accessToken);

    await createService(admin.accessToken, business.id, "Analytics");

    const response = await request(
      `/api/v1/businesses/${business.id}/services`,
      {
        method: "POST",
        headers: { authorization: `Bearer ${admin.accessToken}` },
        body: JSON.stringify({ name: "analytics" }),
      },
    );

    expect(response.status).toBe(409);
    expect((await response.json()).error.code)
      .toBe("SERVICE_NAME_ALREADY_EXISTS");
  });

  it("updates a service without changing its business ownership", async () => {
    const admin = await registerAndLogin();
    const business = await createBusiness(admin.accessToken);
    const service = await createService(admin.accessToken, business.id);

    const response = await request(
      `/api/v1/businesses/${business.id}/services/${service.id}`,
      {
        method: "PATCH",
        headers: { authorization: `Bearer ${admin.accessToken}` },
        body: JSON.stringify({
          name: "Updated Analytics",
          description: "Updated description",
        }),
      },
    );

    expect(response.status).toBe(200);
    expect((await response.json()).data).toMatchObject({
      id: service.id,
      businessId: business.id,
      name: "Updated Analytics",
    });
  });

  it("rejects a plan with a zero or negative price", async () => {
    const admin = await registerAndLogin();
    const business = await createBusiness(admin.accessToken);
    const service = await createService(admin.accessToken, business.id);

    for (const price of [0, -100]) {
      const response = await request(
        `/api/v1/businesses/${business.id}/services/${service.id}/plans`,
        {
          method: "POST",
          headers: { authorization: `Bearer ${admin.accessToken}` },
          body: JSON.stringify({
            name: "Invalid Plan",
            price,
            currency: "INR",
            interval: "MONTHLY",
          }),
        },
      );

      expect(response.status).toBe(400);
    }
  });

  it("rejects a fractional plan price", async () => {
    const admin = await registerAndLogin();
    const business = await createBusiness(admin.accessToken);
    const service = await createService(admin.accessToken, business.id);

    const response = await request(
      `/api/v1/businesses/${business.id}/services/${service.id}/plans`,
      {
        method: "POST",
        headers: { authorization: `Bearer ${admin.accessToken}` },
        body: JSON.stringify({
          name: "Fractional Plan",
          price: 100.5,
          currency: "INR",
          interval: "MONTHLY",
        }),
      },
    );

    expect(response.status).toBe(400);
  });

  it("rejects duplicate plan names ignoring case", async () => {
    const admin = await registerAndLogin();
    const business = await createBusiness(admin.accessToken);
    const service = await createService(admin.accessToken, business.id);

    await createPlan(admin.accessToken, business.id, service.id, {
      name: "Starter",
    });

    const response = await request(
      `/api/v1/businesses/${business.id}/services/${service.id}/plans`,
      {
        method: "POST",
        headers: { authorization: `Bearer ${admin.accessToken}` },
        body: JSON.stringify({
          name: "starter",
          price: 5000,
          currency: "INR",
          interval: "MONTHLY",
        }),
      },
    );

    expect(response.status).toBe(409);
    expect((await response.json()).error.code)
      .toBe("PLAN_NAME_ALREADY_EXISTS");
  });

  it("rejects invalid billing intervals", async () => {
    const admin = await registerAndLogin();
    const business = await createBusiness(admin.accessToken);
    const service = await createService(admin.accessToken, business.id);

    const response = await request(
      `/api/v1/businesses/${business.id}/services/${service.id}/plans`,
      {
        method: "POST",
        headers: { authorization: `Bearer ${admin.accessToken}` },
        body: JSON.stringify({
          name: "Invalid Interval",
          price: 3000,
          currency: "INR",
          interval: "WEEKLY",
        }),
      },
    );

    expect(response.status).toBe(400);
  });

  it("paginates services and reports whether another page exists", async () => {
    const admin = await registerAndLogin();
    const business = await createBusiness(admin.accessToken);

    for (let i = 0; i < 3; i++) {
      await createService(admin.accessToken, business.id, `Service ${i}`);
    }

    const response = await request(
      `/api/v1/businesses/${business.id}/services?page=1&limit=2`,
      { headers: { authorization: `Bearer ${admin.accessToken}` } },
    );

    expect(response.status).toBe(200);
    const body = await response.json();

    expect(body.data).toHaveLength(2);
    expect(body.pagination).toMatchObject({
      page: 1,
      limit: 2,
      hasNextPage: true,
    });
  });

  it("rejects pagination limits above the configured maximum", async () => {
    const admin = await registerAndLogin();
    const business = await createBusiness(admin.accessToken);

    const response = await request(
      `/api/v1/businesses/${business.id}/services?page=1&limit=101`,
      { headers: { authorization: `Bearer ${admin.accessToken}` } },
    );

    expect(response.status).toBe(400);
  });
});

describe("Admin read APIs", () => {
  it("returns dashboard data for the owning business", async () => {
    const admin = await registerAndLogin();
    const business = await createBusiness(admin.accessToken);

    const response = await request(
      `/api/v1/businesses/${business.id}/admin/dashboard`,
      { headers: { authorization: `Bearer ${admin.accessToken}` } },
    );

    expect(response.status).toBe(200);
    expect((await response.json()).data).toBeDefined();
  });

  it("lists customers with pagination after checkout creates a profile", async () => {
    const admin = await registerAndLogin();
    const customer = await registerAndLogin(
      undefined,
      "CUSTOMER",
    );
    const business = await createBusiness(admin.accessToken);
    const service = await createService(admin.accessToken, business.id);
    const plan = await createPlan(admin.accessToken, business.id, service.id);

    await createActiveSubscription(customer.accessToken, business.id, plan.id);

    const response = await request(
      `/api/v1/businesses/${business.id}/admin/customers?page=1&limit=10`,
      { headers: { authorization: `Bearer ${admin.accessToken}` } },
    );

    expect(response.status).toBe(200);
    const body = await response.json();

    expect(body.data).toHaveLength(1);
    expect(body.pagination).toMatchObject({
      page: 1,
      limit: 10,
      total: 1,
      hasNextPage: false,
    });
  });

  it("lists subscriptions, invoices and payments for the business", async () => {
    const admin = await registerAndLogin();
    const customer = await registerAndLogin(undefined, "CUSTOMER");
    const business = await createBusiness(admin.accessToken);
    const service = await createService(admin.accessToken, business.id);
    const plan = await createPlan(admin.accessToken, business.id, service.id);
    const active = await createActiveSubscription(
      customer.accessToken,
      business.id,
      plan.id,
    );

    const paths = [
      `/api/v1/businesses/${business.id}/admin/subscriptions`,
      `/api/v1/businesses/${business.id}/admin/invoices`,
      `/api/v1/businesses/${business.id}/admin/payments`,
      `/api/v1/businesses/${business.id}/admin/billing-activity`,
    ];

    for (const path of paths) {
      const response = await request(path, {
        headers: { authorization: `Bearer ${admin.accessToken}` },
      });

      expect(response.status).toBe(200);
      expect((await response.json()).data.length).toBeGreaterThan(0);
    }

    expect(active.subscription.id).toBeTruthy();
  });

  it("does not expose admin read APIs to customer accounts", async () => {
    const admin = await registerAndLogin();
    const customer = await registerAndLogin(undefined, "CUSTOMER");
    const business = await createBusiness(admin.accessToken);

    const response = await request(
      `/api/v1/businesses/${business.id}/admin/dashboard`,
      { headers: { authorization: `Bearer ${customer.accessToken}` } },
    );

    expect(response.status).toBe(403);
  });
});

describe("API key lifecycle and public catalog", () => {
  it("creates an API key, authenticates it and exposes only active catalog entries", async () => {
    const admin = await registerAndLogin();
    const business = await createBusiness(admin.accessToken);
    const service = await createService(admin.accessToken, business.id);
    const plan = await createPlan(admin.accessToken, business.id, service.id);

    const created = await request(
      `/api/v1/businesses/${business.id}/api-keys`,
      {
        method: "POST",
        headers: { authorization: `Bearer ${admin.accessToken}` },
        body: JSON.stringify({ name: "Catalog integration" }),
      },
    );

    expect(created.status).toBe(201);
    const apiKey = (await created.json()).data;

    expect(apiKey.key).toMatch(/^sk_live_/);

    const stored = await prisma.apiKey.findUniqueOrThrow({
      where: { id: apiKey.id },
    });

    expect(stored.keyHash).not.toBe(apiKey.key);
    expect(stored.keyHash).toHaveLength(64);

    const catalog = await request("/api/v1/public/catalog", {
      headers: { authorization: `Bearer ${apiKey.key}` },
    });

    expect(catalog.status).toBe(200);
    const services = (await catalog.json()).data;

    expect(services.map((item: { id: string }) => item.id))
      .toContain(service.id);
    expect(services.flatMap((item: { plans: { id: string }[] }) => item.plans)
      .map((item: { id: string }) => item.id)).toContain(plan.id);

    const updatedKey = await prisma.apiKey.findUniqueOrThrow({
      where: { id: apiKey.id },
    });

    expect(updatedKey.lastUsedAt).not.toBeNull();
  });

  it("rejects public catalog access without an API key", async () => {
    const response = await request("/api/v1/public/catalog");

    expect(response.status).toBe(401);
    expect((await response.json()).error.code).toBe("API_KEY_REQUIRED");
  });

  it("rejects an invalid API key", async () => {
    const response = await request("/api/v1/public/catalog", {
      headers: { authorization: "Bearer sk_live_invalid" },
    });

    expect(response.status).toBe(401);
  });

  it("revokes an API key and blocks its future use", async () => {
    const admin = await registerAndLogin();
    const business = await createBusiness(admin.accessToken);

    const created = await request(
      `/api/v1/businesses/${business.id}/api-keys`,
      {
        method: "POST",
        headers: { authorization: `Bearer ${admin.accessToken}` },
        body: JSON.stringify({ name: "Revocation test" }),
      },
    );

    expect(created.status).toBe(201);
    const apiKey = (await created.json()).data;

    const revoked = await request(
      `/api/v1/businesses/${business.id}/api-keys/${apiKey.id}`,
      {
        method: "DELETE",
        headers: { authorization: `Bearer ${admin.accessToken}` },
      },
    );

    expect(revoked.status).toBe(200);
    expect((await revoked.json()).data.revokedAt).not.toBeNull();

    const catalog = await request("/api/v1/public/catalog", {
      headers: { authorization: `Bearer ${apiKey.key}` },
    });

    expect(catalog.status).toBe(401);
    expect((await catalog.json()).error.code).toBe("API_KEY_REVOKED");
  });

  it("rejects API keys with an expiry date in the past", async () => {
    const admin = await registerAndLogin();
    const business = await createBusiness(admin.accessToken);

    const response = await request(
      `/api/v1/businesses/${business.id}/api-keys`,
      {
        method: "POST",
        headers: { authorization: `Bearer ${admin.accessToken}` },
        body: JSON.stringify({
          name: "Expired key",
          expiresAt: "2020-01-01T00:00:00.000Z",
        }),
      },
    );

    expect(response.status).toBe(400);
    expect((await response.json()).error.code)
      .toBe("API_KEY_EXPIRATION_INVALID");
  });

  it("does not allow customers to manage API keys", async () => {
    const admin = await registerAndLogin();
    const customer = await registerAndLogin(undefined, "CUSTOMER");
    const business = await createBusiness(admin.accessToken);

    const response = await request(
      `/api/v1/businesses/${business.id}/api-keys`,
      { headers: { authorization: `Bearer ${customer.accessToken}` } },
    );

    expect(response.status).toBe(403);
  });
});
