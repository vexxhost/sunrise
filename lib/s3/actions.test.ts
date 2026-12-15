import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PutObjectCommand } from '@aws-sdk/client-s3';

const mocks = vi.hoisted(() => ({
  getS3Client: vi.fn(),
  getSession: vi.fn(),
  guardMutationContext: vi.fn(),
  send: vi.fn(),
  destroy: vi.fn(),
}));

vi.mock('server-only', () => ({}));
vi.mock('@/lib/s3/client', () => ({
  getS3Client: mocks.getS3Client,
  S3AuthRequiredError: class S3AuthRequiredError extends Error {},
}));
vi.mock('@/lib/mutation-context', () => ({ guardMutationContext: mocks.guardMutationContext }));
vi.mock(import('@/lib/session'), async (original) => ({ ...await original(), getSession: mocks.getSession }));

import {
  calculateSelectionSize,
  createFolder,
  getBucketInfo,
  headObject,
  headObjectForRender,
  listBuckets,
  listBucketsForRender,
  listObjects,
  listObjectsForRender,
  removeSelection,
} from '@/lib/s3/actions';
import { s3BrowserStorageIdentityScope } from '@/lib/s3/browser-storage-scope';
import { S3AuthRequiredError } from '@/lib/s3/client';
import { S3InventoryScopeError } from '@/lib/s3/inventory-scope';
import { S3_OBJECT_PAGE_SIZE } from '@/lib/s3/object-pagination';
import { s3ProxyScopeStamp } from '@/lib/s3/proxy-scope';

describe('S3 read actions', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.clearAllMocks();
    mocks.getS3Client.mockResolvedValue({ send: mocks.send, destroy: mocks.destroy });
  });

  it('reports an inventory scope change without sending a bucket request', async () => {
    const scope = { projectId: 'project', regionId: 'RegionOne', roleArn: 'role-arn' };
    mocks.getS3Client.mockRejectedValue(new S3InventoryScopeError('Scope changed.'));

    await expect(listBuckets(scope)).resolves.toEqual({
      ok: false,
      needsAuth: false,
      error: 'Scope changed.',
      scopeChanged: true,
    });
    expect(mocks.getS3Client).toHaveBeenCalledWith({
      allowCredentialRefresh: true,
      expectedScope: scope,
    });
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it('returns an authoritative empty bucket list and closes the client', async () => {
    mocks.send.mockResolvedValue({ Buckets: [], Owner: { ID: 'fixture-owner' } });

    await expect(listBucketsForRender()).resolves.toMatchObject({
      ok: true,
      buckets: [],
      owner: { id: 'fixture-owner' },
    });
    expect(mocks.getS3Client).toHaveBeenCalledWith({ allowCredentialRefresh: false });
    expect(mocks.destroy).toHaveBeenCalledOnce();
  });

  it('reads all bucket pages with the returned opaque token', async () => {
    mocks.send
      .mockResolvedValueOnce({
        Buckets: [{ Name: 'first', CreationDate: new Date('2026-06-01T10:00:00Z') }],
        Owner: { ID: 'fixture-owner' },
        ContinuationToken: 'next/+ token=',
      })
      .mockResolvedValueOnce({
        Buckets: [{ Name: 'second' }],
        Owner: { ID: 'fixture-owner' },
      });

    await expect(listBucketsForRender()).resolves.toMatchObject({
      ok: true,
      buckets: [
        { name: 'first', creationDate: '2026-06-01T10:00:00.000Z' },
        { name: 'second', creationDate: null },
      ],
    });
    expect(mocks.send.mock.calls.map(([command]) => command.input)).toEqual([
      {}, { ContinuationToken: 'next/+ token=' },
    ]);
    expect(mocks.destroy).toHaveBeenCalledOnce();
  });

  it.each([
    { Buckets: [{ Name: 'second' }], Owner: { ID: 'fixture-owner' }, ContinuationToken: 'next' },
    { Buckets: [{ Name: 'second' }], Owner: { ID: 'another-owner' } },
    { Buckets: [{ Name: 'second' }], Owner: { ID: 'fixture-owner' }, Prefix: 'unexpected' },
    { Buckets: [{ Name: 'first' }], Owner: { ID: 'fixture-owner' } },
    { Buckets: [{}], Owner: { ID: 'fixture-owner' } },
    { Owner: { ID: 'fixture-owner' } },
    { Buckets: [] },
  ])('does not expose partial bucket counts for an invalid continuation: %j', async (page) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    mocks.send.mockResolvedValueOnce({
      Buckets: [{ Name: 'first' }],
      Owner: { ID: 'fixture-owner' },
      ContinuationToken: 'next',
    }).mockResolvedValueOnce(page);

    await expect(listBucketsForRender()).resolves.toEqual({
      ok: false,
      needsAuth: false,
      error: 'Object Storage did not return a complete bucket list.',
    });
    expect(mocks.send).toHaveBeenCalledTimes(2);
    expect(mocks.destroy).toHaveBeenCalledOnce();
  });

  it('does not treat a denied continuation as a complete bucket list', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    mocks.send.mockResolvedValueOnce({
      Buckets: [{ Name: 'first' }],
      Owner: { ID: 'fixture-owner' },
      ContinuationToken: 'next',
    }).mockRejectedValueOnce(Object.assign(new Error('Forbidden'), {
      name: 'AccessDenied',
      $metadata: { httpStatusCode: 403 },
    }));

    await expect(listBucketsForRender()).resolves.toMatchObject({
      ok: true,
      accessDenied: true,
      buckets: [],
    });
    expect(mocks.destroy).toHaveBeenCalledOnce();
  });

  it('continues a proxy listing with the same bucket, prefix, and delimiter', async () => {
    const scope = { projectId: 'project', regionId: 'RegionOne', roleArn: 'role-arn' };
    mocks.send.mockResolvedValue({
      IsTruncated: true,
      NextContinuationToken: 'next/+ token',
      Contents: [{ Key: 'archive/' }, { Key: 'archive/readme.txt', Size: 42 }],
      CommonPrefixes: [{ Prefix: 'archive/nested/' }],
    });

    await expect(listObjects(scope, 'test-bucket', 'archive/', 'opaque/+ token')).resolves.toMatchObject({
      ok: true,
      objects: [{ key: 'archive/readme.txt', size: 42 }],
      folders: [{ prefix: 'archive/nested/' }],
      isTruncated: true,
      nextContinuationToken: 'next/+ token',
    });
    expect(mocks.send.mock.calls[0][0].input).toEqual({
      Bucket: 'test-bucket',
      Prefix: 'archive/',
      Delimiter: '/',
      ContinuationToken: 'opaque/+ token',
      MaxKeys: S3_OBJECT_PAGE_SIZE,
    });
    expect(mocks.getS3Client).toHaveBeenCalledWith({ allowCredentialRefresh: true, expectedScope: scope });
    expect(mocks.destroy).toHaveBeenCalledOnce();
  });

  it('does not use an old page cursor against a different role', async () => {
    const scope = { projectId: 'project', regionId: 'RegionOne', roleArn: 'role-arn' };
    mocks.getS3Client.mockRejectedValueOnce(new S3InventoryScopeError());
    await expect(listObjects(scope, 'bucket', 'archive/', 'old-cursor')).resolves.toMatchObject({
      ok: false, needsAuth: false, error: expect.stringContaining('scope changed'),
    });
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it('returns an expected not-found state without logging an application error', async () => {
    const error = Object.assign(new Error('UnknownError'), {
      name: 'NoSuchBucket',
      $metadata: { httpStatusCode: 404 },
    });
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    mocks.send.mockRejectedValue(error);

    const scope = { projectId: 'project', regionId: 'RegionOne', roleArn: 'role-arn' };
    const result = await listObjectsForRender(scope, 'missing-bucket');

    expect(result).toEqual({
      ok: false,
      needsAuth: false,
      notFound: true,
      error: 'Bucket could not be found or accessed.',
    });
    expect(consoleError).not.toHaveBeenCalled();
  });

  it('returns an expected missing-object state without logging an SDK error', async () => {
    const error = Object.assign(new Error('UnknownError'), {
      name: 'NotFound',
      $metadata: { httpStatusCode: 404 },
    });
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    mocks.send.mockRejectedValue(error);

    const result = await headObjectForRender('bucket', 'removed.txt');

    expect(result).toEqual({ status: 'missing' });
    expect(consoleError).not.toHaveBeenCalled();
    expect(mocks.destroy).toHaveBeenCalledOnce();
  });

  it('distinguishes a forbidden HEAD from missing metadata without returning upstream details', async () => {
    mocks.send.mockRejectedValueOnce(Object.assign(new Error('private upstream detail'), {
      name: 'UnknownError',
      $metadata: { httpStatusCode: 403 },
    }));
    await expect(headObjectForRender('bucket', 'exact%20/name')).resolves.toEqual({
      status: 'denied',
    });
    expect(mocks.destroy).toHaveBeenCalledOnce();
  });

  it('re-reads the exact key in the same project, region and role', async () => {
    const scope = { projectId: 'project', regionId: 'RegionOne', roleArn: 'role-arn' };
    const key = 'archive/10% #1.txt';
    mocks.send.mockResolvedValueOnce({ ContentLength: 0, ContentType: 'text/plain' });
    await expect(headObject('bucket', key, scope)).resolves.toMatchObject({
      status: 'ready',
      data: { key, size: 0, contentType: 'text/plain' },
    });
    expect(mocks.getS3Client).toHaveBeenCalledWith({
      allowCredentialRefresh: true,
      expectedScope: scope,
    });
    expect(mocks.send.mock.calls[0][0].input).toEqual({ Bucket: 'bucket', Key: key });
    expect(mocks.destroy).toHaveBeenCalledOnce();
  });

  it('does not send a metadata read when the active scope changed', async () => {
    mocks.getS3Client.mockRejectedValueOnce(new S3InventoryScopeError('Scope changed.'));
    await expect(headObject('bucket', 'name', {
      projectId: 'project',
      regionId: 'RegionOne',
      roleArn: 'role-arn',
    })).resolves.toEqual({ status: 'unavailable' });
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it('calculates size in the expected scope and destroys the proxy client', async () => {
    const scope = { projectId: 'project', regionId: 'RegionOne', roleArn: 'role-arn' };
    mocks.send.mockResolvedValueOnce({ IsTruncated: false, Contents: [{ Key: '/exact//file', Size: 0 }] });
    await expect(calculateSelectionSize('bucket', [{ kind: 'folder', fullPath: '/exact//' }], scope))
      .resolves.toEqual({ ok: true, size: { totalBytes: 0, objectCount: 1, folderCount: 1 } });
    expect(mocks.getS3Client).toHaveBeenCalledWith({ allowCredentialRefresh: true, expectedScope: scope });
    expect(mocks.send.mock.calls[0][0].input).toMatchObject({ Bucket: 'bucket', Prefix: '/exact//' });
    expect(mocks.destroy).toHaveBeenCalledOnce();
  });

  it('closes the client when size metadata is incomplete', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const scope = { projectId: 'project', regionId: 'RegionOne', roleArn: 'role-arn' };
    mocks.send.mockResolvedValueOnce({});
    await expect(calculateSelectionSize('bucket', [{ kind: 'object', fullPath: 'file.txt', size: null }], scope))
      .resolves.toEqual({ ok: false, problem: 'incomplete' });
    expect(mocks.destroy).toHaveBeenCalledOnce();
  });

  it('does not calculate size using a different project, region or role', async () => {
    const scope = { projectId: 'project', regionId: 'RegionOne', roleArn: 'role-arn' };
    mocks.getS3Client.mockRejectedValueOnce(new S3InventoryScopeError('Scope changed.'));
    await expect(calculateSelectionSize('bucket', [{ kind: 'folder', fullPath: 'files/' }], scope))
      .resolves.toEqual({ ok: false, problem: 'scope-changed' });
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it('rejects a size calculation beyond the page selection limit before creating a client', async () => {
    const scope = { projectId: 'project', regionId: 'RegionOne', roleArn: 'role-arn' };
    const entries = Array.from({ length: S3_OBJECT_PAGE_SIZE + 1 }, (_, i) => ({ kind: 'object', fullPath: `${i}`, size: 0 }));
    await expect(calculateSelectionSize('bucket', entries, scope)).resolves.toEqual({ ok: false, problem: 'too-large' });
    expect(mocks.getS3Client).not.toHaveBeenCalled();
  });

  it('does not log successful read operations or resource names', async () => {
    const consoleLog = vi.spyOn(console, 'log').mockImplementation(() => {});
    mocks.send.mockResolvedValue({ Buckets: [], Owner: { ID: 'fixture-owner' } });

    await listBucketsForRender();
    await listObjectsForRender({ projectId: 'project', regionId: 'RegionOne', roleArn: 'role-arn' }, 'private-bucket');
    await headObjectForRender('private-bucket', 'private-object.txt');
    await getBucketInfo('private-bucket');

    expect(consoleLog).not.toHaveBeenCalled();
  });
});

describe('S3 createFolder', () => {
  const scope = { projectId: 'projecta', regionId: 'RegionOne', roleArn: 'arn:aws:iam::RGW:role/Writer' };
  const session = { ...scope, s3ProjectRoles: { projecta: scope.roleArn }, sessionId: 'folder-session' };
  const stamp = s3ProxyScopeStamp(scope, s3BrowserStorageIdentityScope(session));
  const bucket = 'same-named-bucket';
  const prefix = '/images//';
  const name = '  Q1//caf\u00e9 # %/  ';
  const key = '/images//Q1//caf\u00e9 # %/';
  const scopeFailure = {
    ok: false, needsAuth: false, error: expect.stringContaining('Folder not created. The active Object Storage scope changed.'),
  };

  beforeEach(() => {
    vi.restoreAllMocks();
    vi.resetAllMocks();
    mocks.getSession.mockResolvedValue(session);
    mocks.getS3Client.mockResolvedValue({ send: mocks.send, destroy: mocks.destroy });
  });

  it('creates exactly the zero-byte folder marker in the validated scope and destroys the client', async () => {
    await expect(createFolder(stamp, bucket, prefix, name)).resolves.toEqual({ ok: true, key });
    expect(mocks.getS3Client).toHaveBeenCalledExactlyOnceWith({
      allowCredentialRefresh: true, expectedScope: scope, maxAttempts: 1,
    });
    expect(mocks.send).toHaveBeenCalledExactlyOnceWith(expect.any(PutObjectCommand));
    expect(mocks.send.mock.calls[0][0].input).toEqual({
      Bucket: bucket, Key: key, Body: new Uint8Array(0), IfNoneMatch: '*',
    });
    expect(mocks.destroy).toHaveBeenCalledOnce();
  });

  it('reports an existing folder path without retrying or overwriting', async () => {
    mocks.send.mockRejectedValueOnce({ $metadata: { httpStatusCode: 412 } });
    await expect(createFolder(stamp, bucket, prefix, name)).resolves.toEqual({
      ok: false, needsAuth: false, error: 'A folder or object already exists at that path. Nothing was overwritten.',
    });
    expect(mocks.send).toHaveBeenCalledExactlyOnceWith(expect.any(PutObjectCommand));
    expect(mocks.destroy).toHaveBeenCalledOnce();
  });

  it.each([
    { projectId: 'projectb', s3ProjectRoles: { projectb: scope.roleArn } },
    { regionId: 'RegionTwo' },
    { s3ProjectRoles: { projecta: 'arn:aws:iam::RGW:role/Other' } },
    { sessionId: 'different-identity' },
  ])('does not open a client for a stale folder draft: %j', async (changed) => {
    mocks.getSession.mockResolvedValue({ ...session, ...changed });
    await expect(createFolder(stamp, bucket, prefix, name)).resolves.toEqual(scopeFailure);
    expect(mocks.getS3Client).not.toHaveBeenCalled();
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it.each(['', 'projecta'])('rejects a missing or unscoped stamp %j', async (oldScope) => {
    await expect(createFolder(oldScope, bucket, prefix, name)).resolves.toEqual(scopeFailure);
    expect(mocks.getSession).not.toHaveBeenCalled();
    expect(mocks.getS3Client).not.toHaveBeenCalled();
  });

  it('rejects invalid keys before opening the client', async () => {
    await expect(createFolder(stamp, bucket, prefix, '../wrong')).resolves.toMatchObject({
      ok: false, needsAuth: false, error: expect.stringContaining('object key'),
    });
    expect(mocks.getS3Client).not.toHaveBeenCalled();
  });

  it('does not write or start credential recovery when the role changes during credential refresh', async () => {
    mocks.getS3Client.mockRejectedValueOnce(new S3InventoryScopeError());
    await expect(createFolder(stamp, bucket, prefix, name)).resolves.toEqual(scopeFailure);
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it('still offers credential renewal for the original scope', async () => {
    mocks.getS3Client.mockRejectedValueOnce(new S3AuthRequiredError());
    await expect(createFolder(stamp, bucket, prefix, name)).resolves.toEqual({ ok: false, needsAuth: true });
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it('destroys the client if RGW rejects the marker', async () => {
    mocks.send.mockRejectedValueOnce(new Error('Fixture permission denied'));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await expect(createFolder(stamp, bucket, prefix, name)).resolves.toMatchObject({ ok: false, needsAuth: false });
    expect(mocks.destroy).toHaveBeenCalledOnce();
  });
});

describe('S3 removeSelection', () => {
  const scope = { projectId: 'project', regionId: 'RegionOne', roleArn: 'role-arn' };
  const folder = { kind: 'folder', fullPath: '/images//' };

  beforeEach(() => {
    vi.restoreAllMocks();
    vi.resetAllMocks();
    mocks.guardMutationContext.mockResolvedValue({ ok: true });
    mocks.getS3Client.mockResolvedValue({ send: mocks.send, destroy: mocks.destroy });
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  it('does not open a write client or issue a delete after an incomplete page', async () => {
    mocks.send.mockResolvedValueOnce({ IsTruncated: true, NextContinuationToken: 'next', Contents: [{ Key: '/images//first' }] })
      .mockResolvedValueOnce({ IsTruncated: true, Contents: [{ Key: '/images//second' }] });
    await expect(removeSelection(scope, 'bucket', [folder])).resolves.toEqual({
      ok: false, needsAuth: false,
      error: 'Object Storage did not return a complete, usable list of objects to remove. No objects were removed.',
    });
    expect(mocks.getS3Client).toHaveBeenCalledOnce();
    expect(mocks.send.mock.calls.map(([command]) => command.constructor.name))
      .toEqual(['ListObjectsV2Command', 'ListObjectsV2Command']);
    expect(mocks.destroy).toHaveBeenCalledOnce();
  });

  it('does not create a delete marker when a complete listing is empty', async () => {
    mocks.send.mockResolvedValueOnce({ IsTruncated: false, KeyCount: 0 });
    await expect(removeSelection(scope, 'bucket', [folder])).resolves.toEqual({ ok: true, deleted: 0, errors: [] });
    expect(mocks.getS3Client).toHaveBeenCalledOnce();
    expect(mocks.send).toHaveBeenCalledOnce();
    expect(mocks.destroy).toHaveBeenCalledOnce();
  });

  it('writes only the validated exact keys using the same scope and a no-retry client', async () => {
    const key = '/images//literal% #.txt';
    const write = vi.fn().mockResolvedValue({ Deleted: [{ Key: key }] });
    const destroyWriter = vi.fn();
    mocks.getS3Client
      .mockResolvedValueOnce({ send: mocks.send, destroy: mocks.destroy })
      .mockResolvedValueOnce({ send: write, destroy: destroyWriter });
    mocks.send.mockResolvedValueOnce({ IsTruncated: false, Contents: [{ Key: key }] });
    await expect(removeSelection(scope, 'bucket', [folder])).resolves.toEqual({ ok: true, deleted: 1, errors: [] });
    expect(mocks.getS3Client.mock.calls).toEqual([
      [{ allowCredentialRefresh: true, expectedScope: scope }],
      [{ allowCredentialRefresh: true, expectedScope: scope, maxAttempts: 1 }],
    ]);
    expect(mocks.send.mock.calls[0][0].input.Prefix).toBe(folder.fullPath);
    expect(write.mock.calls[0][0].input.Delete).toEqual({ Objects: [{ Key: key }], Quiet: false });
    expect(mocks.destroy).toHaveBeenCalledOnce();
    expect(destroyWriter).toHaveBeenCalledOnce();
  });

  it('stops if scope validation fails between planning and opening the write client', async () => {
    mocks.getS3Client
      .mockResolvedValueOnce({ send: mocks.send, destroy: mocks.destroy })
      .mockRejectedValueOnce(new S3InventoryScopeError('Scope changed.'));
    mocks.send.mockResolvedValueOnce({ IsTruncated: false, Contents: [{ Key: '/images//one' }] });
    await expect(removeSelection(scope, 'bucket', [folder])).resolves.toMatchObject({
      ok: false, needsAuth: false,
      error: expect.stringContaining('The active Object Storage scope changed.'),
    });
    expect(mocks.send).toHaveBeenCalledOnce();
    expect(mocks.destroy).toHaveBeenCalledOnce();
  });
});
