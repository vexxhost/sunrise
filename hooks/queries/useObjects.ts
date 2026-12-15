import { queryOptions } from '@tanstack/react-query';
import { listObjects, headObject } from '@/lib/s3/actions';
import { startObjectStorageCredentialRefresh } from '@/lib/s3/auth-navigation';
import type { S3InventoryScope } from '@/lib/s3/inventory-scope';

export function objectsQueryKey(scope: S3InventoryScope, bucket: string, prefix: string, identityScope: string) {
  return ['s3', scope.projectId, 'objects', scope.regionId, bucket, prefix, scope.roleArn, identityScope] as const;
}

export function objectsQueryOptions(
  scopeKey: ReturnType<typeof objectsQueryKey>,
  continuationToken?: string,
) {
  const [, projectId, , regionId, bucket, prefix, roleArn] = scopeKey;
  return queryOptions({
    queryKey: [...scopeKey, continuationToken ?? null],
    queryFn: async () => {
      const res = await listObjects({ projectId, regionId, roleArn }, bucket, prefix, continuationToken);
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
  scope: S3InventoryScope,
  bucket: string,
  key: string
) {
  return queryOptions({
    queryKey: ['s3', scope.projectId, 'object', scope.regionId, scope.roleArn, bucket, key],
    queryFn: () => headObject(bucket, key, scope),
    retry: false,
  });
}
