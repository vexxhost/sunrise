import "server-only";

import { S3_PROXY_DOWNLOAD_SCOPE_PARAM } from "@/lib/s3/proxy-download";
import { guardS3ProxyScope } from "@/lib/s3/proxy-scope";

export function guardS3ProxyDownloadScope(url: URL) {
  return guardS3ProxyScope(url.searchParams.get(S3_PROXY_DOWNLOAD_SCOPE_PARAM));
}
