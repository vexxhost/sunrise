import type { S3Client } from "@aws-sdk/client-s3";
import type { BrowserObjectRow } from "./browser-objects";
import {
  exactFolderRoots,
  ObjectSelectionReadError,
  readObjectSelection,
} from "./object-selection-listing";

export const MAX_DIRECT_DOWNLOAD_FILES = 1000;
const MAX_SCANNED_KEYS = 4 * MAX_DIRECT_DOWNLOAD_FILES;

export class DirectDownloadListingError extends Error {
  constructor(readonly problem: "incomplete" | "too-large") {
    super(
      problem === "too-large"
        ? `Select smaller folders or up to ${MAX_DIRECT_DOWNLOAD_FILES.toLocaleString("en-US")} files at a time.`
        : "Object Storage did not return a complete folder listing. No downloads were started.",
    );
  }
}

export async function collectDirectDownloadKeys(
  client: S3Client,
  bucket: string,
  rows: readonly BrowserObjectRow[],
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  const keys = new Set<string>();
  const addFile = (key: string) => {
    if (key.endsWith("/")) return;
    keys.add(key);
    if (keys.size > MAX_DIRECT_DOWNLOAD_FILES)
      throw new DirectDownloadListingError("too-large");
  };

  try {
    const roots = exactFolderRoots(rows);
    for (const { kind, fullPath } of rows) {
      if (kind === "object") addFile(fullPath);
    }
    let scanned = 0;
    for await (const page of readObjectSelection(client, bucket, roots, signal)) {
      scanned += page.length;
      if (scanned > MAX_SCANNED_KEYS)
        throw new DirectDownloadListingError("too-large");
      for (const { key } of page) addFile(key);
    }
    return [...keys];
  } catch (error) {
    if (error instanceof ObjectSelectionReadError)
      throw new DirectDownloadListingError(error.problem);
    throw error;
  }
}
