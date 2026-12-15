import { ListObjectsV2Command, type S3Client } from "@aws-sdk/client-s3";
import { nextObjectPageToken } from "./object-pagination";

const MAX_PAGE_KEYS = 1000;
const MAX_LIST_PAGES = 64;

export class ObjectSelectionReadError extends Error {
  constructor(readonly problem: "incomplete" | "too-large") {
    super(problem === "incomplete" ? "Incomplete object selection" : "Object selection exceeds the scan limits");
  }
}

export function exactFolderRoots(
  entries: readonly { kind: "object" | "folder"; fullPath: string }[],
) {
  const folders = new Set<string>();
  for (const { kind, fullPath } of entries) {
    if (!fullPath || (kind === "folder" && !fullPath.endsWith("/")))
      throw new ObjectSelectionReadError("incomplete");
    if (kind === "folder") folders.add(fullPath);
  }
  // Leading and repeated slashes are part of the S3 key, not path separators to normalize.
  const roots: string[] = [];
  for (const prefix of [...folders].sort()) {
    const parent = roots.at(-1);
    if (!parent || !prefix.startsWith(parent)) roots.push(prefix);
  }
  return roots;
}

export async function* readObjectSelection(
  client: S3Client,
  bucket: string,
  roots: readonly string[],
  signal: AbortSignal,
) {
  let pages = 0;
  const seen = new Set<string>();
  const incomplete = () => new ObjectSelectionReadError("incomplete");
  for (const prefix of roots) {
    const visited: string[] = [];
    for (;;) {
      if (++pages > MAX_LIST_PAGES)
        throw new ObjectSelectionReadError("too-large");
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

      const next = nextObjectPageToken(
        {
          isTruncated: page.IsTruncated,
          nextContinuationToken: page.NextContinuationToken ?? null,
        },
        visited,
      );
      if ((page.IsTruncated || page.NextContinuationToken) && !next?.trim())
        throw incomplete();

      const entries = objects.map(({ Key, Size }) => {
        if (!Key?.startsWith(prefix) || seen.has(Key)) throw incomplete();
        seen.add(Key);
        return { key: Key, size: Size };
      });
      yield entries;

      if (!next) break;
      visited.push(next);
    }
  }
}
