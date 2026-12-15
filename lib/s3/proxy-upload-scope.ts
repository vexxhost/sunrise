import type { S3InventoryScope } from "@/lib/s3/inventory-scope";

export const S3_PROXY_UPLOAD_SCOPE_CHANGED = "context-changed";
export const S3_PROXY_UPLOAD_SCOPE_MESSAGE =
  "The active Object Storage project, region, or role changed. Return to the original scope to continue the upload.";

const scopeHeaders = {
  projectId: "X-Sunrise-Project-Id",
  regionId: "X-Sunrise-Region-Id",
  roleArn: "X-Sunrise-S3-Role-Arn",
} as const;

export function s3ProxyUploadScopeHeaders(scope: S3InventoryScope) {
  return {
    [scopeHeaders.projectId]: scope.projectId,
    [scopeHeaders.regionId]: scope.regionId,
    [scopeHeaders.roleArn]: scope.roleArn,
  };
}

export function readS3ProxyUploadScope(headers: Headers): S3InventoryScope | null {
  const projectId = headers.get(scopeHeaders.projectId);
  const regionId = headers.get(scopeHeaders.regionId);
  const roleArn = headers.get(scopeHeaders.roleArn);
  return projectId && regionId && roleArn ? { projectId, regionId, roleArn } : null;
}
