import {
  ZIP_DOWNLOAD_ALTERNATIVE,
  ZIP_SELECTION_LIMIT,
} from "./selection-zip-limits";
import { S3_PROXY_DOWNLOAD_SCOPE_PROBLEMS } from "./proxy-download";

export const ZIP_PREPARATION_TIMEOUT_MS = 120_000;
export const ZIP_DOWNLOAD_COOKIE_PATH = "/object-storage/buckets";
export const ZIP_DOWNLOAD_RECEIPT_PARAM = "downloadId";
export const ZIP_DOWNLOAD_PROBLEMS = {
  ...S3_PROXY_DOWNLOAD_SCOPE_PROBLEMS,
  invalid: {
    status: 400,
    message: "Invalid selected entries. Select the objects again and retry.",
  },
  "needs-auth": {
    status: 401,
    message: "Renew Object Storage access and try again.",
  },
  unavailable: {
    status: 404,
    message: "Object Storage is unavailable in this project or region.",
  },
  empty: { status: 404, message: "Selected folders contain no objects." },
  paths: {
    status: 409,
    message:
      "Some selected objects have conflicting or unsupported ZIP paths. Download those objects individually.",
  },
  "too-large": {
    status: 413,
    message: `${ZIP_SELECTION_LIMIT} Try a smaller selection. ${ZIP_DOWNLOAD_ALTERNATIVE}`,
  },
  incomplete: {
    status: 502,
    message:
      "Object Storage did not return a complete folder listing. No ZIP was created.",
  },
  failed: {
    status: 502,
    message: "Unable to download selected objects. Please try again.",
  },
  timeout: {
    status: 504,
    message: "ZIP preparation timed out. Select fewer objects and try again.",
  },
} as const;

export type ZipDownloadProblem = keyof typeof ZIP_DOWNLOAD_PROBLEMS;
export type ZipDownloadReceipt = ZipDownloadProblem | "ready";

export function zipDownloadReceiptName(id: string | null) {
  return id &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      id,
    )
    ? `sunrise-zip-${id}`
    : undefined;
}

export function parseZipDownloadReceipt(value: string) {
  if (value === "ready") return value;
  return Object.hasOwn(ZIP_DOWNLOAD_PROBLEMS, value)
    ? (value as ZipDownloadProblem)
    : undefined;
}
