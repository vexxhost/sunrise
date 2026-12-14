import { redirect } from "next/navigation";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getSession: vi.fn(),
  openstackRequest: vi.fn(),
}));
vi.mock("@/lib/session", () => ({ getSession: mocks.getSession }));
vi.mock("@/lib/openstack/request-server", () => ({
  openstackRequest: mocks.openstackRequest,
}));

import { OpenStackRequestError } from "@/lib/openstack/request";
import {
  getBarbicanQuotaSummary,
  listSecretStores,
  listTransportKeys,
} from "./barbican-server";

const limits = {
  secrets: 100,
  containers: -1,
  orders: 0,
  consumers: 20,
  cas: 0,
};

describe("Barbican Access and Storage reads", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.getSession.mockResolvedValue({
      projectId: "project-a",
      regionId: "RegionOne",
    });
  });

  it("preserves limits and a known zero when other collection totals are missing or denied", async () => {
    mocks.openstackRequest.mockImplementation(async ({ path }) => {
      switch (path) {
        case "/v1/quotas":
          return { quotas: limits };
        case "/v1/secrets?limit=1&offset=0":
          return { total: 0 };
        case "/v1/containers?limit=1&offset=0":
          return { containers: [] };
        case "/v1/orders?limit=1&offset=0":
          throw new OpenStackRequestError(403, "Forbidden");
        default:
          throw new Error("Unexpected request");
      }
    });
    await expect(getBarbicanQuotaSummary()).resolves.toEqual({
      limits: { status: "available", value: limits },
      usage: {
        secrets: 0,
        containers: null,
        orders: null,
        consumers: null,
        cas: null,
      },
    });
    expect(mocks.openstackRequest).toHaveBeenCalledTimes(4);
  });

  it("keeps usage when the quota API is denied", async () => {
    mocks.openstackRequest.mockImplementation(async ({ path }) => {
      if (path === "/v1/quotas")
        throw new OpenStackRequestError(403, "Forbidden");
      return { total: 19 };
    });
    await expect(getBarbicanQuotaSummary()).resolves.toEqual({
      limits: { status: "forbidden" },
      usage: {
        secrets: 19,
        containers: 19,
        orders: 19,
        consumers: null,
        cas: null,
      },
    });
  });

  it("distinguishes unsupported, unavailable, and empty metadata listings", async () => {
    mocks.openstackRequest
      .mockRejectedValueOnce(new OpenStackRequestError(404, "Not found"))
      .mockRejectedValueOnce(new OpenStackRequestError(503, "Unavailable"))
      .mockResolvedValueOnce({ secret_stores: [] })
      .mockResolvedValueOnce({ transport_keys: [], total: 0 });
    await expect(listSecretStores()).resolves.toEqual({
      status: "unsupported",
    });
    await expect(listTransportKeys()).resolves.toEqual({
      status: "unavailable",
    });
    await expect(listSecretStores()).resolves.toEqual({
      status: "available",
      value: [],
    });
    await expect(listTransportKeys()).resolves.toEqual({
      status: "available",
      value: { items: [], total: 0 },
    });
  });

  it("does not swallow an authentication redirect", async () => {
    mocks.openstackRequest.mockImplementation(() => redirect("/auth/refresh"));
    await expect(listSecretStores()).rejects.toMatchObject({
      digest: expect.stringContaining("/auth/refresh"),
    });
  });
});
