import { ListPartsCommand, type ListPartsCommandOutput, type S3Client } from "@aws-sdk/client-s3";
import { describe, expect, it, vi } from "vitest";
import { IncompleteMultipartPartListingError, parseMultipartPartInventory, readMultipartPartInventory } from "./multipart-part-inventory";

const bucket = "fixture-bucket";
const key = "/exact//100% # caf\u00e9.raw";
const uploadId = "fixture/upload+id";
const part = (PartNumber: number) => ({ PartNumber, ETag: `"part-${PartNumber}"`, Size: 42 });
const firstPage = {
  IsTruncated: true, PartNumberMarker: "0", NextPartNumberMarker: "2", Parts: [part(2)],
};

function fixture(...pages: Omit<ListPartsCommandOutput, "$metadata">[]) {
  const send = vi.fn<(command: ListPartsCommand) => Promise<unknown>>()
    .mockRejectedValue(new Error("Unexpected LIST"));
  for (const page of pages) send.mockResolvedValueOnce(page);
  const client = { send } as unknown as S3Client;
  const read = (signal?: AbortSignal) => readMultipartPartInventory(client, bucket, key, uploadId, signal);
  return { read, send };
}

describe("multipart part inventory", () => {
  it("returns the entire exact-key inventory and tolerates RGW's final-page marker", async () => {
    const { read, send } = fixture(
      { ...firstPage, Bucket: bucket, Key: key, UploadId: uploadId },
      { IsTruncated: false, PartNumberMarker: "2", NextPartNumberMarker: "9", Parts: [part(9)] },
    );
    await expect(read()).resolves.toEqual([
      { partNumber: 2, etag: '"part-2"', size: 42 },
      { partNumber: 9, etag: '"part-9"', size: 42 },
    ]);
    expect(send.mock.calls.map(([command]) => command.input)).toEqual([
      { Bucket: bucket, Key: key, UploadId: uploadId, MaxParts: 1000, PartNumberMarker: undefined },
      { Bucket: bucket, Key: key, UploadId: uploadId, MaxParts: 1000, PartNumberMarker: "2" },
    ]);
  });

  it("accepts a complete empty upload without an SDK Parts array", async () => {
    const { read, send } = fixture({ IsTruncated: false, PartNumberMarker: "0", NextPartNumberMarker: "0" });
    await expect(read()).resolves.toEqual([]);
    expect(send).toHaveBeenCalledOnce();
  });

  it.each([
    { Parts: [part(3)] },
    { IsTruncated: true, Parts: [part(3)] },
    { IsTruncated: true, NextPartNumberMarker: "2", Parts: [part(3)] },
    { IsTruncated: true, NextPartNumberMarker: "5", Parts: [part(3)] },
    { IsTruncated: true, NextPartNumberMarker: "3", Parts: [] },
    { IsTruncated: false, PartNumberMarker: "1", Parts: [part(3)] },
    { IsTruncated: false, Key: "exact/other.raw", Parts: [part(3)] },
    { IsTruncated: false, UploadId: "another-upload", Parts: [part(3)] },
    { IsTruncated: false, Parts: [part(2)] },
    { IsTruncated: false, Parts: [part(3), part(3)] },
    { IsTruncated: false, Parts: [{ PartNumber: 3, ETag: '"part-3"' }] },
  ])("rejects an incomplete or invalid later page: %j", async (invalidPage) => {
    const { read, send } = fixture(firstPage, invalidPage);
    await expect(read()).rejects.toBeInstanceOf(IncompleteMultipartPartListingError);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("bounds short pages even when the marker keeps advancing", async () => {
    const { read, send } = fixture(...Array.from({ length: 64 }, (_, index) => ({
      IsTruncated: true, NextPartNumberMarker: `${index + 1}`, Parts: [part(index + 1)],
    })));
    await expect(read()).rejects.toBeInstanceOf(IncompleteMultipartPartListingError);
    expect(send).toHaveBeenCalledTimes(64);
  });

  it("honors a cancellation before following a valid marker", async () => {
    const controller = new AbortController();
    const { read, send } = fixture();
    send.mockImplementationOnce(async () => {
      controller.abort();
      return firstPage;
    });
    await expect(read(controller.signal)).rejects.toMatchObject({ name: "AbortError" });
    expect(send).toHaveBeenCalledOnce();
  });

  it("bounds the overall listing time and returns a recoverable error", async () => {
    const controller = new AbortController();
    const timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValue(controller.signal);
    try {
      const { read, send } = fixture();
      send.mockImplementationOnce(async () => {
        controller.abort();
        return firstPage;
      });
      await expect(read()).rejects.toBeInstanceOf(IncompleteMultipartPartListingError);
      expect(timeout).toHaveBeenCalledWith(30_000);
      expect(send).toHaveBeenCalledOnce();
    } finally {
      timeout.mockRestore();
    }
  });
});

describe("proxy multipart part payloads", () => {
  const validPart = { partNumber: 1, etag: '"part-1"', size: 0 };
  it("distinguishes an empty response array from missing or malformed data", () => {
    expect(parseMultipartPartInventory([])).toEqual([]);
    expect(parseMultipartPartInventory([validPart])).toEqual([validPart]);
  });

  it.each([
    undefined, null, {}, [null], [validPart, validPart],
    [{ ...validPart, partNumber: 0 }], [{ ...validPart, partNumber: 10_001 }],
    [{ ...validPart, etag: " " }], [{ ...validPart, size: -1 }],
    [{ ...validPart, size: 5 * 1024 ** 3 + 1 }],
  ].map((parts) => ({ parts })))("fails closed on malformed proxy data: %j", ({ parts }) => {
    expect(() => parseMultipartPartInventory(parts)).toThrow(IncompleteMultipartPartListingError);
  });
});
