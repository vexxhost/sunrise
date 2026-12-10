import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ guard: vi.fn(), request: vi.fn() }));
vi.mock("@/lib/mutation-context", () => ({ guardMutationContext: mocks.guard }));
vi.mock("@/lib/deployment-config", () => ({ getServicePolicy: () => ({}) }));
vi.mock("@/lib/service-policy", () => ({ isServiceEnabled: () => true }));
vi.mock("./request-server", () => ({ openstackRequest: mocks.request }));

import { getNovaProjectUsage } from "./nova-project-usage-actions";
import { OpenStackRequestError } from "./request";

const scope = { projectId: "project-a", regionId: "RegionOne" };
const range = { from: "2026-12-08", through: "2026-12-10" };
const firstId = "00000000-0000-4000-8000-000000000001";
const secondId = "00000000-0000-4000-8000-000000000002";
const server = {
  instance_id: firstId,
  tenant_id: scope.projectId,
  name: "test instance",
  flavor: "sample",
  ended_at: null,
  state: "active",
  hours: 2,
  vcpus: 2,
  memory_mb: 1536,
  local_gb: 10,
};

function page(rows: Array<typeof server | (Omit<typeof server, "ended_at"> & { ended_at: string })>, next?: string) {
  return {
    tenant_usage: {
      tenant_id: scope.projectId,
      server_usages: rows,
      total_hours: 2,
      total_vcpus_usage: 4,
      total_memory_mb_usage: 3072,
      total_local_gb_usage: 20,
    },
    tenant_usage_links: next ? [{ rel: "next", href: next }] : [],
  };
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-10T07:15:00.678Z"));
  mocks.guard.mockResolvedValue({ ok: true, context: { scope } });
});
afterEach(() => vi.useRealTimers());

describe("Nova usage report", () => {
  it("combines all pages with the same project and UTC window", async () => {
    mocks.request
      .mockResolvedValueOnce(page([server], `https://nova.example/v2.1/other?start=2000-01-01&marker=${firstId}`))
      .mockResolvedValueOnce(page([{ ...server, instance_id: secondId, ended_at: "2026-12-08T03:00:00" }]));
    const report = await getNovaProjectUsage(scope, range);
    expect(report).toMatchObject({
      ok: true,
      data: {
        window: { start: "2026-12-08T00:00:00", end: "2026-12-10T07:15:00" },
        rows: [
          { id: firstId, ended: false, hours: 2, vcpuHours: 4, memoryGiBHours: 3, localDiskGiBHours: 20 },
          { id: secondId, ended: true, hours: 2 },
        ],
        totals: { hours: 4, vcpuHours: 8, memoryGiBHours: 6, localDiskGiBHours: 40 },
      },
    });
    const path = "/os-simple-tenant-usage/project-a?start=2026-12-08T00%3A00%3A00&end=2026-12-10T07%3A15%3A00&limit=50";
    expect(mocks.request).toHaveBeenNthCalledWith(1, expect.objectContaining({ path, apiVersion: "compute 2.40" }));
    expect(mocks.request).toHaveBeenNthCalledWith(2, expect.objectContaining({ path: `${path}&marker=${firstId}` }));
  });

  it("reports genuine zero usage from Nova's empty object", async () => {
    mocks.request.mockResolvedValue({ tenant_usage: {} });
    await expect(getNovaProjectUsage(scope, range)).resolves.toMatchObject({
      ok: true,
      data: { rows: [], totals: { hours: 0, vcpuHours: 0, memoryGiBHours: 0, localDiskGiBHours: 0 } },
    });
  });

  it("does not return partial totals when a later page fails", async () => {
    mocks.request
      .mockResolvedValueOnce(page([server], `?marker=${firstId}`))
      .mockRejectedValueOnce(new OpenStackRequestError(503, "Unavailable"));
    const result = await getNovaProjectUsage(scope, range);
    expect(result).toMatchObject({ ok: false, error: { code: "service-error" } });
    expect(result).not.toHaveProperty("data");
  });

  it.each([
    page([server], `?marker=${secondId}`),
    page([{ ...server, tenant_id: "project-b" }]),
    page([server, server]),
  ])("fails closed on a malformed page", async (response) => {
    mocks.request.mockResolvedValue(response);
    await expect(getNovaProjectUsage(scope, range)).resolves.toMatchObject({
      ok: false,
      error: { code: "invalid-response" },
    });
    expect(mocks.request).toHaveBeenCalledTimes(1);
  });

  it("reports policy denials instead of zero usage", async () => {
    mocks.request.mockRejectedValue(new OpenStackRequestError(403, "Forbidden"));
    await expect(getNovaProjectUsage(scope, range)).resolves.toMatchObject({
      ok: false,
      error: { code: "permission-denied" },
    });
  });

  it("does not request usage with a stale project or region", async () => {
    mocks.guard.mockResolvedValue({ ok: false, result: { ok: false, error: { code: "context-changed" } } });
    await expect(getNovaProjectUsage(scope, range)).resolves.toMatchObject({
      ok: false,
      error: { code: "context-changed" },
    });
    expect(mocks.request).not.toHaveBeenCalled();
  });
});
