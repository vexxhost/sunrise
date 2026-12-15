import "server-only";

import { normalizeProjectId, type SunriseSession } from "@/lib/session";
import { S3InventoryScopeError, type S3InventoryScope } from "@/lib/s3/inventory-scope";

export function assertS3SessionScope(session: SunriseSession, scope: S3InventoryScope) {
  const projectId = normalizeProjectId(session.projectId);
  if (
    projectId !== scope.projectId ||
    session.regionId !== scope.regionId ||
    session.s3ProjectRoles?.[projectId] !== scope.roleArn
  ) {
    throw new S3InventoryScopeError("The active Object Storage scope changed.");
  }
}
