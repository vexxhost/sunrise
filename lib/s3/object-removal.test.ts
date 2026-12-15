import { DeleteObjectsCommand, ListObjectsV2Command, type S3Client } from "@aws-sdk/client-s3";
import { describe, expect, it, vi } from "vitest";
import { planS3ObjectRemoval, removalPreflightMessage, removeS3ObjectKeys } from "./object-removal";

const bucket = "removal-fixture";
const folder = { kind: "folder", fullPath: "/photos//" } as const;

function reader(...pages: unknown[]) {
  const send = vi.fn<(command: ListObjectsV2Command) => Promise<unknown>>()
    .mockRejectedValue(new Error("Unexpected LIST"));
  for (const page of pages) send.mockResolvedValueOnce(page);
  return { client: { send } as unknown as S3Client, send };
}

describe("S3 object removal preflight", () => {
  it("collects only exact listed folder keys, preserving an actual marker and deduplicating overlaps", async () => {
    const first = "/photos//one% #.txt";
    const last = "/photos//nested/two.txt";
    const cursor = "opaque/+ token";
    const { client, send } = reader(
      {
        Prefix: folder.fullPath, KeyCount: 2, IsTruncated: true, NextContinuationToken: cursor,
        Contents: [{ Key: folder.fullPath }, { Key: first }],
      },
      { IsTruncated: false, Contents: [{ Key: last }] },
    );
    await expect(planS3ObjectRemoval(client, bucket, [
      folder,
      { kind: "folder", fullPath: "/photos//nested/" },
      { kind: "object", fullPath: first },
      { kind: "object", fullPath: "outside.txt" },
    ])).resolves.toEqual(["outside.txt", folder.fullPath, first, last]);
    expect(send.mock.calls.map(([command]) => command.input)).toEqual([
      { Bucket: bucket, Prefix: folder.fullPath, MaxKeys: 1000, ContinuationToken: undefined },
      { Bucket: bucket, Prefix: folder.fullPath, MaxKeys: 1000, ContinuationToken: cursor },
    ]);
    expect(send.mock.calls.every(([command]) => command instanceof ListObjectsV2Command)).toBe(true);
  });

  it("does not manufacture a folder marker or a missing selected child", async () => {
    const { client } = reader({ IsTruncated: false, KeyCount: 0 });
    await expect(planS3ObjectRemoval(client, bucket, [
      folder, { kind: "object", fullPath: "/photos//disappeared.txt" },
    ])).resolves.toEqual([]);
  });

  it("does not list when removing explicitly named objects", async () => {
    const target = { kind: "object", fullPath: "/one//% #.txt" } as const;
    const { client, send } = reader();
    await expect(planS3ObjectRemoval(client, bucket, [target, target])).resolves.toEqual([target.fullPath]);
    expect(send).not.toHaveBeenCalled();
  });

  it.each([
    { IsTruncated: true },
    { IsTruncated: true, NextContinuationToken: "next" },
    { IsTruncated: false, KeyCount: 1 },
    { IsTruncated: false, Contents: [{ Key: "photos/other.txt" }] },
    { IsTruncated: false, Contents: [{ Key: "/photos//altered\rkey" }] },
  ])("rejects an incomplete or incompatible second page: %j", async (page) => {
    const { client, send } = reader(
      { IsTruncated: true, NextContinuationToken: "next", Contents: [{ Key: "/photos//first.txt" }] },
      page,
    );
    await expect(planS3ObjectRemoval(client, bucket, [folder])).rejects.toMatchObject({ problem: "incomplete" });
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("bounds expanded keys without returning a partial deletion plan", async () => {
    const { client, send } = reader(...Array.from({ length: 11 }, (_, page) => ({
      IsTruncated: true,
      NextContinuationToken: `token-${page}`,
      Contents: Array.from({ length: 1000 }, (_, index) => ({ Key: `${folder.fullPath}${page}-${index}` })),
    })));
    await expect(planS3ObjectRemoval(client, bucket, [folder])).rejects.toMatchObject({ problem: "too-large" });
    expect(send).toHaveBeenCalledTimes(11);
  });

  it("rejects a scope change before using a partial folder listing", async () => {
    const controller = new AbortController();
    const { client, send } = reader();
    send.mockImplementationOnce(async () => {
      controller.abort();
      return { IsTruncated: false, Contents: [{ Key: `${folder.fullPath}item` }] };
    });
    await expect(planS3ObjectRemoval(client, bucket, [folder], controller.signal))
      .rejects.toMatchObject({ name: "AbortError" });
    expect(send).toHaveBeenCalledOnce();
  });

  it("does not expose raw listing errors in the preflight message", () => {
    expect(removalPreflightMessage(Object.assign(new Error("private upstream detail"), {
      $metadata: { httpStatusCode: 403 },
    }))).toBe("You do not have permission to verify this selection. No objects were removed.");
  });
});

describe("S3 object removal batches", () => {
  it("keeps earlier successes and failures when a later batch loses its response", async () => {
    const keys = Array.from({ length: 2011 }, (_, index) => `items/${index}`);
    const send = vi
      .fn()
      .mockResolvedValueOnce({
        Deleted: keys.slice(0, 999).map((Key) => ({ Key })),
        Errors: [{ Key: keys[999], Code: "AccessDenied" }],
      })
      .mockRejectedValueOnce(new Error("Connection lost"));
    const client = { send } as unknown as S3Client;
    const onError = vi.fn(async () => {});

    await expect(
      removeS3ObjectKeys(client, "fixture", keys, onError),
    ).resolves.toEqual({
      deleted: 999,
      errors: [{ key: keys[999], error: "AccessDenied" }],
      interruption: { count: 1000, notAttempted: 11 },
    });
    expect(onError).toHaveBeenCalledOnce();
    expect(send).toHaveBeenCalledTimes(2);
    for (const [index, [command]] of send.mock.calls.entries()) {
      expect(command).toBeInstanceOf(DeleteObjectsCommand);
      expect(command.input).toEqual({
        Bucket: "fixture",
        Delete: {
          Quiet: false,
          Objects: keys
            .slice(index * 1000, (index + 1) * 1000)
            .map((Key) => ({ Key })),
        },
      });
    }
  });

  it("does not count missing, contradictory, duplicate, or unrelated receipts as successful removals", async () => {
    const send = vi.fn().mockResolvedValue({
      Deleted: [
        { Key: "ok" },
        { Key: "ok" },
        { Key: "conflicting" },
        { Key: "unrelated" },
      ],
      Errors: [
        { Key: "conflicting", Code: "AccessDenied" },
        { Key: "failed", Message: "Retained" },
      ],
    });
    const client = { send } as unknown as S3Client;
    await expect(
      removeS3ObjectKeys(client, "fixture", [
        "ok",
        "conflicting",
        "omitted",
        "failed",
      ]),
    ).resolves.toEqual({
      deleted: 1,
      errors: [{ key: "failed", error: "Retained" }],
      interruption: { count: 2, notAttempted: 0 },
    });
  });

  it("distinguishes a request rejected by Object Storage from a lost response", async () => {
    const send = vi
      .fn()
      .mockRejectedValue({ $metadata: { httpStatusCode: 403 } });
    const client = { send } as unknown as S3Client;
    await expect(
      removeS3ObjectKeys(client, "fixture", ["one", "two"]),
    ).resolves.toEqual({
      deleted: 0,
      errors: [],
      interruption: {
        count: 2,
        notAttempted: 0,
        rejection: "Object Storage did not authorize the request.",
      },
    });
    expect(send).toHaveBeenCalledOnce();
  });
});
