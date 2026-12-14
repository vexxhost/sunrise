import { DeleteObjectsCommand, S3Client } from "@aws-sdk/client-s3";
import { describe, expect, it, vi } from "vitest";
import { removeS3ObjectKeys } from "./object-removal";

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
