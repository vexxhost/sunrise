import {
  AbortMultipartUploadCommand,
  CompleteMultipartUploadCommand,
  CreateMultipartUploadCommand,
  HeadObjectCommand,
  ListPartsCommand,
  UploadPartCommand,
} from "@aws-sdk/client-s3";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { S3InventoryScopeError } from "@/lib/s3/inventory-scope";
import { s3ProxyUploadScopeHeaders } from "@/lib/s3/proxy-upload-scope";

const mocks = vi.hoisted(() => ({
  getSession: vi.fn(),
  getS3Client: vi.fn(),
  send: vi.fn(),
  destroy: vi.fn(),
  unavailableS3RouteResponse: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/session", () => ({
  getSession: mocks.getSession, normalizeProjectId: (id: string) => id,
}));
vi.mock("@/lib/object-storage/route-guard", () => ({
  unavailableS3RouteResponse: mocks.unavailableS3RouteResponse,
}));
vi.mock("@/lib/s3/client", () => ({
  getS3Client: mocks.getS3Client,
  S3AuthRequiredError: class S3AuthRequiredError extends Error {},
}));

import {
  DELETE,
  POST,
} from "@/app/(main)/object-storage/buckets/[bucket]/multipart/route";
import { PUT } from "@/app/(main)/object-storage/buckets/[bucket]/multipart/part/route";

const context = { params: Promise.resolve({ bucket: "test-bucket" }) };
const completionToken = "00000000-1111-4222-8333-444444444444";
const scope = { projectId: "projecta", regionId: "RegionOne", roleArn: "arn:aws:iam::RGW:role/Writer" };
const session = { ...scope, s3ProjectRoles: { projecta: scope.roleArn } };

function request(method: string, body?: unknown) {
  return new Request("http://localhost/multipart", {
    method,
    headers: {
      "Content-Type": "application/json",
      ...s3ProxyUploadScopeHeaders(scope),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

describe("S3 multipart proxy route", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getSession.mockResolvedValue(session);
    mocks.unavailableS3RouteResponse.mockResolvedValue(null);
    mocks.getS3Client.mockResolvedValue({ send: mocks.send, destroy: mocks.destroy });
  });

  it("initiates, uploads, completes, and aborts multipart uploads", async () => {
    const key = "/images//100% # caf\u00e9.raw";
    mocks.send.mockImplementation(async (command: unknown) => {
      if (command instanceof CreateMultipartUploadCommand) {
        expect(command.input.Metadata).toEqual({ "sunrise-upload-attempt": completionToken });
        return { UploadId: "upload-a" };
      }
      if (command instanceof UploadPartCommand) return { ETag: '"part-a"' };
      if (command instanceof ListPartsCommand) {
        if (command.input.PartNumberMarker === "1") {
          return {
            Parts: [{ PartNumber: 2, ETag: '"part-b"', Size: 3 }],
            IsTruncated: false,
          };
        }
        return {
          Parts: [{ PartNumber: 1, ETag: '"part-a"', Size: 4 }],
          IsTruncated: true,
          NextPartNumberMarker: "1",
        };
      }
      if (command instanceof CompleteMultipartUploadCommand) {
        return { ETag: '"object-a"' };
      }
      if (command instanceof AbortMultipartUploadCommand) return {};
      throw new Error("Unexpected command");
    });

    const initiated = await POST(
      request("POST", {
        action: "initiate",
        key,
        contentType: "application/octet-stream",
        completionToken,
      }),
      context,
    );
    expect(await initiated.json()).toEqual({ ok: true, uploadId: "upload-a" });

    const uploaded = await PUT(
      new Request(
        `http://localhost/multipart?${new URLSearchParams({ key, uploadId: "upload-a", partNumber: "1" })}`,
        {
          method: "PUT",
          headers: {
            "Content-Type": "application/octet-stream",
            "X-Sunrise-Part-Size": "4",
            ...s3ProxyUploadScopeHeaders(scope),
          },
          body: new Uint8Array([1, 2, 3, 4]),
          duplex: "half",
        } as RequestInit & { duplex: "half" },
      ),
      context,
    );
    expect(await uploaded.json()).toEqual({ ok: true, etag: '"part-a"' });

    const listed = await POST(
      request("POST", {
        action: "list",
        key,
        uploadId: "upload-a",
      }),
      context,
    );
    expect(await listed.json()).toEqual({
      ok: true,
      parts: [
        { partNumber: 1, etag: '"part-a"', size: 4 },
        { partNumber: 2, etag: '"part-b"', size: 3 },
      ],
    });

    const completed = await POST(
      request("POST", {
        action: "complete",
        key,
        uploadId: "upload-a",
        parts: [{ partNumber: 1, etag: '"part-a"' }],
      }),
      context,
    );
    expect(await completed.json()).toEqual({ ok: true, etag: '"object-a"' });
    expect(mocks.getS3Client).toHaveBeenLastCalledWith({ allowCredentialRefresh: true, expectedScope: scope, maxAttempts: 1 });

    const aborted = await DELETE(
      request("DELETE", {
        key,
        uploadId: "upload-a",
      }),
      context,
    );
    expect(await aborted.json()).toEqual({ ok: true });
    expect(mocks.send.mock.calls.map(([command]) => command.input.Key)).toEqual(Array(6).fill(key));
  });

  it("checks the exact key rather than a neighboring slash-normalized key", async () => {
    const exact = "/images//100% # caf\u00e9.raw";
    const neighbor = "images/100% # caf\u00e9.raw";
    mocks.send.mockImplementation(async (command: HeadObjectCommand) => {
      if (command.input.Key === neighbor) return {};
      throw Object.assign(new Error("Not found"), { name: "NotFound" });
    });
    const response = await POST(request("POST", { action: "check", keys: [exact, neighbor] }), context);
    expect(await response.json()).toEqual({ ok: true, existingKeys: [neighbor] });
    expect(mocks.send.mock.calls.map(([command]) => command.input.Key)).toEqual([exact, neighbor]);
  });

  it("checks completion with HEAD only and requires proof of this exact upload", async () => {
    const key = "/exact//finished% #.raw";
    mocks.send.mockResolvedValueOnce({ ContentLength: 42, Metadata: {} })
      .mockResolvedValueOnce({ ContentLength: 42, Metadata: { "sunrise-upload-attempt": completionToken } });
    const check = () => POST(request("POST", { action: "verify", key, size: 42, completionToken }), context);
    expect(await (await check()).json()).toEqual({ ok: true, confirmed: false });
    expect(await (await check()).json()).toEqual({ ok: true, confirmed: true });
    expect(mocks.send.mock.calls).toHaveLength(2);
    for (const [command] of mocks.send.mock.calls) {
      expect(command).toBeInstanceOf(HeadObjectCommand);
      expect(command.input).toEqual({ Bucket: "test-bucket", Key: key });
    }
  });

  it("does not report success when the completion reply lacks an ETag", async () => {
    mocks.send.mockResolvedValueOnce({});
    const result = await POST(request("POST", {
      action: "complete", key: "file.raw", uploadId: "upload-a", parts: [{ partNumber: 1, etag: '"part"' }],
    }), context);
    expect(result.status).toBe(502);
    expect(mocks.send).toHaveBeenCalledOnce();
    expect(mocks.getS3Client).toHaveBeenLastCalledWith({ allowCredentialRefresh: true, expectedScope: scope, maxAttempts: 1 });
  });

  it("rejects keys that would traverse a dot segment before sending requests", async () => {
    const response = await POST(request("POST", { action: "initiate", key: "target/../neighbor.txt", completionToken }), context);
    expect(response.status).toBe(400);
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it("checks object conflicts with bounded concurrency", async () => {
    let active = 0;
    let maxActive = 0;
    mocks.send.mockImplementation(async (command: unknown) => {
      expect(command).toBeInstanceOf(HeadObjectCommand);
      active += 1;
      maxActive = Math.max(maxActive, active);
      await new Promise((resolve) => setTimeout(resolve, 1));
      active -= 1;
      if ((command as HeadObjectCommand).input.Key === "file-11") return {};
      throw Object.assign(new Error("Not found"), {
        name: "NotFound",
        $metadata: { httpStatusCode: 404 },
      });
    });
    const keys = Array.from({ length: 12 }, (_, index) => `file-${index}`);
    keys.push("file-0");

    const response = await POST(
      request("POST", { action: "check", keys }),
      context,
    );

    expect(await response.json()).toEqual({
      ok: true,
      existingKeys: expect.arrayContaining(["file-0", "file-11"]),
    });
    expect(mocks.send).toHaveBeenCalledTimes(12);
    expect(maxActive).toBe(10);
  });

  it("returns a typed 404 when the multipart upload no longer exists", async () => {
    mocks.send.mockRejectedValue(
      Object.assign(new Error("The specified upload does not exist"), {
        name: "NoSuchUpload",
        $metadata: { httpStatusCode: 404 },
      }),
    );

    const response = await POST(
      request("POST", {
        action: "list",
        key: "images/disk.raw",
        uploadId: "expired-upload",
      }),
      context,
    );

    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({
      ok: false,
      code: "NoSuchUpload",
    });
    expect(mocks.destroy).toHaveBeenCalledOnce();
  });

  it("returns no partial inventory when the next part marker is missing", async () => {
    mocks.send.mockResolvedValueOnce({
      Parts: [{ PartNumber: 1, ETag: '"part-a"', Size: 4 }],
      IsTruncated: true,
      NextPartNumberMarker: "1",
    }).mockResolvedValueOnce({
      Parts: [{ PartNumber: 2, ETag: '"part-b"', Size: 4 }],
      IsTruncated: true,
    });
    const response = await POST(request("POST", {
      action: "list", key: "/exact//disk.raw", uploadId: "upload-a",
    }), context);
    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({
      ok: false, needsAuth: false, code: "IncompletePartListing",
      error: "Object Storage did not return a complete list of uploaded parts. Try resuming again.",
    });
    expect(mocks.send).toHaveBeenCalledTimes(2);
    expect(mocks.destroy).toHaveBeenCalledOnce();
  });

  it.each([
    { method: "POST", action: "check", handler: POST },
    { method: "POST", action: "initiate", handler: POST },
    { method: "POST", action: "list", handler: POST },
    { method: "POST", action: "complete", handler: POST },
    { method: "POST", action: "verify", handler: POST },
    { method: "PUT", action: "part", handler: PUT },
    { method: "DELETE", action: "abort", handler: DELETE },
  ])("rejects stale multipart scope before reading the $action body", async ({ method, action, handler }) => {
    mocks.getSession.mockResolvedValue({ ...session, s3ProjectRoles: {} });
    const staleRequest = new Request("http://localhost/multipart", {
      method,
      headers: s3ProxyUploadScopeHeaders(scope),
      body: JSON.stringify({ action }),
    });
    const response = await handler(staleRequest, context);

    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: "context-changed", needsAuth: false });
    expect(mocks.unavailableS3RouteResponse).not.toHaveBeenCalled();
    expect(mocks.getS3Client).not.toHaveBeenCalled();
    expect(staleRequest.bodyUsed).toBe(false);
  });

  it("requires the region and role instead of using the current session by default", async () => {
    const response = await POST(new Request("http://localhost/multipart", {
      method: "POST",
      headers: { "X-Sunrise-Project-Id": scope.projectId },
    }), context);
    expect(response.status).toBe(400);
    expect(mocks.getSession).not.toHaveBeenCalled();
  });

  it("reports a scope change during credential refresh before sending Complete", async () => {
    mocks.getS3Client.mockRejectedValueOnce(new S3InventoryScopeError());
    const response = await POST(request("POST", {
      action: "complete", key: "disk.raw", uploadId: "upload-a",
      parts: [{ partNumber: 1, etag: '"part"' }],
    }), context);
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: "context-changed", needsAuth: false });
    expect(mocks.getS3Client).toHaveBeenCalledWith({
      allowCredentialRefresh: true, expectedScope: scope, maxAttempts: 1,
    });
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it("rejects an upload part with a mismatched declared size", async () => {
    const response = await PUT(
      new Request(
        "http://localhost/multipart?key=disk.raw&uploadId=upload-a&partNumber=1",
        {
          method: "PUT",
          headers: {
            "Content-Length": "4",
            "X-Sunrise-Part-Size": "3",
            ...s3ProxyUploadScopeHeaders(scope),
          },
          body: new Uint8Array([1, 2, 3, 4]),
          duplex: "half",
        } as RequestInit & { duplex: "half" },
      ),
      context,
    );

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      error: "Upload part size does not match the request body",
    });
    expect(mocks.send).not.toHaveBeenCalled();
  });
});
