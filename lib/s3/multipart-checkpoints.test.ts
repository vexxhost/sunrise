import { describe, expect, it } from "vitest";
import {
  createS3MultipartCheckpoint,
  fingerprintS3UploadFile,
  isS3MultipartCheckpointExpired,
  isS3MultipartCheckpointVisibleInScope,
  isUnboundProxyCheckpoint,
  matchesS3MultipartCheckpointFile,
  s3MultipartCheckpointId,
  s3MultipartCheckpointScopeKey,
  type S3MultipartCheckpointScope,
} from "@/lib/s3/multipart-checkpoints";

const scope: S3MultipartCheckpointScope = {
  identityScope: "identity-a",
  projectId: "project-a",
  regionId: "RegionOne",
  mode: "direct",
  bucket: "bucket/a",
};

describe("S3 multipart checkpoint metadata", () => {
  it("separates records by identity, project, region, mode, bucket, and key", () => {
    expect(s3MultipartCheckpointScopeKey(scope)).toBe(
      "identity-a|project-a|RegionOne|direct|bucket%2Fa",
    );
    expect(s3MultipartCheckpointId(scope, "folder/disk.raw")).toBe(
      "identity-a|project-a|RegionOne|direct|bucket%2Fa|folder%2Fdisk.raw",
    );
    expect(
      s3MultipartCheckpointId(
        { ...scope, identityScope: "identity-b" },
        "folder/disk.raw",
      ),
    ).not.toBe(s3MultipartCheckpointId(scope, "folder/disk.raw"));
    expect(s3MultipartCheckpointId(scope, "/folder//disk.raw"))
      .not.toBe(s3MultipartCheckpointId(scope, "folder/disk.raw"));
  });

  it("fingerprints file edges and requires matching file metadata", async () => {
    const original = new File([new Uint8Array([1, 2, 3, 4])], "disk.raw", {
      type: "application/octet-stream",
      lastModified: 123,
    });
    const changed = new File([new Uint8Array([1, 2, 3, 5])], "disk.raw", {
      type: "application/octet-stream",
      lastModified: 123,
    });
    const fingerprint = await fingerprintS3UploadFile(original);
    const checkpoint = createS3MultipartCheckpoint(
      {
        scope,
        key: "/folder//disk.raw",
        uploadId: "upload-a",
        partSize: 8 * 1024 * 1024,
        file: original,
        fileFingerprint: fingerprint,
      },
      1_000,
    );

    expect(checkpoint).toMatchObject({ version: 2, key: "/folder//disk.raw" });

    expect(
      matchesS3MultipartCheckpointFile(checkpoint, original, fingerprint),
    ).toBe(true);
    expect(
      matchesS3MultipartCheckpointFile(
        checkpoint,
        changed,
        await fingerprintS3UploadFile(changed),
      ),
    ).toBe(false);
    expect(isS3MultipartCheckpointExpired(checkpoint, 1_000)).toBe(false);
    expect(
      isS3MultipartCheckpointExpired(checkpoint, checkpoint.expiresAt),
    ).toBe(true);
    expect(isS3MultipartCheckpointExpired({ ...checkpoint, completionAttempted: true }, checkpoint.expiresAt)).toBe(false);
  });

  it("partitions proxy checkpoints by role without changing direct checkpoint keys", () => {
    const proxy = { ...scope, mode: "proxy" as const };
    const writer = { ...proxy, roleArn: "arn:aws:iam::RGW:role/Writer" };
    const reader = { ...proxy, roleArn: "arn:aws:iam::RGW:role/Reader" };
    const key = "folder/disk.raw";
    expect(s3MultipartCheckpointId(writer, key)).not.toBe(s3MultipartCheckpointId(reader, key));
    expect(s3MultipartCheckpointId(writer, key)).not.toBe(s3MultipartCheckpointId(proxy, key));
    expect(s3MultipartCheckpointId({ ...scope, roleArn: writer.roleArn }, key))
      .toBe(s3MultipartCheckpointId(scope, key));
    expect(createS3MultipartCheckpoint({
      scope: writer, key, uploadId: "upload-a", partSize: 4,
      file: new File(["data"], "disk.raw"), fileFingerprint: "fingerprint",
    })).toMatchObject({ roleArn: writer.roleArn, id: s3MultipartCheckpointId(writer, key) });
  });

  it("exposes legacy proxy checkpoints only within the original identity, project, region and bucket", () => {
    const legacy = { ...scope, mode: "proxy" as const };
    const current = { ...legacy, roleArn: "arn:aws:iam::RGW:role/Writer" };
    const checkpoint = createS3MultipartCheckpoint({
      scope: legacy, key: "disk.raw", uploadId: "legacy", partSize: 4,
      file: new File(["data"], "disk.raw"), fileFingerprint: "fingerprint",
    });
    expect(isUnboundProxyCheckpoint(checkpoint)).toBe(true);
    expect(isS3MultipartCheckpointVisibleInScope(checkpoint, current)).toBe(true);
    for (const changed of [
      { identityScope: "different-user" }, { projectId: "different-project" },
      { regionId: "RegionTwo" }, { bucket: "other-bucket" }, { mode: "direct" as const },
    ]) {
      expect(isS3MultipartCheckpointVisibleInScope(checkpoint, { ...current, ...changed })).toBe(false);
    }
    const scoped = {
      ...checkpoint, ...current, scope: s3MultipartCheckpointScopeKey(current),
    };
    expect(isS3MultipartCheckpointVisibleInScope(scoped, { ...current, roleArn: "different-role" })).toBe(false);
  });

  it("only exposes another role's checkpoints for unresolved completion on the same bucket", () => {
    const writer = { ...scope, mode: "proxy" as const, roleArn: "arn:aws:iam::RGW:role/Writer" };
    const other = { ...writer, roleArn: "arn:aws:iam::RGW:role/Other" };
    const checkpoint = createS3MultipartCheckpoint({
      scope: writer, key: "folder/disk.raw", uploadId: "previous", partSize: 4,
      file: new File(["data"], "disk.raw"), fileFingerprint: "fingerprint",
    });
    expect(isS3MultipartCheckpointVisibleInScope(checkpoint, other)).toBe(false);
    const unresolved = { ...checkpoint, completionAttempted: true as const };
    expect(isS3MultipartCheckpointVisibleInScope(unresolved, other)).toBe(true);
    for (const changed of [
      { bucket: "bucket" }, { bucket: `${scope.bucket}/extra` },
      { regionId: "RegionTwo" }, { identityScope: "other-user" },
      { projectId: "other-project" }, { mode: "direct" as const },
    ]) {
      expect(isS3MultipartCheckpointVisibleInScope(unresolved, { ...other, ...changed })).toBe(false);
    }
  });
});
