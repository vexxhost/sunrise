import { queryOptions } from '@tanstack/react-query';
import { listObjects, headObject } from '@/lib/s3/actions';
import { startObjectStorageCredentialRefresh } from '@/lib/s3/auth-navigation';

export function objectsQueryKey(projectId: string, regionId: string, bucket: string, prefix: string) {
  return ['s3', projectId, 'objects', regionId, bucket, prefix] as const;
}

export function objectsQueryOptions(
  scopeKey: ReturnType<typeof objectsQueryKey>,
  continuationToken?: string,
) {
  const [, , , , bucket, prefix] = scopeKey;
  return queryOptions({
    queryKey: [...scopeKey, continuationToken ?? null],
    queryFn: async () => {
      const res = await listObjects(bucket, prefix, continuationToken);
      if (!res.ok) {
        if (res.needsAuth) {
          if (typeof window !== 'undefined') {
            startObjectStorageCredentialRefresh();
          }
          throw new Error('S3 authentication required');
        }
        throw new Error(res.error);
      }
      return res;
    },
    retry: false,
  });
}

export function objectMetadataQueryOptions(
  projectId: string,
  bucket: string,
  key: string
) {
  return queryOptions({
    queryKey: ['s3', projectId, 'object', bucket, key],
    queryFn: async () => {
      const res = await headObject(bucket, key);
      if (!res.ok) {
        if (res.needsAuth) {
          if (typeof window !== 'undefined') {
            startObjectStorageCredentialRefresh();
          }
          throw new Error('S3 authentication required');
        }
        throw new Error(res.error);
      }
      return res.data;
    },
    retry: false,
  });
}
