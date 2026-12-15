import type { ReactNode } from 'react';
import bytes from 'bytes';
import type { ObjectMetadata } from '@/lib/s3/object-metadata';

function Field({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="grid gap-1 border-b py-2 last:border-b-0 sm:grid-cols-[minmax(0,200px)_minmax(0,1fr)] sm:gap-4">
      <dt className="wrap-anywhere text-sm text-muted-foreground">{label}</dt>
      <dd className="wrap-anywhere font-mono text-sm">{value ?? '-'}</dd>
    </div>
  );
}

export function ObjectMetadataDetails({
  data,
}: {
  data: ObjectMetadata;
}) {
  return (
    <>
      <dl className="rounded-md border p-4">
        <Field label="Bucket" value={data.bucket} />
        <Field label="Key" value={data.key} />
        <Field
          label="Size"
          value={
            data.size !== null
              ? `${bytes(data.size, { unitSeparator: ' ' })} (${data.size} bytes)`
              : null
          }
        />
        <Field label="Last Modified" value={data.lastModified} />
        <Field label="ETag" value={data.etag} />
        <Field label="Content-Type" value={data.contentType} />
        <Field label="Content-Encoding" value={data.contentEncoding} />
        <Field label="Content-Disposition" value={data.contentDisposition} />
        <Field label="Content-Language" value={data.contentLanguage} />
        <Field label="Cache-Control" value={data.cacheControl} />
        <Field label="Storage Class" value={data.storageClass} />
        <Field label="Version ID" value={data.versionId} />
        <Field
          label="Server-Side Encryption"
          value={data.serverSideEncryption}
        />
        <Field label="SSE-KMS Key ID" value={data.sseKmsKeyId} />
      </dl>

      {Object.keys(data.metadata).length > 0 && (
        <div>
          <h3 className="mb-2 text-sm font-semibold">User Metadata</h3>
          <dl className="rounded-md border p-4">
            {Object.entries(data.metadata).map(([key, value]) => (
              <Field key={key} label={`x-amz-meta-${key}`} value={value} />
            ))}
          </dl>
        </div>
      )}
    </>
  );
}
