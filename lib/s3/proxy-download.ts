export const S3_PROXY_DOWNLOAD_SCOPE_PARAM = "scope";

export const S3_PROXY_DOWNLOAD_SCOPE_PROBLEMS = {
  "scope-required": {
    status: 400,
    message: "Download not started. Reload the object list and select the objects again.",
  },
  "scope-changed": {
    status: 409,
    message: "Download not started because the active Object Storage scope changed. Reload the object list and select the objects again.",
  },
} as const;

export function proxyObjectDownloadHref(bucket: string, key: string, scopeStamp: string) {
  const query = new URLSearchParams({ key, [S3_PROXY_DOWNLOAD_SCOPE_PARAM]: scopeStamp });
  return `/object-storage/buckets/${encodeURIComponent(bucket)}/download?${query}`;
}
