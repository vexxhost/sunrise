import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";
import { getSession } from "@/lib/session";
import { InstanceDetailClient } from "./InstanceDetailClient";
import { PrefetchHydrationBoundary } from "@/components/PrefetchHydrationBoundary";
import { serverQueryOptions } from "@/hooks/queries/useServers";
import { makeQueryClient } from "@/lib/query-client";
import type {
  InstanceDetailTab,
  InstanceLinkScope,
} from "@/lib/openstack/nova-instance-navigation";
import { fetchOpenStackResourceOrRecover } from "@/lib/resource-recovery-server";
import {
  mutationScopeError,
  normalizeMutationProjectId,
} from "@/lib/mutations";

interface InstanceDetailPageProps {
  id: string;
  activeTab: InstanceDetailTab;
  linkScope?: InstanceLinkScope | null;
}

function InstanceLinkUnavailable({ message }: { message: string }) {
  return (
    <section className="space-y-3">
      <h1 className="text-2xl font-semibold">Instance unavailable</h1>
      <p className="text-sm text-muted-foreground">{message}</p>
      <Link
        href="/compute/instances"
        prefetch={false}
        className={buttonVariants({ variant: "outline" })}
      >
        <ArrowLeft /> Back to instances
      </Link>
    </section>
  );
}

export async function InstanceDetailPage({
  id,
  activeTab,
  linkScope,
}: InstanceDetailPageProps) {
  if (linkScope === null)
    return <InstanceLinkUnavailable message="This instance link is invalid." />;
  const session = await getSession();
  const { regionId, projectId } = session;
  if (
    linkScope &&
    mutationScopeError({ projectId: projectId ?? "", regionId }, linkScope)
  ) {
    return (
      <InstanceLinkUnavailable message="This instance link belongs to a different project or region." />
    );
  }
  const queryClient = makeQueryClient();
  const serverQuery = serverQueryOptions(regionId, projectId, id);
  const server = await fetchOpenStackResourceOrRecover(
    queryClient.fetchQuery(serverQuery),
    {
      kind: "instance",
      id,
    },
  );
  if (
    linkScope &&
    (typeof server.id !== "string" ||
      server.id.toLowerCase() !== id.toLowerCase() ||
      normalizeMutationProjectId(server.tenant_id) !==
        normalizeMutationProjectId(linkScope.projectId))
  ) {
    return (
      <InstanceLinkUnavailable message="This instance is not available in the active project." />
    );
  }
  return (
    <PrefetchHydrationBoundary
      queries={[serverQuery]}
      queryClient={queryClient}
    >
      <InstanceDetailClient
        key={`${regionId}:${projectId}:${id}`}
        serverId={id}
        regionId={regionId}
        projectId={projectId}
        activeTab={activeTab}
        linkScope={linkScope}
      />
    </PrefetchHydrationBoundary>
  );
}
