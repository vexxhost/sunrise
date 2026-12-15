import { redirect } from "next/navigation";
import { ObjectDetailClient } from "./ObjectDetailClient";
import { ObjectStorageAuthRedirect } from "@/components/Auth/ObjectStorageAuthRedirect";
import { QueryHydrationBoundary } from "@/components/QueryHydrationBoundary";
import { requireS3Backend } from "@/components/services/ServiceGuards";
import { objectMetadataQueryOptions } from "@/hooks/queries/useObjects";
import { dehydrateQueryClient } from "@/lib/query-hydration";
import { headObjectForRender } from "@/lib/s3/actions";
import { makeQueryClient } from "@/lib/query-client";
import { getSession, normalizeProjectId } from "@/lib/session";
import { s3DirectBrowser } from "@/lib/s3/browser-mode";
import { directObjectPath } from "@/lib/s3/direct-route";
import { recoverMissingResource } from "@/lib/resource-recovery-server";

interface PageProps {
  params: Promise<{ bucket: string; key: string[] }>;
}

export default async function Page({ params }: PageProps) {
  await requireS3Backend();
  const { bucket: rawBucket, key: rawKeyParts } = await params;
  const bucket = decodeURIComponent(rawBucket);
  const objectKey = rawKeyParts.map((p) => decodeURIComponent(p)).join("/");

  if (s3DirectBrowser()) {
    redirect(directObjectPath(bucket, objectKey));
  }

  const session = await getSession();
  const activeProjectId = normalizeProjectId(session.projectId);
  const scope = {
    projectId: activeProjectId,
    regionId: session.regionId ?? "",
    roleArn: session.s3ProjectRoles?.[activeProjectId] ?? "",
  };

  const probe = await headObjectForRender(bucket, objectKey);
  if (probe.status === "needs-auth") {
    return <ObjectStorageAuthRedirect />;
  }
  if (probe.status === "missing") {
    await recoverMissingResource({
      kind: "object",
      id: objectKey,
      parentId: bucket,
    });
  }
  const queryClient = makeQueryClient();
  const metadataQuery = objectMetadataQueryOptions(scope, bucket, objectKey);
  queryClient.setQueryData(metadataQuery.queryKey, probe);
  const { cacheIdentity, state } = dehydrateQueryClient(queryClient);
  // An unsuccessful server read must take precedence over a previously visible object.
  const readIdentity = probe.status === "ready" ? cacheIdentity : crypto.randomUUID();

  return (
    <QueryHydrationBoundary key={readIdentity} state={state}>
      <ObjectDetailClient
        scope={scope}
        bucket={bucket}
        objectKey={objectKey}
      />
    </QueryHydrationBoundary>
  );
}
