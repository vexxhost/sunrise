'use server';

import {
  ListBucketsCommand,
  ListObjectsV2Command,
  HeadObjectCommand,
  PutObjectCommand,
  GetBucketPolicyCommand,
  GetBucketLocationCommand,
} from '@aws-sdk/client-s3';
import { Buffer } from 'node:buffer';
import { createLogger } from '@/lib/logging';
import { bucketArn } from '@/lib/s3/arn';
import { guardMutationContext } from '@/lib/mutation-context';
import { getS3Client, S3AuthRequiredError } from '@/lib/s3/client';
import { S3InventoryScopeError, type S3InventoryScope } from '@/lib/s3/inventory-scope';
import { normalizeStorageClass } from '@/lib/s3/storage-class';
import { s3FailureLogFields } from '@/lib/s3/logging';
import { S3_OBJECT_PAGE_SIZE } from '@/lib/s3/object-pagination';
import { removeS3ObjectKeys, type RemoveSelectionResult } from '@/lib/s3/object-removal';

const logger = createLogger('s3');
const MAX_BUCKET_LIST_PAGES = 20;

class IncompleteBucketListError extends Error {
  constructor() {
    super('Object Storage did not return a complete bucket list.');
    this.name = 'IncompleteBucketListError';
  }
}

export type Bucket = {
  name: string;
  creationDate: string | null;
};

export type ListBucketsResult =
  | {
      ok: true;
      buckets: Bucket[];
      owner: { id?: string; displayName?: string };
      accessDenied?: boolean;
  }
  | { ok: false; needsAuth: true }
  | { ok: false; needsAuth: false; error: string; scopeChanged?: true };

function describeAwsError(e: unknown): string {
  if (e instanceof Error) {
    const anyErr = e as any;
    const name = anyErr.name || 'Error';
    const code = anyErr.Code || anyErr.$metadata?.httpStatusCode;
    const msg = anyErr.message || String(e);
    return `${name}${code ? ` (${code})` : ''}: ${msg}`;
  }
  return String(e);
}

function isAccessDenied(e: unknown): boolean {
  const anyErr = e as any;
  const name = anyErr?.name || anyErr?.Code;
  const status = anyErr?.$metadata?.httpStatusCode;
  return name === 'AccessDenied' || name === 'AccessDeniedException' || status === 403;
}

function isNoSuchBucket(e: unknown): boolean {
  const anyErr = e as any;
  const name = anyErr?.name || anyErr?.Code;
  const status = anyErr?.$metadata?.httpStatusCode;
  return name === 'NoSuchBucket' || status === 404;
}

function isNoSuchObject(e: unknown): boolean {
  const anyErr = e as any;
  const name = anyErr?.name || anyErr?.Code;
  const status = anyErr?.$metadata?.httpStatusCode;
  return name === 'NotFound' || name === 'NoSuchKey' || status === 404;
}

function isNoSuchBucketPolicy(e: unknown): boolean {
  const anyErr = e as any;
  const name = anyErr?.name || anyErr?.Code;
  const status = anyErr?.$metadata?.httpStatusCode;
  return name === 'NoSuchBucketPolicy' || status === 404;
}

async function s3MutationContextError(expectedProjectId: string) {
  const guarded = await guardMutationContext(
    { projectId: expectedProjectId },
    { requireProjectToken: false, requireRegion: false }
  );
  if (guarded.ok) return null;

  return guarded.result.error.code === 'authentication-required'
    ? ({ ok: false, needsAuth: true } as const)
    : ({
        ok: false,
        needsAuth: false,
        error: guarded.result.error.message,
      } as const);
}

function normalizeObjectKey(key: string): string {
  return key.replace(/^\/+/, '').replace(/\/{2,}/g, '/');
}

function listedFolderPrefix(prefix: string): string {
  if (!prefix) return '';
  return prefix.endsWith('/') ? prefix : `${prefix}/`;
}

async function listBucketsWithCredentialRefresh(
  allowCredentialRefresh: boolean,
  expectedScope?: S3InventoryScope,
): Promise<ListBucketsResult> {
  let client;
  try {
    client = await getS3Client({
      allowCredentialRefresh,
      ...(expectedScope ? { expectedScope } : {}),
    });
  } catch (e) {
    if (e instanceof S3AuthRequiredError) return { ok: false, needsAuth: true };
    if (e instanceof S3InventoryScopeError) {
      return { ok: false, needsAuth: false, error: e.message, scopeChanged: true };
    }
    logger.error('client-acquisition-failed', {
      operation: 'list-buckets',
      ...(await s3FailureLogFields(e)),
    });
    return { ok: false, needsAuth: false, error: 'Object Storage could not list buckets.' };
  }

  try {
    const buckets: Bucket[] = [];
    const names = new Set<string>();
    const seenTokens = new Set<string>();
    let owner: { id: string; displayName?: string } | undefined;
    let token: string | undefined;
    for (let page = 0; page < MAX_BUCKET_LIST_PAGES; page++) {
      const res = await client.send(
        new ListBucketsCommand(token ? { ContinuationToken: token } : {}),
      );
      const ownerId = res.Owner?.ID;
      if (
        !ownerId?.trim() ||
        (owner && owner.id !== ownerId) ||
        res.Prefix ||
        !Array.isArray(res.Buckets)
      ) {
        throw new IncompleteBucketListError();
      }
      owner ??= { id: ownerId, displayName: res.Owner?.DisplayName };

      for (const { Name, CreationDate } of res.Buckets) {
        if (!Name?.trim() || names.has(Name)) throw new IncompleteBucketListError();
        names.add(Name);
        buckets.push({ name: Name, creationDate: CreationDate?.toISOString() ?? null });
      }

      token = res.ContinuationToken;
      if (!token) return { ok: true, buckets, owner };
      if (!token.trim() || seenTokens.has(token)) throw new IncompleteBucketListError();
      seenTokens.add(token);
    }
    throw new IncompleteBucketListError();
  } catch (e) {
    if (isAccessDenied(e)) {
      logger.warn('access-denied', {
        operation: 'list-buckets',
        ...(await s3FailureLogFields(e)),
      });
      return { ok: true, buckets: [], owner: {}, accessDenied: true };
    }
    const detail = e instanceof IncompleteBucketListError
      ? e.message
      : 'Object Storage could not list buckets.';
    logger.error('request-failed', {
      operation: 'list-buckets',
      ...(await s3FailureLogFields(e)),
    });
    return { ok: false, needsAuth: false, error: detail };
  } finally {
    client.destroy();
  }
}

export async function listBuckets(
  expectedScope?: S3InventoryScope,
): Promise<ListBucketsResult> {
  return listBucketsWithCredentialRefresh(true, expectedScope);
}

export async function listBucketsForRender(): Promise<ListBucketsResult> {
  return listBucketsWithCredentialRefresh(false);
}

// ---------------- Objects ----------------

export type S3Object = {
  key: string;
  size: number | null;
  lastModified: string | null;
  etag: string | null;
  storageClass: string | null;
};

export type S3CommonPrefix = {
  prefix: string;
};

export type ListObjectsResult =
  | {
      ok: true;
      bucket: string;
      prefix: string;
      delimiter: string;
      objects: S3Object[];
      folders: S3CommonPrefix[];
      isTruncated: boolean;
      nextContinuationToken: string | null;
      accessDenied?: boolean;
  }
  | { ok: false; needsAuth: true }
  | { ok: false; needsAuth: false; error: string; notFound?: boolean };

async function listObjectsWithCredentialRefresh(
  bucket: string,
  prefix: string,
  continuationToken: string | undefined,
  allowCredentialRefresh: boolean
): Promise<ListObjectsResult> {
  try {
    const client = await getS3Client({ allowCredentialRefresh });
    const res = await client.send(
      new ListObjectsV2Command({
        Bucket: bucket,
        Prefix: prefix || undefined,
        Delimiter: '/',
        ContinuationToken: continuationToken,
        MaxKeys: S3_OBJECT_PAGE_SIZE,
      })
    );
    const objects: S3Object[] = (res.Contents ?? [])
      // Skip the "folder placeholder" entry equal to prefix
      .filter((o) => o.Key && o.Key !== prefix)
      .map((o) => ({
        key: o.Key!,
        size: typeof o.Size === 'number' ? o.Size : null,
        lastModified: o.LastModified ? o.LastModified.toISOString() : null,
        etag: o.ETag ?? null,
        storageClass: o.StorageClass ?? null,
      }));
    const folders: S3CommonPrefix[] = (res.CommonPrefixes ?? [])
      .filter((p) => !!p.Prefix)
      .map((p) => ({ prefix: p.Prefix! }));
    return {
      ok: true,
      bucket,
      prefix,
      delimiter: '/',
      objects,
      folders,
      isTruncated: !!res.IsTruncated,
      nextContinuationToken: res.NextContinuationToken ?? null,
    };
  } catch (e) {
    if (e instanceof S3AuthRequiredError) return { ok: false, needsAuth: true };
    if (isAccessDenied(e)) {
      logger.warn('access-denied', {
        operation: 'list-objects',
        ...(await s3FailureLogFields(e)),
      });
      return {
        ok: true,
        bucket,
        prefix,
        delimiter: '/',
        objects: [],
        folders: [],
        isTruncated: false,
        nextContinuationToken: null,
        accessDenied: true,
      };
    }
    if (isNoSuchBucket(e)) {
      return {
        ok: false,
        needsAuth: false,
        notFound: true,
        error: 'Bucket could not be found or accessed.',
      };
    }
    const detail = describeAwsError(e);
    logger.error('request-failed', {
      operation: 'list-objects',
      ...(await s3FailureLogFields(e)),
    });
    return { ok: false, needsAuth: false, error: detail };
  }
}

export async function listObjects(
  bucket: string,
  prefix = '',
  continuationToken?: string
): Promise<ListObjectsResult> {
  return listObjectsWithCredentialRefresh(
    bucket,
    prefix,
    continuationToken,
    true
  );
}

export async function listObjectsForRender(
  bucket: string,
  prefix = '',
  continuationToken?: string
): Promise<ListObjectsResult> {
  return listObjectsWithCredentialRefresh(
    bucket,
    prefix,
    continuationToken,
    false
  );
}

export type S3ObjectMetadata = {
  bucket: string;
  key: string;
  size: number | null;
  lastModified: string | null;
  etag: string | null;
  contentType: string | null;
  contentEncoding: string | null;
  contentDisposition: string | null;
  contentLanguage: string | null;
  cacheControl: string | null;
  storageClass: string | null;
  versionId: string | null;
  serverSideEncryption: string | null;
  sseKmsKeyId: string | null;
  metadata: Record<string, string>;
};

export type HeadObjectResult =
  | { ok: true; data: S3ObjectMetadata }
  | { ok: false; needsAuth: true }
  | { ok: false; needsAuth: false; error: string; notFound?: boolean };

async function headObjectWithCredentialRefresh(
  bucket: string,
  key: string,
  allowCredentialRefresh: boolean
): Promise<HeadObjectResult> {
  try {
    const client = await getS3Client({ allowCredentialRefresh });
    const res = await client.send(
      new HeadObjectCommand({ Bucket: bucket, Key: key })
    );
    return {
      ok: true,
      data: {
        bucket,
        key,
        size: typeof res.ContentLength === 'number' ? res.ContentLength : null,
        lastModified: res.LastModified ? res.LastModified.toISOString() : null,
        etag: res.ETag ?? null,
        contentType: res.ContentType ?? null,
        contentEncoding: res.ContentEncoding ?? null,
        contentDisposition: res.ContentDisposition ?? null,
        contentLanguage: res.ContentLanguage ?? null,
        cacheControl: res.CacheControl ?? null,
        storageClass: normalizeStorageClass(res.StorageClass),
        versionId: res.VersionId ?? null,
        serverSideEncryption: res.ServerSideEncryption ?? null,
        sseKmsKeyId: res.SSEKMSKeyId ?? null,
        metadata: res.Metadata ?? {},
      },
    };
  } catch (e) {
    if (e instanceof S3AuthRequiredError) return { ok: false, needsAuth: true };
    if (isNoSuchObject(e)) {
      return {
        ok: false,
        needsAuth: false,
        notFound: true,
        error: 'Object could not be found or accessed.',
      };
    }
    const detail = describeAwsError(e);
    logger.error('request-failed', {
      operation: 'head-object',
      ...(await s3FailureLogFields(e)),
    });
    return { ok: false, needsAuth: false, error: detail };
  }
}

export async function headObject(
  bucket: string,
  key: string
): Promise<HeadObjectResult> {
  return headObjectWithCredentialRefresh(bucket, key, true);
}

export async function headObjectForRender(
  bucket: string,
  key: string
): Promise<HeadObjectResult> {
  return headObjectWithCredentialRefresh(bucket, key, false);
}

export type BucketInfoResult =
  | { ok: true; bucket: string; locationConstraint: string | null }
  | { ok: false; needsAuth: true }
  | { ok: false; needsAuth: false; error: string };

export async function getBucketInfo(bucket: string): Promise<BucketInfoResult> {
  try {
    const client = await getS3Client({ allowCredentialRefresh: true });
    const res = await client.send(
      new GetBucketLocationCommand({ Bucket: bucket })
    );
    return {
      ok: true,
      bucket,
      locationConstraint: res.LocationConstraint ?? null,
    };
  } catch (e) {
    if (e instanceof S3AuthRequiredError) return { ok: false, needsAuth: true };
    const detail = describeAwsError(e);
    logger.error('request-failed', {
      operation: 'get-bucket-info',
      ...(await s3FailureLogFields(e)),
    });
    return { ok: false, needsAuth: false, error: detail };
  }
}

export type CreateFolderResult =
  | { ok: true; key: string }
  | { ok: false; needsAuth: true }
  | { ok: false; needsAuth: false; error: string };

export async function createFolder(
  expectedProjectId: string,
  bucket: string,
  prefix: string,
  folderName: string
): Promise<CreateFolderResult> {
  const contextError = await s3MutationContextError(expectedProjectId);
  if (contextError) return contextError;

  const name = folderName.trim().replace(/^\/+|\/+$/g, '');
  if (!bucket) {
    return { ok: false, needsAuth: false, error: 'Missing bucket name' };
  }
  if (!name) {
    return { ok: false, needsAuth: false, error: 'Missing folder name' };
  }

  const key = `${listedFolderPrefix(prefix)}${normalizeObjectKey(name)}/`;

  try {
    const client = await getS3Client({ allowCredentialRefresh: true });
    await client.send(
      new PutObjectCommand({
        Bucket: bucket,
        Key: key,
        Body: Buffer.alloc(0),
      })
    );
    return { ok: true, key };
  } catch (e) {
    if (e instanceof S3AuthRequiredError) return { ok: false, needsAuth: true };
    const detail = describeAwsError(e);
    logger.error('request-failed', {
      operation: 'create-folder',
      ...(await s3FailureLogFields(e)),
    });
    return { ok: false, needsAuth: false, error: detail };
  }
}

export type SizeSelectionEntry =
  | { kind: 'folder'; fullPath: string }
  | { kind: 'object'; fullPath: string; size: number | null };

export type RemoveSelectionEntry =
  | { kind: 'folder'; fullPath: string }
  | { kind: 'object'; fullPath: string };

export type CalculateSelectionSizeResult =
  | {
      ok: true;
      totalBytes: number;
      objectCount: number;
      folderCount: number;
      scannedPrefixes: string[];
    }
  | { ok: false; needsAuth: true }
  | { ok: false; needsAuth: false; error: string };

export async function calculateSelectionSize(
  bucket: string,
  entries: SizeSelectionEntry[]
): Promise<CalculateSelectionSizeResult> {
  if (!bucket) {
    return { ok: false, needsAuth: false, error: 'Missing bucket name' };
  }
  if (entries.length === 0) {
    return { ok: false, needsAuth: false, error: 'No objects selected' };
  }

  try {
    const client = await getS3Client({ allowCredentialRefresh: true });
    const folderPrefixes = Array.from(
      new Set(
        entries
          .filter((entry): entry is Extract<SizeSelectionEntry, { kind: 'folder' }> => {
            return entry.kind === 'folder';
          })
          .map((entry) => listedFolderPrefix(entry.fullPath))
          .filter(Boolean)
      )
    )
      .sort((a, b) => a.length - b.length)
      .filter((prefix, index, prefixes) => {
        return !prefixes
          .slice(0, index)
          .some((parentPrefix) => prefix.startsWith(parentPrefix));
      });

    let totalBytes = 0;
    let objectCount = 0;
    const countedKeys = new Set<string>();

    for (const prefix of folderPrefixes) {
      let continuationToken: string | undefined;
      do {
        const res = await client.send(
          new ListObjectsV2Command({
            Bucket: bucket,
            Prefix: prefix,
            ContinuationToken: continuationToken,
            MaxKeys: 1000,
          })
        );

        for (const object of res.Contents ?? []) {
          if (!object.Key || countedKeys.has(object.Key)) continue;
          countedKeys.add(object.Key);
          totalBytes += object.Size ?? 0;
          objectCount += 1;
        }

        continuationToken = res.IsTruncated
          ? res.NextContinuationToken
          : undefined;
      } while (continuationToken);
    }

    for (const entry of entries) {
      if (entry.kind !== 'object') continue;
      const key = entry.fullPath;
      if (!key || countedKeys.has(key)) continue;
      if (folderPrefixes.some((prefix) => key.startsWith(prefix))) continue;

      countedKeys.add(key);
      if (typeof entry.size === 'number') {
        totalBytes += entry.size;
      } else {
        const head = await client.send(
          new HeadObjectCommand({ Bucket: bucket, Key: key })
        );
        totalBytes += head.ContentLength ?? 0;
      }
      objectCount += 1;
    }

    return {
      ok: true,
      totalBytes,
      objectCount,
      folderCount: folderPrefixes.length,
      scannedPrefixes: folderPrefixes,
    };
  } catch (e) {
    if (e instanceof S3AuthRequiredError) return { ok: false, needsAuth: true };
    const detail = describeAwsError(e);
    logger.error('request-failed', {
      operation: 'calculate-selection-size',
      ...(await s3FailureLogFields(e)),
    });
    return { ok: false, needsAuth: false, error: detail };
  }
}

async function collectSelectionKeys(
  client: Awaited<ReturnType<typeof getS3Client>>,
  bucket: string,
  entries: RemoveSelectionEntry[]
) {
  const keys = new Set<string>();
  const folderPrefixes = Array.from(
    new Set(
      entries
        .filter((entry): entry is Extract<RemoveSelectionEntry, { kind: 'folder' }> => {
          return entry.kind === 'folder';
        })
        .map((entry) => listedFolderPrefix(entry.fullPath))
        .filter(Boolean)
    )
  )
    .sort((a, b) => a.length - b.length)
    .filter((prefix, index, prefixes) => {
      return !prefixes
        .slice(0, index)
        .some((parentPrefix) => prefix.startsWith(parentPrefix));
    });

  for (const entry of entries) {
    if (entry.kind !== 'object') continue;
    const key = entry.fullPath;
    if (!key) continue;
    if (folderPrefixes.some((prefix) => key.startsWith(prefix))) continue;
    keys.add(key);
  }

  for (const prefix of folderPrefixes) {
    keys.add(prefix);
    let continuationToken: string | undefined;
    do {
      const res = await client.send(
        new ListObjectsV2Command({
          Bucket: bucket,
          Prefix: prefix,
          ContinuationToken: continuationToken,
          MaxKeys: 1000,
        })
      );

      for (const object of res.Contents ?? []) {
        if (object.Key) keys.add(object.Key);
      }

      continuationToken = res.IsTruncated
        ? res.NextContinuationToken
        : undefined;
    } while (continuationToken);
  }

  return Array.from(keys);
}

export async function removeSelection(
  expectedProjectId: string,
  bucket: string,
  entries: RemoveSelectionEntry[]
): Promise<RemoveSelectionResult> {
  const contextError = await s3MutationContextError(expectedProjectId);
  if (contextError) return contextError;

  if (!bucket) {
    return { ok: false, needsAuth: false, error: 'Missing bucket name' };
  }
  if (entries.length === 0) {
    return { ok: false, needsAuth: false, error: 'No objects selected' };
  }

  try {
    const client = await getS3Client({ allowCredentialRefresh: true });
    const keys = await collectSelectionKeys(client, bucket, entries);
    // Keep folder discovery on the ordinary client. Never retry a delete
    // whose response may have been lost after the write.
    const deletionClient = await getS3Client({
      allowCredentialRefresh: true,
      maxAttempts: 1,
    });
    try {
      const result = await removeS3ObjectKeys(deletionClient, bucket, keys, async (error) => {
        logger.error('delete-batch-failed', {
          operation: 'remove-selection',
          ...(await s3FailureLogFields(error)),
        });
      });
      return { ok: true, ...result };
    } finally {
      deletionClient.destroy();
    }
  } catch (e) {
    if (e instanceof S3AuthRequiredError) return { ok: false, needsAuth: true };
    const detail = describeAwsError(e);
    logger.error('request-failed', {
      operation: 'remove-selection',
      ...(await s3FailureLogFields(e)),
    });
    return { ok: false, needsAuth: false, error: detail };
  }
}

export type BucketPolicyResult =
  | { ok: true; bucket: string; bucketArn: string | null; policy: string | null }
  | { ok: false; needsAuth: true }
  | { ok: false; needsAuth: false; accessDenied?: boolean; error: string };

export async function getBucketPolicy(
  bucket: string
): Promise<BucketPolicyResult> {
  if (!bucket) {
    return { ok: false, needsAuth: false, error: 'Missing bucket name' };
  }

  try {
    const client = await getS3Client({ allowCredentialRefresh: true });
    const arn = bucketArn(bucket);

    try {
      const res = await client.send(new GetBucketPolicyCommand({ Bucket: bucket }));
      const policy = res.Policy ?? null;
      return {
        ok: true,
        bucket,
        bucketArn: arn,
        policy: policy ? JSON.stringify(JSON.parse(policy), null, 2) : null,
      };
    } catch (e) {
      if (isNoSuchBucketPolicy(e)) {
        return { ok: true, bucket, bucketArn: arn, policy: null };
      }
      throw e;
    }
  } catch (e) {
    if (e instanceof S3AuthRequiredError) return { ok: false, needsAuth: true };
    const detail = describeAwsError(e);
    logger.error('request-failed', {
      operation: 'get-bucket-policy',
      ...(await s3FailureLogFields(e)),
    });
    return {
      ok: false,
      needsAuth: false,
      accessDenied: isAccessDenied(e),
      error: detail,
    };
  }
}
