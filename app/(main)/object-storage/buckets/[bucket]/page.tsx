import { redirect } from "next/navigation";
import { ObjectsClient } from "./ObjectsClient";
import { ObjectStorageAuthRedirect } from "@/components/Auth/ObjectStorageAuthRedirect";
import { DataTableHeader } from "@/components/DataTable/Header";
import { RecentResourceTracker } from "@/components/resources/RecentResourceTracker";
import { requireS3Backend } from "@/components/services/ServiceGuards";
import { listObjectsForRender } from "@/lib/s3/actions";
import { s3BrowserStorageIdentityScope } from "@/lib/s3/browser-storage-scope";
import { s3DirectBrowser } from "@/lib/s3/browser-mode";
import { directBucketPath } from "@/lib/s3/direct-route";
import { getSession, normalizeProjectId } from "@/lib/session";
import { recoverMissingResource } from "@/lib/resource-recovery-server";

interface PageProps {
  params: Promise<{ bucket: string }>;
  searchParams: Promise<{ prefix?: string | string[] }>;
}

export default async function Page({ params, searchParams }: PageProps) {
  await requireS3Backend();
  const { bucket: rawBucket } = await params;
  const { prefix: rawPrefix } = await searchParams;
  const bucket = decodeURIComponent(rawBucket);
  const prefix = typeof rawPrefix === "string" ? rawPrefix : "";

  if (s3DirectBrowser()) {
    redirect(directBucketPath(bucket, prefix));
  }

  const session = await getSession();
  const activeProjectId = normalizeProjectId(session.projectId);
  const activeRegionId = session.regionId ?? "";

  const probe = await listObjectsForRender(bucket, prefix);
  if (!probe.ok && probe.needsAuth) {
    return <ObjectStorageAuthRedirect />;
  }
  if (!probe.ok && probe.notFound) {
    await recoverMissingResource({ kind: "bucket", id: bucket });
  }
  return (
    <>
      <RecentResourceTracker kind="bucket" id={bucket} name={bucket} />
      <DataTableHeader resourceName="object" actions={undefined} />
      <ObjectsClient
        activeProjectId={activeProjectId}
        activeRegionId={activeRegionId}
        activeRoleArn={session.s3ProjectRoles?.[activeProjectId] ?? ""}
        browserStorageIdentityScope={s3BrowserStorageIdentityScope(session)}
        bucket={bucket}
        initialPrefix={prefix}
        initialResult={probe}
        initialReadId={
          !probe.ok || probe.accessDenied ? crypto.randomUUID() : undefined
        }
      />
    </>
  );
}
