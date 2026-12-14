"use client";

import { useCallback, useMemo, useRef, useState } from "react";
import {
  useQuery,
  useQueryClient,
  useSuspenseQuery,
} from "@tanstack/react-query";
import {
  Layers,
  Pencil,
  Plus,
  RefreshCw,
  Trash2,
  UserPlus,
} from "lucide-react";
import { useRouter } from "next/navigation";

import { useRelatedResourceAnchor } from "@/components/DataTable/useRelatedResourceAnchor";
import { DetailField, DetailSection } from "@/components/Instance/DetailFields";
import {
  HealthMonitorMutationDialog,
  type HealthMonitorDialogAction,
} from "@/components/LoadBalancer/HealthMonitorMutationDialog";
import {
  MemberMutationDialog,
  type MemberDialogAction,
} from "@/components/LoadBalancer/MemberMutationDialog";
import { MemberTopologyTable } from "@/components/LoadBalancer/LoadBalancerTopologyTables";
import { OctaviaBarbicanReference } from "@/components/LoadBalancer/OctaviaBarbicanReference";
import {
  PoolMutationDialog,
  type PoolDialogAction,
} from "@/components/LoadBalancer/PoolMutationDialog";
import { PoolRedirectsTable } from "@/components/LoadBalancer/PoolRedirectsTable";
import { MutationAlert } from "@/components/mutations/MutationAlert";
import { EditActionButton } from "@/components/resources/EditActionButton";
import { ProgressStatusBadge } from "@/components/resources/ProgressStatusBadge";
import { ResourceLink } from "@/components/resources/ResourceLink";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { CopyButton } from "@/components/ui/copy-button";
import {
  loadBalancerDetailsQueryOptions,
  loadBalancerPoolDetailsQueryOptions,
  loadBalancerPoolRedirectPoliciesQueryOptions,
} from "@/hooks/queries/useLoadBalancers";
import { useOctaviaBarbicanNames } from "@/hooks/queries/useOctaviaBarbicanNames";
import { useDialogFocusReturn } from "@/hooks/useDialogFocusReturn";
import {
  canChangeOctaviaListener,
  canChangeOctaviaListeners,
  formatOctaviaStatus,
  isOctaviaAmphoraProvider,
  isOctaviaProvisioning,
  loadBalancerListenerPath,
  octaviaStatusVariant,
} from "@/lib/openstack/octavia";
import {
  canChangeHealthMonitor,
  healthMonitorTypeForPool,
  readHealthMonitorSettings,
} from "@/lib/openstack/octavia-health-monitor-settings";
import {
  canChangeOctaviaPoolMembers,
  formatPoolAlgorithm,
  formatPoolPersistence,
  octaviaPoolDeletionBlock,
  readPoolPersistence,
} from "@/lib/openstack/octavia-pool-settings";
import { formatUtcTimestamp } from "@/lib/openstack/time";

type PoolDetailAction =
  | { kind: "pool"; target: Exclude<PoolDialogAction, { action: "create" }> }
  | { kind: "member"; target: MemberDialogAction }
  | { kind: "monitor"; target: HealthMonitorDialogAction };

function Status({ status }: { status: string | undefined }) {
  return status && isOctaviaProvisioning({ provisioning_status: status }) ? (
    <ProgressStatusBadge label={formatOctaviaStatus(status)} />
  ) : (
    <Badge variant={octaviaStatusVariant(status)}>
      {formatOctaviaStatus(status)}
    </Badge>
  );
}

export function PoolDetailClient({
  loadBalancerId,
  neutronAvailable,
  poolId,
  projectId,
  regionId,
}: {
  loadBalancerId: string;
  neutronAvailable: boolean;
  poolId: string;
  projectId: string;
  regionId: string;
}) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const { triggerRef, onCloseAutoFocus, skipFocusReturn } =
    useDialogFocusReturn(() => headingRef.current);
  const memberHeadingRef = useRef<HTMLHeadingElement>(null);
  const {
    triggerRef: memberTriggerRef,
    onCloseAutoFocus: onMemberCloseAutoFocus,
  } = useDialogFocusReturn(
    () => memberHeadingRef.current ?? headingRef.current,
  );
  const monitorHeadingRef = useRef<HTMLHeadingElement>(null);
  const {
    triggerRef: monitorTriggerRef,
    onCloseAutoFocus: onMonitorCloseAutoFocus,
  } = useDialogFocusReturn(
    () => monitorHeadingRef.current ?? headingRef.current,
  );
  const [action, setAction] = useState<PoolDetailAction | null>(null);
  const [deletionNotice, setDeletionNotice] = useState<string | null>(null);
  const [notice, setNotice] = useState<{
    message: string;
    at: number;
  } | null>(null);
  const poolQuery = loadBalancerPoolDetailsQueryOptions(
    regionId,
    projectId,
    loadBalancerId,
    poolId,
  );
  const { data, isFetching, isRefetchError } = useSuspenseQuery({
    ...poolQuery,
    refetchInterval: ({ state }) => {
      const details = state.data;
      if (deletionNotice || state.error || !details) return false;
      const resources = [
        details.loadBalancer,
        details.pool,
        ...(details.members ?? []),
        ...(details.healthMonitor ? [details.healthMonitor] : []),
      ];
      return (notice && Date.now() - notice.at < 20_000) ||
        resources.some(isOctaviaProvisioning)
        ? 5_000
        : false;
    },
  });
  const {
    loadBalancer,
    pool,
    healthMonitor,
    httpMonitorOptionsSupported,
    members,
    listeners,
    backupMembersSupported,
    backendTlsSupported,
  } = data;
  const {
    sectionRef: membersSectionRef,
    rowId: focusedMemberId,
    tableKey: memberTableKey,
  } = useRelatedResourceAnchor(
    (fragment) => members?.find(({ id }) => fragment === `member-${id}`)?.id,
  );
  const memberTableScope = useMemo(
    () => ({ pool, backupMembersSupported, focusedMemberId }),
    [pool, backupMembersSupported, focusedMemberId],
  );
  const persistence = readPoolPersistence(pool.session_persistence);
  const showBackendTls = pool.protocol === "HTTP" || pool.tls_enabled === true;
  const barbicanNames = useOctaviaBarbicanNames(
    regionId,
    projectId,
    showBackendTls && !deletionNotice
      ? [
          pool.ca_tls_container_ref,
          pool.tls_container_ref,
          pool.crl_container_ref,
        ]
      : [],
  );
  const parentHref = `/networking/load-balancers/${encodeURIComponent(loadBalancer.id)}#pools`;
  const writesSupported = isOctaviaAmphoraProvider(loadBalancer.provider);
  const canChangePoolChildren =
    writesSupported &&
    !isFetching &&
    !isRefetchError &&
    loadBalancer.pools?.some(({ id }) => id === pool.id) &&
    canChangeOctaviaListeners(loadBalancer);
  const canChangePool = canChangePoolChildren && canChangeOctaviaListener(pool);
  const redirectPolicies = useQuery({
    ...loadBalancerPoolRedirectPoliciesQueryOptions(
      regionId,
      projectId,
      loadBalancerId,
      poolId,
    ),
    enabled: !deletionNotice,
    refetchInterval: ({ state }) =>
      !deletionNotice && !state.error && state.data?.some(isOctaviaProvisioning)
        ? 5_000
        : false,
  });
  const redirectsUnavailable =
    redirectPolicies.isError || redirectPolicies.isPaused;
  const l7Policies = redirectPolicies.isFetching
    ? undefined
    : redirectsUnavailable
      ? null
      : (redirectPolicies.data ?? null);
  const canChangeMembers =
    canChangePoolChildren &&
    members !== null &&
    canChangeOctaviaPoolMembers(pool);
  const monitorType = healthMonitorTypeForPool(pool);
  const monitorSource =
    healthMonitor && readHealthMonitorSettings(healthMonitor);
  const invalidatePoolData = (deleted = false) => {
    void queryClient.invalidateQueries({
      queryKey: [regionId, projectId, "project-quotas", "load-balancing"],
    });
    return queryClient.invalidateQueries({
      queryKey: loadBalancerDetailsQueryOptions(
        regionId,
        projectId,
        loadBalancerId,
      ).queryKey,
      refetchType: deleted ? "none" : "active",
    });
  };
  const refreshPoolData = () => invalidatePoolData();
  const reloadPool = () =>
    queryClient.invalidateQueries(
      { queryKey: poolQuery.queryKey, exact: true },
      { throwOnError: true },
    );
  const openAction = (next: PoolDetailAction) => {
    setNotice(null);
    if (
      next.kind === "pool" &&
      next.target.action === "delete" &&
      !octaviaPoolDeletionBlock(next.target.pool, [])
    ) {
      void redirectPolicies.refetch();
    }
    setAction(next);
  };
  const openMemberAction = useCallback(
    (target: MemberDialogAction, trigger: HTMLButtonElement) => {
      memberTriggerRef.current = trigger;
      setNotice(null);
      setAction({ kind: "member", target });
    },
    [memberTriggerRef],
  );
  const openMonitorAction = (
    target: HealthMonitorDialogAction,
    trigger: HTMLButtonElement,
  ) => {
    monitorTriggerRef.current = trigger;
    setNotice(null);
    setAction({ kind: "monitor", target });
  };
  const onSuccess = async (message: string) => {
    if (action?.target.action === "delete") {
      if (action.kind === "member") memberTriggerRef.current = null;
      if (action.kind === "monitor") monitorTriggerRef.current = null;
    }
    setNotice({ message, at: Date.now() });
    await refreshPoolData();
    setAction(null);
  };
  const memberId =
    action?.kind === "member" && action.target.action !== "create"
      ? action.target.member.id
      : undefined;
  const editableMember = memberId
    ? members?.find(({ id }) => id === memberId)
    : undefined;

  if (deletionNotice) {
    return (
      <MutationAlert variant="success">
        {deletionNotice}{" "}
        <ResourceLink href={parentHref}>Return to pools</ResourceLink>
      </MutationAlert>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 space-y-2">
          <div className="flex items-center gap-2">
            <Layers className="size-5 shrink-0 text-muted-foreground" />
            <h1
              ref={headingRef}
              tabIndex={-1}
              className="wrap-anywhere text-2xl font-semibold"
            >
              {pool.name || "Unnamed pool"}
            </h1>
          </div>
          <div className="flex items-center gap-1 text-muted-foreground">
            <span className="wrap-anywhere font-mono text-sm">{pool.id}</span>
            <CopyButton value={pool.id} label="Copy pool ID" />
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          {writesSupported ? (
            <>
              <Button
                type="button"
                variant="outline"
                aria-haspopup="dialog"
                disabled={!canChangePool}
                onClick={(event) => {
                  triggerRef.current = event.currentTarget;
                  openAction({
                    kind: "pool",
                    target: { action: "edit", pool },
                  });
                }}
              >
                <Pencil className="size-4" /> Edit pool
              </Button>
              <Button
                type="button"
                variant="outline"
                tone="danger"
                aria-haspopup="dialog"
                disabled={!canChangePool}
                onClick={(event) => {
                  triggerRef.current = event.currentTarget;
                  openAction({
                    kind: "pool",
                    target: { action: "delete", pool },
                  });
                }}
              >
                <Trash2 className="size-4" /> Delete pool
              </Button>
            </>
          ) : null}
          <Button
            variant="outline"
            loading={isFetching || redirectPolicies.isFetching}
            onClick={refreshPoolData}
          >
            <RefreshCw className="size-4" /> Refresh
          </Button>
        </div>
      </div>

      {isRefetchError ? (
        <MutationAlert variant="warning">
          Pool details could not be refreshed. The last loaded data is shown.
        </MutationAlert>
      ) : null}
      {notice ? (
        <MutationAlert variant="success">{notice.message}</MutationAlert>
      ) : null}

      <div className="grid gap-6 lg:grid-cols-2">
        <DetailSection title="Pool">
          <DetailField label="Load balancer">
            <ResourceLink href={parentHref}>
              {loadBalancer.name || loadBalancer.id}
            </ResourceLink>
          </DetailField>
          <DetailField label="Protocol">{pool.protocol}</DetailField>
          <DetailField label="Algorithm">
            {formatPoolAlgorithm(pool.lb_algorithm)}
          </DetailField>
          <DetailField label="Session persistence">
            {persistence
              ? formatPoolPersistence(persistence.type)
              : persistence === null
                ? "None"
                : "Unavailable"}
          </DetailField>
          {persistence?.cookie_name ? (
            <DetailField label="Cookie name" className="font-mono">
              {persistence.cookie_name}
            </DetailField>
          ) : null}
          {showBackendTls ? (
            <>
              <DetailField label="Backend TLS">
                {pool.tls_enabled === true
                  ? "Enabled"
                  : pool.tls_enabled === false
                    ? "Disabled"
                    : "Not reported"}
              </DetailField>
              {pool.tls_enabled === true || pool.ca_tls_container_ref ? (
                <DetailField label="Member CA certificate">
                  <OctaviaBarbicanReference
                    reference={pool.ca_tls_container_ref}
                    names={barbicanNames}
                    alternate="Open member CA"
                    missing="None (member certificates are not verified)"
                  />
                </DetailField>
              ) : null}
              {pool.tls_enabled === true || pool.tls_container_ref ? (
                <DetailField label="Backend client certificate">
                  <OctaviaBarbicanReference
                    reference={pool.tls_container_ref}
                    names={barbicanNames}
                    alternate="Open backend client certificate"
                  />
                </DetailField>
              ) : null}
              {pool.tls_enabled === true || pool.crl_container_ref ? (
                <DetailField label="Backend certificate revocation list">
                  <OctaviaBarbicanReference
                    reference={pool.crl_container_ref}
                    names={barbicanNames}
                    alternate="Open backend revocation list"
                    external="External revocation list reference"
                  />
                </DetailField>
              ) : null}
            </>
          ) : null}
          <DetailField label="Operating status">
            <Status status={pool.operating_status} />
          </DetailField>
          <DetailField label="Provisioning status">
            <Status status={pool.provisioning_status} />
          </DetailField>
          <DetailField label="Administrative state">
            {pool.admin_state_up ? "Up" : "Down"}
          </DetailField>
          <DetailField label="Listeners">
            {listeners.length ? (
              <ul className="space-y-1">
                {listeners.map((listener) =>
                  listener ? (
                    <li key={listener.id}>
                      <ResourceLink
                        href={loadBalancerListenerPath(
                          loadBalancer.id,
                          listener.id,
                        )}
                      >
                        {listener.name || listener.id}
                      </ResourceLink>
                    </li>
                  ) : null,
                )}
                {listeners.some((listener) => listener === null) ? (
                  <li className="text-muted-foreground">
                    Some listener details are unavailable.
                  </li>
                ) : null}
              </ul>
            ) : Array.isArray(pool.listeners) ? (
              "None attached"
            ) : (
              "Not reported"
            )}
          </DetailField>
          <DetailField label="Description">
            {pool.description || "-"}
          </DetailField>
          <DetailField label="Created">
            {formatUtcTimestamp(pool.created_at)}
          </DetailField>
          <DetailField label="Updated">
            {formatUtcTimestamp(pool.updated_at)}
          </DetailField>
        </DetailSection>

        <DetailSection
          id="health-monitor"
          title="Health monitor"
          headingRef={monitorHeadingRef}
          actions={
            writesSupported && monitorType ? (
              healthMonitor ? (
                healthMonitor.id === pool.healthmonitor_id &&
                healthMonitor.type === monitorType ? (
                  <div className="flex items-center gap-1">
                    <EditActionButton
                      type="button"
                      compact
                      label="Edit health monitor"
                      aria-haspopup="dialog"
                      data-dialog-focus-key={`octavia-edit-monitor:${healthMonitor.id}`}
                      disabled={
                        !canChangePoolChildren ||
                        !monitorSource ||
                        !canChangeHealthMonitor(pool, healthMonitor)
                      }
                      onClick={(event) => {
                        if (monitorSource)
                          openMonitorAction(
                            {
                              action: "edit",
                              pool,
                              monitor: healthMonitor,
                              source: monitorSource,
                            },
                            event.currentTarget,
                          );
                      }}
                    />
                    <Button
                      type="button"
                      variant="ghost"
                      tone="danger"
                      size="icon-sm"
                      aria-label="Delete health monitor"
                      aria-haspopup="dialog"
                      data-dialog-focus-key={`octavia-delete-monitor:${healthMonitor.id}`}
                      title="Delete health monitor"
                      disabled={
                        !canChangePoolChildren ||
                        !canChangeHealthMonitor(pool, healthMonitor, true)
                      }
                      onClick={(event) =>
                        openMonitorAction(
                          {
                            action: "delete",
                            pool,
                            monitor: healthMonitor,
                          },
                          event.currentTarget,
                        )
                      }
                    >
                      <Trash2 className="size-4" />
                    </Button>
                  </div>
                ) : null
              ) : pool.healthmonitor_id == null ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  aria-haspopup="dialog"
                  data-dialog-focus-key={`octavia-add-monitor:${pool.id}`}
                  disabled={
                    !canChangePoolChildren || !canChangeHealthMonitor(pool)
                  }
                  onClick={(event) =>
                    openMonitorAction(
                      {
                        action: "create",
                        pool,
                        type: monitorType,
                      },
                      event.currentTarget,
                    )
                  }
                >
                  <Plus className="size-4" /> Add health monitor
                </Button>
              ) : null
            ) : null
          }
        >
          {healthMonitor ? (
            <>
              <DetailField label="Name">
                {healthMonitor.name || "-"}
              </DetailField>
              <DetailField label="ID">
                <span className="font-mono">{healthMonitor.id}</span>{" "}
                <CopyButton
                  value={healthMonitor.id}
                  label="Copy health monitor ID"
                />
              </DetailField>
              <DetailField label="Type">{healthMonitor.type}</DetailField>
              <DetailField label="Operating status">
                <Status status={healthMonitor.operating_status} />
              </DetailField>
              <DetailField label="Provisioning status">
                <Status status={healthMonitor.provisioning_status} />
              </DetailField>
              <DetailField label="Administrative state">
                {healthMonitor.admin_state_up ? "Up" : "Down"}
              </DetailField>
              <DetailField label="Interval">
                {healthMonitor.delay} s
              </DetailField>
              <DetailField label="Timeout">
                {healthMonitor.timeout} s
              </DetailField>
              <DetailField label="Success threshold">
                {healthMonitor.max_retries}
              </DetailField>
              <DetailField label="Failure threshold">
                {healthMonitor.max_retries_down}
              </DetailField>
              {healthMonitor.http_method ? (
                <DetailField label="HTTP method">
                  {healthMonitor.http_method}
                </DetailField>
              ) : null}
              {typeof healthMonitor.http_version === "number" ? (
                <DetailField label="HTTP version">
                  HTTP/{healthMonitor.http_version.toFixed(1)}
                </DetailField>
              ) : null}
              {healthMonitor.domain_name ? (
                <DetailField label="Host header">
                  {healthMonitor.domain_name}
                </DetailField>
              ) : null}
              {healthMonitor.url_path ? (
                <DetailField label="URL path">
                  {healthMonitor.url_path}
                </DetailField>
              ) : null}
              {healthMonitor.expected_codes ? (
                <DetailField label="Expected codes">
                  {healthMonitor.expected_codes}
                </DetailField>
              ) : null}
            </>
          ) : (
            <p className="px-3 py-2 text-sm text-muted-foreground">
              {pool.healthmonitor_id
                ? "Health monitor details are unavailable."
                : "No health monitor configured."}
            </p>
          )}
        </DetailSection>
      </div>

      <section className="space-y-3">
        <h2 className="text-sm font-semibold">L7 redirects</h2>
        {redirectsUnavailable ? (
          <MutationAlert variant="warning">
            {redirectPolicies.data
              ? "L7 redirects could not be refreshed. The last loaded data is shown."
              : "L7 redirects are unavailable."}
          </MutationAlert>
        ) : null}
        {redirectPolicies.data &&
        (!redirectsUnavailable || redirectPolicies.data.length) ? (
          <PoolRedirectsTable
            loadBalancerId={loadBalancer.id}
            policies={redirectPolicies.data}
          />
        ) : !redirectsUnavailable ? (
          <p
            className="rounded-md border px-3 py-6 text-center text-sm text-muted-foreground"
            role="status"
          >
            Loading L7 redirects
          </p>
        ) : null}
      </section>

      <section
        ref={membersSectionRef}
        id="members"
        className="scroll-mt-24 space-y-3"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2
            ref={memberHeadingRef}
            tabIndex={-1}
            className="text-sm font-semibold"
          >
            Members
          </h2>
          {writesSupported ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              aria-haspopup="dialog"
              data-dialog-focus-key={`octavia-add-member:${pool.id}`}
              disabled={!canChangeMembers}
              onClick={(event) =>
                openMemberAction(
                  { action: "create", pool },
                  event.currentTarget,
                )
              }
            >
              <UserPlus className="size-4" /> Add member
            </Button>
          ) : null}
        </div>
        {members?.length ? (
          <MemberTopologyTable
            key={memberTableKey}
            members={members}
            scope={memberTableScope}
            loadBalancerId={loadBalancer.id}
            busy={!canChangeMembers}
            supportsChanges={writesSupported}
            onAction={openMemberAction}
          />
        ) : (
          <p className="text-sm text-muted-foreground">
            {members === null
              ? "Member details are unavailable."
              : "No members configured."}
          </p>
        )}
      </section>
      {action?.kind === "pool" ? (
        <PoolMutationDialog
          {...(action.target.action === "delete"
            ? { target: action.target, l7Policies }
            : { target: action.target })}
          loadBalancerId={loadBalancerId}
          backendTlsSupported={backendTlsSupported && writesSupported}
          scope={{ projectId, regionId }}
          changesAvailable={Boolean(canChangePool)}
          onClose={() => setAction(null)}
          onCloseAutoFocus={onCloseAutoFocus}
          onRefresh={reloadPool}
          onSuccess={async (message) => {
            if (action.target.action === "edit") {
              setNotice({ message, at: Date.now() });
              await refreshPoolData();
              setAction(null);
              return;
            }
            skipFocusReturn();
            setAction(null);
            setDeletionNotice(message);
            void invalidatePoolData(true);
            router.replace(parentHref);
          }}
        />
      ) : null}
      {action?.kind === "member" ? (
        <MemberMutationDialog
          target={action.target}
          loadBalancerId={loadBalancerId}
          scope={{ projectId, regionId }}
          neutronAvailable={neutronAvailable}
          backupMembersSupported={backupMembersSupported}
          changesAvailable={Boolean(
            canChangeMembers &&
            (action.target.action === "create" ||
              (editableMember && canChangeOctaviaListener(editableMember))),
          )}
          onClose={() => setAction(null)}
          onCloseAutoFocus={onMemberCloseAutoFocus}
          onRefresh={reloadPool}
          onSuccess={onSuccess}
        />
      ) : null}
      {action?.kind === "monitor" ? (
        <HealthMonitorMutationDialog
          target={action.target}
          httpOptionsSupported={httpMonitorOptionsSupported}
          loadBalancerId={loadBalancerId}
          scope={{ projectId, regionId }}
          changesAvailable={Boolean(
            canChangePoolChildren &&
            (action.target.action === "create"
              ? canChangeHealthMonitor(pool)
              : healthMonitor &&
                healthMonitor.id === action.target.monitor.id &&
                canChangeHealthMonitor(
                  pool,
                  healthMonitor,
                  action.target.action === "delete",
                )),
          )}
          onClose={() => setAction(null)}
          onCloseAutoFocus={onMonitorCloseAutoFocus}
          onRefresh={reloadPool}
          onSuccess={onSuccess}
        />
      ) : null}
    </div>
  );
}
