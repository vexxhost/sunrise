import { HeadObjectCommand, ListObjectsV2Command, type S3Client } from "@aws-sdk/client-s3";
import { describe, expect, it, vi } from "vitest";
import { readSelectionSize, selectionSizeProblem, type SizeSelectionEntry } from "./selection-size";

const bucket = "fixture-bucket";
const prefix = "/files//";
const folder = (fullPath = prefix): SizeSelectionEntry => ({ kind: "folder", fullPath });
const file = (fullPath: string, size: number | null): SizeSelectionEntry => ({
  kind: "object", fullPath, size,
});

function fixture(...pages: unknown[]) {
  const send = vi.fn<(command: HeadObjectCommand | ListObjectsV2Command) => Promise<unknown>>()
    .mockRejectedValue(new Error("Unexpected request"));
  for (const page of pages) send.mockResolvedValueOnce(page);
  const client = { send } as unknown as S3Client;
  const scan = (entries = [folder()], signal?: AbortSignal) =>
    readSelectionSize(client, bucket, entries, signal);
  return { scan, send };
}

describe("readSelectionSize", () => {
  it("totals complete pages with exact keys and deduplicates overlapping selections", async () => {
    const key = `${prefix}nested/report % #.txt`;
    const cursor = "opaque+ /token";
    const { scan, send } = fixture(
      {
        Prefix: prefix, IsTruncated: true, NextContinuationToken: cursor,
        KeyCount: 2, Contents: [{ Key: key, Size: 31 }, { Key: prefix, Size: 0 }],
      },
      {
        Prefix: prefix, IsTruncated: false, KeyCount: 1,
        Contents: [{ Key: `${prefix}final`, Size: 456 }],
      },
    );
    await expect(scan([
      folder(`${prefix}nested/`), folder(), file(key, 99), file("outside", 13), file("outside", 13),
    ])).resolves.toEqual({ totalBytes: 500, objectCount: 4, folderCount: 1 });
    expect(send.mock.calls.map(([command]) => command.input)).toEqual([
      { Bucket: bucket, Prefix: prefix, MaxKeys: 1000, ContinuationToken: undefined },
      { Bucket: bucket, Prefix: prefix, MaxKeys: 1000, ContinuationToken: cursor },
    ]);
  });

  it("counts a complete empty folder as zero objects", async () => {
    const { scan } = fixture({ IsTruncated: false, KeyCount: 0 });
    await expect(scan()).resolves.toEqual({ totalBytes: 0, objectCount: 0, folderCount: 1 });
  });

  it("keeps known zero sizes and HEADs only individual objects with unknown sizes", async () => {
    const key = "/literal// % #.txt";
    const { scan, send } = fixture({ ContentLength: 0 });
    await expect(scan([file("known zero", 0), file(key, null)])).resolves.toEqual({
      totalBytes: 0, objectCount: 2, folderCount: 0,
    });
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][0]).toBeInstanceOf(HeadObjectCommand);
    expect(send.mock.calls[0][0].input).toEqual({ Bucket: bucket, Key: key });
  });

  it.each([undefined, -1, 0.1, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1])(
    "refuses to publish a total when listed size is %s", async (size) => {
      const { scan, send } = fixture({
        IsTruncated: false, Contents: [{ Key: `${prefix}ok`, Size: 1 }, { Key: `${prefix}bad`, Size: size }],
      });
      await expect(scan()).rejects.toMatchObject({ problem: "incomplete" });
      expect(send).toHaveBeenCalledTimes(1);
    },
  );

  it("does not substitute zero for a missing HEAD length", async () => {
    const { scan } = fixture({});
    await expect(scan([file("known", 8), file("missing length", null)]))
      .rejects.toMatchObject({ problem: "incomplete" });
  });

  it("does not count a selected object that disappeared from its folder", async () => {
    const { scan, send } = fixture({ IsTruncated: false, KeyCount: 0 });
    await expect(scan([folder(), file(`${prefix}gone`, 42)]))
      .rejects.toMatchObject({ problem: "incomplete" });
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("fails a later incomplete page without returning the first page's total", async () => {
    const { scan, send } = fixture(
      { IsTruncated: true, NextContinuationToken: "next", Contents: [{ Key: `${prefix}first`, Size: 32 }] },
      { IsTruncated: true, Contents: [{ Key: `${prefix}second`, Size: 12 }] },
    );
    await expect(scan()).rejects.toMatchObject({ problem: "incomplete" });
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("rejects totals beyond the exact numeric range", async () => {
    const { scan, send } = fixture();
    await expect(scan([file("huge", Number.MAX_SAFE_INTEGER), file("one more", 1)]))
      .rejects.toMatchObject({ problem: "too-large" });
    expect(send).not.toHaveBeenCalled();
  });

  it("does not send further requests after cancellation", async () => {
    const request = new AbortController();
    const { scan, send } = fixture();
    send.mockImplementationOnce(async () => {
      request.abort();
      return { IsTruncated: true, NextContinuationToken: "unused" };
    });
    await expect(scan([folder(), file("unread", null)], request.signal))
      .rejects.toMatchObject({ name: "AbortError" });
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("reports denied access without passing through upstream text", () => {
    expect(selectionSizeProblem({ name: "UnknownError", $metadata: { httpStatusCode: 403 } }))
      .toBe("denied");
    expect(selectionSizeProblem(new Error("private upstream detail"))).toBe("unavailable");
  });
});
