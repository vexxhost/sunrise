import { beforeEach, describe, expect, it, vi } from "vitest";

const checkpointMocks = vi.hoisted(() => ({
  create: vi.fn(),
  delete: vi.fn(),
  fingerprint: vi.fn(),
  get: vi.fn(),
  isExpired: vi.fn(),
  matches: vi.fn(),
  restoreRejectedCompletion: vi.fn(),
  save: vi.fn(),
}));

vi.mock(import("@/lib/s3/multipart-checkpoints"), async (original) => ({
  ...await original(),
  createS3MultipartCheckpoint: checkpointMocks.create,
  deleteS3MultipartCheckpoint: checkpointMocks.delete,
  fingerprintS3UploadFile: checkpointMocks.fingerprint,
  getS3MultipartCheckpoint: checkpointMocks.get,
  isS3MultipartCheckpointExpired: checkpointMocks.isExpired,
  matchesS3MultipartCheckpointFile: checkpointMocks.matches,
  restoreS3MultipartCheckpointAfterRejectedCompletion: checkpointMocks.restoreRejectedCompletion,
  saveS3MultipartCheckpoint: checkpointMocks.save,
}));

import {
  assertNoPendingS3MultipartUpload,
  discardS3MultipartCheckpoint,
  forgetMultipartCheckpoint,
  pauseS3Upload,
  S3MultipartFileMismatchError,
  uploadResumableS3Multipart,
  type S3MultipartTransport,
} from "@/lib/s3/resumable-multipart";
import type {
  S3MultipartCheckpoint,
  S3MultipartCheckpointScope,
} from "@/lib/s3/multipart-checkpoints";
import { IncompleteMultipartPartListingError } from "@/lib/s3/multipart-part-inventory";
import { S3MultipartCompletionUnconfirmedError } from "@/lib/s3/multipart-completion";
import { S3InventoryScopeError } from "@/lib/s3/inventory-scope";

const scope: S3MultipartCheckpointScope = {
  identityScope: "identity-a",
  projectId: "project-a",
  regionId: "RegionOne",
  mode: "proxy",
  bucket: "bucket-a",
  roleArn: "arn:aws:iam::RGW:role/Writer",
};

function uploadFile() {
  return new File([new Uint8Array(12)], "disk.raw", {
    type: "application/octet-stream",
    lastModified: 123,
  });
}

function checkpoint(
  overrides: Partial<S3MultipartCheckpoint> = {},
): S3MultipartCheckpoint {
  return {
    version: 2,
    id: "checkpoint-a",
    scope: "scope-a",
    ...scope,
    key: "images/disk.raw",
    uploadId: "upload-a",
    partSize: 4,
    fileName: "disk.raw",
    fileSize: 12,
    fileType: "application/octet-stream",
    fileLastModified: 123,
    fileFingerprint: "fingerprint-a",
    completedParts: [],
    createdAt: 1,
    updatedAt: 1,
    expiresAt: Number.MAX_SAFE_INTEGER,
    ...overrides,
  };
}

function transport(
  overrides: Partial<S3MultipartTransport> = {},
): S3MultipartTransport {
  return {
    initiate: vi.fn(async () => "upload-new"),
    listParts: vi.fn(async () => []),
    uploadPart: vi.fn(async (_key, _uploadId, partNumber, body, onProgress) => {
      onProgress(body.size);
      return `\"part-${partNumber}\"`;
    }),
    complete: vi.fn(async () => undefined),
    abort: vi.fn(async () => undefined),
    isMissingUpload: vi.fn(() => false),
    ...overrides,
  };
}

function uploadInput(
  multipartTransport: S3MultipartTransport,
  signal = new AbortController().signal,
) {
  return {
    scope,
    item: { file: uploadFile(), key: "images/disk.raw" },
    partSize: 4,
    concurrency: 2,
    transport: multipartTransport,
    onProgress: vi.fn(),
    signal,
  };
}

describe("uploadResumableS3Multipart", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    checkpointMocks.fingerprint.mockResolvedValue("fingerprint-a");
    checkpointMocks.get.mockResolvedValue(null);
    checkpointMocks.isExpired.mockReturnValue(false);
    checkpointMocks.matches.mockReturnValue(true);
    checkpointMocks.save.mockResolvedValue(true);
    checkpointMocks.restoreRejectedCompletion.mockResolvedValue(true);
    checkpointMocks.delete.mockResolvedValue(true);
    checkpointMocks.create.mockImplementation(
      ({ scope: inputScope, key, uploadId, partSize, file, fileFingerprint }) =>
        checkpoint({
          ...inputScope,
          key,
          uploadId,
          partSize,
          fileName: file.name,
          fileSize: file.size,
          fileType: file.type,
          fileLastModified: file.lastModified,
          fileFingerprint,
        }),
    );
  });

  it("reconciles remote parts and uploads only missing parts", async () => {
    const key = "/images//100% # caf\u00e9.raw";
    checkpointMocks.get.mockResolvedValue(checkpoint({ key }));
    const multipartTransport = transport({
      listParts: vi.fn(async () => [
        { partNumber: 1, etag: '"part-1"', size: 4 },
      ]),
    });
    const input = uploadInput(multipartTransport);
    input.item.key = key;

    await uploadResumableS3Multipart(input);

    expect(multipartTransport.initiate).not.toHaveBeenCalled();
    expect(multipartTransport.listParts).toHaveBeenCalledWith(key, "upload-a", expect.any(AbortSignal));
    expect(multipartTransport.uploadPart).toHaveBeenCalledTimes(2);
    expect(multipartTransport.uploadPart).toHaveBeenCalledWith(
      key,
      "upload-a",
      2,
      expect.objectContaining({ size: 4 }),
      expect.any(Function),
      expect.any(AbortSignal),
    );
    expect(multipartTransport.complete).toHaveBeenCalledWith(
      key,
      "upload-a",
      [
        { partNumber: 1, etag: '"part-1"', size: 4 },
        { partNumber: 2, etag: '"part-2"', size: 4 },
        { partNumber: 3, etag: '"part-3"', size: 4 },
      ],
    );
    expect(checkpointMocks.delete).toHaveBeenCalledWith("checkpoint-a", "upload-a");
    expect(input.onProgress).toHaveBeenLastCalledWith(12);
  });

  it("requires the original file before resuming an existing upload", async () => {
    const existing = checkpoint();
    checkpointMocks.get.mockResolvedValue(existing);
    checkpointMocks.matches.mockReturnValue(false);
    const multipartTransport = transport();

    await expect(
      uploadResumableS3Multipart(uploadInput(multipartTransport)),
    ).rejects.toBeInstanceOf(S3MultipartFileMismatchError);
    expect(multipartTransport.listParts).not.toHaveBeenCalled();
    expect(multipartTransport.abort).not.toHaveBeenCalled();
  });

  it("blocks a single-part overwrite while the same key has a checkpoint", async () => {
    const existing = checkpoint();
    checkpointMocks.get.mockResolvedValue(existing);

    await expect(
      assertNoPendingS3MultipartUpload(scope, {
        file: uploadFile(),
        key: existing.key,
      }),
    ).rejects.toBeInstanceOf(S3MultipartFileMismatchError);
  });

  it("does not start a new upload when the saved upload no longer exists", async () => {
    checkpointMocks.get.mockResolvedValue(checkpoint());
    const missing = new Error("missing upload");
    const multipartTransport = transport({
      listParts: vi.fn(async () => {
        throw missing;
      }),
      isMissingUpload: vi.fn((error) => error === missing),
    });

    await expect(uploadResumableS3Multipart(uploadInput(multipartTransport)))
      .rejects.toThrow("Discard its checkpoint before starting a new upload");
    expect(checkpointMocks.delete).not.toHaveBeenCalled();
    expect(multipartTransport.initiate).not.toHaveBeenCalled();
    expect(multipartTransport.complete).not.toHaveBeenCalled();
  });

  it("preserves the checkpoint and performs no upload writes on an incomplete parts listing", async () => {
    const existing = checkpoint({ completedParts: [{ partNumber: 1, etag: '"part-1"', size: 4 }] });
    checkpointMocks.get.mockResolvedValue(existing);
    const listingError = new IncompleteMultipartPartListingError();
    const multipartTransport = transport({
      listParts: vi.fn().mockRejectedValueOnce(listingError).mockResolvedValueOnce(existing.completedParts),
    });
    await expect(uploadResumableS3Multipart(uploadInput(multipartTransport))).rejects.toBe(listingError);
    expect(checkpointMocks.save).not.toHaveBeenCalled();
    expect(checkpointMocks.delete).not.toHaveBeenCalled();
    expect(multipartTransport.initiate).not.toHaveBeenCalled();
    expect(multipartTransport.uploadPart).not.toHaveBeenCalled();
    expect(multipartTransport.complete).not.toHaveBeenCalled();
    expect(multipartTransport.abort).not.toHaveBeenCalled();

    await uploadResumableS3Multipart(uploadInput(multipartTransport));
    expect(multipartTransport.initiate).not.toHaveBeenCalled();
    expect(vi.mocked(multipartTransport.uploadPart).mock.calls.map(([, , number]) => number)).toEqual([2, 3]);
    expect(multipartTransport.complete).toHaveBeenCalledOnce();
    expect(checkpointMocks.delete).toHaveBeenCalledOnce();
  });

  it("cleans up an existing upload when cancelled during fingerprinting", async () => {
    const existing = checkpoint();
    checkpointMocks.get.mockResolvedValue(existing);
    const fingerprinting = Promise.withResolvers<string>();
    checkpointMocks.fingerprint.mockReturnValue(fingerprinting.promise);
    const controller = new AbortController();
    const multipartTransport = transport();
    const uploading = uploadResumableS3Multipart(
      uploadInput(multipartTransport, controller.signal),
    );

    controller.abort();
    fingerprinting.resolve("fingerprint-a");

    await expect(uploading).rejects.toMatchObject({ name: "AbortError" });
    expect(multipartTransport.abort).toHaveBeenCalledWith(
      "images/disk.raw",
      "upload-a",
    );
    expect(checkpointMocks.delete).toHaveBeenCalledWith("checkpoint-a", "upload-a");
    expect(multipartTransport.listParts).not.toHaveBeenCalled();
    expect(multipartTransport.initiate).not.toHaveBeenCalled();
  });

  it("preserves an existing upload when navigation pauses fingerprinting", async () => {
    const existing = checkpoint();
    checkpointMocks.get.mockResolvedValue(existing);
    const fingerprinting = Promise.withResolvers<string>();
    checkpointMocks.fingerprint.mockReturnValue(fingerprinting.promise);
    const controller = new AbortController();
    const multipartTransport = transport();
    const uploading = uploadResumableS3Multipart(
      uploadInput(multipartTransport, controller.signal),
    );

    pauseS3Upload(controller);
    fingerprinting.resolve("fingerprint-a");

    await expect(uploading).rejects.toMatchObject({ name: "AbortError" });
    expect(multipartTransport.abort).not.toHaveBeenCalled();
    expect(checkpointMocks.delete).not.toHaveBeenCalled();
  });

  it("cleans up an existing upload when cancelled during reconciliation", async () => {
    checkpointMocks.get.mockResolvedValue(checkpoint());
    const controller = new AbortController();
    const started = Promise.withResolvers<void>();
    const multipartTransport = transport({
      listParts: vi.fn(async (_key, _uploadId, signal) => {
        started.resolve();
        await new Promise<void>((_resolve, reject) => {
          signal.addEventListener(
            "abort",
            () => reject(new Error("cancelled")),
            { once: true },
          );
        });
        return [];
      }),
    });
    const uploading = uploadResumableS3Multipart(
      uploadInput(multipartTransport, controller.signal),
    );
    await started.promise;

    controller.abort();

    await expect(uploading).rejects.toMatchObject({ name: "AbortError" });
    expect(multipartTransport.abort).toHaveBeenCalledWith(
      "images/disk.raw",
      "upload-a",
    );
    expect(checkpointMocks.delete).toHaveBeenCalledWith("checkpoint-a", "upload-a");
    expect(multipartTransport.uploadPart).not.toHaveBeenCalled();
  });

  it("preserves an existing upload when navigation pauses reconciliation", async () => {
    checkpointMocks.get.mockResolvedValue(checkpoint());
    const controller = new AbortController();
    const started = Promise.withResolvers<void>();
    const multipartTransport = transport({
      listParts: vi.fn(async (_key, _uploadId, signal) => {
        started.resolve();
        await new Promise<void>((_resolve, reject) => {
          signal.addEventListener("abort", () => reject(new Error("paused")), {
            once: true,
          });
        });
        return [];
      }),
    });
    const uploading = uploadResumableS3Multipart(
      uploadInput(multipartTransport, controller.signal),
    );
    await started.promise;

    pauseS3Upload(controller);

    await expect(uploading).rejects.toThrow("paused");
    expect(multipartTransport.abort).not.toHaveBeenCalled();
    expect(checkpointMocks.delete).not.toHaveBeenCalled();
  });

  it("preserves a persistent upload when navigation pauses it", async () => {
    const controller = new AbortController();
    const started = Promise.withResolvers<void>();
    const multipartTransport = transport({
      uploadPart: vi.fn(
        async (_key, _uploadId, _partNumber, _body, _onProgress, signal) => {
          started.resolve();
          await new Promise<void>((_resolve, reject) => {
            signal.addEventListener(
              "abort",
              () => reject(new Error("paused")),
              {
                once: true,
              },
            );
          });
          return "unreachable";
        },
      ),
    });
    const uploading = uploadResumableS3Multipart(
      uploadInput(multipartTransport, controller.signal),
    );
    await started.promise;

    pauseS3Upload(controller);

    await expect(uploading).rejects.toThrow("paused");
    expect(multipartTransport.abort).not.toHaveBeenCalled();
    expect(checkpointMocks.delete).not.toHaveBeenCalled();
  });

  it("cleans up an upload cancelled while initiation is in progress", async () => {
    const initiated = Promise.withResolvers<string>();
    const controller = new AbortController();
    const multipartTransport = transport({
      initiate: vi.fn(() => initiated.promise),
    });
    const uploading = uploadResumableS3Multipart(
      uploadInput(multipartTransport, controller.signal),
    );
    await vi.waitFor(() => {
      expect(multipartTransport.initiate).toHaveBeenCalledTimes(1);
    });

    controller.abort();
    initiated.resolve("upload-new");

    await expect(uploading).rejects.toMatchObject({ name: "AbortError" });
    expect(checkpointMocks.save).toHaveBeenCalledWith(
      expect.objectContaining({ uploadId: "upload-new" }),
    );
    expect(multipartTransport.abort).toHaveBeenCalledWith(
      "images/disk.raw",
      "upload-new",
    );
    expect(checkpointMocks.delete).toHaveBeenCalledWith("checkpoint-a", "upload-new");
  });

  it("preserves an upload paused while initiation is in progress", async () => {
    const initiated = Promise.withResolvers<string>();
    const controller = new AbortController();
    const multipartTransport = transport({
      initiate: vi.fn(() => initiated.promise),
    });
    const uploading = uploadResumableS3Multipart(
      uploadInput(multipartTransport, controller.signal),
    );
    await vi.waitFor(() => {
      expect(multipartTransport.initiate).toHaveBeenCalledTimes(1);
    });

    pauseS3Upload(controller);
    initiated.resolve("upload-new");

    await expect(uploading).rejects.toMatchObject({ name: "AbortError" });
    expect(checkpointMocks.save).toHaveBeenCalledWith(
      expect.objectContaining({ uploadId: "upload-new" }),
    );
    expect(multipartTransport.abort).not.toHaveBeenCalled();
    expect(checkpointMocks.delete).not.toHaveBeenCalled();
  });

  it("aborts an unpersisted upload paused while initiation is in progress", async () => {
    checkpointMocks.save.mockResolvedValue(false);
    const initiated = Promise.withResolvers<string>();
    const controller = new AbortController();
    const multipartTransport = transport({
      initiate: vi.fn(() => initiated.promise),
    });
    const uploading = uploadResumableS3Multipart(
      uploadInput(multipartTransport, controller.signal),
    );
    await vi.waitFor(() => {
      expect(multipartTransport.initiate).toHaveBeenCalledTimes(1);
    });

    pauseS3Upload(controller);
    initiated.resolve("upload-new");

    await expect(uploading).rejects.toMatchObject({ name: "AbortError" });
    expect(multipartTransport.abort).toHaveBeenCalledWith(
      "images/disk.raw",
      "upload-new",
    );
    expect(checkpointMocks.delete).not.toHaveBeenCalled();
  });

  it("finishes completion after cancellation reaches the commit boundary", async () => {
    const completing = Promise.withResolvers<void>();
    const controller = new AbortController();
    const multipartTransport = transport({
      complete: vi.fn(() => completing.promise),
    });
    const input = uploadInput(multipartTransport, controller.signal);
    const uploading = uploadResumableS3Multipart(input);
    await vi.waitFor(() => {
      expect(multipartTransport.complete).toHaveBeenCalledTimes(1);
    });

    controller.abort();
    completing.resolve();

    await expect(uploading).resolves.toBeUndefined();
    expect(multipartTransport.abort).not.toHaveBeenCalled();
    expect(checkpointMocks.delete).toHaveBeenCalledWith("checkpoint-a", "upload-new");
    expect(input.onProgress).toHaveBeenLastCalledWith(12);
  });

  it.each(["cancel", "pause"])("sends completion once when %s arrives while the completion marker is committing", async (action) => {
    const entered = Promise.withResolvers<void>();
    const persisted = Promise.withResolvers<boolean>();
    const controller = new AbortController();
    const multipartTransport = transport();
    checkpointMocks.save.mockImplementation(async (current: S3MultipartCheckpoint) => {
      if (!current.completionAttempted) return true;
      entered.resolve();
      return persisted.promise;
    });

    const uploading = uploadResumableS3Multipart(uploadInput(multipartTransport, controller.signal));
    await entered.promise;
    if (action === "pause") pauseS3Upload(controller);
    else controller.abort();
    expect(multipartTransport.complete).not.toHaveBeenCalled();
    persisted.resolve(true);

    await expect(uploading).resolves.toBeUndefined();
    expect(checkpointMocks.save).toHaveBeenLastCalledWith(expect.objectContaining({ completionAttempted: true }), controller.signal);
    expect(multipartTransport.complete).toHaveBeenCalledOnce();
    expect(multipartTransport.abort).not.toHaveBeenCalled();
    expect(checkpointMocks.delete).toHaveBeenCalledWith("checkpoint-a", "upload-new");
  });

  it.each(["cancel", "pause"])("does not send completion when %s rolls back the completion marker save", async (action) => {
    const entered = Promise.withResolvers<void>();
    const persisted = Promise.withResolvers<boolean>();
    const controller = new AbortController();
    const multipartTransport = transport();
    checkpointMocks.save.mockImplementation(async (current: S3MultipartCheckpoint) => {
      if (!current.completionAttempted) return true;
      entered.resolve();
      return persisted.promise;
    });

    const uploading = uploadResumableS3Multipart(uploadInput(multipartTransport, controller.signal));
    await entered.promise;
    if (action === "pause") pauseS3Upload(controller);
    else controller.abort();
    persisted.resolve(false);

    await expect(uploading).rejects.toMatchObject({ name: "AbortError" });
    expect(multipartTransport.complete).not.toHaveBeenCalled();
    if (action === "pause") {
      expect(multipartTransport.abort).not.toHaveBeenCalled();
      expect(checkpointMocks.delete).not.toHaveBeenCalled();
    } else {
      expect(multipartTransport.abort).toHaveBeenCalledWith("images/disk.raw", "upload-new");
      expect(checkpointMocks.delete).toHaveBeenCalledWith("checkpoint-a", "upload-new");
    }
  });

  it("aborts before sending parts when its checkpoint could not persist", async () => {
    checkpointMocks.save.mockResolvedValue(false);
    const multipartTransport = transport();
    await expect(uploadResumableS3Multipart(uploadInput(multipartTransport))).rejects.toThrow("Allow browser storage");
    expect(multipartTransport.uploadPart).not.toHaveBeenCalled();
    expect(multipartTransport.complete).not.toHaveBeenCalled();
    expect(multipartTransport.abort).toHaveBeenCalledWith(
      "images/disk.raw",
      "upload-new",
    );
  });

  it("aborts the remote upload and removes its checkpoint when cancelled", async () => {
    const controller = new AbortController();
    const started = Promise.withResolvers<void>();
    const multipartTransport = transport({
      uploadPart: vi.fn(
        async (_key, _uploadId, _partNumber, _body, _onProgress, signal) => {
          started.resolve();
          await new Promise<void>((_resolve, reject) => {
            signal.addEventListener(
              "abort",
              () => reject(new Error("cancelled")),
              { once: true },
            );
          });
          return "unreachable";
        },
      ),
    });
    const uploading = uploadResumableS3Multipart(
      uploadInput(multipartTransport, controller.signal),
    );
    await started.promise;

    controller.abort();

    await expect(uploading).rejects.toMatchObject({ name: "AbortError" });
    expect(multipartTransport.abort).toHaveBeenCalledWith(
      "images/disk.raw",
      "upload-new",
    );
    expect(checkpointMocks.delete).toHaveBeenCalledWith("checkpoint-a", "upload-new");
  });

  it("saves the completion attempt before sending it and preserves it when the response is lost", async () => {
    const controller = new AbortController();
    let stored: S3MultipartCheckpoint | undefined;
    checkpointMocks.save.mockImplementation(async (current: S3MultipartCheckpoint) => {
      stored = structuredClone(current);
      return true;
    });
    const multipartTransport = transport({ complete: vi.fn(async () => {
      expect(stored?.completionAttempted).toBe(true);
      // Even an explicit cancellation at this point cannot undo the request.
      controller.abort();
      throw new Error("connection lost");
    }) });
    await expect(uploadResumableS3Multipart(uploadInput(multipartTransport, controller.signal)))
      .rejects.toBeInstanceOf(S3MultipartCompletionUnconfirmedError);
    expect(multipartTransport.complete).toHaveBeenCalledOnce();
    expect(multipartTransport.abort).not.toHaveBeenCalled();
    expect(checkpointMocks.delete).not.toHaveBeenCalled();
    expect(checkpointMocks.restoreRejectedCompletion).not.toHaveBeenCalled();
  });

  it("keeps all saved parts resumable when the proxy rejected Complete before dispatch", async () => {
    let stored: S3MultipartCheckpoint | undefined;
    checkpointMocks.save.mockImplementation(async (current: S3MultipartCheckpoint) => {
      stored = structuredClone(current);
      return true;
    });
    checkpointMocks.get.mockImplementation(async () => stored ? structuredClone(stored) : null);
    checkpointMocks.restoreRejectedCompletion.mockImplementation(async (current) => {
      expect(current.uploadId).toBe(stored?.uploadId);
      expect(stored?.completionAttempted).toBe(true);
      delete stored?.completionAttempted;
      return true;
    });
    const complete = vi.fn().mockRejectedValueOnce(new S3InventoryScopeError()).mockResolvedValueOnce(undefined);
    const multipartTransport = transport({ complete, listParts: vi.fn(async () => stored!.completedParts) });
    await expect(uploadResumableS3Multipart(uploadInput(multipartTransport)))
      .rejects.toBeInstanceOf(S3InventoryScopeError);
    expect(checkpointMocks.restoreRejectedCompletion).toHaveBeenCalledOnce();
    expect(complete).toHaveBeenCalledOnce();
    expect(checkpointMocks.delete).not.toHaveBeenCalled();
    expect(multipartTransport.abort).not.toHaveBeenCalled();

    await uploadResumableS3Multipart(uploadInput(multipartTransport));
    expect(complete.mock.calls[0]).toEqual(complete.mock.calls[1]);
    expect(multipartTransport.initiate).toHaveBeenCalledOnce();
    expect(multipartTransport.uploadPart).toHaveBeenCalledTimes(3);
    expect(checkpointMocks.delete).toHaveBeenCalledWith("checkpoint-a", "upload-new");
  });

  it("keeps completion unconfirmed if the rejected marker could not be restored", async () => {
    checkpointMocks.restoreRejectedCompletion.mockResolvedValue(false);
    const multipartTransport = transport({ complete: vi.fn().mockRejectedValue(new S3InventoryScopeError()) });
    await expect(uploadResumableS3Multipart(uploadInput(multipartTransport)))
      .rejects.toBeInstanceOf(S3MultipartCompletionUnconfirmedError);
    expect(multipartTransport.abort).not.toHaveBeenCalled();
  });

  it("sends no completion when it cannot persist the completion attempt", async () => {
    checkpointMocks.save.mockImplementation(async (current: S3MultipartCheckpoint) => !current.completionAttempted);
    const multipartTransport = transport();
    await expect(uploadResumableS3Multipart(uploadInput(multipartTransport))).rejects.toThrow("Completion was not sent");
    expect(multipartTransport.complete).not.toHaveBeenCalled();
    expect(multipartTransport.abort).not.toHaveBeenCalled();
    expect(checkpointMocks.delete).not.toHaveBeenCalled();
  });

  it("leaves a transfer paused when a different role claims completion before this transfer does", async () => {
    const pending = checkpoint({
      roleArn: "arn:aws:iam::RGW:role/Other",
      uploadId: "other-upload",
      completionAttempted: true,
    });
    checkpointMocks.save.mockImplementation(async (current: S3MultipartCheckpoint) => {
      if (!current.completionAttempted) return true;
      checkpointMocks.get.mockResolvedValue(pending);
      return false;
    });
    const multipartTransport = transport();
    await expect(uploadResumableS3Multipart(uploadInput(multipartTransport)))
      .rejects.toBeInstanceOf(S3MultipartCompletionUnconfirmedError);
    expect(multipartTransport.complete).not.toHaveBeenCalled();
    expect(multipartTransport.abort).not.toHaveBeenCalled();
    expect(checkpointMocks.delete).not.toHaveBeenCalled();
  });

  it("cannot resume, overwrite, or abort an unconfirmed upload through the normal upload controls", async () => {
    const pending = checkpoint({ completionAttempted: true });
    checkpointMocks.get.mockResolvedValue(pending);
    const multipartTransport = transport();
    const input = uploadInput(multipartTransport);
    await expect(uploadResumableS3Multipart(input)).rejects.toBeInstanceOf(S3MultipartCompletionUnconfirmedError);
    await expect(assertNoPendingS3MultipartUpload(scope, input.item)).rejects.toBeInstanceOf(S3MultipartCompletionUnconfirmedError);
    await expect(discardS3MultipartCheckpoint(multipartTransport, pending)).rejects.toBeInstanceOf(S3MultipartCompletionUnconfirmedError);
    expect(multipartTransport.listParts).not.toHaveBeenCalled();
    expect(multipartTransport.initiate).not.toHaveBeenCalled();
    expect(multipartTransport.abort).not.toHaveBeenCalled();
    expect(checkpointMocks.delete).not.toHaveBeenCalled();
    await forgetMultipartCheckpoint(pending);
    expect(checkpointMocks.delete).toHaveBeenCalledWith(pending.id, pending.uploadId);
  });

  it("does not resume, replace, expire, or abort a legacy checkpoint whose role is unknown", async () => {
    const previous = checkpoint({ roleArn: undefined, expiresAt: 1 });
    checkpointMocks.get.mockResolvedValue(previous);
    checkpointMocks.isExpired.mockReturnValue(true);
    const multipartTransport = transport();
    const input = uploadInput(multipartTransport);
    await expect(uploadResumableS3Multipart(input)).rejects.toThrow("no recorded role");
    await expect(assertNoPendingS3MultipartUpload(scope, input.item)).rejects.toThrow("no recorded role");
    await expect(discardS3MultipartCheckpoint(multipartTransport, previous)).rejects.toThrow("no recorded role");
    expect(multipartTransport.listParts).not.toHaveBeenCalled();
    expect(multipartTransport.initiate).not.toHaveBeenCalled();
    expect(multipartTransport.abort).not.toHaveBeenCalled();
    expect(checkpointMocks.delete).not.toHaveBeenCalled();
    await forgetMultipartCheckpoint(previous);
    expect(checkpointMocks.delete).toHaveBeenCalledWith(previous.id, previous.uploadId);
  });
});
