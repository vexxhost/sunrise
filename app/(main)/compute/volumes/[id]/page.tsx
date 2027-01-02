import { getSession } from "@/lib/session";
import { makeQueryClient } from "@/lib/query-client";
import { PrefetchHydrationBoundary } from "@/components/PrefetchHydrationBoundary";
import { volumeQueryOptions } from "@/hooks/queries/useVolumes";
import { VolumeDetailClient } from "./VolumeDetailClient";
import { fetchOpenStackResourceOrRecover } from "@/lib/resource-recovery-server";
import { cinderDetailApiVersion } from "@/lib/openstack/capabilities-server";
import { cinderVolumeId, matchesCinderVolume } from "@/lib/openstack/cinder-volume-read.server";
import { VolumeLinkUnavailable } from "@/components/Volume/VolumeLinkUnavailable";
import { VOLUME_ATTACHMENT_INSTANCE_PARAM } from "@/lib/resource-detail-paths";
import {
  readResourceLinkScope,
  resourceLinkScopeIssue,
  type ResourceLinkScopeParams,
} from "@/lib/resource-link-scope";

interface VolumePageProps {
  params: Promise<{ id: string }>;
  searchParams: Promise<ResourceLinkScopeParams & {
    [VOLUME_ATTACHMENT_INSTANCE_PARAM]?: string | string[];
  }>;
}

export default async function VolumePage({ params, searchParams }: VolumePageProps) {
  const [{ id }, linkParams, session] = await Promise.all([params, searchParams, getSession()]);
  const linkScope = readResourceLinkScope(linkParams);
  const issue = resourceLinkScopeIssue(linkScope, {
    projectId: session.projectId ?? "",
    regionId: session.regionId,
  });
  if (issue) return <VolumeLinkUnavailable message={issue} />;
  const verifiedId = linkScope ? cinderVolumeId.safeParse(id).data : undefined;
  if (linkScope && !verifiedId) return <VolumeLinkUnavailable message="This link is invalid." />;
  const volumeId = verifiedId ?? id;
  const selectedInstanceId = cinderVolumeId.safeParse(linkParams[VOLUME_ATTACHMENT_INSTANCE_PARAM]).data;
  const queryClient = makeQueryClient();
  const apiVersion = await cinderDetailApiVersion(session.regionId);
  const volumeQuery = volumeQueryOptions(
    session.regionId,
    session.projectId,
    volumeId,
    apiVersion,
  );

  const volume = await fetchOpenStackResourceOrRecover(queryClient.fetchQuery(volumeQuery), {
    kind: "volume",
    id: volumeId,
  });
  if (linkScope && !matchesCinderVolume(volume, volumeId, linkScope.projectId))
    return <VolumeLinkUnavailable />;

  return (
    <PrefetchHydrationBoundary queries={[volumeQuery]} queryClient={queryClient}>
      <VolumeDetailClient
        volumeId={volumeId}
        regionId={session.regionId}
        projectId={session.projectId}
        apiVersion={apiVersion}
        requireOwnedVolume={Boolean(linkScope)}
        selectedInstanceId={selectedInstanceId}
      />
    </PrefetchHydrationBoundary>
  );
}
