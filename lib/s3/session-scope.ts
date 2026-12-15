import "server-only";

import { normalizeProjectId, type SunriseSession } from "@/lib/session";
import { S3InventoryScopeError, type S3InventoryScope } from "@/lib/s3/inventory-scope";

export function s3SessionInventoryScope(session: SunriseSession): S3InventoryScope {
  const projectId = normalizeProjectId(session.projectId);
  return {
    projectId,
    regionId: session.regionId ?? "",
    roleArn: session.s3ProjectRoles?.[projectId] ?? "",
  };
}

export function assertS3SessionScope(session: SunriseSession, scope: S3InventoryScope) {
  const active = s3SessionInventoryScope(session);
  if (
    !active.projectId || !active.regionId || !active.roleArn ||
    active.projectId !== scope.projectId ||
    active.regionId !== scope.regionId ||
    active.roleArn !== scope.roleArn
  ) {
    throw new S3InventoryScopeError("The active Object Storage scope changed.");
  }
}
