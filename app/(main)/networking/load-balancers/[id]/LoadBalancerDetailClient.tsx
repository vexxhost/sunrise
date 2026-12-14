"use client";

import { useCallback, useMemo, useRef, useState } from "react";
import {
  useQuery,
  useQueryClient,
  useSuspenseQuery,
} from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { Activity, Network, Plus, Trash2, Waypoints } from "lucide-react";

import { DetailField, DetailSection } from "@/components/Instance/DetailFields";
import {
  HealthMonitorMutationDialog,
  type HealthMonitorDialogAction,
} from "@/components/LoadBalancer/HealthMonitorMutationDialog";
import { HealthMonitorTable } from "@/components/LoadBalancer/HealthMonitorTable";
import { L7PolicyPanel } from "@/components/LoadBalancer/L7PolicyPanel";
import { LoadBalancerFloatingIps } from "@/components/LoadBalancer/LoadBalancerFloatingIps";
import {
  ListenerTopologyTable,
  MemberTopologyTable,
  PoolTopologyTable,
} from "@/components/LoadBalancer/LoadBalancerTopologyTables";
import {
  ListenerMutationDialog,
  type ListenerDialogAction,
} from "@/components/LoadBalancer/ListenerMutationDialog";
import {
  LoadBalancerMutationDialog,
  type LoadBalancerMutationKind,
} from "@/components/LoadBalancer/LoadBalancerMutationDialog";
import {
  MemberMutationDialog,
  type MemberDialogAction,
} from "@/components/LoadBalancer/MemberMutationDialog";
import { OctaviaTagList } from "@/components/LoadBalancer/OctaviaTags";
import {
  PoolMutationDialog,
  type PoolDialogAction,
} from "@/components/LoadBalancer/PoolMutationDialog";
import { TrafficStatistics } from "@/components/LoadBalancer/TrafficStatistics";
import { MutationAlert } from "@/components/mutations/MutationAlert";
import { EditActionButton } from "@/components/resources/EditActionButton";
import { ProgressStatusBadge } from "@/components/resources/ProgressStatusBadge";
import { RecentResourceTracker } from "@/components/resources/RecentResourceTracker";
import { ResourceLink } from "@/components/resources/ResourceLink";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { CopyButton } from "@/components/ui/copy-button";
import {
  loadBalancerDetailsQueryOptions,
  loadBalancersQueryOptions,
} from "@/hooks/queries/useLoadBalancers";
import {
  networkQueryOptions,
  portQueryOptions,
  subnetQueryOptions,
} from "@/hooks/queries/useNetworks";
import { useDialogFocusReturn } from "@/hooks/useDialogFocusReturn";
import { useFocusOnFragment } from "@/hooks/useFocusOnFragment";
import { loadBalancerListHref } from "@/lib/resource-detail-paths";
import {
  canChangeOctaviaListener,
  canChangeOctaviaListeners,
  formatOctaviaStatus,
  isOctaviaAmphoraProvider,
  isOctaviaProvisioning,
  octaviaStatusVariant,
} from "@/lib/openstack/octavia";
import {
  canChangeOctaviaPoolMembers,
  memberBackupMicroversion,
  poolTlsReadApiVersion,
} from "@/lib/openstack/octavia-pool-settings";
import { formatUtcTimestamp } from "@/lib/openstack/time";
import {
  canChangeHealthMonitor,
  healthMonitorHttpOptionsMicroversion,
} from "@/lib/openstack/octavia-health-monitor-settings";
import type {
  OpenStackFeatureSupport,
  OpenStackServiceCapabilities,
} from "@/lib/openstack/capabilities";

function StatusBadge({ status }: { status: string | null | undefined }) {
  return (
    <Badge variant={octaviaStatusVariant(status)}>
      {formatOctaviaStatus(status)}
    </Badge>
  );
}

export function LoadBalancerDetailClient({
  designateAvailable,
  id,
  octaviaCapabilities,
  neutronAvailable,
  neutronRevisionPreconditions,
  projectId,
  regionId,
  tagSupport,
}: {
  designateAvailable: boolean;
  id: string;
  octaviaCapabilities: OpenStackServiceCapabilities;
  neutronAvailable: boolean;
  neutronRevisionPreconditions: boolean;
  projectId: string;
  regionId: string;
  tagSupport: OpenStackFeatureSupport;
}) {
  const queryClient = useQueryClient();
  const router = useRouter();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const { triggerRef, onCloseAutoFocus, skipFocusReturn } =
    useDialogFocusReturn(() => headingRef.current);
  const listenerSectionRef = useFocusOnFragment<HTMLElement>("listeners");
  const {
    triggerRef: listenerTriggerRef,
    onCloseAutoFocus: onListenerCloseAutoFocus,
  } = useDialogFocusReturn(() => listenerSectionRef.current);
  const poolSectionRef = useFocusOnFragment<HTMLElement>("pools");
  const { triggerRef: poolTriggerRef, onCloseAutoFocus: onPoolCloseAutoFocus } =
    useDialogFocusReturn(() => poolSectionRef.current);
  const memberHeadingRef = useRef<HTMLHeadingElement>(null);
  const {
    triggerRef: memberTriggerRef,
    onCloseAutoFocus: onMemberCloseAutoFocus,
  } = useDialogFocusReturn(
    () => memberHeadingRef.current ?? poolSectionRef.current,
  );
  const monitorSectionRef = useRef<HTMLElement>(null);
  const {
    triggerRef: monitorTriggerRef,
    onCloseAutoFocus: onMonitorCloseAutoFocus,
  } = useDialogFocusReturn(
    () => monitorSectionRef.current ?? poolSectionRef.current,
  );
  const [action, setAction] = useState<LoadBalancerMutationKind | null>(null);
  const [blocks, setBlocks] = useState<
    Partial<Record<LoadBalancerMutationKind, string>>
  >({});
  const [listenerAction, setListenerAction] =
    useState<ListenerDialogAction | null>(null);
  const [listenerNotice, setListenerNotice] = useState<{
    message: string;
    at: number;
  } | null>(null);
  const [poolAction, setPoolAction] = useState<PoolDialogAction | null>(null);
  const [poolNotice, setPoolNotice] = useState<{
    message: string;
    at: number;
  } | null>(null);
  const [memberAction, setMemberAction] = useState<MemberDialogAction | null>(
    null,
  );
  const [memberNotice, setMemberNotice] = useState<{
    message: string;
    at: number;
  } | null>(null);
  const [monitorAction, setMonitorAction] =
    useState<HealthMonitorDialogAction | null>(null);
  const [monitorNotice, setMonitorNotice] = useState<{
    message: string;
    at: number;
  } | null>(null);
  const [l7ChangedAt, setL7ChangedAt] = useState(0);
  const detailsQuery = useMemo(
    () => loadBalancerDetailsQueryOptions(regionId, projectId, id),
    [id, projectId, regionId],
  );
  const { data } = useSuspenseQuery({
    ...detailsQuery,
    refetchInterval: ({ state }) =>
      (listenerNotice && Date.now() - listenerNotice.at < 20_000) ||
      (poolNotice && Date.now() - poolNotice.at < 20_000) ||
      (memberNotice && Date.now() - memberNotice.at < 20_000) ||
      (monitorNotice && Date.now() - monitorNotice.at < 20_000) ||
      Date.now() - l7ChangedAt < 20_000 ||
      (state.data &&
        (isOctaviaProvisioning(state.data.loadBalancer) ||
          state.data.listeners.some(isOctaviaProvisioning) ||
          state.data.pools.some(isOctaviaProvisioning) ||
          state.data.members.some(isOctaviaProvisioning) ||
          state.data.healthMonitors.some(isOctaviaProvisioning) ||
          state.data.l7Policies.some(isOctaviaProvisioning) ||
          state.data.l7Rules.some(isOctaviaProvisioning)))
        ? 5_000
        : false,
    refetchOnReconnect: false,
    refetchOnWindowFocus: false,
  });
  const { loadBalancer } = data;
  const listenerChangesAvailable = canChangeOctaviaListeners(loadBalancer);
  const poolChangesSupported = isOctaviaAmphoraProvider(loadBalancer.provider);
  const backupPoolIds = useMemo(
    () =>
      new Set(
        data.pools
          .filter((pool) =>
            memberBackupMicroversion(
              octaviaCapabilities,
              loadBalancer.provider,
              pool.protocol,
            ),
          )
          .map(({ id }) => id),
      ),
    [data.pools, loadBalancer.provider, octaviaCapabilities],
  );
  const openPoolAction = useCallback(
    (target: PoolDialogAction, trigger: HTMLButtonElement) => {
      poolTriggerRef.current = trigger;
      setPoolNotice(null);
      setPoolAction(target);
    },
    [poolTriggerRef],
  );
  const openMemberAction = useCallback(
    (target: MemberDialogAction, trigger: HTMLButtonElement) => {
      memberTriggerRef.current = trigger;
      setMemberNotice(null);
      setMemberAction(target);
    },
    [memberTriggerRef],
  );
  const openMonitorAction = useCallback(
    (target: HealthMonitorDialogAction, trigger: HTMLButtonElement) => {
      monitorTriggerRef.current = trigger;
      setMonitorNotice(null);
      setMonitorAction(target);
    },
    [monitorTriggerRef],
  );
  const refreshTopology = () => {
    void queryClient.invalidateQueries({
      queryKey: loadBalancersQueryOptions(regionId, projectId).queryKey,
    });
    void queryClient.invalidateQueries({
      queryKey: [regionId, projectId, "project-quotas", "load-balancing"],
    });
    return queryClient.invalidateQueries({ queryKey: detailsQuery.queryKey });
  };
  const openListenerAction = useCallback(
    (target: ListenerDialogAction, trigger: HTMLButtonElement) => {
      listenerTriggerRef.current = trigger;
      setListenerNotice(null);
      setListenerAction(target);
    },
    [listenerTriggerRef],
  );
  const neutronLookupAvailable = Boolean(
    neutronAvailable && regionId && projectId,
  );
  const networkQuery = useQuery({
    ...networkQueryOptions(
      neutronAvailable ? regionId : undefined,
      neutronAvailable ? projectId : undefined,
      neutronAvailable ? (loadBalancer.vip_network_id ?? "") : "",
    ),
    retry: false,
  });
  const subnetQuery = useQuery({
    ...subnetQueryOptions(
      neutronAvailable ? regionId : undefined,
      neutronAvailable ? projectId : undefined,
      neutronAvailable ? (loadBalancer.vip_subnet_id ?? "") : "",
    ),
    retry: false,
  });
  const portQuery = useQuery({
    ...portQueryOptions(
      neutronAvailable ? regionId : undefined,
      neutronAvailable ? projectId : undefined,
      neutronAvailable ? (loadBalancer.vip_port_id ?? "") : "",
    ),
    retry: false,
  });
  const poolById = useMemo(
    () => new Map(data.pools.map((pool) => [pool.id, pool])),
    [data.pools],
  );
  const memberTableScope = useMemo(
    () => ({ poolById, backupPoolIds }),
    [poolById, backupPoolIds],
  );
  const memberPool = memberAction && poolById.get(memberAction.pool.id);
  const monitorPool = monitorAction && poolById.get(monitorAction.pool.id);
  const editableMember =
    memberAction && memberAction.action !== "create"
      ? data.members.find(({ id }) => id === memberAction.member.id)
      : undefined;
  const editableMonitor =
    monitorAction && monitorAction.action !== "create"
      ? data.healthMonitors.find(({ id }) => id === monitorAction.monitor.id)
      : undefined;
  const reloadTopology = () =>
    queryClient.invalidateQueries(
      { queryKey: detailsQuery.queryKey, exact: true },
      { throwOnError: true },
    );
  return (
    <div className="max-w-screen-xl space-y-6">
      <RecentResourceTracker
        kind="load-balancer"
        id={loadBalancer.id}
        name={loadBalancer.name || "Unnamed load balancer"}
      />

      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-start gap-2">
            <Waypoints className="mt-1 size-5 shrink-0 text-muted-foreground" />
            <h1
              ref={headingRef}
              tabIndex={-1}
              className="min-w-0 wrap-anywhere text-2xl font-semibold"
            >
              {loadBalancer.name || "Unnamed load balancer"}
            </h1>
          </div>
          <div className="mt-1 flex items-center gap-1">
            <p className="truncate font-mono text-sm text-muted-foreground">
              {loadBalancer.id}
            </p>
            <CopyButton value={loadBalancer.id} label="Copy load balancer ID" />
          </div>
        </div>
        <div className="flex items-center gap-2">
          <EditActionButton
            aria-haspopup="dialog"
            disabled={isOctaviaProvisioning(loadBalancer)}
            onClick={(event) => {
              triggerRef.current = event.currentTarget;
              setAction("edit");
            }}
          />
          <Button
            aria-haspopup="dialog"
            disabled={isOctaviaProvisioning(loadBalancer)}
            onClick={(event) => {
              triggerRef.current = event.currentTarget;
              setAction("delete");
            }}
            tone="danger"
            variant="outline"
          >
            <Trash2 className="size-4" />
            Delete
          </Button>
        </div>
      </div>

      <section className="space-y-3">
        <div className="flex items-center gap-2">
          <Activity className="size-4 text-muted-foreground" />
          <h2 className="text-sm font-semibold">Current status</h2>
        </div>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div className="rounded-md border p-3">
            <p className="text-xs text-muted-foreground">Operating</p>
            <div className="mt-2">
              <StatusBadge status={loadBalancer.operating_status} />
            </div>
          </div>
          <div className="rounded-md border p-3">
            <p className="text-xs text-muted-foreground">Provisioning</p>
            <div className="mt-2">
              {isOctaviaProvisioning(loadBalancer) ? (
                <ProgressStatusBadge
                  label={formatOctaviaStatus(loadBalancer.provisioning_status)}
                />
              ) : (
                <StatusBadge status={loadBalancer.provisioning_status} />
              )}
            </div>
          </div>
          <div className="rounded-md border p-3">
            <p className="text-xs text-muted-foreground">Listeners</p>
            <p className="mt-2 text-sm font-medium">{data.listeners.length}</p>
          </div>
          <div className="rounded-md border p-3">
            <p className="text-xs text-muted-foreground">Pool members</p>
            <p className="mt-2 text-sm font-medium">{data.members.length}</p>
          </div>
        </div>
      </section>

      <div className="grid gap-6 lg:grid-cols-2">
        <DetailSection title="Load balancer">
          <DetailField label="Description">
            {loadBalancer.description || "-"}
          </DetailField>
          <DetailField label="Project ID">
            <span className="font-mono text-xs">{loadBalancer.project_id}</span>
          </DetailField>
          <DetailField label="Provider">
            {loadBalancer.provider || "-"}
          </DetailField>
          <DetailField label="Flavor ID">
            {loadBalancer.flavor_id ? (
              <span className="font-mono text-xs">
                {loadBalancer.flavor_id}
              </span>
            ) : (
              "-"
            )}
          </DetailField>
          <DetailField label="Availability zone">
            {loadBalancer.availability_zone || "-"}
          </DetailField>
          <DetailField label="Administrative state">
            {loadBalancer.admin_state_up ? "Up" : "Down"}
          </DetailField>
          {tagSupport.status !== "unsupported" ? (
            <DetailField label="Tags">
              <OctaviaTagList tags={loadBalancer.tags} />
            </DetailField>
          ) : null}
          <DetailField label="Created">
            {formatUtcTimestamp(loadBalancer.created_at)}
          </DetailField>
          <DetailField label="Updated">
            {formatUtcTimestamp(loadBalancer.updated_at)}
          </DetailField>
        </DetailSection>

        <DetailSection title="Virtual IP">
          <DetailField label="Address">
            <span className="inline-flex items-center gap-1 font-mono text-xs">
              {loadBalancer.vip_address || "-"}
              {loadBalancer.vip_address ? (
                <CopyButton
                  value={loadBalancer.vip_address}
                  label="Copy VIP address"
                />
              ) : null}
            </span>
          </DetailField>
          <LoadBalancerFloatingIps
            key={`${regionId}/${projectId}/${loadBalancer.id}`}
            loadBalancer={loadBalancer}
            designateAvailable={designateAvailable}
            neutronAvailable={neutronLookupAvailable}
            revisionPreconditions={neutronRevisionPreconditions}
            projectId={projectId}
            regionId={regionId}
          />
          <DetailField label="Network">
            {loadBalancer.vip_network_id ? (
              neutronAvailable ? (
                <ResourceLink
                  href={`/networking/networks/${encodeURIComponent(loadBalancer.vip_network_id)}`}
                  title={loadBalancer.vip_network_id}
                >
                  {networkQuery.data?.name || loadBalancer.vip_network_id}
                </ResourceLink>
              ) : (
                <span className="font-mono text-xs">
                  {loadBalancer.vip_network_id}
                </span>
              )
            ) : (
              "-"
            )}
          </DetailField>
          <DetailField label="Subnet">
            {loadBalancer.vip_subnet_id ? (
              neutronAvailable ? (
                <ResourceLink
                  href={`/networking/networks/${encodeURIComponent(loadBalancer.vip_network_id ?? subnetQuery.data?.network_id ?? "")}`}
                  title={loadBalancer.vip_subnet_id}
                >
                  {subnetQuery.data?.name ||
                    subnetQuery.data?.cidr ||
                    loadBalancer.vip_subnet_id}
                </ResourceLink>
              ) : (
                <span className="font-mono text-xs">
                  {loadBalancer.vip_subnet_id}
                </span>
              )
            ) : (
              "-"
            )}
          </DetailField>
          <DetailField label="Port">
            {loadBalancer.vip_port_id ? (
              neutronAvailable ? (
                <ResourceLink
                  href={`/networking/ports/${encodeURIComponent(loadBalancer.vip_port_id)}`}
                  title={loadBalancer.vip_port_id}
                >
                  {portQuery.data?.name || loadBalancer.vip_port_id}
                </ResourceLink>
              ) : (
                <span className="font-mono text-xs">
                  {loadBalancer.vip_port_id}
                </span>
              )
            ) : (
              "-"
            )}
          </DetailField>
          <DetailField label="vNIC type">
            {loadBalancer.vip_vnic_type || "-"}
          </DetailField>
          <DetailField label="Security groups">
            {loadBalancer.vip_sg_ids?.length ?? 0}
          </DetailField>
          <DetailField label="QoS policy ID">
            {loadBalancer.vip_qos_policy_id || "-"}
          </DetailField>
        </DetailSection>
      </div>

      {data.stats ? <TrafficStatistics stats={data.stats} /> : null}

      <section
        ref={listenerSectionRef}
        id="listeners"
        aria-labelledby="load-balancer-listeners-heading"
        tabIndex={-1}
        className="scroll-mt-24 space-y-3"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Network className="size-4 text-muted-foreground" />
            <h2
              id="load-balancer-listeners-heading"
              className="text-sm font-semibold"
            >
              Listeners
            </h2>
            <Badge variant="outline">{data.listeners.length}</Badge>
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            aria-haspopup="dialog"
            disabled={!listenerChangesAvailable}
            onClick={(event) =>
              openListenerAction({ action: "create" }, event.currentTarget)
            }
          >
            <Plus className="size-4" />
            Create listener
          </Button>
        </div>
        {listenerNotice ? (
          <MutationAlert variant="success">
            {listenerNotice.message}
          </MutationAlert>
        ) : null}
        <ListenerTopologyTable
          busy={!listenerChangesAvailable}
          listeners={data.listeners}
          loadBalancerId={loadBalancer.id}
          onAction={openListenerAction}
          poolById={poolById}
        />
      </section>

      <section
        ref={poolSectionRef}
        id="pools"
        aria-labelledby="load-balancer-pools-heading"
        tabIndex={-1}
        className="scroll-mt-24 space-y-3"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Waypoints className="size-4 text-muted-foreground" />
            <h2
              id="load-balancer-pools-heading"
              className="text-sm font-semibold"
            >
              Pools and members
            </h2>
            <Badge variant="outline">{data.pools.length}</Badge>
          </div>
          {poolChangesSupported ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              aria-haspopup="dialog"
              disabled={!listenerChangesAvailable}
              onClick={(event) =>
                openPoolAction({ action: "create" }, event.currentTarget)
              }
            >
              <Plus className="size-4" />
              Create pool
            </Button>
          ) : null}
        </div>
        {poolNotice ? (
          <MutationAlert variant="success">{poolNotice.message}</MutationAlert>
        ) : null}
        <PoolTopologyTable
          busy={!listenerChangesAvailable}
          listeners={data.listeners}
          loadBalancerId={loadBalancer.id}
          members={data.members}
          onMemberAction={openMemberAction}
          onPoolAction={openPoolAction}
          pools={data.pools}
          supportsChanges={poolChangesSupported}
        />

        {memberNotice ? (
          <MutationAlert variant="success">
            {memberNotice.message}
          </MutationAlert>
        ) : null}
        {data.pools.length ? (
          <h3
            ref={memberHeadingRef}
            tabIndex={-1}
            className="text-sm font-semibold"
          >
            Pool members
          </h3>
        ) : null}
        {data.pools.length ? (
          <MemberTopologyTable
            busy={!listenerChangesAvailable}
            loadBalancerId={loadBalancer.id}
            members={data.members}
            onAction={openMemberAction}
            scope={memberTableScope}
            supportsChanges={poolChangesSupported}
          />
        ) : null}
      </section>

      {data.pools.length ? (
        <section
          ref={monitorSectionRef}
          tabIndex={-1}
          aria-label="Health monitors"
          className="space-y-3"
        >
          {monitorNotice ? (
            <MutationAlert variant="success">
              {monitorNotice.message}
            </MutationAlert>
          ) : null}
          <HealthMonitorTable
            loadBalancerId={loadBalancer.id}
            pools={data.pools}
            monitors={data.healthMonitors}
            supportsChanges={poolChangesSupported}
            busy={!listenerChangesAvailable}
            onAction={openMonitorAction}
          />
        </section>
      ) : null}

      <L7PolicyPanel
        data={data}
        supportsChanges={poolChangesSupported}
        busy={!listenerChangesAvailable}
        scope={{ projectId, regionId }}
        onRefresh={reloadTopology}
        onChanged={() => {
          setL7ChangedAt(Date.now());
          return refreshTopology();
        }}
      />

      {listenerAction ? (
        <ListenerMutationDialog
          target={listenerAction}
          loadBalancer={loadBalancer}
          capabilities={octaviaCapabilities}
          scope={{ projectId, regionId }}
          onClose={() => setListenerAction(null)}
          onCloseAutoFocus={onListenerCloseAutoFocus}
          onReload={() =>
            queryClient.invalidateQueries(
              { queryKey: detailsQuery.queryKey, exact: true },
              { throwOnError: true },
            )
          }
          onSuccess={async (message) => {
            if (listenerAction.action === "delete")
              listenerTriggerRef.current = null;
            setListenerNotice({ message, at: Date.now() });
            await refreshTopology();
            setListenerAction(null);
          }}
        />
      ) : null}

      {poolAction ? (
        <PoolMutationDialog
          {...(poolAction.action === "create"
            ? {
                target: poolAction,
                creation: {
                  provider: loadBalancer.provider,
                  capabilities: octaviaCapabilities,
                  listeners: data.listeners,
                },
              }
            : poolAction.action === "delete"
              ? { target: poolAction, l7Policies: data.l7Policies }
              : { target: poolAction })}
          loadBalancerId={loadBalancer.id}
          backendTlsSupported={Boolean(
            poolTlsReadApiVersion(octaviaCapabilities),
          )}
          scope={{ projectId, regionId }}
          changesAvailable={poolChangesSupported && listenerChangesAvailable}
          onClose={() => setPoolAction(null)}
          onCloseAutoFocus={onPoolCloseAutoFocus}
          onRefresh={() =>
            queryClient.invalidateQueries(
              { queryKey: detailsQuery.queryKey, exact: true },
              { throwOnError: true },
            )
          }
          onSuccess={async (message) => {
            if (poolAction.action === "delete") poolTriggerRef.current = null;
            setPoolNotice({ message, at: Date.now() });
            await refreshTopology();
            setPoolAction(null);
          }}
        />
      ) : null}

      {memberAction ? (
        <MemberMutationDialog
          target={memberAction}
          loadBalancerId={loadBalancer.id}
          scope={{ projectId, regionId }}
          neutronAvailable={neutronLookupAvailable}
          backupMembersSupported={backupPoolIds.has(memberAction.pool.id)}
          changesAvailable={Boolean(
            poolChangesSupported &&
            listenerChangesAvailable &&
            memberPool &&
            canChangeOctaviaPoolMembers(memberPool) &&
            (memberAction.action === "create" ||
              (editableMember && canChangeOctaviaListener(editableMember))),
          )}
          onClose={() => setMemberAction(null)}
          onCloseAutoFocus={onMemberCloseAutoFocus}
          onRefresh={reloadTopology}
          onSuccess={async (message) => {
            if (memberAction.action === "delete")
              memberTriggerRef.current = null;
            setMemberNotice({ message, at: Date.now() });
            await refreshTopology();
            setMemberAction(null);
          }}
        />
      ) : null}

      {monitorAction ? (
        <HealthMonitorMutationDialog
          target={monitorAction}
          httpOptionsSupported={Boolean(
            healthMonitorHttpOptionsMicroversion(
              octaviaCapabilities,
              loadBalancer.provider,
              monitorAction.pool.protocol,
            ),
          )}
          loadBalancerId={loadBalancer.id}
          scope={{ projectId, regionId }}
          changesAvailable={Boolean(
            poolChangesSupported &&
            listenerChangesAvailable &&
            monitorPool &&
            (monitorAction.action === "create"
              ? canChangeHealthMonitor(monitorPool)
              : editableMonitor &&
                canChangeHealthMonitor(
                  monitorPool,
                  editableMonitor,
                  monitorAction.action === "delete",
                )),
          )}
          onClose={() => setMonitorAction(null)}
          onCloseAutoFocus={onMonitorCloseAutoFocus}
          onRefresh={reloadTopology}
          onSuccess={async (message) => {
            if (monitorAction.action === "delete")
              monitorTriggerRef.current = null;
            setMonitorNotice({ message, at: Date.now() });
            await refreshTopology();
            setMonitorAction(null);
          }}
        />
      ) : null}

      {action ? (
        <LoadBalancerMutationDialog
          action={action}
          blockReason={blocks[action]}
          key={`${action}-${loadBalancer.id}`}
          loadBalancer={loadBalancer}
          onBlockChange={(reason) =>
            setBlocks((current) => ({ ...current, [action]: reason }))
          }
          onCloseAutoFocus={onCloseAutoFocus}
          onComplete={async (deleted) => {
            await Promise.all([
              queryClient.invalidateQueries({
                queryKey: loadBalancersQueryOptions(regionId, projectId)
                  .queryKey,
              }),
              queryClient.invalidateQueries(
                {
                  queryKey: detailsQuery.queryKey,
                  refetchType: deleted ? "none" : "active",
                },
                { throwOnError: !deleted },
              ),
            ]);
            if (deleted) {
              skipFocusReturn();
              router.replace(loadBalancerListHref());
            }
          }}
          onOpenChange={() => setAction(null)}
          scope={{ projectId, regionId }}
          tagSupport={tagSupport}
        />
      ) : null}
    </div>
  );
}
