import {
  ListObjectsV2Command,
  type ListObjectsV2CommandOutput,
  type S3Client,
} from "@aws-sdk/client-s3";
import { describe, expect, it, vi } from "vitest";
import type { BrowserObjectRow } from "./browser-objects";
import {
  collectDirectDownloadKeys,
  MAX_DIRECT_DOWNLOAD_FILES,
} from "./direct-download-selection";

const bucket = "download-fixture";
const prefix = "files/";
const folder = (fullPath: string): BrowserObjectRow => ({
  kind: "folder", name: fullPath, fullPath,
});
const file = (fullPath: string): BrowserObjectRow => ({
  kind: "object", name: fullPath, fullPath,
  size: null, lastModified: null, storageClass: null, etag: null,
});

function fixture(...pages: Omit<ListObjectsV2CommandOutput, "$metadata">[]) {
  const send = vi.fn<(command: ListObjectsV2Command) => Promise<unknown>>();
  for (const page of pages) send.mockResolvedValueOnce(page);
  send.mockRejectedValue(new Error("Unexpected LIST"));
  const client = { send } as unknown as S3Client;
  const scan = (rows = [folder(prefix)], signal = new AbortController().signal) =>
    collectDirectDownloadKeys(client, bucket, rows, signal);
  return { scan, send };
}

describe("collectDirectDownloadKeys", () => {
  it("returns exact explicitly selected keys without a listing", async () => {
    const { scan, send } = fixture();
    await expect(scan([file("/a//100% #.txt"), file("/a//100% #.txt"), file("ignored/")]))
      .resolves.toEqual(["/a//100% #.txt"]);
    expect(send).not.toHaveBeenCalled();
  });

  it("expands a complete multi-page prefix once and skips folder markers", async () => {
    const parent = "/files//";
    const token = "opaque/+ token";
    const nestedFile = `${parent}nested/100% #.txt`;
    const { scan, send } = fixture(
      {
        Prefix: parent, IsTruncated: true, NextContinuationToken: token,
        KeyCount: 2, Contents: [{ Key: parent }, { Key: nestedFile }],
      },
      {
        Prefix: parent, IsTruncated: false, KeyCount: 1,
        Contents: [{ Key: `${parent}last.txt` }],
      },
    );
    const signal = new AbortController().signal;
    await expect(scan([
      folder(`${parent}nested/`), file("outside.txt"), folder(parent), file(nestedFile),
    ], signal)).resolves.toEqual(["outside.txt", nestedFile, `${parent}last.txt`]);
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls.map(([command]) => command.input)).toEqual([
      { Bucket: bucket, Prefix: parent, MaxKeys: 1000, ContinuationToken: undefined },
      { Bucket: bucket, Prefix: parent, MaxKeys: 1000, ContinuationToken: token },
    ]);
    expect(send).toHaveBeenLastCalledWith(expect.any(ListObjectsV2Command), { abortSignal: signal });
  });

  it("accepts a complete empty prefix", async () => {
    const { scan } = fixture({ IsTruncated: false, KeyCount: 0 });
    await expect(scan()).resolves.toEqual([]);
  });

  it.each([
    { IsTruncated: true },
    { IsTruncated: true, NextContinuationToken: "   " },
    { IsTruncated: false, NextContinuationToken: "unexpected" },
    { KeyCount: 0 },
    { IsTruncated: false, KeyCount: 1 },
    { IsTruncated: false, Prefix: "other/" },
    { IsTruncated: false, Contents: [{}] },
    { IsTruncated: false, Contents: [{ Key: "other/file" }] },
    { IsTruncated: false, CommonPrefixes: [{ Prefix: "files/nested/" }] },
  ])("rejects malformed or incomplete page %j", async (page) => {
    const { scan, send } = fixture(page);
    await expect(scan([file("outside.txt"), folder(prefix)]))
      .rejects.toMatchObject({ problem: "incomplete" });
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("stops a continuation token cycle without returning a partial queue", async () => {
    const { scan, send } = fixture(...["first", "second", "first"].map(
      (token, index) => ({
        IsTruncated: true, NextContinuationToken: token,
        Contents: [{ Key: `${prefix}${index}.txt` }],
      }),
    ));
    await expect(scan()).rejects.toMatchObject({ problem: "incomplete" });
    expect(send).toHaveBeenCalledTimes(3);
  });

  it("rejects a repeated object on a different page", async () => {
    const contents = [{ Key: `${prefix}repeat.txt` }];
    const { scan } = fixture(
      { IsTruncated: true, NextContinuationToken: "next", Contents: contents },
      { IsTruncated: false, Contents: contents },
    );
    await expect(scan()).rejects.toMatchObject({ problem: "incomplete" });
  });

  it("allows the full file limit but never returns the first part of a larger selection", async () => {
    const Contents = Array.from({ length: MAX_DIRECT_DOWNLOAD_FILES }, (_, i) => ({
      Key: `${prefix}${i}.txt`,
    }));
    await expect(fixture({ IsTruncated: false, Contents }).scan())
      .resolves.toHaveLength(MAX_DIRECT_DOWNLOAD_FILES);
    const { scan, send } = fixture(
      { IsTruncated: true, NextContinuationToken: "next", Contents },
      { IsTruncated: false, Contents: [{ Key: `${prefix}extra.txt` }] },
    );
    await expect(scan()).rejects.toMatchObject({ problem: "too-large" });
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("bounds pages even when fresh tokens keep arriving with no files", async () => {
    const { scan, send } = fixture(...Array.from({ length: 64 }, (_, i) => ({
      IsTruncated: true, NextContinuationToken: `token-${i}`,
    })));
    await expect(scan()).rejects.toMatchObject({ problem: "too-large" });
    expect(send).toHaveBeenCalledTimes(64);
  });

  it("bounds scanned folder markers even when none count as files", async () => {
    const { scan, send } = fixture(...Array.from({ length: 5 }, (_, page) => ({
      IsTruncated: true,
      NextContinuationToken: `token-${page}`,
      Contents: Array.from({ length: 1000 }, (_, i) => ({ Key: `${prefix}${page}-${i}/` })),
    })));
    await expect(scan()).rejects.toMatchObject({ problem: "too-large" });
    expect(send).toHaveBeenCalledTimes(5);
  });

  it("stops before following the cursor when the scope is aborted", async () => {
    const request = new AbortController();
    const { scan, send } = fixture();
    send.mockImplementationOnce(async () => {
      request.abort();
      return { IsTruncated: true, NextContinuationToken: "unused" };
    });
    await expect(scan(undefined, request.signal)).rejects.toMatchObject({ name: "AbortError" });
    expect(send).toHaveBeenCalledTimes(1);
  });
});
