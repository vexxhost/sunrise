import { QueryClient, QueryObserver } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ListObjectsResult } from '@/lib/s3/actions';

const mocks = vi.hoisted(() => ({ listObjects: vi.fn() }));
vi.mock('@/lib/s3/actions', () => ({ listObjects: mocks.listObjects, headObject: vi.fn() }));

import { objectsQueryKey, objectsQueryOptions, refreshFirstObjectPage } from './useObjects';

const scope = { projectId: 'project', regionId: 'RegionOne', roleArn: 'arn:aws:iam::RGW:role/Writer' };
const key = objectsQueryKey(scope, 'bucket', '/images//', 'identity');
const readId = 'failed-server-read';
const listing: ListObjectsResult = {
  ok: true, bucket: 'bucket', prefix: '/images//', delimiter: '/',
  objects: [], folders: [{ prefix: '/images//new/' }],
  isTruncated: false, nextContinuationToken: null,
};

describe('refreshFirstObjectPage', () => {
  beforeEach(() => vi.resetAllMocks());

  it('fetches the disabled first page using its server-read identity', async () => {
    const client = new QueryClient();
    const first = objectsQueryOptions(key, undefined, readId);
    const observer = new QueryObserver(client, {
      ...first, enabled: (query) => query.state.data !== undefined,
    });
    const stop = observer.subscribe(() => {});
    try {
      expect(observer.getCurrentResult().fetchStatus).toBe('idle');
      expect(mocks.listObjects).not.toHaveBeenCalled();

      mocks.listObjects.mockResolvedValueOnce(listing);
      await expect(refreshFirstObjectPage(client, key, readId)).resolves.toEqual(listing);
      expect(observer.getCurrentResult().data).toEqual(listing);
      expect(mocks.listObjects).toHaveBeenCalledExactlyOnceWith(scope, 'bucket', '/images//', undefined);
      expect(client.getQueryData(objectsQueryOptions(key).queryKey)).toBeUndefined();
    } finally {
      stop();
      client.clear();
    }
  });

  it('invalidates old cursors without fetching them and reports a first-page refresh failure', async () => {
    const client = new QueryClient();
    const otherPage = objectsQueryOptions(key, 'opaque-cursor');
    client.setQueryData(otherPage.queryKey, listing);
    const observer = new QueryObserver(client, { ...otherPage, staleTime: Infinity });
    const stop = observer.subscribe(() => {});
    try {
      mocks.listObjects.mockResolvedValueOnce({ ok: false, needsAuth: false, error: 'Listing unavailable' });
      await expect(refreshFirstObjectPage(client, key, readId)).rejects.toThrow('Listing unavailable');
      expect(client.getQueryState(otherPage.queryKey)?.isInvalidated).toBe(true);
      expect(mocks.listObjects).toHaveBeenCalledExactlyOnceWith(scope, 'bucket', '/images//', undefined);
    } finally {
      stop();
      client.clear();
    }
  });
});
