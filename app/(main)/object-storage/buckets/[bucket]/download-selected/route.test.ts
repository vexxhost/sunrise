import { PassThrough, Readable } from "node:stream";
import { crc32 } from "node:zlib";
import { GetObjectCommand, ListObjectsV2Command } from "@aws-sdk/client-s3";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { S3InventoryScopeError } from "@/lib/s3/inventory-scope";
import { s3BrowserStorageIdentityScope } from "@/lib/s3/browser-storage-scope";
import { S3_PROXY_DOWNLOAD_SCOPE_PARAM } from "@/lib/s3/proxy-download";
import { s3ProxyDownloadScopeStamp } from "@/lib/s3/proxy-download-scope";

const mocks = vi.hoisted(() => ({
  getClient: vi.fn(),
  send: vi.fn(),
  destroy: vi.fn(),
  unavailable: vi.fn(),
  getSession: vi.fn(),
  S3AuthRequiredError: class S3AuthRequiredError extends Error {},
}));

vi.mock("@/lib/s3/client", () => ({
  getS3Client: mocks.getClient,
  S3AuthRequiredError: mocks.S3AuthRequiredError,
}));
vi.mock("@/lib/object-storage/route-guard", () => ({
  unavailableS3RouteResponse: mocks.unavailable,
}));
vi.mock("@/lib/s3/logging", () => ({
  s3FailureLogFields: vi.fn().mockResolvedValue({}),
}));
vi.mock(import("@/lib/session"), async (original) => ({
  ...await original(),
  getSession: mocks.getSession,
}));

import { POST } from "./route";

const bucket = "test-bucket";
const scope = { projectId: "projecta", regionId: "RegionOne", roleArn: "arn:aws:iam::RGW:role/Reader" };
const session = { ...scope, s3ProjectRoles: { projecta: scope.roleArn }, sessionId: "browser-session" };
const url = new URL(`https://sunrise.example.test/object-storage/buckets/${bucket}/download-selected`);
url.searchParams.set(S3_PROXY_DOWNLOAD_SCOPE_PARAM, s3ProxyDownloadScopeStamp(scope, s3BrowserStorageIdentityScope(session)));
const receiptId = "febf127a-1300-4b6a-8739-824f939e43ea";
const receiptName = `sunrise-zip-${receiptId}`;
const context = { params: Promise.resolve({ bucket }) };

function request(entries: unknown, signal?: AbortSignal) {
  const body = new URLSearchParams({ entries: JSON.stringify(entries) });
  return new Request(url, { method: "POST", body, signal });
}

function inlineRequest(entries: unknown, id = receiptId) {
  const body = new URLSearchParams({ entries: JSON.stringify(entries) });
  const target = new URL(url);
  target.searchParams.set("downloadId", id);
  return new Request(target, {
    method: "POST",
    body,
  });
}

const object = (fullPath: string) => ({ kind: "object", fullPath });
const folder = (fullPath: string) => ({ kind: "folder", fullPath });

describe("proxy ZIP downloads", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.resetAllMocks();
    mocks.getClient.mockResolvedValue({
      send: mocks.send,
      destroy: mocks.destroy,
    });
    mocks.unavailable.mockResolvedValue(null);
    mocks.getSession.mockResolvedValue(session);
  });

  it("uses the exact cursor, ignores directory markers, and writes each selected file once", async () => {
    const key = "reports/caf\u00e9 #1.txt";
    const next = "second/+ page=";
    mocks.send
      .mockResolvedValueOnce({
        Prefix: "reports/",
        IsTruncated: true,
        NextContinuationToken: next,
        KeyCount: 2,
        Contents: [
          { Key: "reports/", Size: 0 },
          { Key: key, Size: 3 },
        ],
      })
      .mockResolvedValueOnce({
        IsTruncated: false,
        Contents: [{ Key: "reports/nested/file.txt", Size: 1 }],
      })
      .mockResolvedValueOnce({
        Body: Readable.from([Buffer.from("ab"), Buffer.from("c")]),
        ContentLength: 3,
      })
      .mockResolvedValueOnce({ Body: Readable.from([Buffer.from("x")]) });

    const response = await POST(
      request([folder("reports/"), folder("reports/nested"), object(key)]),
      context,
    );
    expect(response.status).toBe(200);
    expect(mocks.getClient).toHaveBeenCalledWith({ allowCredentialRefresh: true, expectedScope: scope });
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(response.headers.get("content-disposition")).toContain(
      "test-bucket-selected.zip",
    );
    expect(mocks.send.mock.calls.map(([command]) => command.input)).toEqual([
      {
        Bucket: bucket,
        Prefix: "reports/",
        MaxKeys: 1000,
        ContinuationToken: undefined,
      },
      {
        Bucket: bucket,
        Prefix: "reports/",
        MaxKeys: 1000,
        ContinuationToken: next,
      },
      { Bucket: bucket, Key: key },
      { Bucket: bucket, Key: "reports/nested/file.txt" },
    ]);
    expect(mocks.destroy).toHaveBeenCalledOnce();

    const zip = Buffer.from(await response.arrayBuffer());
    expect(response.headers.get("content-length")).toBe(String(zip.length));
    const footer = zip.length - 22;
    const directory = zip.readUInt32LE(footer + 16);
    const filenameLength = zip.readUInt16LE(26);
    expect(zip.readUInt32LE(footer)).toBe(0x06054b50);
    expect(zip.readUInt16LE(footer + 10)).toBe(2);
    expect(zip.readUInt32LE(directory)).toBe(0x02014b50);
    expect(zip.readUInt32LE(0)).toBe(0x04034b50);
    expect(zip.readUInt16LE(6)).toBe(0x0800);
    expect(zip.readUInt32LE(14)).toBe(crc32(Buffer.from("abc")));
    expect(zip.subarray(30, 30 + filenameLength).toString()).toBe(key);
    expect(
      zip.subarray(30 + filenameLength, 33 + filenameLength).toString(),
    ).toBe("abc");
  });

  it.each([
    { IsTruncated: true, Contents: [{ Key: "reports/first.txt" }] },
    {
      IsTruncated: false,
      Prefix: "other/",
      Contents: [{ Key: "reports/first.txt" }],
    },
    { IsTruncated: false, Contents: [{ Key: "reports2/first.txt" }] },
    { IsTruncated: false, KeyCount: 1 },
    { Contents: [{ Key: "reports/first.txt" }] },
  ])(
    "rejects an incomplete folder page before fetching any contents: %j",
    async (page) => {
      mocks.send.mockResolvedValueOnce(page);
      const response = await POST(request([folder("reports")]), context);
      expect(response.status).toBe(502);
      expect(await response.text()).toContain("complete folder listing");
      expect(response.headers.get("content-disposition")).toBeNull();
      expect(mocks.send).toHaveBeenCalledExactlyOnceWith(
        expect.any(ListObjectsV2Command),
        expect.any(Object),
      );
      expect(mocks.destroy).toHaveBeenCalledOnce();
    },
  );

  it("stops a repeated continuation token instead of silently archiving the first page", async () => {
    mocks.send.mockResolvedValue({
      IsTruncated: true,
      NextContinuationToken: "repeat",
    });
    const response = await POST(request([folder("reports")]), context);
    expect(response.status).toBe(502);
    expect(mocks.send).toHaveBeenCalledTimes(2);
    expect(mocks.destroy).toHaveBeenCalledOnce();
  });

  it.each([
    ["report", "/report"],
    ["report", "REPORT"],
    ["reports", "reports/a.txt"],
    ["safe.txt", "a\\unsafe.txt"],
  ])(
    "rejects incompatible archive names before fetching %s and %s",
    async (first, second) => {
      const response = await POST(
        request([object(first), object(second)]),
        context,
      );
      expect(response.status).toBe(409);
      expect(mocks.send).not.toHaveBeenCalled();
      expect(mocks.destroy).toHaveBeenCalledOnce();
    },
  );

  it("rejects an oversized folder from size metadata without opening a payload", async () => {
    mocks.send.mockResolvedValueOnce({
      IsTruncated: false,
      Contents: [{ Key: "reports/large", Size: 64 * 1024 * 1024 }],
    });
    const response = await POST(request([folder("reports")]), context);
    expect(response.status).toBe(413);
    const message = await response.text();
    expect(message).toContain("64 MiB total and 1,000 files");
    expect(message).toContain("For a larger file, use Download on its row.");
    expect(mocks.send).toHaveBeenCalledExactlyOnceWith(
      expect.any(ListObjectsV2Command),
      expect.any(Object),
    );
    expect(mocks.destroy).toHaveBeenCalledOnce();
  });

  it("enforces the expanded file count across folder pages", async () => {
    mocks.send
      .mockResolvedValueOnce({
        IsTruncated: true,
        NextContinuationToken: "next",
        Contents: Array.from({ length: 1000 }, (_, i) => ({
          Key: `reports/${i}.txt`,
          Size: 0,
        })),
      })
      .mockResolvedValueOnce({
        IsTruncated: false,
        Contents: [{ Key: "reports/last.txt", Size: 0 }],
      });
    const response = await POST(request([folder("reports")]), context);
    expect(response.status).toBe(413);
    expect(
      mocks.send.mock.calls.every(
        ([command]) => command instanceof ListObjectsV2Command,
      ),
    ).toBe(true);
    expect(mocks.send).toHaveBeenCalledTimes(2);
  });

  it("destroys a large declared payload without reading it or starting the next file", async () => {
    const body = new PassThrough();
    const read = vi.spyOn(body, "read");
    mocks.send.mockResolvedValueOnce({
      Body: body,
      ContentLength: 64 * 1024 * 1024,
    });
    const response = await POST(
      request([object("first.txt"), object("second.txt")]),
      context,
    );
    expect(response.status).toBe(413);
    expect(read).not.toHaveBeenCalled();
    expect(body.destroyed).toBe(true);
    expect(mocks.send).toHaveBeenCalledExactlyOnceWith(
      expect.any(GetObjectCommand),
      expect.any(Object),
    );
    expect(mocks.destroy).toHaveBeenCalledOnce();
  });

  it("bounds actual payload bytes even when S3 omits Content-Length", async () => {
    const body = Readable.from([Buffer.alloc(64 * 1024 * 1024)]);
    mocks.send.mockResolvedValueOnce({ Body: body });
    const response = await POST(request([object("unknown-size.txt")]), context);
    expect(response.status).toBe(413);
    expect(body.destroyed).toBe(true);
    expect(mocks.destroy).toHaveBeenCalledOnce();
  });

  it("returns no archive if an upstream object ends early", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.send.mockResolvedValueOnce({
      Body: Readable.from([Buffer.of(1)]),
      ContentLength: 2,
    });
    const response = await POST(request([object("truncated.txt")]), context);
    expect(response.status).toBe(502);
    expect(response.headers.get("content-disposition")).toBeNull();
    expect(mocks.destroy).toHaveBeenCalledOnce();
  });

  it("destroys a stalled upstream body on request abort and does not fetch another object", async () => {
    const cancel = new AbortController();
    const started = Promise.withResolvers<void>();
    const body = new PassThrough();
    mocks.send.mockImplementationOnce(() => {
      started.resolve();
      return Promise.resolve({ Body: body });
    });
    const pending = POST(
      request([object("first.txt"), object("second.txt")], cancel.signal),
      context,
    );
    await started.promise;
    cancel.abort();
    expect((await pending).status).toBe(499);
    expect(body.destroyed).toBe(true);
    expect(mocks.send).toHaveBeenCalledOnce();
    expect(mocks.destroy).toHaveBeenCalledOnce();
  });

  it("bounds the encoded form before parsing or contacting S3", async () => {
    const body = "entries=" + "a".repeat(4 * 1024 * 1024);
    const response = await POST(
      new Request(url, {
        method: "POST",
        body,
        headers: { "content-type": "application/x-www-form-urlencoded" },
      }),
      context,
    );
    expect(response.status).toBe(413);
    expect(mocks.getClient).not.toHaveBeenCalled();
  });

  it("rejects malformed entries rather than archiving a subset", async () => {
    const response = await POST(
      request([object("valid.txt"), { kind: "invalid" }]),
      context,
    );
    expect(response.status).toBe(400);
    expect(mocks.getClient).not.toHaveBeenCalled();
  });

  it("returns credential recovery to the bucket without replaying the POST", async () => {
    mocks.getClient.mockRejectedValueOnce(new mocks.S3AuthRequiredError());
    const response = await POST(request([object("file.txt")]), context);
    const location = new URL(response.headers.get("location")!);
    expect(response.status).toBe(303);
    expect(location.pathname).toBe("/object-storage/auth/refresh");
    expect(location.searchParams.get("returnTo")).toBe(
      `/object-storage/buckets/${bucket}`,
    );
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it("returns a native attachment and a scoped acknowledgement for inline requests", async () => {
    mocks.send.mockResolvedValueOnce({
      Body: Readable.from([Buffer.from("one")]),
    });
    const response = await POST(inlineRequest([object("one.txt")]), context);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-disposition")).toContain("attachment");
    const receipt = response.headers.get("set-cookie");
    expect(receipt).toContain(`${receiptName}=ready`);
    expect(receipt).toContain("Path=/object-storage/buckets");
    expect(receipt).toContain("Max-Age=180");
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect((await response.arrayBuffer()).byteLength).toBeGreaterThan(3);
    expect(mocks.send).toHaveBeenCalledOnce();
  });

  it("returns a typed failure receipt without an attachment", async () => {
    mocks.send.mockResolvedValueOnce({
      IsTruncated: false,
      Contents: [{ Key: "reports/large", Size: 64 * 1024 * 1024 }],
    });
    const response = await POST(inlineRequest([folder("reports/")]), context);
    expect(response.status).toBe(413);
    expect(response.headers.get("set-cookie")).toContain(
      `${receiptName}=too-large`,
    );
    expect(response.headers.get("content-disposition")).toBeNull();
    expect(mocks.send).toHaveBeenCalledOnce();
  });

  it("keeps credential renewal out of the download frame", async () => {
    mocks.getClient.mockRejectedValueOnce(new mocks.S3AuthRequiredError());
    const response = await POST(inlineRequest([object("file.txt")]), context);
    expect(response.status).toBe(401);
    expect(response.headers.get("location")).toBeNull();
    expect(response.headers.get("set-cookie")).toContain(
      `${receiptName}=needs-auth`,
    );
  });

  it.each([
    { projectId: "projectb", s3ProjectRoles: { projectb: scope.roleArn } },
    { regionId: "RegionTwo" },
    { s3ProjectRoles: { projecta: "arn:aws:iam::RGW:role/Other" } },
    { sessionId: "different-browser-identity" },
  ])("rejects a stale ZIP without parsing entries or listing folders: %j", async (changed) => {
    mocks.getSession.mockResolvedValue({ ...session, ...changed });
    const req = inlineRequest([folder("reports/"), object("reports/file.txt")]);
    const response = await POST(req, context);
    expect(response.status).toBe(409);
    expect(response.headers.get("set-cookie")).toContain(`${receiptName}=scope-changed`);
    expect(response.headers.get("content-disposition")).toBeNull();
    expect(req.bodyUsed).toBe(false);
    expect(mocks.unavailable).not.toHaveBeenCalled();
    expect(mocks.getClient).not.toHaveBeenCalled();
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it("returns an inline reload message when an older page sends no scope", async () => {
    const target = new URL(url);
    target.searchParams.delete(S3_PROXY_DOWNLOAD_SCOPE_PARAM);
    target.searchParams.set("downloadId", receiptId);
    const response = await POST(new Request(target, { method: "POST" }), context);
    expect(response.status).toBe(400);
    expect(response.headers.get("set-cookie")).toContain(`${receiptName}=scope-required`);
    expect(mocks.getClient).not.toHaveBeenCalled();
  });

  it("returns a scope-change receipt if credential refresh changed the role", async () => {
    mocks.getClient.mockRejectedValueOnce(new S3InventoryScopeError());
    const response = await POST(inlineRequest([folder("reports/")]), context);
    expect(response.status).toBe(409);
    expect(response.headers.get("set-cookie")).toContain(`${receiptName}=scope-changed`);
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it("does not put untrusted receipt IDs into cookie names", async () => {
    const response = await POST(inlineRequest([], "arbitrary;name"), context);
    expect(response.status).toBe(400);
    expect(response.headers.get("set-cookie")).toBeNull();
  });
});
