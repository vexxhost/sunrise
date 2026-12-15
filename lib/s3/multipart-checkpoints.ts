"use client";

import { isMultipartCompletionToken } from "./multipart-completion";

export type S3MultipartMode = "direct" | "proxy";

export interface S3MultipartCheckpointScope {
  identityScope: string;
  projectId: string;
  regionId: string;
  mode: S3MultipartMode;
  bucket: string;
  roleArn?: string;
}

export interface S3MultipartCheckpointPart {
  partNumber: number;
  etag: string;
  size: number;
}

export interface S3MultipartCheckpoint extends S3MultipartCheckpointScope {
  version: 2;
  id: string;
  scope: string;
  key: string;
  uploadId: string;
  partSize: number;
  fileName: string;
  fileSize: number;
  fileType: string;
  fileLastModified: number;
  fileFingerprint: string;
  completedParts: S3MultipartCheckpointPart[];
  completionToken?: string;
  completionAttempted?: true;
  createdAt: number;
  updatedAt: number;
  expiresAt: number;
}

export interface CreateS3MultipartCheckpoint {
  scope: S3MultipartCheckpointScope;
  key: string;
  uploadId: string;
  partSize: number;
  file: File;
  fileFingerprint: string;
  completedParts?: S3MultipartCheckpointPart[];
  completionToken?: string;
  createdAt?: number;
}

const DATABASE_NAME = "sunrise-s3-multipart";
const DATABASE_VERSION = 1;
const STORE_NAME = "uploads";
const SCOPE_INDEX = "scope";
const CHECKPOINT_LIFETIME_MS = 24 * 60 * 60 * 1000;
const FINGERPRINT_SAMPLE_BYTES = 64 * 1024;

let databasePromise: Promise<IDBDatabase | null> | null = null;

function isCheckpointPart(value: unknown): value is S3MultipartCheckpointPart {
  if (!value || typeof value !== "object") return false;
  const part = value as Partial<S3MultipartCheckpointPart>;
  return (
    Number.isInteger(part.partNumber) &&
    (part.partNumber ?? 0) > 0 &&
    typeof part.etag === "string" &&
    part.etag.length > 0 &&
    typeof part.size === "number" &&
    Number.isFinite(part.size) &&
    part.size >= 0
  );
}

function isCheckpoint(value: unknown): value is S3MultipartCheckpoint {
  if (!value || typeof value !== "object") return false;
  const checkpoint = value as Partial<S3MultipartCheckpoint>;
  return (
    // Older proxy records did not reliably contain the key used by RGW.
    checkpoint.version === 2 &&
    typeof checkpoint.id === "string" &&
    typeof checkpoint.scope === "string" &&
    typeof checkpoint.identityScope === "string" &&
    typeof checkpoint.projectId === "string" &&
    typeof checkpoint.regionId === "string" &&
    (checkpoint.mode === "direct" || checkpoint.mode === "proxy") &&
    typeof checkpoint.bucket === "string" &&
    (checkpoint.roleArn === undefined || typeof checkpoint.roleArn === "string") &&
    typeof checkpoint.key === "string" &&
    typeof checkpoint.uploadId === "string" &&
    typeof checkpoint.partSize === "number" &&
    checkpoint.partSize > 0 &&
    typeof checkpoint.fileName === "string" &&
    typeof checkpoint.fileSize === "number" &&
    checkpoint.fileSize >= 0 &&
    typeof checkpoint.fileType === "string" &&
    typeof checkpoint.fileLastModified === "number" &&
    typeof checkpoint.fileFingerprint === "string" &&
    (checkpoint.completionToken === undefined || isMultipartCompletionToken(checkpoint.completionToken)) &&
    (checkpoint.completionAttempted === undefined || checkpoint.completionAttempted === true) &&
    Array.isArray(checkpoint.completedParts) &&
    checkpoint.completedParts.every(isCheckpointPart) &&
    typeof checkpoint.createdAt === "number" &&
    typeof checkpoint.updatedAt === "number" &&
    typeof checkpoint.expiresAt === "number"
  );
}

function encoded(value: string) {
  return encodeURIComponent(value);
}

export function s3MultipartCheckpointScopeKey(
  scope: S3MultipartCheckpointScope,
) {
  return [
    scope.identityScope,
    scope.projectId,
    scope.regionId,
    scope.mode,
    scope.bucket,
    ...(scope.mode === "proxy" && scope.roleArn ? [scope.roleArn] : []),
  ]
    .map(encoded)
    .join("|");
}

export function s3MultipartCheckpointId(
  scope: S3MultipartCheckpointScope,
  key: string,
) {
  return `${s3MultipartCheckpointScopeKey(scope)}|${encoded(key)}`;
}

export function isUnboundProxyCheckpoint(checkpoint: S3MultipartCheckpoint) {
  return checkpoint.mode === "proxy" && !checkpoint.roleArn;
}

function legacyProxyScope(scope: S3MultipartCheckpointScope) {
  if (scope.mode !== "proxy" || !scope.roleArn) return null;
  return { ...scope, roleArn: undefined };
}

export function isS3MultipartCheckpointVisibleInScope(
  checkpoint: S3MultipartCheckpoint,
  scope: S3MultipartCheckpointScope,
) {
  if (checkpoint.scope === s3MultipartCheckpointScopeKey(scope)) return true;
  const legacy = legacyProxyScope(scope);
  if (!legacy) return false;
  const bucketScope = s3MultipartCheckpointScopeKey(legacy);
  if (isUnboundProxyCheckpoint(checkpoint)) return checkpoint.scope === bucketScope;
  return Boolean(checkpoint.completionAttempted && checkpoint.scope.startsWith(`${bucketScope}|`));
}

function proxyRoleCheckpointRecords(store: IDBObjectStore, bucketScope: S3MultipartCheckpointScope) {
  const base = s3MultipartCheckpointScopeKey(bucketScope);
  // The encoded scope uses "|" as a separator; "}" is its next code point.
  return store.index(SCOPE_INDEX).getAll(IDBKeyRange.bound(`${base}|`, `${base}}`, false, true));
}

function isPendingCompletion(value: unknown, key: string): value is S3MultipartCheckpoint {
  return isCheckpoint(value) && value.key === key && value.completionAttempted === true;
}

function requestResult<T>(request: IDBRequest<T>) {
  return new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () =>
      reject(request.error ?? new Error("IndexedDB failed"));
  });
}

function transactionDone(transaction: IDBTransaction) {
  return new Promise<void>((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () =>
      reject(transaction.error ?? new Error("IndexedDB transaction failed"));
    transaction.onabort = () =>
      reject(transaction.error ?? new Error("IndexedDB transaction aborted"));
  });
}

function openDatabase() {
  if (databasePromise) return databasePromise;
  if (typeof indexedDB === "undefined") return Promise.resolve(null);

  databasePromise = new Promise<IDBDatabase | null>((resolve) => {
    const request = indexedDB.open(DATABASE_NAME, DATABASE_VERSION);
    request.onupgradeneeded = () => {
      const database = request.result;
      const store = database.objectStoreNames.contains(STORE_NAME)
        ? request.transaction!.objectStore(STORE_NAME)
        : database.createObjectStore(STORE_NAME, { keyPath: "id" });
      if (!store.indexNames.contains(SCOPE_INDEX)) {
        store.createIndex(SCOPE_INDEX, "scope", { unique: false });
      }
    };
    request.onsuccess = () => {
      const database = request.result;
      database.onversionchange = () => {
        database.close();
        databasePromise = null;
      };
      resolve(database);
    };
    request.onerror = () => resolve(null);
    request.onblocked = () => resolve(null);
  });
  return databasePromise;
}

function base64Url(bytes: Uint8Array) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

export async function fingerprintS3UploadFile(file: File) {
  const first = new Uint8Array(
    await file.slice(0, FINGERPRINT_SAMPLE_BYTES).arrayBuffer(),
  );
  const lastStart = Math.max(
    first.byteLength,
    file.size - FINGERPRINT_SAMPLE_BYTES,
  );
  const last = new Uint8Array(await file.slice(lastStart).arrayBuffer());
  const sample = new Uint8Array(first.byteLength + last.byteLength);
  sample.set(first);
  sample.set(last, first.byteLength);
  return base64Url(
    new Uint8Array(await crypto.subtle.digest("SHA-256", sample)),
  );
}

export function createS3MultipartCheckpoint(
  input: CreateS3MultipartCheckpoint,
  now = Date.now(),
): S3MultipartCheckpoint {
  const scope = s3MultipartCheckpointScopeKey(input.scope);
  const createdAt = input.createdAt ?? now;
  return {
    version: 2,
    id: s3MultipartCheckpointId(input.scope, input.key),
    scope,
    ...input.scope,
    key: input.key,
    uploadId: input.uploadId,
    partSize: input.partSize,
    fileName: input.file.name,
    fileSize: input.file.size,
    fileType: input.file.type,
    fileLastModified: input.file.lastModified,
    fileFingerprint: input.fileFingerprint,
    ...(input.completionToken ? { completionToken: input.completionToken } : {}),
    completedParts: [...(input.completedParts ?? [])].sort(
      (left, right) => left.partNumber - right.partNumber,
    ),
    createdAt,
    updatedAt: now,
    expiresAt: now + CHECKPOINT_LIFETIME_MS,
  };
}

export function matchesS3MultipartCheckpointFile(
  checkpoint: S3MultipartCheckpoint,
  file: File,
  fingerprint: string,
) {
  return (
    checkpoint.fileName === file.name &&
    checkpoint.fileSize === file.size &&
    checkpoint.fileType === file.type &&
    checkpoint.fileLastModified === file.lastModified &&
    checkpoint.fileFingerprint === fingerprint
  );
}

export function isS3MultipartCheckpointExpired(
  checkpoint: S3MultipartCheckpoint,
  now = Date.now(),
) {
  return !checkpoint.completionAttempted && checkpoint.expiresAt <= now;
}

export async function getS3MultipartCheckpoint(
  scope: S3MultipartCheckpointScope,
  key: string,
): Promise<S3MultipartCheckpoint | null> {
  try {
    const database = await openDatabase();
    if (!database) return null;
    const transaction = database.transaction(STORE_NAME, "readonly");
    const store = transaction.objectStore(STORE_NAME);
    const legacy = legacyProxyScope(scope);
    const [current, previous, siblings] = await Promise.all([
      requestResult<unknown>(store.get(s3MultipartCheckpointId(scope, key))),
      legacy ? requestResult<unknown>(store.get(s3MultipartCheckpointId(legacy, key))) : null,
      legacy ? requestResult<unknown[]>(proxyRoleCheckpointRecords(store, legacy)) : Promise.resolve<unknown[]>([]),
    ]);
    const scoped = isCheckpoint(current) ? current : null;
    const unbound = isCheckpoint(previous) && isUnboundProxyCheckpoint(previous) ? previous : null;
    // Resuming parts is role-specific, but Complete can still land on the
    // same object after the role changes.
    if (scoped?.completionAttempted) return scoped;
    if (unbound?.completionAttempted) return unbound;
    const pending = siblings.find((record): record is S3MultipartCheckpoint => isPendingCompletion(record, key));
    return pending ?? scoped ?? unbound;
  } catch {
    return null;
  }
}

export async function listS3MultipartCheckpoints(
  scope: S3MultipartCheckpointScope,
) {
  try {
    const database = await openDatabase();
    if (!database) return [];
    const transaction = database.transaction(STORE_NAME, "readonly");
    const store = transaction.objectStore(STORE_NAME);
    const index = store.index(SCOPE_INDEX);
    const legacy = legacyProxyScope(scope);
    const [records, previous] = await Promise.all([
      requestResult<unknown[]>(legacy
        ? proxyRoleCheckpointRecords(store, legacy)
        : index.getAll(s3MultipartCheckpointScopeKey(scope))),
      legacy ? requestResult<unknown[]>(index.getAll(s3MultipartCheckpointScopeKey(legacy))) : [],
    ]);
    return [...records, ...previous]
      .filter(isCheckpoint)
      .filter((checkpoint) => isS3MultipartCheckpointVisibleInScope(checkpoint, scope))
      .sort((left, right) => right.updatedAt - left.updatedAt);
  } catch {
    return [];
  }
}

export function saveS3MultipartCheckpoint(
  checkpoint: S3MultipartCheckpoint,
  cancellation?: AbortSignal,
) {
  return writeS3MultipartCheckpoint(checkpoint, { cancellation });
}

export function restoreS3MultipartCheckpointAfterRejectedCompletion(
  checkpoint: S3MultipartCheckpoint,
) {
  const paused = { ...checkpoint };
  delete paused.completionAttempted;
  return writeS3MultipartCheckpoint(paused, { restoreRejectedCompletion: true });
}

async function writeS3MultipartCheckpoint(
  checkpoint: S3MultipartCheckpoint,
  { cancellation, restoreRejectedCompletion = false }: {
    cancellation?: AbortSignal;
    restoreRejectedCompletion?: boolean;
  },
) {
  try {
    const database = await openDatabase();
    if (!database || cancellation?.aborted) return false;
    const now = Date.now();
    checkpoint.updatedAt = now;
    checkpoint.expiresAt = now + CHECKPOINT_LIFETIME_MS;
    const transaction = database.transaction(STORE_NAME, "readwrite");
    const store = transaction.objectStore(STORE_NAME);
    const request = store.get(checkpoint.id);
    const legacy = checkpoint.completionAttempted ? legacyProxyScope(checkpoint) : null;
    const previous = legacy && store.get(s3MultipartCheckpointId(legacy, checkpoint.key));
    const siblings = legacy && proxyRoleCheckpointRecords(store, legacy);
    const lastRead = siblings ?? request;
    let saved = false;
    lastRead.onsuccess = () => {
      const current: unknown = request.result;
      // Another tab must not overwrite an in-flight completion or claim it again.
      const existing = isCheckpoint(current) ? current : null;
      if (restoreRejectedCompletion) {
        if (!existing?.completionAttempted || existing.uploadId !== checkpoint.uploadId) return;
      } else if (existing?.completionAttempted || (existing && existing.uploadId !== checkpoint.uploadId) ||
          (checkpoint.completionAttempted && existing?.uploadId !== checkpoint.uploadId)) return;
      // Check other roles in the same transaction that claims Complete, so two
      // already-running uploads cannot claim the same destination concurrently.
      if (isPendingCompletion(previous?.result, checkpoint.key) ||
          siblings?.result.some((record) => isPendingCompletion(record, checkpoint.key))) return;
      store.put({
        ...checkpoint,
        completedParts: [...checkpoint.completedParts].sort(
          (left, right) => left.partNumber - right.partNumber,
        ),
      });
      saved = true;
    };
    const abort = () => {
      try {
        transaction.abort();
      } catch {
        // The transaction may have already committed; its result decides whether to complete.
      }
    };
    cancellation?.addEventListener("abort", abort, { once: true });
    try {
      await transactionDone(transaction);
      return saved;
    } finally {
      cancellation?.removeEventListener("abort", abort);
    }
  } catch {
    return false;
  }
}

export async function deleteS3MultipartCheckpoint(id: string, uploadId: string) {
  try {
    const database = await openDatabase();
    if (!database) return false;
    const transaction = database.transaction(STORE_NAME, "readwrite");
    const store = transaction.objectStore(STORE_NAME);
    const request = store.get(id);
    let removed = false;
    request.onsuccess = () => {
      const current: unknown = request.result;
      removed = current === undefined || (isCheckpoint(current) && current.uploadId === uploadId);
      if (removed && current !== undefined) store.delete(id);
    };
    await transactionDone(transaction);
    return removed;
  } catch {
    return false;
  }
}
