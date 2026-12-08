import { describe, expect, it } from "vitest";
import {
  createOperationMessage,
  operationMessageDetails,
} from "@/lib/operation-messages";
import { s3UploadOperation } from "./upload-operation-message";

const destination = {
  bucket: "upload-test",
  mode: "proxy" as const,
  projectId: "project-a",
  regionId: "RegionOne",
};
const files = [{ key: "photos/first.png" }, { key: "photos/second.png" }];
const completed = { uploaded: 2, cancelled: false, errors: [] };

describe("S3 upload operation messages", () => {
  it("records one success for a completed batch and links to the destination prefix", () => {
    const operation = s3UploadOperation(
      destination,
      "photos/",
      files,
      completed,
    );
    expect(operation).toMatchObject({
      kind: "s3-upload",
      name: "2 objects uploaded to upload-test",
      scope: { projectId: "project-a", regionId: "RegionOne" },
    });
    expect(
      operationMessageDetails(createOperationMessage(operation!, 0, 1)),
    ).toEqual({
      title: "Upload complete",
      serviceName: "Object Storage",
      href: "/object-storage/buckets/upload-test?prefix=photos%2F",
      actionLabel: "View bucket",
    });
  });

  it("links a single resumed upload to its real parent folder in direct mode", () => {
    const operation = s3UploadOperation(
      { ...destination, mode: "direct" },
      "different-folder/",
      [{ key: "saved path/file.txt" }],
      { ...completed, uploaded: 1 },
    );
    expect(operation).toMatchObject({
      name: "1 object uploaded to upload-test",
    });
    expect(
      operationMessageDetails(createOperationMessage(operation!, 0, 1)).href,
    ).toBe("/object-storage/buckets/upload-test/direct?prefix=saved%20path%2F");
  });

  it.each([
    { ...completed, cancelled: true },
    {
      ...completed,
      uploaded: 1,
      errors: [{ key: files[1].key, error: "Denied" }],
    },
    { ...completed, uploaded: 1 },
    { ...completed, uploaded: 0 },
  ])(
    "does not acknowledge cancelled, partial or failed work (%j)",
    (result) => {
      expect(
        s3UploadOperation(destination, "photos/", files, result),
      ).toBeNull();
    },
  );
});
