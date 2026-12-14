'use server';

import {
  CreateBucketCommand,
  DeleteBucketCommand,
  DeleteBucketCorsCommand,
  DeleteBucketLifecycleCommand,
  DeleteBucketPolicyCommand,
  GetBucketCorsCommand,
  GetBucketLifecycleConfigurationCommand,
  GetBucketLocationCommand,
  GetBucketPolicyCommand,
  GetBucketVersioningCommand,
  HeadBucketCommand,
  ListBucketsCommand,
  PutBucketCorsCommand,
  PutBucketLifecycleConfigurationCommand,
  PutBucketPolicyCommand,
  PutBucketVersioningCommand,
  type BucketLifecycleConfiguration,
  type S3Client,
  type TransitionDefaultMinimumObjectSize,
} from '@aws-sdk/client-s3';
import { revalidatePath } from 'next/cache';
import { createLogger } from '@/lib/logging';
import {
  validateBucketLifecycleJson,
  validateBucketPolicyJson,
} from '@/lib/json-document';
import { guardMutationContext } from '@/lib/mutation-context';
import {
  mutationErrorForStatus,
  mutationFailure,
  mutationSuccess,
  type MutationError,
  type MutationFailure,
  type MutationResult,
  type MutationScope,
} from '@/lib/mutations';
import { bucketArn } from '@/lib/s3/arn';
import { removeSavedResourcePreferences } from '@/lib/resource-preference-store';
import { validateBucketName } from '@/lib/s3/bucket-validation';
import { getS3Client, S3AuthRequiredError } from '@/lib/s3/client';
import { s3FailureLogFields } from '@/lib/s3/logging';

const logger = createLogger('s3.bucket');

export type BucketVersioningState = 'Unversioned' | 'Enabled' | 'Suspended';

export type BucketCorsRule = {
  id: string;
  allowedHeaders: string[];
  allowedMethods: string[];
  allowedOrigins: string[];
  exposeHeaders: string[];
  maxAgeSeconds: number | null;
};

export type BucketSetting<T> =
  | { status: 'loaded'; value: T }
  | { status: 'not-configured' }
  | { status: 'permission-denied'; message: string }
  | { status: 'error'; message: string; requestId?: string };

type BucketSettingsReadError =
  | { ok: false; needsAuth: true }
  | { ok: false; needsAuth: false; error: string };

type BucketSettingsSnapshot = {
  location: BucketSetting<string | null>;
  versioning: BucketSetting<BucketVersioningState>;
  policy: BucketSetting<string>;
  cors: BucketSetting<BucketCorsRule[]>;
  lifecycle: BucketSetting<string>;
};

export type BucketSettingsResult =
  | ({ ok: true; bucket: string; bucketArn: string } & BucketSettingsSnapshot)
  | BucketSettingsReadError;

export type BucketSettingsSection = Exclude<keyof BucketSettingsSnapshot, 'location'>;

type PreparedBucketRequest =
  | { ok: true; client: S3Client; scope: MutationScope }
  | { ok: false; result: MutationFailure };

function errorName(error: unknown) {
  const value = error as { Code?: string; name?: string };
  return value?.name ?? value?.Code ?? 'UnknownError';
}

function errorStatus(error: unknown) {
  const value = error as { $metadata?: { httpStatusCode?: number } };
  return value?.$metadata?.httpStatusCode;
}

function errorRequestId(error: unknown) {
  const value = error as {
    $metadata?: { requestId?: string; extendedRequestId?: string };
  };
  return value?.$metadata?.requestId ?? value?.$metadata?.extendedRequestId;
}

function isAccessDenied(error: unknown) {
  return errorStatus(error) === 403 || errorName(error) === 'AccessDenied';
}

function isAbsentConfiguration(error: unknown, names: string[]) {
  return errorStatus(error) === 404 && names.includes(errorName(error));
}

function settingError<T>(
  error: unknown,
  label: string,
  absentNames: string[] = [],
): BucketSetting<T> {
  if (isAbsentConfiguration(error, absentNames)) {
    return { status: 'not-configured' };
  }
  if (isAccessDenied(error)) {
    return {
      status: 'permission-denied',
      message: `Your current role cannot read ${label}.`,
    };
  }
  return {
    status: 'error',
    message: `Could not load ${label}.`,
    requestId: errorRequestId(error),
  };
}

async function loadSetting<T>(
  loader: () => Promise<T>,
  label: string,
  absentNames: string[] = [],
): Promise<BucketSetting<T>> {
  try {
    return { status: 'loaded', value: await loader() };
  } catch (error) {
    return settingError(error, label, absentNames);
  }
}

function prettyPolicy(policy: string) {
  try {
    return JSON.stringify(JSON.parse(policy) as unknown, null, 2);
  } catch {
    return policy;
  }
}

function toCorsRules(
  rules:
    | Array<{
        ID?: string;
        AllowedHeaders?: string[];
        AllowedMethods?: string[];
        AllowedOrigins?: string[];
        ExposeHeaders?: string[];
        MaxAgeSeconds?: number;
      }>
    | undefined,
): BucketCorsRule[] {
  return (rules ?? []).map((rule, index) => ({
    id: rule.ID ?? `rule-${index + 1}`,
    allowedHeaders: rule.AllowedHeaders ?? [],
    allowedMethods: rule.AllowedMethods ?? [],
    allowedOrigins: rule.AllowedOrigins ?? [],
    exposeHeaders: rule.ExposeHeaders ?? [],
    maxAgeSeconds: rule.MaxAgeSeconds ?? null,
  }));
}

async function prepareSettingsRead(
  expectedScope: MutationScope,
  bucket: string,
): Promise<{ ok: true; client: S3Client; bucket: string } | BucketSettingsReadError> {
  const guarded = await guardMutationContext(expectedScope, {
    requireProjectToken: false,
  });
  if (!guarded.ok) {
    return guarded.result.error.code === 'authentication-required'
      ? { ok: false, needsAuth: true }
      : {
          ok: false,
          needsAuth: false,
          error: guarded.result.error.message,
        };
  }

  const normalizedBucket = bucket.trim();
  if (!normalizedBucket) {
    return { ok: false, needsAuth: false, error: 'Missing bucket name.' };
  }

  try {
    const client = await getS3Client({ allowCredentialRefresh: true });
    return { ok: true, client, bucket: normalizedBucket };
  } catch (error) {
    if (error instanceof S3AuthRequiredError) {
      return { ok: false, needsAuth: true };
    }
    return {
      ok: false,
      needsAuth: false,
      error: 'Object Storage could not be reached. Try again shortly.',
    };
  }
}

const bucketSettingReaders: {
  [K in keyof BucketSettingsSnapshot]: (client: S3Client, bucket: string) => Promise<BucketSettingsSnapshot[K]>;
} = {
  location: (client, bucket) =>
    loadSetting(
      async () => {
        const result = await client.send(
          new GetBucketLocationCommand({ Bucket: bucket }),
        );
        return result.LocationConstraint ?? null;
      },
      'bucket location',
    ),
  versioning: (client, bucket) =>
    loadSetting(
      async () => {
        const result = await client.send(
          new GetBucketVersioningCommand({ Bucket: bucket }),
        );
        return (result.Status ?? 'Unversioned') as BucketVersioningState;
      },
      'bucket versioning',
    ),
  policy: (client, bucket) =>
    loadSetting(
      async () => {
        const result = await client.send(
          new GetBucketPolicyCommand({ Bucket: bucket }),
        );
        return prettyPolicy(result.Policy ?? '{}');
      },
      'the bucket policy',
      ['NoSuchBucketPolicy'],
    ),
  cors: (client, bucket) =>
    loadSetting(
      async () => {
        const result = await client.send(
          new GetBucketCorsCommand({ Bucket: bucket }),
        );
        return toCorsRules(result.CORSRules);
      },
      'the CORS configuration',
      ['NoSuchCORSConfiguration', 'NoSuchCORSConfig'],
    ),
  lifecycle: (client, bucket) =>
    loadSetting(
      async () => {
        const result = await client.send(
          new GetBucketLifecycleConfigurationCommand({
            Bucket: bucket,
          }),
        );
        return JSON.stringify(
          {
            ...(result.TransitionDefaultMinimumObjectSize
              ? {
                  TransitionDefaultMinimumObjectSize:
                    result.TransitionDefaultMinimumObjectSize,
                }
              : {}),
            Rules: result.Rules ?? [],
          },
          null,
          2,
        );
      },
      'the lifecycle configuration',
      ['NoSuchLifecycleConfiguration'],
    ),
};

export async function getBucketSettings(
  expectedScope: MutationScope,
  name: string,
): Promise<BucketSettingsResult> {
  const prepared = await prepareSettingsRead(expectedScope, name);
  if (!prepared.ok) return prepared;
  const { client, bucket } = prepared;
  try {
    const [location, versioning, policy, cors, lifecycle] = await Promise.all([
      bucketSettingReaders.location(client, bucket),
      bucketSettingReaders.versioning(client, bucket),
      bucketSettingReaders.policy(client, bucket),
      bucketSettingReaders.cors(client, bucket),
      bucketSettingReaders.lifecycle(client, bucket),
    ]);
    return {
      ok: true, bucket, bucketArn: bucketArn(bucket),
      location, versioning, policy, cors, lifecycle,
    };
  } finally {
    client.destroy();
  }
}

export async function getBucketSetting<K extends BucketSettingsSection>(
  expectedScope: MutationScope,
  name: string,
  section: K,
): Promise<{ ok: true; setting: BucketSettingsSnapshot[K] } | BucketSettingsReadError> {
  if (section !== 'versioning' && section !== 'policy' && section !== 'cors' && section !== 'lifecycle') {
    return { ok: false, needsAuth: false, error: 'Invalid bucket setting.' };
  }
  const prepared = await prepareSettingsRead(expectedScope, name);
  if (!prepared.ok) return prepared;
  try {
    const setting = await bucketSettingReaders[section](prepared.client, prepared.bucket);
    return { ok: true, setting };
  } finally {
    prepared.client.destroy();
  }
}

async function prepareBucketRequest(
  expectedScope: MutationScope,
  mode: 'write' | 'read' = 'write',
): Promise<PreparedBucketRequest> {
  const guarded = await guardMutationContext(expectedScope, {
    requireProjectToken: false,
  });
  if (!guarded.ok) return { ok: false, result: guarded.result };

  try {
    return {
      ok: true,
      // An uncertain response needs readback, not a second write from the SDK.
      client: await getS3Client({
        allowCredentialRefresh: true,
        ...(mode === 'write' ? { maxAttempts: 1 } : {}),
      }),
      scope: guarded.context.scope,
    };
  } catch (error) {
    const mutationError: MutationError =
      error instanceof S3AuthRequiredError
        ? {
            code: 'authentication-required',
            message: 'Your Object Storage session expired. Sign in and try again.',
            retryable: true,
          }
        : {
            code: 'network-error',
            message: 'Object Storage could not be reached. Try again shortly.',
            retryable: true,
            requestAttempted: false,
          };
    return {
      ok: false,
      result: mutationFailure(mutationError, guarded.context.scope),
    };
  }
}

function s3MutationError(
  error: unknown,
  actionLabel: string,
  conflictMessage?: string,
): MutationError {
  const status = errorStatus(error);
  const requestId = errorRequestId(error);
  const name = errorName(error);

  if (
    status === 409 ||
    ['BucketAlreadyExists', 'BucketAlreadyOwnedByYou', 'BucketNotEmpty'].includes(
      name,
    )
  ) {
    return {
      code: 'conflict',
      message:
        conflictMessage ??
        'The bucket changed before this action completed. Refresh and try again.',
      requestId,
      retryable: true,
      status: status ?? 409,
    };
  }

  if (status && status !== 408) {
    return mutationErrorForStatus(status, actionLabel, requestId);
  }

  return {
    code: 'network-error',
    message: 'Object Storage could not be reached. Try again shortly.',
    requestId,
    retryable: true,
  };
}

function revalidateBuckets(bucket?: string) {
  revalidatePath('/object-storage');
  revalidatePath('/object-storage/buckets');
  if (bucket) {
    revalidatePath(
      `/object-storage/buckets/${encodeURIComponent(bucket)}`,
    );
  }
}

export async function createBucket(
  expectedScope: MutationScope,
  bucket: string,
): Promise<MutationResult<{ bucket: string }>> {
  const prepared = await prepareBucketRequest(expectedScope);
  if (!prepared.ok) return prepared.result;

  const normalizedBucket = bucket.trim();
  const validationError = validateBucketName(normalizedBucket);
  if (validationError) {
    return mutationFailure(
      {
        code: 'validation-failed',
        message: validationError,
        retryable: false,
      },
      prepared.scope,
    );
  }

  let requestId: string | undefined;
  try {
    const result = await prepared.client.send(
      new CreateBucketCommand({ Bucket: normalizedBucket }),
    );
    requestId = result.$metadata?.requestId;
  } catch (error) {
    const name = errorName(error);
    const conflictMessage =
      name === 'BucketAlreadyOwnedByYou'
        ? 'This Object Storage account already owns a bucket with this name.'
        : name === 'BucketAlreadyExists'
          ? 'This bucket name is already in use or unavailable to this Object Storage account.'
          : undefined;
    return mutationFailure(
      s3MutationError(error, 'create this bucket', conflictMessage),
      prepared.scope,
    );
  }

  revalidateBuckets(normalizedBucket);
  return mutationSuccess({
    data: { bucket: normalizedBucket },
    message: `Bucket ${normalizedBucket} was created.`,
    scope: prepared.scope,
    requestId,
  });
}

export async function deleteBucket(
  expectedScope: MutationScope,
  bucket: string,
): Promise<MutationResult<{ bucket: string; confirmedRemoval?: true }>> {
  const normalizedBucket = bucket.trim();
  if (!normalizedBucket) {
    return mutationFailure(
      {
        code: 'validation-failed',
        message: 'Missing bucket name.',
        retryable: false,
      },
      expectedScope,
    );
  }
  const prepared = await prepareBucketRequest(expectedScope);
  if (!prepared.ok) return prepared.result;

  let confirmedRemoval = false;
  let requestId: string | undefined;
  try {
    const result = await prepared.client.send(
      new DeleteBucketCommand({ Bucket: normalizedBucket }),
    );
    confirmedRemoval = result.$metadata?.httpStatusCode === 204;
    requestId = result.$metadata?.requestId;
  } catch (error) {
    return mutationFailure(
      s3MutationError(
        error,
        'delete this bucket',
        errorName(error) === 'BucketNotEmpty'
          ? 'Remove all objects and object versions before deleting this bucket.'
          : undefined,
      ),
      prepared.scope,
    );
  } finally {
    prepared.client.destroy();
  }

  revalidateBuckets();
  if (!confirmedRemoval) {
    return mutationSuccess({
      data: { bucket: normalizedBucket },
      message: 'Bucket deletion was accepted. Refresh to check the bucket.',
      scope: prepared.scope,
      requestId,
    });
  }
  try {
    await removeSavedResourcePreferences(
      [{ kind: 'bucket', id: normalizedBucket }],
      {
        projectId: prepared.scope.projectId,
        regionId: prepared.scope.regionId!,
      },
    );
  } catch (error) {
    logger.warn('preference-cleanup-failed', {
      operation: 'delete-bucket',
      ...(await s3FailureLogFields(error)),
    });
  }
  return mutationSuccess({
    data: { bucket: normalizedBucket, confirmedRemoval: true },
    message: `Bucket ${normalizedBucket} was deleted.`,
    scope: prepared.scope,
    requestId,
  });
}

export async function checkBucketDeletion(
  expectedScope: MutationScope,
  name: string,
): Promise<MutationResult<'present' | 'absent'>> {
  const bucket = name.trim();
  if (!bucket) {
    return mutationFailure({
      code: 'validation-failed',
      message: 'Missing bucket name.',
      retryable: false,
    }, expectedScope);
  }
  const prepared = await prepareBucketRequest(expectedScope, 'read');
  if (!prepared.ok) return prepared.result;
  const { client, scope } = prepared;
  const present = () => mutationSuccess({
    data: 'present' as const,
    message: 'A bucket with this name is still present. Deletion is unconfirmed.',
    scope,
  });
  const unverified = () => mutationFailure({
    code: 'invalid-response',
    message: 'Object Storage did not return a complete, verifiable bucket listing.',
    retryable: true,
  }, scope);
  try {
    try {
      await client.send(new HeadBucketCommand({ Bucket: bucket }));
      return present();
    } catch (error) {
      if (errorStatus(error) !== 404) {
        return mutationFailure(s3MutationError(error, 'check this bucket'), scope);
      }
    }

    // HEAD can hide an inaccessible bucket. Require a complete owner listing
    // with no exact name match before treating a 404 as absence.
    const seenTokens = new Set<string>();
    let token: string | undefined;
    let owner: string | undefined;
    for (let page = 0; page < 20; page++) {
      const listing = await client.send(new ListBucketsCommand(
        token ? { ContinuationToken: token } : {},
      ));
      const currentOwner = listing.Owner?.ID?.trim();
      const buckets = listing.Buckets ?? [];
      if (!currentOwner || listing.Prefix || (owner && owner !== currentOwner) ||
          buckets.some(({ Name }) => !Name?.trim())) {
        return unverified();
      }
      if (buckets.some(({ Name }) => Name === bucket)) return present();
      token = listing.ContinuationToken;
      if (!token) {
        return mutationSuccess({
          data: 'absent',
          message: 'Bucket removal confirmed.',
          scope,
        });
      }
      if (seenTokens.has(token)) return unverified();
      seenTokens.add(token);
      owner = currentOwner;
    }
    return unverified();
  } catch (error) {
    return mutationFailure(s3MutationError(error, 'list buckets to verify deletion'), scope);
  } finally {
    client.destroy();
  }
}

function parsePolicy(policy: string):
  | { ok: true; value: string }
  | { ok: false; message: string } {
  const result = validateBucketPolicyJson(policy);
  return result.ok
    ? { ok: true, value: JSON.stringify(result.value) }
    : { ok: false, message: result.errors.join(' ') };
}

export async function saveBucketPolicy(
  expectedScope: MutationScope,
  bucket: string,
  policy: string,
): Promise<MutationResult<{ bucket: string }>> {
  const prepared = await prepareBucketRequest(expectedScope);
  if (!prepared.ok) return prepared.result;

  const parsed = parsePolicy(policy);
  if (!parsed.ok) {
    return mutationFailure(
      {
        code: 'validation-failed',
        message: parsed.message,
        retryable: false,
      },
      prepared.scope,
    );
  }

  try {
    await prepared.client.send(
      new PutBucketPolicyCommand({ Bucket: bucket, Policy: parsed.value }),
    );
  } catch (error) {
    return mutationFailure(
      s3MutationError(error, 'update this bucket policy'),
      prepared.scope,
    );
  }

  revalidateBuckets(bucket);
  return mutationSuccess({
    data: { bucket },
    message: 'Bucket policy saved.',
    scope: prepared.scope,
  });
}

export async function removeBucketPolicy(
  expectedScope: MutationScope,
  bucket: string,
): Promise<MutationResult<{ bucket: string }>> {
  const prepared = await prepareBucketRequest(expectedScope);
  if (!prepared.ok) return prepared.result;

  try {
    await prepared.client.send(new DeleteBucketPolicyCommand({ Bucket: bucket }));
  } catch (error) {
    return mutationFailure(
      s3MutationError(error, 'remove this bucket policy'),
      prepared.scope,
    );
  }

  revalidateBuckets(bucket);
  return mutationSuccess({
    data: { bucket },
    message: 'Bucket policy removed.',
    scope: prepared.scope,
  });
}

function lifecycleDate(value: unknown) {
  if (value instanceof Date) return value;
  if (typeof value !== 'string') return value;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date;
}

function parseLifecycleConfiguration(configuration: string):
  | {
      ok: true;
      value: {
        LifecycleConfiguration: BucketLifecycleConfiguration;
        TransitionDefaultMinimumObjectSize?: TransitionDefaultMinimumObjectSize;
      };
    }
  | { ok: false; message: string } {
  const validated = validateBucketLifecycleJson(configuration);
  if (!validated.ok) {
    return { ok: false, message: validated.errors.join(' ') };
  }

  const normalizedRules = [];
  for (const value of validated.value.Rules) {
    const rule = value as Record<string, unknown>;
    const expiration =
      rule.Expiration &&
      typeof rule.Expiration === 'object' &&
      !Array.isArray(rule.Expiration)
        ? {
            ...(rule.Expiration as Record<string, unknown>),
            ...('Date' in rule.Expiration
              ? {
                  Date: lifecycleDate(
                    (rule.Expiration as Record<string, unknown>).Date,
                  ),
                }
              : {}),
          }
        : rule.Expiration;
    const transitions = Array.isArray(rule.Transitions)
      ? rule.Transitions.map((transition) =>
          transition &&
          typeof transition === 'object' &&
          !Array.isArray(transition)
            ? {
                ...(transition as Record<string, unknown>),
                ...('Date' in transition
                  ? {
                      Date: lifecycleDate(
                        (transition as Record<string, unknown>).Date,
                      ),
                    }
                  : {}),
              }
            : transition,
        )
      : rule.Transitions;

    normalizedRules.push({ ...rule, Expiration: expiration, Transitions: transitions });
  }

  return {
    ok: true,
    value: {
      LifecycleConfiguration: {
        Rules: normalizedRules,
      } as BucketLifecycleConfiguration,
      ...(validated.value.TransitionDefaultMinimumObjectSize
        ? {
            TransitionDefaultMinimumObjectSize:
              validated.value.TransitionDefaultMinimumObjectSize,
          }
        : {}),
    },
  };
}

export async function saveBucketLifecycle(
  expectedScope: MutationScope,
  bucket: string,
  configuration: string,
): Promise<MutationResult<{ bucket: string }>> {
  const prepared = await prepareBucketRequest(expectedScope);
  if (!prepared.ok) return prepared.result;

  const parsed = parseLifecycleConfiguration(configuration);
  if (!parsed.ok) {
    return mutationFailure(
      {
        code: 'validation-failed',
        message: parsed.message,
        retryable: false,
      },
      prepared.scope,
    );
  }

  try {
    await prepared.client.send(
      new PutBucketLifecycleConfigurationCommand({
        Bucket: bucket,
        ...parsed.value,
      }),
    );
  } catch (error) {
    return mutationFailure(
      s3MutationError(error, 'update this bucket lifecycle configuration'),
      prepared.scope,
    );
  }

  revalidateBuckets(bucket);
  return mutationSuccess({
    data: { bucket },
    message: 'Bucket lifecycle configuration saved.',
    scope: prepared.scope,
  });
}

export async function removeBucketLifecycle(
  expectedScope: MutationScope,
  bucket: string,
): Promise<MutationResult<{ bucket: string }>> {
  const prepared = await prepareBucketRequest(expectedScope);
  if (!prepared.ok) return prepared.result;

  try {
    await prepared.client.send(
      new DeleteBucketLifecycleCommand({ Bucket: bucket }),
    );
  } catch (error) {
    return mutationFailure(
      s3MutationError(error, 'remove this bucket lifecycle configuration'),
      prepared.scope,
    );
  }

  revalidateBuckets(bucket);
  return mutationSuccess({
    data: { bucket },
    message: 'Bucket lifecycle configuration removed.',
    scope: prepared.scope,
  });
}

const CORS_METHODS = new Set(['GET', 'PUT', 'POST', 'DELETE', 'HEAD']);

function normalizeCorsRules(rules: BucketCorsRule[]):
  | { ok: true; value: BucketCorsRule[] }
  | { ok: false; message: string } {
  if (rules.length === 0) {
    return { ok: false, message: 'Add at least one CORS rule.' };
  }
  if (rules.length > 100) {
    return { ok: false, message: 'CORS configuration cannot exceed 100 rules.' };
  }

  const normalized = rules.map((rule, index) => ({
    id: rule.id.trim(),
    allowedHeaders: rule.allowedHeaders.map((value) => value.trim()).filter(Boolean),
    allowedMethods: Array.from(
      new Set(rule.allowedMethods.map((value) => value.trim().toUpperCase())),
    ),
    allowedOrigins: rule.allowedOrigins.map((value) => value.trim()).filter(Boolean),
    exposeHeaders: rule.exposeHeaders.map((value) => value.trim()).filter(Boolean),
    maxAgeSeconds: rule.maxAgeSeconds,
    index,
  }));

  for (const rule of normalized) {
    if (rule.allowedOrigins.length === 0) {
      return {
        ok: false,
        message: `CORS rule ${rule.index + 1} needs an allowed origin.`,
      };
    }
    if (
      rule.allowedMethods.length === 0 ||
      rule.allowedMethods.some((method) => !CORS_METHODS.has(method))
    ) {
      return {
        ok: false,
        message: `CORS rule ${rule.index + 1} needs at least one supported method.`,
      };
    }
    if (
      rule.maxAgeSeconds !== null &&
      (!Number.isInteger(rule.maxAgeSeconds) || rule.maxAgeSeconds < 0)
    ) {
      return {
        ok: false,
        message: `CORS rule ${rule.index + 1} has an invalid max age.`,
      };
    }
  }

  return {
    ok: true,
    value: normalized.map(({ index: _index, ...rule }) => rule),
  };
}

export async function saveBucketCors(
  expectedScope: MutationScope,
  bucket: string,
  rules: BucketCorsRule[],
): Promise<MutationResult<{ bucket: string }>> {
  const prepared = await prepareBucketRequest(expectedScope);
  if (!prepared.ok) return prepared.result;

  const normalized = normalizeCorsRules(rules);
  if (!normalized.ok) {
    return mutationFailure(
      {
        code: 'validation-failed',
        message: normalized.message,
        retryable: false,
      },
      prepared.scope,
    );
  }

  try {
    await prepared.client.send(
      new PutBucketCorsCommand({
        Bucket: bucket,
        CORSConfiguration: {
          CORSRules: normalized.value.map((rule) => ({
            ID: rule.id || undefined,
            AllowedHeaders:
              rule.allowedHeaders.length > 0 ? rule.allowedHeaders : undefined,
            AllowedMethods: rule.allowedMethods,
            AllowedOrigins: rule.allowedOrigins,
            ExposeHeaders:
              rule.exposeHeaders.length > 0 ? rule.exposeHeaders : undefined,
            MaxAgeSeconds: rule.maxAgeSeconds ?? undefined,
          })),
        },
      }),
    );
  } catch (error) {
    return mutationFailure(
      s3MutationError(error, 'update this bucket CORS configuration'),
      prepared.scope,
    );
  }

  revalidateBuckets(bucket);
  return mutationSuccess({
    data: { bucket },
    message: 'Bucket CORS configuration saved.',
    scope: prepared.scope,
  });
}

export async function removeBucketCors(
  expectedScope: MutationScope,
  bucket: string,
): Promise<MutationResult<{ bucket: string }>> {
  const prepared = await prepareBucketRequest(expectedScope);
  if (!prepared.ok) return prepared.result;

  try {
    await prepared.client.send(new DeleteBucketCorsCommand({ Bucket: bucket }));
  } catch (error) {
    return mutationFailure(
      s3MutationError(error, 'remove this bucket CORS configuration'),
      prepared.scope,
    );
  }

  revalidateBuckets(bucket);
  return mutationSuccess({
    data: { bucket },
    message: 'Bucket CORS configuration removed.',
    scope: prepared.scope,
  });
}

export async function updateBucketVersioning(
  expectedScope: MutationScope,
  bucket: string,
  status: Exclude<BucketVersioningState, 'Unversioned'>,
): Promise<MutationResult<{ bucket: string; status: string }>> {
  const prepared = await prepareBucketRequest(expectedScope);
  if (!prepared.ok) return prepared.result;

  if (status !== 'Enabled' && status !== 'Suspended') {
    return mutationFailure(
      {
        code: 'validation-failed',
        message: 'Choose Enabled or Suspended for bucket versioning.',
        retryable: false,
      },
      prepared.scope,
    );
  }

  try {
    await prepared.client.send(
      new PutBucketVersioningCommand({
        Bucket: bucket,
        VersioningConfiguration: { Status: status },
      }),
    );
  } catch (error) {
    return mutationFailure(
      s3MutationError(error, 'update bucket versioning'),
      prepared.scope,
    );
  }

  revalidateBuckets(bucket);
  return mutationSuccess({
    data: { bucket, status },
    message: `Bucket versioning ${status === 'Enabled' ? 'enabled' : 'suspended'}.`,
    scope: prepared.scope,
  });
}
