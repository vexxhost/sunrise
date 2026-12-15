import { ListObjectsV2Command, type S3Client } from "@aws-sdk/client-s3";
import type { BrowserObjectRow } from "./browser-objects";
import { nextObjectPageToken } from "./object-pagination";

export const MAX_DIRECT_DOWNLOAD_FILES = 1000;
const MAX_LIST_PAGES = 64;
const MAX_PAGE_KEYS = 1000;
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
  const folders = new Set<string>();
  const addFile = (key: string) => {
    if (key.endsWith("/")) return;
    keys.add(key);
    if (keys.size > MAX_DIRECT_DOWNLOAD_FILES)
      throw new DirectDownloadListingError("too-large");
  };
  const incomplete = () => new DirectDownloadListingError("incomplete");

  for (const { kind, fullPath } of rows) {
    if (!fullPath) throw incomplete();
    if (kind === "object") addFile(fullPath);
    else if (fullPath.endsWith("/")) folders.add(fullPath);
    else throw incomplete();
  }

  // Use exact S3 prefixes; a leading or repeated slash can be part of a key.
  const roots: string[] = [];
  for (const prefix of [...folders].sort()) {
    const parent = roots.at(-1);
    if (!parent || !prefix.startsWith(parent)) roots.push(prefix);
  }

  let pages = 0;
  const scanned = new Set<string>();
  for (const prefix of roots) {
    const visited: string[] = [];
    for (;;) {
      if (++pages > MAX_LIST_PAGES)
        throw new DirectDownloadListingError("too-large");
      signal.throwIfAborted();
      const page = await client.send(
        new ListObjectsV2Command({
          Bucket: bucket,
          Prefix: prefix,
          MaxKeys: MAX_PAGE_KEYS,
          ContinuationToken: visited.at(-1),
        }),
        { abortSignal: signal },
      );
      signal.throwIfAborted();
      const objects = page.Contents ?? [];
      if (
        typeof page.IsTruncated !== "boolean" ||
        (page.Prefix !== undefined && page.Prefix !== prefix) ||
        (page.KeyCount !== undefined && page.KeyCount !== objects.length) ||
        !!page.CommonPrefixes?.length ||
        objects.length > MAX_PAGE_KEYS
      ) throw incomplete();

      for (const { Key } of objects) {
        if (!Key?.startsWith(prefix) || scanned.has(Key)) throw incomplete();
        scanned.add(Key);
        if (scanned.size > MAX_SCANNED_KEYS)
          throw new DirectDownloadListingError("too-large");
        addFile(Key);
      }

      if (!page.IsTruncated && !page.NextContinuationToken) break;
      const next = nextObjectPageToken(
        {
          isTruncated: page.IsTruncated,
          nextContinuationToken: page.NextContinuationToken ?? null,
        },
        visited,
      );
      if (!next?.trim()) throw incomplete();
      visited.push(next);
    }
  }
  return [...keys];
}
