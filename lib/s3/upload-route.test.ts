import { HeadObjectCommand, PutObjectCommand } from "@aws-sdk/client-s3";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { S3InventoryScopeError } from "@/lib/s3/inventory-scope";
import { s3ProxyUploadScopeHeaders } from "@/lib/s3/proxy-upload-scope";

const mocks = vi.hoisted(() => ({
  getSession: vi.fn(), getClient: vi.fn(), send: vi.fn(), destroy: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/session", () => ({ getSession: mocks.getSession, normalizeProjectId: (id: string) => id }));
vi.mock("@/lib/object-storage/route-guard", () => ({ unavailableS3RouteResponse: async () => null }));
vi.mock("@/lib/s3/client", () => ({ getS3Client: mocks.getClient, S3AuthRequiredError: class extends Error {} }));

import { POST } from "@/app/(main)/object-storage/buckets/[bucket]/upload/route";

const context = { params: Promise.resolve({ bucket: "fixture-bucket" }) };
const exact = "/images//100% # caf\u00e9.txt";
const neighbor = "images/100% # caf\u00e9.txt";
const scope = { projectId: "projecta", regionId: "RegionOne", roleArn: "arn:aws:iam::RGW:role/Writer" };
const session = { ...scope, s3ProjectRoles: { projecta: scope.roleArn } };

function upload(keys: string[], confirm = false) {
  const body = new FormData();
  body.append("files", new File(["new bytes"], "caf\u00e9.txt"));
  for (const key of keys) body.append("keys", key);
  if (confirm) body.append("confirmOverwrite", "true");
  return POST(new Request("http://localhost/upload", {
    method: "POST", headers: s3ProxyUploadScopeHeaders(scope), body,
  }), context);
}

describe("single-part proxy upload destinations", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.getSession.mockResolvedValue(session);
    mocks.getClient.mockResolvedValue({ send: mocks.send, destroy: mocks.destroy });
  });

  it.each([
    { projectId: "projectb" },
    { regionId: "RegionTwo" },
    { s3ProjectRoles: { projecta: "arn:aws:iam::RGW:role/Reader" } },
  ])("rejects stale upload scope before reading the form: %j", async (changed) => {
    mocks.getSession.mockResolvedValue({ ...session, ...changed });
    const request = new Request("http://localhost/upload", {
      method: "POST",
      headers: s3ProxyUploadScopeHeaders(scope),
      body: "not even a form",
    });
    const response = await POST(request, context);
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      ok: false,
      needsAuth: false,
      code: "context-changed",
    });
    expect(request.bodyUsed).toBe(false);
    expect(mocks.getClient).not.toHaveBeenCalled();
  });

  it("does not mistake a scope change during client creation for an overwrite conflict", async () => {
    mocks.getClient.mockRejectedValue(new S3InventoryScopeError());
    const response = await upload([exact], true);
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: "context-changed", needsAuth: false });
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it("checks and writes the same exact key without touching a normalized neighbor", async () => {
    mocks.send.mockImplementation(async (command: HeadObjectCommand | PutObjectCommand) => {
      if (command instanceof HeadObjectCommand && command.input.Key !== neighbor)
        throw Object.assign(new Error("Not found"), { name: "NotFound" });
      return {};
    });
    const response = await upload([exact]);
    expect(mocks.getClient).toHaveBeenCalledWith({ allowCredentialRefresh: true, expectedScope: scope });
    expect(await response.json()).toEqual({ ok: true, uploaded: 1, errors: [] });
    expect(mocks.send.mock.calls[0][0]).toBeInstanceOf(HeadObjectCommand);
    expect(mocks.send.mock.calls[1][0]).toBeInstanceOf(PutObjectCommand);
    expect(mocks.send.mock.calls.map(([command]) => command.input.Key)).toEqual([exact, exact]);
    expect(mocks.destroy).toHaveBeenCalledOnce();
  });

  it("reports an exact conflict and keeps the key on explicit overwrite", async () => {
    mocks.send.mockResolvedValue({});
    const conflict = await upload([exact]);
    expect(conflict.status).toBe(409);
    expect(await conflict.json()).toMatchObject({ existingKeys: [exact] });
    expect(mocks.send).toHaveBeenCalledOnce();
    expect(mocks.send.mock.calls[0][0]).toBeInstanceOf(HeadObjectCommand);
    const result = await upload([exact], true);
    expect(result.status).toBe(200);
    expect(mocks.send.mock.calls[1][0]).toBeInstanceOf(PutObjectCommand);
    expect(mocks.send.mock.calls[1][0].input.Key).toBe(exact);
  });

  it.each([{ keys: [] }, { keys: [""] }, { keys: ["a/../b.txt"] }, { keys: [exact, neighbor] }])(
    "rejects missing, invalid, or misaligned keys before acquiring a client: %j",
    async ({ keys }) => {
      const response = await upload(keys, true);
      expect(response.status).toBe(400);
      expect(mocks.getClient).not.toHaveBeenCalled();
    },
  );
});
