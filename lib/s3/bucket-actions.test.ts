import {
  CreateBucketCommand,
  DeleteBucketCommand,
  GetBucketCorsCommand,
  GetBucketLifecycleConfigurationCommand,
  GetBucketLocationCommand,
  GetBucketPolicyCommand,
  GetBucketVersioningCommand,
  HeadBucketCommand,
  ListBucketsCommand,
  PutBucketCorsCommand,
  PutBucketLifecycleConfigurationCommand,
} from '@aws-sdk/client-s3';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  getS3Client: vi.fn(),
  guardMutationContext: vi.fn(),
  revalidatePath: vi.fn(),
  destroy: vi.fn(),
  removeSavedResourcePreferences: vi.fn(),
  send: vi.fn(),
}));

vi.mock('server-only', () => ({}));
vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock('@/lib/mutation-context', () => ({
  guardMutationContext: mocks.guardMutationContext,
}));
vi.mock('@/lib/s3/client', () => ({
  getS3Client: mocks.getS3Client,
  S3AuthRequiredError: class S3AuthRequiredError extends Error {},
}));
vi.mock('@/lib/resource-preference-store', () => ({
  removeSavedResourcePreferences: mocks.removeSavedResourcePreferences,
}));

import {
  createBucket,
  checkBucketDeletion,
  deleteBucket,
  getBucketSetting,
  getBucketSettings,
  saveBucketCors,
  saveBucketLifecycle,
  saveBucketPolicy,
} from '@/lib/s3/bucket-actions';
import { validateBucketName } from '@/lib/s3/bucket-validation';

const scope = { projectId: 'project-a', regionId: 'RegionOne' };

function s3Error(name: string, status: number) {
  return Object.assign(new Error(name), {
    name,
    $metadata: { httpStatusCode: status, requestId: 'tx-request-id' },
  });
}

describe('S3 bucket lifecycle actions', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.clearAllMocks();
    mocks.getS3Client.mockResolvedValue({ send: mocks.send, destroy: mocks.destroy });
    mocks.guardMutationContext.mockResolvedValue({
      ok: true,
      context: { scope },
    });
    mocks.removeSavedResourcePreferences.mockResolvedValue(0);
    mocks.send.mockResolvedValue({});
  });

  it('creates a validated bucket and refreshes affected routes', async () => {
    mocks.send.mockResolvedValueOnce({ $metadata: { requestId: 'tx-create' } });
    const result = await createBucket(scope, 'project-artifacts');

    expect(result).toMatchObject({
      ok: true,
      data: { bucket: 'project-artifacts' },
      message: 'Bucket project-artifacts was created.',
      requestId: 'tx-create',
      scope,
    });
    expect(mocks.send).toHaveBeenCalledOnce();
    expect(mocks.getS3Client).toHaveBeenCalledWith({
      allowCredentialRefresh: true,
      maxAttempts: 1,
    });
    expect(mocks.send.mock.calls[0][0]).toBeInstanceOf(CreateBucketCommand);
    expect(mocks.send.mock.calls[0][0].input).toEqual({
      Bucket: 'project-artifacts',
    });
    expect(mocks.revalidatePath.mock.calls).toEqual([
      ['/object-storage'],
      ['/object-storage/buckets'],
      ['/object-storage/buckets/project-artifacts'],
    ]);
  });

  it('rejects stale project context before acquiring an S3 client', async () => {
    mocks.guardMutationContext.mockResolvedValue({
      ok: false,
      result: {
        ok: false,
        status: 'error',
        error: {
          code: 'context-changed',
          message: 'The active project changed.',
          retryable: true,
        },
        scope,
      },
    });

    const result = await createBucket(scope, 'project-artifacts');

    expect(result).toMatchObject({
      ok: false,
      error: { code: 'context-changed' },
    });
    expect(mocks.getS3Client).not.toHaveBeenCalled();
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it('distinguishes a client preparation failure from an uncertain attempted write', async () => {
    mocks.getS3Client.mockRejectedValueOnce(new Error('Endpoint unavailable'));
    mocks.send.mockRejectedValueOnce(s3Error('RequestTimeout', 408));
    await expect(createBucket(scope, 'project-artifacts')).resolves.toMatchObject({
      ok: false,
      error: { code: 'network-error', requestAttempted: false },
    });
    expect(mocks.send).not.toHaveBeenCalled();

    const timeout = await createBucket(scope, 'project-artifacts');
    expect(timeout).toMatchObject({ ok: false, error: { code: 'network-error' } });
    if (!timeout.ok) expect(timeout.error.requestAttempted).toBeUndefined();
    expect(mocks.send).toHaveBeenCalledOnce();
  });

  it('reloads only the requested setting and keeps read retries unchanged', async () => {
    mocks.send.mockResolvedValueOnce({ Status: 'Enabled' });
    await expect(getBucketSetting(scope, 'project-artifacts', 'versioning')).resolves.toEqual({
      ok: true,
      setting: { status: 'loaded', value: 'Enabled' },
    });
    expect(mocks.send).toHaveBeenCalledExactlyOnceWith(expect.any(GetBucketVersioningCommand));
    expect(mocks.getS3Client).toHaveBeenCalledExactlyOnceWith({ allowCredentialRefresh: true });
    expect(mocks.destroy).toHaveBeenCalledOnce();
  });

  it('distinguishes an absent setting from one the role cannot read', async () => {
    mocks.send.mockRejectedValueOnce(s3Error('NoSuchBucketPolicy', 404));
    mocks.send.mockRejectedValueOnce(s3Error('AccessDenied', 403));
    await expect(getBucketSetting(scope, 'project-artifacts', 'policy')).resolves.toEqual({
      ok: true,
      setting: { status: 'not-configured' },
    });
    await expect(getBucketSetting(scope, 'project-artifacts', 'policy')).resolves.toMatchObject({
      ok: true,
      setting: { status: 'permission-denied' },
    });
    expect(mocks.send.mock.calls.every(([command]) => command instanceof GetBucketPolicyCommand)).toBe(true);
  });

  it('explains that object versions must be removed from a non-empty bucket', async () => {
    mocks.send.mockRejectedValue(s3Error('BucketNotEmpty', 409));

    const result = await deleteBucket(scope, 'project-artifacts');

    expect(result).toMatchObject({
      ok: false,
      error: {
        code: 'conflict',
        message:
          'Remove all objects and object versions before deleting this bucket.',
        requestId: 'tx-request-id',
      },
    });
    expect(mocks.send.mock.calls[0][0]).toBeInstanceOf(DeleteBucketCommand);
    expect(mocks.removeSavedResourcePreferences).not.toHaveBeenCalled();
  });

  it('removes a deleted bucket from saved resources', async () => {
    mocks.send.mockResolvedValueOnce({ $metadata: { httpStatusCode: 204, requestId: 'tx-delete' } });
    const result = await deleteBucket(scope, 'project-artifacts');

    expect(result).toMatchObject({
      ok: true,
      scope,
      requestId: 'tx-delete',
      data: { bucket: 'project-artifacts', confirmedRemoval: true },
    });
    expect(mocks.removeSavedResourcePreferences).toHaveBeenCalledWith(
      [{ kind: 'bucket', id: 'project-artifacts' }],
      scope,
    );
  });

  it('does not claim confirmed removal from a nonstandard success response', async () => {
    mocks.send.mockResolvedValueOnce({ $metadata: { httpStatusCode: 202 } });
    const result = await deleteBucket(scope, 'project-artifacts');
    expect(result).toMatchObject({
      ok: true,
      data: { bucket: 'project-artifacts' },
      message: 'Bucket deletion was accepted. Refresh to check the bucket.',
    });
    if (result.ok) expect(result.data).not.toHaveProperty('confirmedRemoval');
    expect(mocks.removeSavedResourcePreferences).not.toHaveBeenCalled();
  });

  it('keeps a successful bucket deletion successful when preference cleanup fails', async () => {
    mocks.send.mockResolvedValueOnce({ $metadata: { httpStatusCode: 204 } });
    mocks.removeSavedResourcePreferences.mockRejectedValue(
      new Error('cookie unavailable'),
    );
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    const result = await deleteBucket(scope, 'project-artifacts');

    expect(result).toMatchObject({ ok: true, status: 'success' });
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('preference-cleanup-failed'),
    );
    expect(warn.mock.calls[0]?.[0]).not.toContain('project-artifacts');
  });

  it('rejects invalid policy JSON before contacting RGW', async () => {
    const result = await saveBucketPolicy(
      scope,
      'project-artifacts',
      '{invalid',
    );

    expect(result).toMatchObject({
      ok: false,
      error: {
        code: 'validation-failed',
        message: 'Bucket policy contains invalid JSON.',
      },
    });
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it('serializes structured CORS rules into the S3 command', async () => {
    const result = await saveBucketCors(scope, 'project-artifacts', [
      {
        id: 'web-app',
        allowedHeaders: ['*'],
        allowedMethods: ['get', 'PUT'],
        allowedOrigins: ['http://localhost:9990'],
        exposeHeaders: ['ETag'],
        maxAgeSeconds: 3600,
      },
    ]);

    expect(result.ok).toBe(true);
    const command = mocks.send.mock.calls[0][0];
    expect(command).toBeInstanceOf(PutBucketCorsCommand);
    expect(command.input).toEqual({
      Bucket: 'project-artifacts',
      CORSConfiguration: {
        CORSRules: [
          {
            ID: 'web-app',
            AllowedHeaders: ['*'],
            AllowedMethods: ['GET', 'PUT'],
            AllowedOrigins: ['http://localhost:9990'],
            ExposeHeaders: ['ETag'],
            MaxAgeSeconds: 3600,
          },
        ],
      },
    });
  });

  it('validates and serializes a lifecycle configuration', async () => {
    const result = await saveBucketLifecycle(
      scope,
      'project-artifacts',
      JSON.stringify({
        TransitionDefaultMinimumObjectSize: 'varies_by_storage_class',
        Rules: [
          {
            ID: 'expire-temp',
            Status: 'Enabled',
            Prefix: 'tmp/',
            Expiration: { Days: 30 },
            Transitions: [
              {
                Date: '2027-01-01T00:00:00.000Z',
                StorageClass: 'COLD',
              },
            ],
          },
        ],
      }),
    );

    expect(result.ok).toBe(true);
    const command = mocks.send.mock.calls[0][0];
    expect(command).toBeInstanceOf(PutBucketLifecycleConfigurationCommand);
    expect(command.input).toEqual({
      Bucket: 'project-artifacts',
      TransitionDefaultMinimumObjectSize: 'varies_by_storage_class',
      LifecycleConfiguration: {
        Rules: [
          {
            ID: 'expire-temp',
            Status: 'Enabled',
            Prefix: 'tmp/',
            Expiration: { Days: 30 },
            Transitions: [
              {
                Date: new Date('2027-01-01T00:00:00.000Z'),
                StorageClass: 'COLD',
              },
            ],
          },
        ],
      },
    });
  });

  it('preserves top-level lifecycle settings when loading the editor', async () => {
    mocks.send.mockImplementation((command) => {
      if (command instanceof GetBucketLocationCommand) {
        return Promise.resolve({});
      }
      if (command instanceof GetBucketVersioningCommand) {
        return Promise.resolve({});
      }
      if (command instanceof GetBucketPolicyCommand) {
        return Promise.reject(s3Error('NoSuchBucketPolicy', 404));
      }
      if (command instanceof GetBucketCorsCommand) {
        return Promise.reject(s3Error('NoSuchCORSConfiguration', 404));
      }
      if (command instanceof GetBucketLifecycleConfigurationCommand) {
        return Promise.resolve({
          TransitionDefaultMinimumObjectSize: 'all_storage_classes_128K',
          Rules: [
            {
              ID: 'expire-temp',
              Status: 'Enabled',
              Expiration: { Days: 30 },
            },
          ],
        });
      }
      throw new Error('Unexpected command');
    });

    const result = await getBucketSettings(scope, 'project-artifacts');

    expect(result.ok).toBe(true);
    if (!result.ok || result.lifecycle.status !== 'loaded') {
      throw new Error('Expected loaded lifecycle configuration');
    }
    expect(JSON.parse(result.lifecycle.value)).toEqual({
      TransitionDefaultMinimumObjectSize: 'all_storage_classes_128K',
      Rules: [
        {
          ID: 'expire-temp',
          Status: 'Enabled',
          Expiration: { Days: 30 },
        },
      ],
    });
  });

  it('rejects lifecycle rules without an action before contacting RGW', async () => {
    const result = await saveBucketLifecycle(
      scope,
      'project-artifacts',
      JSON.stringify({
        Rules: [{ ID: 'empty-rule', Status: 'Enabled', Prefix: '' }],
      }),
    );

    expect(result).toMatchObject({
      ok: false,
      error: {
        code: 'validation-failed',
        message:
          'Rules[0].Expiration: needs at least one lifecycle action',
      },
    });
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it('keeps readable bucket settings when policy and CORS access differ', async () => {
    mocks.send.mockImplementation((command) => {
      if (command instanceof GetBucketLocationCommand) {
        return Promise.resolve({ LocationConstraint: 'default-placement' });
      }
      if (command instanceof GetBucketVersioningCommand) {
        return Promise.resolve({ Status: 'Enabled' });
      }
      if (command instanceof GetBucketPolicyCommand) {
        return Promise.reject(s3Error('AccessDenied', 403));
      }
      if (command instanceof GetBucketCorsCommand) {
        return Promise.reject(s3Error('NoSuchCORSConfiguration', 404));
      }
      if (command instanceof GetBucketLifecycleConfigurationCommand) {
        return Promise.reject(s3Error('AccessDenied', 403));
      }
      throw new Error('Unexpected command');
    });

    const result = await getBucketSettings(scope, 'project-artifacts');

    expect(result).toEqual({
      ok: true,
      bucket: 'project-artifacts',
      bucketArn: 'arn:aws:s3:::project-artifacts',
      location: { status: 'loaded', value: 'default-placement' },
      versioning: { status: 'loaded', value: 'Enabled' },
      policy: {
        status: 'permission-denied',
        message: 'Your current role cannot read the bucket policy.',
      },
      cors: { status: 'not-configured' },
      lifecycle: {
        status: 'permission-denied',
        message: 'Your current role cannot read the lifecycle configuration.',
      },
    });
  });
});

describe('S3 deletion readback', () => {
  const check = () => checkBucketDeletion(scope, 'project-artifacts');
  const owner = { ID: 'project-s3-owner' };

  beforeEach(() => {
    vi.resetAllMocks();
    mocks.getS3Client.mockResolvedValue({ send: mocks.send, destroy: mocks.destroy });
    mocks.guardMutationContext.mockResolvedValue({ ok: true, context: { scope } });
  });

  it('requires both a HEAD 404 and the end of a complete owner listing', async () => {
    mocks.send
      .mockRejectedValueOnce(s3Error('NotFound', 404))
      .mockResolvedValueOnce({ Owner: owner, Buckets: [{ Name: 'other' }], ContinuationToken: 'next' })
      .mockResolvedValueOnce({ Owner: owner, Buckets: [] });
    await expect(check()).resolves.toMatchObject({ ok: true, data: 'absent', scope });
    expect(mocks.send).toHaveBeenNthCalledWith(1, expect.any(HeadBucketCommand));
    expect(mocks.send.mock.calls[0][0].input).toEqual({ Bucket: 'project-artifacts' });
    expect(mocks.send).toHaveBeenNthCalledWith(2, expect.any(ListBucketsCommand));
    expect(mocks.send.mock.calls[2][0].input).toEqual({ ContinuationToken: 'next' });
    expect(mocks.getS3Client).toHaveBeenCalledWith({ allowCredentialRefresh: true });
    expect(mocks.removeSavedResourcePreferences).not.toHaveBeenCalled();
    expect(mocks.destroy).toHaveBeenCalledOnce();
  });

  it('confirms absence from an explicitly empty owner listing', async () => {
    mocks.send
      .mockRejectedValueOnce(s3Error('NotFound', 404))
      .mockResolvedValueOnce({ Owner: owner, Buckets: [] });
    await expect(check()).resolves.toMatchObject({ ok: true, data: 'absent' });
    expect(mocks.send).toHaveBeenCalledTimes(2);
  });

  it('stays unconfirmed when the exact name appears, even before an invalid continuation', async () => {
    mocks.send
      .mockRejectedValueOnce(s3Error('NotFound', 404))
      .mockResolvedValueOnce({
        Owner: owner,
        Buckets: [{ Name: 'project-artifacts-copy' }],
        ContinuationToken: 'next',
      })
      .mockResolvedValueOnce({
        Owner: owner,
        Buckets: [{ Name: 'project-artifacts' }],
        ContinuationToken: 'next',
      });
    await expect(check()).resolves.toMatchObject({ ok: true, data: 'present' });
    expect(mocks.send).toHaveBeenCalledTimes(3);
  });

  it('does not list or attempt removal when HEAD still finds the name', async () => {
    mocks.send.mockResolvedValueOnce({});
    await expect(check()).resolves.toMatchObject({ ok: true, data: 'present' });
    expect(mocks.send).toHaveBeenCalledExactlyOnceWith(expect.any(HeadBucketCommand));
  });

  it.each(['HEAD', 'list'])('never infers removal when the %s request is denied', async (request) => {
    if (request === 'list') mocks.send.mockRejectedValueOnce(s3Error('NotFound', 404));
    mocks.send.mockRejectedValueOnce(s3Error('AccessDenied', 403));
    await expect(check()).resolves.toMatchObject({ ok: false, error: { code: 'permission-denied' } });
    expect(mocks.send).toHaveBeenCalledTimes(request === 'list' ? 2 : 1);
  });

  it.each([
    { fault: 'missing owner', pages: [{ Buckets: [] }] },
    { fault: 'missing bucket collection', pages: [{ Owner: owner }] },
    { fault: 'blank bucket name', pages: [{ Owner: owner, Buckets: [{ Name: '' }] }] },
    { fault: 'filtered page', pages: [{ Owner: owner, Prefix: 'filtered', Buckets: [] }] },
    {
      fault: 'missing bucket collection on a continuation',
      pages: [
        { Owner: owner, Buckets: [{ Name: 'other' }], ContinuationToken: 'next' },
        { Owner: owner },
      ],
    },
    {
      fault: 'changed owner',
      pages: [
        { Owner: owner, Buckets: [], ContinuationToken: 'next' },
        { Owner: { ID: 'another-owner' }, Buckets: [] },
      ],
    },
    {
      fault: 'repeated continuation',
      pages: [
        { Owner: owner, Buckets: [], ContinuationToken: 'next' },
        { Owner: owner, Buckets: [], ContinuationToken: 'next' },
      ],
    },
    {
      fault: 'repeated bucket name',
      pages: [
        { Owner: owner, Buckets: [{ Name: 'other' }], ContinuationToken: 'next' },
        { Owner: owner, Buckets: [{ Name: 'other' }] },
      ],
    },
  ])('does not confirm absence on $fault', async ({ pages }) => {
    mocks.send.mockRejectedValueOnce(s3Error('NotFound', 404));
    for (const page of pages) mocks.send.mockResolvedValueOnce(page);
    await expect(check()).resolves.toMatchObject({ ok: false, error: { code: 'invalid-response' } });
    expect(mocks.send).toHaveBeenCalledTimes(pages.length + 1);
    expect(mocks.send.mock.calls.every(([command]) =>
      command instanceof HeadBucketCommand || command instanceof ListBucketsCommand)).toBe(true);
  });

  it.each([true, false])('requires completion within 20 list pages (complete: %s)', async (complete) => {
    mocks.send.mockRejectedValueOnce(s3Error('NotFound', 404));
    for (let page = 1; page <= 20; page++) {
      mocks.send.mockResolvedValueOnce({
        Owner: owner,
        Buckets: [],
        ContinuationToken: complete && page === 20 ? undefined : String(page),
      });
    }

    await expect(check()).resolves.toMatchObject(
      complete
        ? { ok: true, data: 'absent' }
        : { ok: false, error: { code: 'invalid-response' } },
    );
    expect(mocks.send).toHaveBeenCalledTimes(21);
    expect(mocks.destroy).toHaveBeenCalledOnce();
  });

  it('rejects a stale project or region before attempting readback', async () => {
    mocks.guardMutationContext.mockResolvedValueOnce({
      ok: false,
      result: { ok: false, status: 'error', error: { code: 'context-changed' } },
    });
    await expect(check()).resolves.toMatchObject({ ok: false, error: { code: 'context-changed' } });
    expect(mocks.guardMutationContext).toHaveBeenCalledWith(scope, { requireProjectToken: false });
    expect(mocks.send).not.toHaveBeenCalled();
  });
});

describe('bucket name validation', () => {
  it('accepts standard S3 bucket names', () => {
    expect(validateBucketName('project-artifacts.2026')).toBeNull();
  });

  it.each([
    ['AB', 'between 3 and 63'],
    ['Project_Data', 'lowercase letters'],
    ['project..data', 'cannot be adjacent'],
    ['192.168.1.20', 'IP address format'],
  ])('rejects %s', (name, message) => {
    expect(validateBucketName(name)).toContain(message);
  });
});
