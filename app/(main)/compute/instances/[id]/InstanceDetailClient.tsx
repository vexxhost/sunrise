"use client";

import { useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { Lock, RefreshCw } from "lucide-react";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { InstanceOverview } from "@/components/Instance/InstanceOverview";
import { InstanceFault } from "@/components/Instance/InstanceFault";
import { Interfaces } from "@/components/Instance/Interfaces";
import { InterfaceDns } from "@/components/Instance/InterfaceDns";
import { ActionLog } from "@/components/Instance/ActionLog";
import { Console } from "@/components/Instance/Console";
import { ConsoleLog } from "@/components/Instance/ConsoleLog";
import { RecentResourceTracker } from "@/components/resources/RecentResourceTracker";
import { ResourceDetailId } from "@/components/resources/ResourceDetailSections";
import { InstanceDetailActions } from "@/components/Instance/InstanceDetailActions";
import { InstanceFloatingIps } from "@/components/Instance/InstanceFloatingIps";
import { serverQueryOptions } from "@/hooks/queries/useServers";
import { useVolumeAttachmentRefresh } from "@/hooks/useVolumeAttachmentRefresh";
import {
  SERVER_STATUS_POLL_INTERVAL_MS,
  useServerStatusPolling,
} from "@/hooks/queries/useServerStatusPolling";
import { useInstanceInterfaces } from "@/hooks/queries/useInstanceInterfaces";
import { usePathname, useSearchParams } from "next/navigation";
import {
  instanceTabHref,
  isInstanceDetailTab,
  readInstanceAttachmentId,
  INSTANCE_PORT_PARAM,
  INSTANCE_VOLUME_PARAM,
  type InstanceDetailTab,
  type InstanceLinkScope,
} from "@/lib/openstack/nova-instance-navigation";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { MutationAlert } from "@/components/mutations/MutationAlert";
import { ProgressStatusBadge } from "@/components/resources/ProgressStatusBadge";
import {
  formatServerActivity,
  formatServerPowerState,
  formatServerStatus,
  serverStatusBadgeVariant,
} from "@/lib/openstack/server-state";
import {
  canModifyServerAttachments,
  isServerTransitioning,
} from "@/lib/openstack/server-lifecycle";
import { getNovaNetworkingSupport } from "@/lib/openstack/nova-network-support-actions";
import { listNovaAttachedNetworks } from "@/lib/openstack/nova-network-catalog-actions";

interface InstanceDetailClientProps {
  serverId: string;
  regionId?: string;
  projectId?: string;
  activeTab: InstanceDetailTab;
  linkScope?: InstanceLinkScope;
}

const tabContentClass = "mt-4";
const tabTriggerClass =
  "min-w-0 flex-auto px-1 text-center whitespace-normal wrap-anywhere sm:flex-1";

export function InstanceDetailClient({
  serverId,
  regionId,
  projectId,
  activeTab,
  linkScope,
}: InstanceDetailClientProps) {
  useVolumeAttachmentRefresh({ regionId, projectId }, { kind: "server", id: serverId });
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const { acceptedTargets, trackAcceptedAction } = useServerStatusPolling(
    regionId,
    projectId,
  );
  const pendingTarget = acceptedTargets.get(serverId);
  const { data: server } = useSuspenseQuery({
    ...serverQueryOptions(regionId, projectId, serverId),
    refetchInterval: (query) =>
      !pendingTarget &&
      query.state.data &&
      isServerTransitioning(query.state.data)
        ? SERVER_STATUS_POLL_INTERVAL_MS
        : false,
    refetchOnReconnect: false,
    refetchOnWindowFocus: false,
  });
  const pathnameTab = pathname.split("/").filter(Boolean).at(-1);
  const selectedTab =
    pathnameTab && isInstanceDetailTab(pathnameTab) ? pathnameTab : activeTab;
  const networkingOpen = selectedTab === "interfaces";
  const networkingSupportQuery = useQuery({
    queryKey: [regionId, projectId, "instance-networking-support"],
    queryFn: () =>
      getNovaNetworkingSupport({ regionId, projectId: projectId! }),
    enabled: networkingOpen && Boolean(regionId && projectId),
    retry: false,
  });
  const networkingSupportResult = networkingSupportQuery.data;
  const networkingSupport =
    !networkingSupportQuery.isError && networkingSupportResult?.ok
      ? networkingSupportResult.data
      : undefined;
  const networkingSupportFailed =
    networkingSupportQuery.isError || networkingSupportResult?.ok === false;
  const interfaces = useInstanceInterfaces(
    regionId,
    projectId,
    serverId,
    networkingOpen,
  );
  const networkIds = [
    ...new Set(
      interfaces.ports.map(({ network_id }) => network_id.toLowerCase()),
    ),
  ].sort();
  const attachedNetworks = useQuery({
    queryKey: [regionId, projectId, "instance-attached-networks", networkIds],
    queryFn: () =>
      listNovaAttachedNetworks({ regionId, projectId: projectId! }, networkIds),
    enabled:
      networkingOpen &&
      Boolean(regionId && projectId) &&
      !interfaces.loading &&
      networkIds.length > 0,
    retry: false,
  });
  const networks = attachedNetworks.isSuccess ? attachedNetworks.data : [];
  const networksById = new Map(
    networks.map((network) => [network.id, network]),
  );
  const networkReadFailed =
    attachedNetworks.isError ||
    (attachedNetworks.isSuccess && networks.length !== networkIds.length);
  const internalNetworkIds = new Set(
    attachedNetworks.isFetching
      ? []
      : networks
          .filter((network) => network["router:external"] === false)
          .map(({ id }) => id),
  );
  const networkPorts = interfaces.ports.map((port) => {
    const network = networksById.get(port.network_id.toLowerCase());
    return {
      ...port,
      network_name: network?.name ?? "",
      hasNetworkDetails: Boolean(network),
    };
  });
  const canModifyNetworking =
    interfaces.complete &&
    !interfaces.fetching &&
    canModifyServerAttachments(server);
  const focusedPortId = networkingOpen
    ? readInstanceAttachmentId(searchParams?.getAll(INSTANCE_PORT_PARAM) ?? [])
    : undefined;

  const handleTabChange = (value: string) => {
    if (!isInstanceDetailTab(value)) return;

    if (value !== selectedTab) window.history.pushState(null, "", instanceTabHref(serverId, value, linkScope));
  };

  const transitioning = isServerTransitioning(server);
  const taskState = server["OS-EXT-STS:task_state"];
  const statusLabel = formatServerStatus(server.status);
  const powerLabel = formatServerPowerState(server["OS-EXT-STS:power_state"]);

  return (
    <div className="max-w-screen-xl space-y-4">
      <RecentResourceTracker
        kind="instance"
        id={String(server.id)}
        name={server.name || "Unnamed instance"}
      />
      <div className="flex flex-col gap-4 xl:flex-row xl:items-start xl:justify-between">
        <div className="min-w-0 space-y-1">
          <h1 className="text-2xl font-semibold wrap-anywhere">
            {server.name || "Unnamed instance"}
          </h1>
          <ResourceDetailId id={server.id} label="Copy instance ID" />
          <div className="flex flex-wrap items-center gap-2">
            {transitioning || pendingTarget ? (
              <ProgressStatusBadge
                className="max-w-full whitespace-normal text-left"
                label={
                  (!transitioning ? pendingTarget?.label : undefined) ??
                  formatServerActivity(server.status, taskState)
                }
                title={`Nova status: ${statusLabel}`}
              />
            ) : (
              <Badge
                className="max-w-full whitespace-normal text-left"
                variant={serverStatusBadgeVariant(server.status)}
              >
                {statusLabel}
              </Badge>
            )}
            {transitioning || powerLabel !== statusLabel ? (
              <Badge variant="secondary">{powerLabel}</Badge>
            ) : null}
            {server.locked ? (
              <Badge variant="outline">
                <Lock />
                Locked
              </Badge>
            ) : null}
            {transitioning &&
            Number.isFinite(server.progress) &&
            server.progress > 0 ? (
              <Badge variant="outline">{server.progress}%</Badge>
            ) : null}
          </div>
          {server.description ? (
            <p className="text-sm text-muted-foreground wrap-anywhere">
              {server.description}
            </p>
          ) : null}
        </div>
        <div className="min-w-0 xl:max-w-[55%] xl:shrink-0">
          <InstanceDetailActions
            key={`${regionId}:${projectId}:${server.id}`}
            server={server}
            projectId={projectId}
            regionId={regionId}
            lifecycleReadbackPending={Boolean(pendingTarget)}
            onLifecycleActionAccepted={trackAcceptedAction}
          />
        </div>
      </div>
      <Tabs
        value={selectedTab}
        onValueChange={handleTabChange}
        className="w-full"
      >
        <TabsList
          aria-label="Instance details"
          className="flex h-auto w-full flex-wrap gap-1 sm:flex-nowrap"
        >
          <TabsTrigger className={tabTriggerClass} value="overview">
            Overview
          </TabsTrigger>
          <TabsTrigger className={tabTriggerClass} value="interfaces">
            Networking
          </TabsTrigger>
          <TabsTrigger className={tabTriggerClass} value="console">
            Console
          </TabsTrigger>
          <TabsTrigger className={tabTriggerClass} value="log">
            System log
          </TabsTrigger>
          <TabsTrigger className={tabTriggerClass} value="action-log">
            Activity
          </TabsTrigger>
        </TabsList>
        <TabsContent value="overview" className={tabContentClass}>
          <InstanceOverview
            server={server}
            regionId={regionId}
            projectId={projectId}
            linkScope={linkScope}
            selectedVolumeId={readInstanceAttachmentId(
              searchParams?.getAll(INSTANCE_VOLUME_PARAM) ?? [],
            )}
          />
        </TabsContent>
        <TabsContent
          value="interfaces"
          className={`${tabContentClass} space-y-6`}
        >
          {interfaces.failed || networkReadFailed || networkingSupportFailed ? (
            <MutationAlert variant="warning">
              <p>
                {interfaces.failed
                  ? interfaces.unavailableIds.length > 0
                    ? `Unavailable interfaces: ${interfaces.unavailableIds.join(", ")}`
                    : "Instance interfaces unavailable."
                  : networkReadFailed
                    ? "Some attached networks could not be verified. Their ports are not offered for new Floating IP associations."
                    : "Could not check networking options."}
              </p>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="mt-2"
                loading={
                  interfaces.fetching ||
                  attachedNetworks.isFetching ||
                  networkingSupportQuery.isFetching
                }
                onClick={() => {
                  if (interfaces.failed) void interfaces.refetch();
                  if (networkReadFailed) void attachedNetworks.refetch();
                  if (networkingSupportFailed)
                    void networkingSupportQuery.refetch();
                }}
              >
                <RefreshCw />
                Retry networking
              </Button>
            </MutationAlert>
          ) : interfaces.loading ? (
            <p role="status" className="text-sm text-muted-foreground">
              Loading instance interfaces...
            </p>
          ) : null}
          <div className="rounded-md border">
            <Interfaces
              key={`${regionId}:${projectId}:${server.id}`}
              canModify={canModifyNetworking}
              focusedPortId={focusedPortId}
              attachmentsLoading={interfaces.loading || interfaces.fetching}
              attachmentsComplete={interfaces.complete}
              networkPorts={networkPorts}
              projectId={projectId}
              regionId={regionId}
              serverId={server.id}
              serverName={server.name || server.id}
              showTable={interfaces.complete || networkPorts.length > 0}
            />
          </div>
          {interfaces.complete &&
          networkingSupportQuery.isPending &&
          regionId &&
          projectId ? (
            <p role="status" className="text-sm text-muted-foreground">
              Checking networking options...
            </p>
          ) : null}
          {interfaces.complete && networkingSupport && regionId && projectId ? (
            <InterfaceDns
              designateAvailable={networkingSupport.designateAvailable}
              ports={networkPorts}
              scope={{ projectId, regionId }}
              serverId={server.id}
            />
          ) : null}
          {interfaces.complete && networkingSupport && regionId && projectId ? (
            <InstanceFloatingIps
              key={`${regionId}:${projectId}:${server.id}`}
              canModify={
                canModifyNetworking && !networkingSupportQuery.isFetching
              }
              designateAvailable={networkingSupport.designateAvailable}
              internalNetworkIds={internalNetworkIds}
              ports={networkPorts}
              projectId={projectId}
              regionId={regionId}
              revisionPreconditions={networkingSupport.revisionPreconditions}
              serverId={server.id}
            />
          ) : null}
        </TabsContent>
        <TabsContent
          value="log"
          className={`${tabContentClass} rounded-md border p-4`}
        >
          <ConsoleLog
            serverId={serverId}
            regionId={regionId}
            projectId={projectId}
          />
        </TabsContent>
        <TabsContent
          value="console"
          className={`${tabContentClass} rounded-md border p-4`}
        >
          <Console
            serverId={serverId}
            projectId={projectId}
            regionId={regionId}
          />
        </TabsContent>
        <TabsContent
          value="action-log"
          className={`${tabContentClass} space-y-4`}
        >
          <InstanceFault server={server} onActivity linkScope={linkScope} />
          <div className="rounded-md border p-4">
            <ActionLog
              serverId={serverId}
              regionId={regionId}
              projectId={projectId}
              linkScope={linkScope}
            />
          </div>
        </TabsContent>
      </Tabs>
    </div>
  );
}
