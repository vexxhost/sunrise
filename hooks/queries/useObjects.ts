import { queryOptions, type QueryClient } from '@tanstack/react-query';
import { listObjects, headObject } from '@/lib/s3/actions';
import { startObjectStorageCredentialRefresh } from '@/lib/s3/auth-navigation';
import type { S3InventoryScope } from '@/lib/s3/inventory-scope';

export function objectsQueryKey(scope: S3InventoryScope, bucket: string, prefix: string, identityScope: string) {
  return ['s3', scope.projectId, 'objects', scope.regionId, bucket, prefix, scope.roleArn, identityScope] as const;
}

export function objectsQueryOptions(
  scopeKey: ReturnType<typeof objectsQueryKey>,
  continuationToken?: string,
  readId?: string,
) {
  const [, projectId, , regionId, bucket, prefix, roleArn] = scopeKey;
  return queryOptions({
    queryKey: [...scopeKey, continuationToken ?? null, ...(readId ? [readId] : [])],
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

export async function refreshFirstObjectPage(
  queryClient: QueryClient,
  scopeKey: ReturnType<typeof objectsQueryKey>,
  readId?: string,
) {
  // Invalidate cached cursors without fetching the page we are leaving.
  await queryClient.invalidateQueries({ queryKey: scopeKey, refetchType: 'none' });
  // An initial server error leaves the first-page observer disabled until it has data.
  return queryClient.fetchQuery(objectsQueryOptions(scopeKey, undefined, readId));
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
