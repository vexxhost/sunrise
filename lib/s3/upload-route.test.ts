import { HeadObjectCommand, PutObjectCommand } from "@aws-sdk/client-s3";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  guard: vi.fn(), getClient: vi.fn(), send: vi.fn(), destroy: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/mutation-context", () => ({ guardMutationContext: mocks.guard }));
vi.mock("@/lib/object-storage/route-guard", () => ({ unavailableS3RouteResponse: async () => null }));
vi.mock("@/lib/s3/client", () => ({ getS3Client: mocks.getClient, S3AuthRequiredError: class extends Error {} }));

import { POST } from "@/app/(main)/object-storage/buckets/[bucket]/upload/route";

const context = { params: Promise.resolve({ bucket: "fixture-bucket" }) };
const exact = "/images//100% # caf\u00e9.txt";
const neighbor = "images/100% # caf\u00e9.txt";

function upload(keys: string[], confirm = false) {
  const body = new FormData();
  body.append("files", new File(["new bytes"], "caf\u00e9.txt"));
  for (const key of keys) body.append("keys", key);
  if (confirm) body.append("confirmOverwrite", "true");
  return POST(new Request("http://localhost/upload", {
    method: "POST", headers: { "X-Sunrise-Project-Id": "project-a" }, body,
  }), context);
}

describe("single-part proxy upload destinations", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.guard.mockResolvedValue({ ok: true });
    mocks.getClient.mockResolvedValue({ send: mocks.send, destroy: mocks.destroy });
  });

  it("rejects a stale project before parsing the upload form", async () => {
    mocks.guard.mockResolvedValue({
      ok: false,
      result: {
        ok: false,
        status: "error",
        error: {
          code: "context-changed",
          message: "The active project changed while this page was open. Review the new project and try again.",
          retryable: true,
        },
      },
    });
    const response = await POST(new Request("http://localhost/upload", {
      method: "POST",
      headers: { "X-Sunrise-Project-Id": "project-a" },
    }), context);
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      ok: false,
      needsAuth: false,
      error: expect.stringContaining("active project changed"),
    });
    expect(mocks.guard).toHaveBeenCalledWith(
      { projectId: "project-a" },
      { requireProjectToken: false, requireRegion: false },
    );
    expect(mocks.getClient).not.toHaveBeenCalled();
  });

  it("checks and writes the same exact key without touching a normalized neighbor", async () => {
    mocks.send.mockImplementation(async (command: HeadObjectCommand | PutObjectCommand) => {
      if (command instanceof HeadObjectCommand && command.input.Key !== neighbor)
        throw Object.assign(new Error("Not found"), { name: "NotFound" });
      return {};
    });
    const response = await upload([exact]);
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
