import "server-only";

import { createHash } from "node:crypto";
import { getSession } from "@/lib/session";
import { s3BrowserStorageIdentityScope } from "@/lib/s3/browser-storage-scope";
import type { S3InventoryScope } from "@/lib/s3/inventory-scope";
import { S3_PROXY_DOWNLOAD_SCOPE_PARAM } from "@/lib/s3/proxy-download";
import { s3SessionInventoryScope } from "@/lib/s3/session-scope";

export function s3ProxyDownloadScopeStamp(scope: S3InventoryScope, identityScope: string) {
  // This is a context check, not a credential. The route still authorizes
  // downloads with the browser's current session and RGW policy.
  return createHash("sha256")
    .update(JSON.stringify([identityScope, scope.projectId, scope.regionId, scope.roleArn]))
    .digest("base64url");
}

export async function guardS3ProxyDownloadScope(url: URL) {
  const stamp = url.searchParams.get(S3_PROXY_DOWNLOAD_SCOPE_PARAM);
  if (!stamp || !/^[A-Za-z0-9_-]{43}$/.test(stamp)) {
    return { ok: false as const, problem: "scope-required" as const };
  }
  const session = await getSession();
  const scope = s3SessionInventoryScope(session);
  if (!scope.projectId || !scope.regionId || !scope.roleArn ||
      stamp !== s3ProxyDownloadScopeStamp(scope, s3BrowserStorageIdentityScope(session))) {
    return { ok: false as const, problem: "scope-changed" as const };
  }
  return { ok: true as const, scope };
}
