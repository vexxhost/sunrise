import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  discardProxyS3MultipartCheckpoint,
  findProxyUploadConflicts,
  uploadProxyFiles,
  verifyProxyMultipartCompletion,
} from "@/lib/s3/proxy-upload";
import { S3InventoryScopeError } from "@/lib/s3/inventory-scope";
import { createS3MultipartCheckpoint } from "@/lib/s3/multipart-checkpoints";
import { S3_WEB_UPLOAD_MAX_FILE_SIZE_BYTES } from "@/lib/s3/web-upload-limits";

vi.mock(import("@/lib/s3/multipart-checkpoints"), async (original) => ({
  ...await original(), saveS3MultipartCheckpoint: vi.fn(async () => true),
}));

const fetchMock = vi.fn();

class FakeXMLHttpRequest {
  static requests: FakeXMLHttpRequest[] = [];
  static response = { status: 200, body: { ok: true, etag: '"part"' } as Record<string, unknown> };

  readonly upload: {
    onprogress: ((event: ProgressEvent) => void) | null;
  } = { onprogress: null };
  method = "";
  url = "";
  status = 200;
  responseText = "";
  headers = new Headers();
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onabort: (() => void) | null = null;

  constructor() {
    FakeXMLHttpRequest.requests.push(this);
  }

  open(method: string, url: string) {
    this.method = method;
    this.url = url;
  }

  setRequestHeader(name: string, value: string) {
    this.headers.append(name, value);
  }

  send(body: XMLHttpRequestBodyInit | Document | null) {
    const size = (body as Blob).size;
    this.upload.onprogress?.({
      lengthComputable: true,
      loaded: size,
      total: size,
    } as ProgressEvent);
    this.status = FakeXMLHttpRequest.response.status;
    this.responseText = JSON.stringify(FakeXMLHttpRequest.response.body);
    this.onload?.();
  }

  abort() {
    this.onabort?.();
  }
}

const originalFetch = globalThis.fetch;
const originalXMLHttpRequest = globalThis.XMLHttpRequest;

function largeFile(size: number) {
  return {
    name: "large.raw",
    size,
    type: "application/octet-stream",
    lastModified: 123,
    slice: (start: number, end?: number) => {
      const partSize = Math.max(0, Math.min(size, end ?? size) - start);
      return {
        size: partSize,
        arrayBuffer: async () => new ArrayBuffer(0),
      } as Blob;
    },
  } as File;
}

const proxyCheckpointScope = {
  identityScope: "user-a",
  projectId: "project-a",
  regionId: "RegionOne",
  roleArn: "arn:aws:iam::RGW:role/Writer",
  mode: "proxy" as const,
  bucket: "bucket-a",
};

function expectUploadScope(headers: HeadersInit | undefined) {
  const actual = new Headers(headers);
  expect(actual.get("X-Sunrise-Project-Id")).toBe(proxyCheckpointScope.projectId);
  expect(actual.get("X-Sunrise-Region-Id")).toBe(proxyCheckpointScope.regionId);
  expect(actual.get("X-Sunrise-S3-Role-Arn")).toBe(proxyCheckpointScope.roleArn);
}

describe("proxy S3 multipart upload", () => {
  beforeEach(() => {
    FakeXMLHttpRequest.requests = [];
    FakeXMLHttpRequest.response = { status: 200, body: { ok: true, etag: '"part"' } };
    fetchMock.mockImplementation(async (_input, init: RequestInit) => {
      const body = JSON.parse(String(init.body ?? "{}")) as {
        action?: string;
        parts?: unknown[];
      };
      if (body.action === "initiate") {
        return Response.json({ ok: true, uploadId: "upload-a" });
      }
      if (body.action === "complete") {
        return Response.json({ ok: true, etag: "object-a" });
      }
      return Response.json({ ok: true });
    });
    globalThis.fetch = fetchMock;
    globalThis.XMLHttpRequest =
      FakeXMLHttpRequest as unknown as typeof XMLHttpRequest;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    globalThis.XMLHttpRequest = originalXMLHttpRequest;
    vi.clearAllMocks();
  });

  it("initiates, uploads concurrent parts, and completes the object", async () => {
    const file = largeFile(24 * 1024 * 1024);
    const progress: number[] = [];

    const result = await uploadProxyFiles(
      proxyCheckpointScope,
      [{ file, key: "large.raw" }],
      (update) => progress.push(update.batchPercentage),
      new AbortController().signal,
    );

    expect(result).toEqual({ uploaded: 1, errors: [], cancelled: false });
    expect(FakeXMLHttpRequest.requests).toHaveLength(3);
    expect(
      FakeXMLHttpRequest.requests.every((request) => request.method === "PUT"),
    ).toBe(true);
    expect(
      FakeXMLHttpRequest.requests.every((request) =>
        request.url.startsWith(
          "/object-storage/buckets/bucket-a/multipart/part?",
        ),
      ),
    ).toBe(true);
    const completeCall = fetchMock.mock.calls.find(([, init]) =>
      String(init?.body).includes('"action":"complete"'),
    );
    const completeBody = JSON.parse(String(completeCall?.[1]?.body)) as {
      parts: unknown[];
    };
    expect(completeBody.parts).toHaveLength(3);
    for (const [, init] of fetchMock.mock.calls) expectUploadScope(init.headers);
    for (const request of FakeXMLHttpRequest.requests) expectUploadScope(request.headers);
    expect(progress.at(-1)).toBe(100);
  });

  it("batches conflict checks and preserves duplicates across batches", async () => {
    const keys = Array.from({ length: 1001 }, (_, index) => `file-${index}`);
    keys.push("file-0");
    fetchMock.mockImplementation(async (_input, init: RequestInit) => {
      const body = JSON.parse(String(init.body)) as {
        action: string;
        keys: string[];
      };
      expect(body.action).toBe("check");
      expect(body.keys.length).toBeLessThanOrEqual(1000);
      return Response.json({
        ok: true,
        existingKeys: body.keys.includes("file-1000") ? ["file-1000"] : [],
      });
    });

    await expect(
      findProxyUploadConflicts(proxyCheckpointScope, keys),
    ).resolves.toEqual(expect.arrayContaining(["file-0", "file-1000"]));
    expect(fetchMock).toHaveBeenCalledTimes(2);
    for (const [, init] of fetchMock.mock.calls) expectUploadScope(init.headers);
  });

  it("uses the checkpoint destination for both verification and discard", async () => {
    const checkpoint = createS3MultipartCheckpoint({
      scope: proxyCheckpointScope, key: "folder/disk.raw", uploadId: "upload-a",
      partSize: 4, file: new File(["data"], "disk.raw"), fileFingerprint: "fingerprint",
      completionToken: "00000000-1111-4222-8333-444444444444",
    });
    fetchMock.mockResolvedValueOnce(Response.json({ ok: true, confirmed: true }));
    await expect(verifyProxyMultipartCompletion(proxyCheckpointScope, checkpoint)).resolves.toBe(true);
    await discardProxyS3MultipartCheckpoint(checkpoint);
    expect(fetchMock.mock.calls.map(([, init]) => init.method)).toEqual(["POST", "DELETE"]);
    for (const [url, init] of fetchMock.mock.calls) {
      expect(url).toBe("/object-storage/buckets/bucket-a/multipart");
      expectUploadScope(init.headers);
    }
  });

  it("only sends read-only verification for a roleless checkpoint from the same bucket scope", async () => {
    const checkpoint = {
      ...createS3MultipartCheckpoint({
        scope: { ...proxyCheckpointScope, roleArn: undefined },
        key: "/folder//disk.raw", uploadId: "legacy", partSize: 4,
        file: new File(["data"], "disk.raw"), fileFingerprint: "fingerprint",
        completionToken: "00000000-1111-4222-8333-444444444444",
      }),
      completionAttempted: true as const,
    };
    await expect(verifyProxyMultipartCompletion({ ...proxyCheckpointScope, regionId: "RegionTwo" }, checkpoint))
      .rejects.toBeInstanceOf(S3InventoryScopeError);
    await expect(discardProxyS3MultipartCheckpoint(checkpoint)).rejects.toBeInstanceOf(S3InventoryScopeError);
    expect(fetchMock).not.toHaveBeenCalled();

    fetchMock.mockResolvedValueOnce(Response.json({ ok: true, confirmed: true }));
    await expect(verifyProxyMultipartCompletion(proxyCheckpointScope, checkpoint)).resolves.toBe(true);
    expect(fetchMock).toHaveBeenCalledOnce();
    const [, request] = fetchMock.mock.calls[0];
    expectUploadScope(request.headers);
    expect(JSON.parse(request.body)).toEqual({
      action: "verify", key: checkpoint.key, size: 4, completionToken: checkpoint.completionToken,
    });
  });

  it("verifies another role's unresolved completion using the current authorized scope", async () => {
    const checkpoint = createS3MultipartCheckpoint({
      scope: { ...proxyCheckpointScope, roleArn: "arn:aws:iam::RGW:role/Previous" },
      key: "/folder//disk.raw", uploadId: "previous", partSize: 4,
      file: new File(["data"], "disk.raw"), fileFingerprint: "fingerprint",
      completionToken: "00000000-1111-4222-8333-444444444444",
    });
    await expect(verifyProxyMultipartCompletion(proxyCheckpointScope, checkpoint))
      .rejects.toBeInstanceOf(S3InventoryScopeError);
    expect(fetchMock).not.toHaveBeenCalled();

    fetchMock.mockResolvedValueOnce(Response.json({ ok: true, confirmed: false }));
    await expect(verifyProxyMultipartCompletion(proxyCheckpointScope, { ...checkpoint, completionAttempted: true }))
      .resolves.toBe(false);
    expect(fetchMock).toHaveBeenCalledOnce();
    const [, request] = fetchMock.mock.calls[0];
    expectUploadScope(request.headers);
    expect(JSON.parse(request.body)).toEqual({
      action: "verify", key: checkpoint.key, size: 4, completionToken: checkpoint.completionToken,
    });
  });

  it("stops a batch when the proxy rejects a scoped single-part upload", async () => {
    FakeXMLHttpRequest.response = { status: 409, body: { ok: false, code: "context-changed" } };
    const items = ["first", "second"].map((key) => ({ key, file: new File(["data"], key) }));
    await expect(uploadProxyFiles(proxyCheckpointScope, items, vi.fn(), new AbortController().signal))
      .rejects.toBeInstanceOf(S3InventoryScopeError);
    expect(FakeXMLHttpRequest.requests).toHaveLength(1);
    expectUploadScope(FakeXMLHttpRequest.requests[0].headers);
    expect(FakeXMLHttpRequest.requests[0].url).toBe("/object-storage/buckets/bucket-a/upload");
  });

  it("rejects files over 100 GB before initiating a multipart upload", () => {
    const file = largeFile(S3_WEB_UPLOAD_MAX_FILE_SIZE_BYTES + 1);

    expect(() =>
      uploadProxyFiles(
        proxyCheckpointScope,
        [{ file, key: "large.raw" }],
        () => undefined,
        new AbortController().signal,
      ),
    ).toThrow("100 GB web UI upload limit");
    expect(fetchMock).not.toHaveBeenCalled();
    expect(FakeXMLHttpRequest.requests).toHaveLength(0);
  });
});
