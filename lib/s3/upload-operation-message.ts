import type {
  OperationRequest,
  OperationScope,
} from "@/lib/operation-messages";
import type { S3UploadBatchResult, S3UploadFile } from "./upload-batch";

type UploadDestination = OperationScope & {
  bucket: string;
  mode: "direct" | "proxy";
};

export function s3UploadOperation(
  { bucket, mode, projectId, regionId }: UploadDestination,
  prefix: string,
  files: readonly Pick<S3UploadFile, "key">[],
  { uploaded, errors, cancelled }: S3UploadBatchResult,
): OperationRequest | null {
  if (
    !projectId ||
    !regionId ||
    cancelled ||
    errors.length ||
    uploaded === 0 ||
    uploaded !== files.length
  ) {
    return null;
  }
  const key = uploaded === 1 ? files[0].key : undefined;
  return {
    kind: "s3-upload",
    resourceId: bucket,
    scope: { projectId, regionId },
    mode,
    prefix: key === undefined ? prefix : key.slice(0, key.lastIndexOf("/") + 1),
    name: `${uploaded} ${uploaded === 1 ? "object" : "objects"} uploaded to ${bucket}`,
  };
}
