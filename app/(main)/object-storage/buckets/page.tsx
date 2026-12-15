import { BucketsClient } from "./BucketsClient";
import { ObjectStorageAuthRedirect } from "@/components/Auth/ObjectStorageAuthRedirect";
import { requireS3Backend } from "@/components/services/ServiceGuards";
import { listBucketsForRender } from "@/lib/s3/actions";
import { getSession, normalizeProjectId } from "@/lib/session";
import { isCreateActionRequested } from "@/lib/create-actions";

export default async function Page({
  searchParams,
}: {
  searchParams: Promise<{ create?: string | string[] }>;
}) {
  await requireS3Backend();
  const session = await getSession();
  const activeProjectId = normalizeProjectId(session.projectId);
  const activeRegionId = session.regionId ?? "";
  const activeRoleArn = session.s3ProjectRoles?.[activeProjectId] ?? "";
  const createRequested = isCreateActionRequested(
    (await searchParams).create,
    "bucket",
  );

  // Render a client handoff so Next does not request the auth handler as RSC.
  const probe = await listBucketsForRender();
  if (!probe.ok && probe.needsAuth) {
    return <ObjectStorageAuthRedirect />;
  }
  return (
    <BucketsClient
      key={JSON.stringify([activeProjectId, activeRegionId, activeRoleArn])}
      activeProjectId={activeProjectId}
      activeRegionId={activeRegionId}
      activeRoleArn={activeRoleArn}
      initiallyCreateOpen={createRequested}
      initialResult={probe}
      restrictedReadId={
        probe.ok && probe.accessDenied ? crypto.randomUUID() : undefined
      }
    />
  );
}
