import { addAbortSignal, Readable } from "node:stream";
import { crc32 } from "node:zlib";
import {
  GetObjectCommand,
  ListObjectsV2Command,
  type S3Client,
} from "@aws-sdk/client-s3";
import { z } from "zod";
import { nextObjectPageToken } from "./object-pagination";

const MAX_FILES = 1000;
const MAX_ARCHIVE_MIB = 64;
const MAX_ARCHIVE_BYTES = MAX_ARCHIVE_MIB * 1024 * 1024;
const MAX_LIST_PAGES = 256;
const MAX_LIST_OBJECTS = 4 * MAX_FILES;
const MAX_FORM_BYTES = 4 * 1024 * 1024;
const BLOCK_BYTES = 64 * 1024;
const LOCAL_BYTES = 30;
const CENTRAL_BYTES = 46;
const END_BYTES = 22;
const UTF8_NAMES = 0x0800;
const encoder = new TextEncoder();

const objectKey = z
  .string()
  .min(1)
  .refine(
    (key) =>
      key.length <= 1024 &&
      key.isWellFormed() &&
      encoder.encode(key).byteLength <= 1024,
  );
const selectionSchema = z
  .array(z.object({ kind: z.enum(["folder", "object"]), fullPath: objectKey }))
  .min(1)
  .max(MAX_FILES);
type Selection = z.infer<typeof selectionSchema>;

export class SelectionZipError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

function tooLarge() {
  return new SelectionZipError(
    413,
    "ZIP downloads are limited to 1,000 files and 64 MiB. Select fewer objects or download large objects individually.",
  );
}

function incompleteListing() {
  return new SelectionZipError(
    502,
    "Object Storage did not return a complete folder listing. No ZIP was created.",
  );
}

function incompatiblePaths() {
  return new SelectionZipError(
    409,
    "Some selected objects have conflicting or unsupported ZIP paths. Download those objects individually.",
  );
}

export async function readZipSelection(request: Request, signal: AbortSignal) {
  if (!request.body)
    throw new SelectionZipError(400, "Missing selected entries");
  if (Number(request.headers.get("content-length")) > MAX_FORM_BYTES)
    throw tooLarge();
  let bytes = 0;
  const bounded = request.body.pipeThrough(
    new TransformStream<Uint8Array<ArrayBuffer>, Uint8Array<ArrayBuffer>>({
      transform(chunk, controller) {
        bytes += chunk.byteLength;
        if (bytes > MAX_FORM_BYTES) throw tooLarge();
        controller.enqueue(chunk);
      },
    }),
    { signal },
  );
  try {
    const form = await new Response(bounded, {
      headers: { "Content-Type": request.headers.get("content-type") ?? "" },
    }).formData();
    const raw = form.get("entries");
    if (typeof raw !== "string") {
      throw new SelectionZipError(400, "Missing selected entries");
    }
    const entries: unknown = JSON.parse(raw);
    if (Array.isArray(entries) && entries.length > MAX_FILES) throw tooLarge();
    const parsed = selectionSchema.safeParse(entries);
    if (parsed.success) return parsed.data;
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof SelectionZipError) throw error;
  }
  throw new SelectionZipError(400, "Invalid selected entries");
}

function folderPrefixes(selection: Selection) {
  const sorted = selection
    .filter(({ kind }) => kind === "folder")
    .map(({ fullPath }) => (fullPath.endsWith("/") ? fullPath : fullPath + "/"))
    .sort();
  const roots: string[] = [];
  for (const prefix of sorted) {
    const parent = roots.at(-1);
    if (!parent || !prefix.startsWith(parent)) roots.push(prefix);
  }
  return roots;
}

function validSize(size: number) {
  return Number.isSafeInteger(size) && size >= 0;
}

async function collectObjects(
  client: S3Client,
  bucket: string,
  selection: Selection,
  signal: AbortSignal,
) {
  const keys = new Map<string, number | undefined>();
  const listed = new Set<string>();
  for (const { kind, fullPath } of selection) {
    if (kind === "object") keys.set(fullPath, undefined);
  }
  let pages = 0;
  let scanned = 0;
  let listedBytes = 0;
  for (const prefix of folderPrefixes(selection)) {
    const visited: string[] = [];
    for (;;) {
      if (++pages > MAX_LIST_PAGES) throw tooLarge();
      signal.throwIfAborted();
      const page = await client.send(
        new ListObjectsV2Command({
          Bucket: bucket,
          Prefix: prefix,
          MaxKeys: 1000,
          ContinuationToken: visited.at(-1),
        }),
        { abortSignal: signal },
      );
      const objects = page.Contents ?? [];
      if (
        typeof page.IsTruncated !== "boolean" ||
        (page.Prefix !== undefined && page.Prefix !== prefix) ||
        (page.KeyCount !== undefined && page.KeyCount !== objects.length) ||
        !!page.CommonPrefixes?.length ||
        objects.length > 1000
      )
        throw incompleteListing();
      scanned += objects.length;
      if (scanned > MAX_LIST_OBJECTS) throw tooLarge();
      for (const object of objects) {
        const key = object.Key;
        const size = object.Size;
        if (
          !key?.startsWith(prefix) ||
          !objectKey.safeParse(key).success ||
          listed.has(key) ||
          (size !== undefined && !validSize(size))
        )
          throw incompleteListing();
        if (key.endsWith("/") && size === 0) continue;
        listed.add(key);
        keys.set(key, size);
        listedBytes += size ?? 0;
        if (keys.size > MAX_FILES || listedBytes > MAX_ARCHIVE_BYTES)
          throw tooLarge();
      }
      if (!page.IsTruncated && !page.NextContinuationToken) break;
      const next = nextObjectPageToken(
        {
          isTruncated: page.IsTruncated,
          nextContinuationToken: page.NextContinuationToken ?? null,
        },
        visited,
      );
      if (!next?.trim()) throw incompleteListing();
      visited.push(next);
    }
  }
  return keys;
}

function archiveNames(keys: Map<string, number | undefined>) {
  const files = new Set<string>();
  const manifest = [...keys]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, size]) => {
      // Keep the existing relative naming, but never silently overwrite an entry.
      const segments = key
        .split("/")
        .filter((part) => part && part !== "." && part !== "..");
      if (
        !segments.length ||
        key.endsWith("/") ||
        segments.some(
          (part) =>
            /[<>:"|?*\\]/.test(part) ||
            [...part].some((char) => char.charCodeAt(0) < 32) ||
            /[. ]$/.test(part) ||
            /^(?:con|prn|aux|nul|com[1-9\u00b9\u00b2\u00b3]|lpt[1-9\u00b9\u00b2\u00b3])(?:\.|$)/i.test(
              part,
            ),
        )
      )
        throw incompatiblePaths();
      const name = segments.join("/");
      const path = name.normalize("NFC").toLowerCase() + "/";
      if (files.has(path)) throw incompatiblePaths();
      files.add(path);
      return { key, name: encoder.encode(name), size };
    });
  const sorted = [...files].sort();
  // With the trailing separator, an ancestor sorts immediately before its first child.
  if (
    sorted.some(
      (path, index) => index > 0 && path.startsWith(sorted[index - 1]),
    )
  ) {
    throw incompatiblePaths();
  }
  return manifest;
}

async function readObject(
  client: S3Client,
  bucket: string,
  key: string,
  budget: number,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  const { Body, ContentLength } = await client.send(
    new GetObjectCommand({ Bucket: bucket, Key: key }),
    { abortSignal: signal },
  );
  if (!(Body instanceof Readable)) throw new Error("Missing S3 object stream");
  try {
    if (ContentLength !== undefined) {
      if (!validSize(ContentLength))
        throw new Error("Invalid S3 object length");
      if (ContentLength > budget) throw tooLarge();
    }
    let crc = 0;
    let size = 0;
    let block = new Uint8Array(0);
    let filled = 0;
    const blocks: Uint8Array<ArrayBuffer>[] = [];
    for await (const chunk of addAbortSignal(signal, Body)) {
      if (!(chunk instanceof Uint8Array))
        throw new Error("Invalid S3 object bytes");
      if (size + chunk.byteLength > budget) throw tooLarge();
      if (
        ContentLength !== undefined &&
        size + chunk.byteLength > ContentLength
      ) {
        throw new Error("S3 object exceeded its stated length");
      }
      crc = crc32(chunk, crc);
      for (let cursor = 0; cursor < chunk.byteLength;) {
        if (filled === block.byteLength) {
          block = new Uint8Array(
            Math.min(BLOCK_BYTES, (ContentLength ?? budget) - size),
          );
          filled = 0;
        }
        const count = Math.min(
          block.byteLength - filled,
          chunk.byteLength - cursor,
        );
        block.set(chunk.subarray(cursor, cursor + count), filled);
        filled += count;
        cursor += count;
        size += count;
        if (filled === block.byteLength) blocks.push(block);
      }
    }
    if (ContentLength !== undefined && size !== ContentLength) {
      throw new Error("S3 object did not reach its stated length");
    }
    if (filled < block.byteLength) blocks.push(block.slice(0, filled));
    return { blocks, size, crc };
  } finally {
    Body.destroy();
  }
}

function zipHeader(
  name: Uint8Array,
  size: number,
  crc: number,
  offset?: number,
) {
  const central = offset !== undefined;
  const length = central ? CENTRAL_BYTES : LOCAL_BYTES;
  const header = new Uint8Array(length + name.byteLength);
  const view = new DataView(header.buffer);
  const base = central ? 2 : 0;
  view.setUint32(0, central ? 0x02014b50 : 0x04034b50, true);
  if (central) view.setUint16(4, 20, true);
  view.setUint16(base + 4, 20, true);
  view.setUint16(base + 6, UTF8_NAMES, true);
  view.setUint32(base + 14, crc, true);
  view.setUint32(base + 18, size, true);
  view.setUint32(base + 22, size, true);
  view.setUint16(base + 26, name.byteLength, true);
  if (central) view.setUint32(42, offset, true);
  header.set(name, length);
  return header;
}

export async function prepareSelectionZip(
  client: S3Client,
  bucket: string,
  selection: Selection,
  signal: AbortSignal,
) {
  const manifest = archiveNames(
    await collectObjects(client, bucket, selection, signal),
  );
  if (!manifest.length) {
    throw new SelectionZipError(404, "Selected folders contain no objects");
  }
  // These limits are well below classic ZIP's 16-bit count and 32-bit offsets.
  const overhead = manifest.reduce(
    (total, { name }) =>
      total + LOCAL_BYTES + CENTRAL_BYTES + 2 * name.byteLength,
    END_BYTES,
  );
  let budget = MAX_ARCHIVE_BYTES - overhead;
  if (manifest.reduce((sum, entry) => sum + (entry.size ?? 0), 0) > budget) {
    throw tooLarge();
  }
  const parts: (Uint8Array<ArrayBuffer> | undefined)[] = [];
  const central: Uint8Array<ArrayBuffer>[] = [];
  let offset = 0;
  let directorySize = 0;
  for (const { key, name } of manifest) {
    const { blocks, size, crc } = await readObject(
      client,
      bucket,
      key,
      budget,
      signal,
    );
    budget -= size;
    const local = zipHeader(name, size, crc);
    const descriptor = zipHeader(name, size, crc, offset);
    parts.push(local, ...blocks);
    central.push(descriptor);
    offset += local.byteLength + size;
    directorySize += descriptor.byteLength;
  }
  signal.throwIfAborted();
  const end = new Uint8Array(END_BYTES);
  const footer = new DataView(end.buffer);
  footer.setUint32(0, 0x06054b50, true);
  footer.setUint16(8, manifest.length, true);
  footer.setUint16(10, manifest.length, true);
  footer.setUint32(12, directorySize, true);
  footer.setUint32(16, offset, true);
  parts.push(...central, end);

  // All reads have succeeded. Send the archive without another full-size copy.
  let index = 0;
  const stream = new ReadableStream<Uint8Array<ArrayBuffer>>({
    pull(controller) {
      if (index === parts.length) controller.close();
      else {
        const part = parts[index]!;
        parts[index++] = undefined;
        controller.enqueue(part);
      }
    },
    cancel() {
      parts.length = 0;
    },
  });
  return { stream, byteLength: offset + directorySize + END_BYTES };
}
