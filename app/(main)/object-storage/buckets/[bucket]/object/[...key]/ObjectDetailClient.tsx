'use client';

import { useQuery } from '@tanstack/react-query';
import { useRouter } from 'next/navigation';
import { useEffect } from 'react';
import { ObjectMetadataPanel } from '@/components/object-storage/ObjectMetadataPanel';
import { ObjectPathBreadcrumbs } from '@/components/object-storage/ObjectPathBreadcrumbs';
import { objectMetadataQueryOptions } from '@/hooks/queries/useObjects';
import { resourceRecoveryPath } from '@/lib/resource-recovery';
import { startObjectStorageCredentialRefresh } from '@/lib/s3/auth-navigation';
import type { S3InventoryScope } from '@/lib/s3/inventory-scope';

interface ObjectDetailClientProps {
  scope: S3InventoryScope;
  bucket: string;
  objectKey: string;
}

export function ObjectDetailClient({
  scope,
  bucket,
  objectKey,
}: ObjectDetailClientProps) {
  const router = useRouter();
  const { data, isError, isFetching, refetch } = useQuery(
    objectMetadataQueryOptions(scope, bucket, objectKey)
  );
  const result = isError ? ({ status: 'unavailable' } as const) : data;
  const status = result?.status;
  useEffect(() => {
    if (status === 'needs-auth') {
      startObjectStorageCredentialRefresh();
    } else if (status === 'missing') {
      router.replace(resourceRecoveryPath({
        kind: 'object',
        id: objectKey,
        parentId: bucket,
      }));
    }
  }, [bucket, objectKey, router, status]);

  // Build breadcrumb segments from key
  const segments = objectKey.split('/').filter((s) => s.length > 0);
  const fileName = segments[segments.length - 1] ?? objectKey;

  return (
    <div className="space-y-4">
      <ObjectPathBreadcrumbs
        bucket={bucket}
        mode="proxy"
        prefix={objectKey.slice(0, objectKey.lastIndexOf("/") + 1)}
        objectName={fileName}
      />

      <div>
        <h2 className="text-xl font-semibold mb-1 break-all">{fileName}</h2>
        <p className="text-sm text-muted-foreground font-mono break-all">{objectKey}</p>
      </div>

      <ObjectMetadataPanel
        result={result}
        refreshing={isFetching}
        onRefresh={refetch}
      />
    </div>
  );
}
