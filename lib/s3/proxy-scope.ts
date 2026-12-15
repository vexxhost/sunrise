import "server-only";

import { createHash } from "node:crypto";
import { getSession } from "@/lib/session";
import { s3BrowserStorageIdentityScope } from "@/lib/s3/browser-storage-scope";
import type { S3InventoryScope } from "@/lib/s3/inventory-scope";
import { s3SessionInventoryScope } from "@/lib/s3/session-scope";

export function s3ProxyScopeStamp(scope: S3InventoryScope, identityScope: string) {
  // This is a context check, not a credential. RGW still authorizes each operation.
  return createHash("sha256")
    .update(JSON.stringify([identityScope, scope.projectId, scope.regionId, scope.roleArn]))
    .digest("base64url");
}

export async function guardS3ProxyScope(stamp: unknown) {
  if (typeof stamp !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(stamp)) {
    return { ok: false as const, problem: "scope-required" as const };
  }
  const session = await getSession();
  const scope = s3SessionInventoryScope(session);
  if (!scope.projectId || !scope.regionId || !scope.roleArn ||
      stamp !== s3ProxyScopeStamp(scope, s3BrowserStorageIdentityScope(session))) {
    return { ok: false as const, problem: "scope-changed" as const };
  }
  return { ok: true as const, scope };
}
