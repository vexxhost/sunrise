'use client';

import { useSuspenseQuery } from '@tanstack/react-query';
import { ObjectMetadataDetails } from '@/components/ObjectMetadataDetails';
import { ObjectPathBreadcrumbs } from '@/components/object-storage/ObjectPathBreadcrumbs';
import { objectMetadataQueryOptions } from '@/hooks/queries/useObjects';

interface ObjectDetailClientProps {
  activeProjectId: string;
  bucket: string;
  objectKey: string;
}

export function ObjectDetailClient({
  activeProjectId,
  bucket,
  objectKey,
}: ObjectDetailClientProps) {
  const { data } = useSuspenseQuery(
    objectMetadataQueryOptions(activeProjectId, bucket, objectKey)
  );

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

      <ObjectMetadataDetails data={data} />
    </div>
  );
}
