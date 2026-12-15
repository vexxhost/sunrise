'use server';

import {
  ListObjectsV2Command,
  HeadObjectCommand,
  GetBucketPolicyCommand,
  GetBucketLocationCommand,
} from '@aws-sdk/client-s3';
import { z } from 'zod';
import { createLogger } from '@/lib/logging';
import { bucketArn } from '@/lib/s3/arn';
import { IncompleteBucketListError, readBucketListPages } from '@/lib/s3/bucket-listing';
import { guardMutationContext } from '@/lib/mutation-context';
import { getS3Client, S3AuthRequiredError } from '@/lib/s3/client';
import { putS3FolderMarker, S3FolderMarkerError } from '@/lib/s3/folder-marker';
import { S3InventoryScopeError, type S3InventoryScope } from '@/lib/s3/inventory-scope';
import { s3FailureLogFields } from '@/lib/s3/logging';
import { objectMetadata, objectMetadataFailure, type ObjectMetadataRead } from '@/lib/s3/object-metadata';
import { S3_OBJECT_PAGE_SIZE } from '@/lib/s3/object-pagination';
import { guardS3ProxyScope } from '@/lib/s3/proxy-scope';
import {
  planS3ObjectRemoval,
  removalPreflightMessage,
  removeS3ObjectKeys,
  type RemoveSelectionResult,
} from '@/lib/s3/object-removal';
import { readSelectionSize, selectionSizeProblem, type SelectionSizeResult } from '@/lib/s3/selection-size';
import { INVALID_S3_UPLOAD_KEY, s3FolderMarkerKey } from '@/lib/s3/upload-destination';

const logger = createLogger('s3');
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
    let owner: { id?: string; displayName?: string } = {};
    for await (const page of readBucketListPages(client)) {
      owner = page.owner;
      for (const { name, creationDate } of page.buckets) {
        buckets.push({ name, creationDate: creationDate?.toISOString() ?? null });
      }
    }
    return { ok: true, buckets, owner };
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
  expectedScope: S3InventoryScope,
  bucket: string,
  prefix: string,
  continuationToken: string | undefined,
  allowCredentialRefresh: boolean
): Promise<ListObjectsResult> {
  const scopeChanged = {
    ok: false,
    needsAuth: false,
    error: 'The active Object Storage scope changed. Reload the object list.',
  } as const;
  if (!expectedScope?.projectId || !expectedScope.regionId || !expectedScope.roleArn) return scopeChanged;
  let client: Awaited<ReturnType<typeof getS3Client>> | undefined;
  try {
    client = await getS3Client({ allowCredentialRefresh, expectedScope });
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
    if (e instanceof S3InventoryScopeError) return scopeChanged;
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
  } finally {
    client?.destroy();
  }
}

export async function listObjects(
  scope: S3InventoryScope,
  bucket: string,
  prefix = '',
  continuationToken?: string
): Promise<ListObjectsResult> {
  return listObjectsWithCredentialRefresh(
    scope,
    bucket,
    prefix,
    continuationToken,
    true
  );
}

export async function listObjectsForRender(
  scope: S3InventoryScope,
  bucket: string,
  prefix = '',
  continuationToken?: string
): Promise<ListObjectsResult> {
  return listObjectsWithCredentialRefresh(
    scope,
    bucket,
    prefix,
    continuationToken,
    false
  );
}

async function headObjectWithCredentialRefresh(
  bucket: string,
  key: string,
  allowCredentialRefresh: boolean,
  expectedScope?: S3InventoryScope,
): Promise<ObjectMetadataRead> {
  let client: Awaited<ReturnType<typeof getS3Client>> | undefined;
  try {
    client = await getS3Client({
      allowCredentialRefresh,
      ...(expectedScope ? { expectedScope } : {}),
    });
    const res = await client.send(
      new HeadObjectCommand({ Bucket: bucket, Key: key })
    );
    return { status: 'ready', data: objectMetadata(bucket, key, res) };
  } catch (e) {
    if (e instanceof S3AuthRequiredError) return { status: 'needs-auth' };
    if (e instanceof S3InventoryScopeError) return { status: 'unavailable' };
    const status = objectMetadataFailure(e);
    if (status === 'unavailable') {
      logger.error('request-failed', {
        operation: 'head-object',
        ...(await s3FailureLogFields(e)),
      });
    }
    return { status };
  } finally {
    client?.destroy();
  }
}

export async function headObject(
  bucket: string,
  key: string,
  scope: S3InventoryScope,
): Promise<ObjectMetadataRead> {
  return headObjectWithCredentialRefresh(bucket, key, true, scope);
}

export async function headObjectForRender(
  bucket: string,
  key: string
): Promise<ObjectMetadataRead> {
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
  scopeStamp: string,
  bucket: string,
  prefix: string,
  folderName: string
): Promise<CreateFolderResult> {
  if (typeof bucket !== 'string' || !bucket) {
    return { ok: false, needsAuth: false, error: 'Missing bucket name' };
  }

  let key: string;
  try {
    key = s3FolderMarkerKey(prefix, folderName);
  } catch {
    return { ok: false, needsAuth: false, error: INVALID_S3_UPLOAD_KEY };
  }

  const scopeChanged = {
    ok: false,
    needsAuth: false,
    error: 'Folder not created. The active Object Storage scope changed. Return to the original project, region, and role or reload the object list.',
  } as const;
  let client: Awaited<ReturnType<typeof getS3Client>> | undefined;
  try {
    const guarded = await guardS3ProxyScope(scopeStamp);
    if (!guarded.ok) return scopeChanged;
    client = await getS3Client({ allowCredentialRefresh: true, expectedScope: guarded.scope, maxAttempts: 1 });
    await putS3FolderMarker(client, bucket, key);
    return { ok: true, key };
  } catch (e) {
    if (e instanceof S3InventoryScopeError) return scopeChanged;
    if (e instanceof S3AuthRequiredError) return { ok: false, needsAuth: true };
    if (e instanceof S3FolderMarkerError && (e.problem === 'exists' || e.problem === 'conflict')) {
      return { ok: false, needsAuth: false, error: e.message };
    }
    logger.error('request-failed', {
      operation: 'create-folder',
      ...(await s3FailureLogFields(e instanceof S3FolderMarkerError ? e.cause : e)),
    });
    return {
      ok: false,
      needsAuth: false,
      error: e instanceof S3FolderMarkerError ? e.message : 'Could not connect to Object Storage to create the folder.',
    };
  } finally {
    client?.destroy();
  }
}

const sizeSelectionKey = z.string().min(1).max(1024);
const sizeSelectionSchema = z.array(z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('folder'), fullPath: sizeSelectionKey }),
  z.object({ kind: z.literal('object'), fullPath: sizeSelectionKey, size: z.number().safe().nonnegative().nullable() }),
])).min(1).max(S3_OBJECT_PAGE_SIZE);

export async function calculateSelectionSize(
  bucket: string,
  entries: unknown,
  expectedScope: S3InventoryScope,
): Promise<SelectionSizeResult> {
  if (
    !expectedScope?.projectId ||
    typeof expectedScope.regionId !== 'string' ||
    typeof expectedScope.roleArn !== 'string'
  ) return { ok: false, problem: 'scope-changed' };
  if (Array.isArray(entries) && entries.length > S3_OBJECT_PAGE_SIZE)
    return { ok: false, problem: 'too-large' };
  const parsed = sizeSelectionSchema.safeParse(entries);
  if (!bucket || !parsed.success) return { ok: false, problem: 'incomplete' };

  let client: Awaited<ReturnType<typeof getS3Client>> | undefined;
  try {
    client = await getS3Client({ allowCredentialRefresh: true, expectedScope });
    return { ok: true, size: await readSelectionSize(client, bucket, parsed.data) };
  } catch (e) {
    if (e instanceof S3AuthRequiredError) return { ok: false, problem: 'needs-auth' };
    if (e instanceof S3InventoryScopeError) return { ok: false, problem: 'scope-changed' };
    const problem = selectionSizeProblem(e);
    logger.error('request-failed', {
      operation: 'calculate-selection-size',
      problem,
      ...(await s3FailureLogFields(e)),
    });
    return { ok: false, problem };
  } finally {
    client?.destroy();
  }
}

const removalSelectionSchema = z.array(z.object({
  kind: z.enum(['folder', 'object']),
  fullPath: z.string().min(1).max(1024),
})).min(1).max(S3_OBJECT_PAGE_SIZE);

export async function removeSelection(
  expectedScope: S3InventoryScope,
  bucket: string,
  entries: unknown,
): Promise<RemoveSelectionResult> {
  if (
    !expectedScope?.projectId ||
    typeof expectedScope.regionId !== 'string' ||
    typeof expectedScope.roleArn !== 'string'
  ) return { ok: false, needsAuth: false, error: 'Select the objects again in the current Object Storage scope.' };
  const contextError = await s3MutationContextError(expectedScope.projectId);
  if (contextError) return contextError;

  const parsed = Array.isArray(entries) && entries.length <= S3_OBJECT_PAGE_SIZE
    ? removalSelectionSchema.safeParse(entries)
    : null;
  if (!bucket || !parsed?.success)
    return { ok: false, needsAuth: false, error: 'Invalid selection. No objects were removed.' };

  let reader: Awaited<ReturnType<typeof getS3Client>> | undefined;
  let deletionClient: Awaited<ReturnType<typeof getS3Client>>;
  let keys: string[];
  try {
    reader = await getS3Client({ allowCredentialRefresh: true, expectedScope });
    keys = await planS3ObjectRemoval(reader, bucket, parsed.data);
    if (!keys.length) return { ok: true, deleted: 0, errors: [] };
    deletionClient = await getS3Client({
      allowCredentialRefresh: true,
      expectedScope,
      // Never retry a delete whose response may have been lost after the write.
      maxAttempts: 1,
    });
  } catch (e) {
    if (e instanceof S3AuthRequiredError) return { ok: false, needsAuth: true };
    if (e instanceof S3InventoryScopeError)
      return { ok: false, needsAuth: false, error: 'The active Object Storage scope changed. Select the objects again. No objects were removed.' };
    logger.error('request-failed', {
      operation: 'plan-object-removal',
      ...(await s3FailureLogFields(e)),
    });
    return { ok: false, needsAuth: false, error: removalPreflightMessage(e) };
  } finally {
    reader?.destroy();
  }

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
