"use client";

import { useRef, useState, type ReactNode } from "react";
import type { ColumnDef } from "@tanstack/react-table";
import {
  Ellipsis,
  ListTree,
  Pencil,
  Play,
  Plus,
  Pause,
  Trash2,
} from "lucide-react";
import type { CompactTableLayout } from "@/components/DataTable/CompactTable";
import {
  RelatedResourceAnchor,
  RelatedResourcesTable,
} from "@/components/DataTable/RelatedResourcesTable";
import { ResourceNameCell } from "@/components/DataTable/ResourceNameCell";
import { useRelatedResourceAnchor } from "@/components/DataTable/useRelatedResourceAnchor";
import {
  L7PolicyDialog,
  type L7DialogTarget,
} from "@/components/LoadBalancer/L7PolicyDialog";
import { MutationAlert } from "@/components/mutations/MutationAlert";
import { ProgressStatusBadge } from "@/components/resources/ProgressStatusBadge";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useDialogFocusReturn } from "@/hooks/useDialogFocusReturn";
import type { MutationScope } from "@/lib/mutations";
import {
  canChangeOctaviaListener,
  canChangeOctaviaListeners,
  formatOctaviaStatus,
  isOctaviaProvisioning,
  loadBalancerListenerPath,
  loadBalancerPoolPath,
  octaviaStatusVariant,
} from "@/lib/openstack/octavia";
import {
  formatL7RuleMatch,
  isL7HttpListener,
  isL7HttpPool,
  L7_POLICY_MAX_RULES,
  l7PolicyRuleIds,
  readL7PolicyOrder,
  readL7PoolPolicy,
  readL7RuleSet,
  type L7RoutingPool,
} from "@/lib/openstack/octavia-l7-settings";
import type { OctaviaLoadBalancerDetails } from "@/types/openstack";

type L7PolicyRow = {
  id: string;
  label: string;
  listener: ReactNode;
  position: number;
  policy: ReactNode;
  action: string;
  target: ReactNode;
  rules: ReactNode;
  state: string;
  provisioning: ReactNode;
  actions: ReactNode;
};

const routingLayout: CompactTableLayout<L7PolicyRow> = {
  primary: { id: "policy", label: "Policy", includeInDetails: true },
  secondary: { id: "position", label: "Position", widthClassName: "w-20" },
  getRowLabel: (row) => row.label,
  getRowAnchor: (row) => `l7-policy-${row.id}`,
  fullWidthDetails: ["listener", "target", "rules", "actions"],
};

function policyColumn(
  id: Exclude<keyof L7PolicyRow, "id" | "label">,
  header: string,
): ColumnDef<L7PolicyRow> {
  return { id, header, cell: ({ row }) => row.original[id] };
}

// Keep cell renderers stable so a routing refresh does not remount focused controls.
const policyColumns = [
  policyColumn("listener", "Listener"),
  policyColumn("position", "Position"),
  policyColumn("policy", "Policy"),
  policyColumn("action", "Action"),
  policyColumn("target", "Target"),
  policyColumn("rules", "Rules"),
  policyColumn("state", "State"),
  policyColumn("provisioning", "Provisioning"),
  policyColumn("actions", "Actions"),
];

export function L7PolicyPanel({
  data,
  supportsChanges,
  busy,
  listenerScoped = false,
  scope,
  onRefresh,
  onChanged,
}: {
  data: Pick<
    OctaviaLoadBalancerDetails,
    "loadBalancer" | "listeners" | "l7Policies" | "l7Rules"
  > & { pools: L7RoutingPool[] };
  supportsChanges: boolean;
  busy: boolean;
  listenerScoped?: boolean;
  scope: MutationScope;
  onRefresh: () => Promise<void>;
  onChanged: () => Promise<void> | void;
}) {
  const [target, setTarget] = useState<L7DialogTarget | null>(null);
  const [notice, setNotice] = useState("");
  const { loadBalancer, listeners, pools, l7Policies, l7Rules } = data;
  const { sectionRef, rowId, tableKey } = useRelatedResourceAnchor(
    (fragment) => {
      const rule = l7Rules.find((item) => fragment === `l7-rule-${item.id}`);
      return l7Policies.find((policy) =>
        rule
          ? rule.l7policy_id === policy.id
          : fragment === `l7-policy-${policy.id}`,
      )?.id;
    },
  );
  const headingRef = useRef<HTMLHeadingElement>(null);
  const menuHandoff = useRef<string | null>(null);
  const restorePolicyButton = useRef<string | undefined>(undefined);
  const closing = useRef(false);
  const { triggerRef, onCloseAutoFocus } = useDialogFocusReturn(() => {
    if (restorePolicyButton.current) {
      const buttons = sectionRef.current?.querySelectorAll<HTMLButtonElement>(
        `button[data-dialog-focus-key="${CSS.escape(restorePolicyButton.current)}"]:not(:disabled)`,
      );
      const button = Array.from(buttons ?? []).find(
        (item) => item.getClientRects().length,
      );
      if (button) return button;
    }
    return headingRef.current;
  });
  const listenerById = new Map(
    listeners.map((listener) => [listener.id, listener]),
  );
  const poolById = new Map(pools.map((pool) => [pool.id, pool]));
  const httpListeners = listeners.filter(isL7HttpListener);
  const listenerChoices = httpListeners.filter(canChangeOctaviaListeners);
  const poolChoices = pools.filter(isL7HttpPool);
  const showCreate = supportsChanges && httpListeners.length > 0;
  const open = (
    next: L7DialogTarget,
    trigger: HTMLButtonElement | null,
    policyButton?: string,
  ) => {
    triggerRef.current = trigger;
    restorePolicyButton.current = policyButton;
    closing.current = false;
    setNotice("");
    setTarget(next);
  };
  const close = () => {
    closing.current = true;
    setTarget(null);
  };
  if (!showCreate && !l7Policies.length && !target) return null;
  const rows: L7PolicyRow[] = l7Policies
    .toSorted(
      (a, b) =>
        a.listener_id.localeCompare(b.listener_id) || a.position - b.position,
    )
    .map((policy) => {
      const listener = listenerById.get(policy.listener_id);
      const pool = policy.redirect_pool_id
        ? poolById.get(policy.redirect_pool_id)
        : undefined;
      const rules = l7Rules.filter((rule) => rule.l7policy_id === policy.id);
      const ruleIds = l7PolicyRuleIds(policy);
      const current = readL7PoolPolicy(policy);
      const ruleSnapshots = readL7RuleSet(policy, rules);
      const snapshotById = new Map(
        ruleSnapshots?.map((snapshot) => [snapshot.id, snapshot]),
      );
      const manageable =
        supportsChanges &&
        listener &&
        isL7HttpListener(listener) &&
        current &&
        ruleSnapshots !== null &&
        typeof policy.admin_state_up === "boolean";
      const ready =
        !busy && Boolean(listener && canChangeOctaviaListeners(listener));
      const active = policy.provisioning_status === "ACTIVE";
      const failed = policy.provisioning_status === "ERROR";
      const disabledPolicy = policy.admin_state_up === false;
      const rulesActive = rules.every(canChangeOctaviaListeners);
      const rulesSettled = rules.every(canChangeOctaviaListener);
      const label = policy.name || policy.id;
      const listenerId = policy.listener_id;
      const policyId = policy.id;
      const menuKey = `octavia-l7-policy-menu:${policyId}`;
      const openFromMenu = (next: L7DialogTarget) => {
        menuHandoff.current = menuKey;
        const trigger = sectionRef.current?.querySelector<HTMLButtonElement>(
          `button[data-dialog-focus-key="${CSS.escape(menuKey)}"][data-state="open"]`,
        );
        open(next, trigger ?? null, menuKey);
      };
      const listenerName = listener?.name || listenerId;
      return {
        id: policyId,
        label,
        listener: listener ? (
          <ResourceNameCell
            href={loadBalancerListenerPath(loadBalancer.id, listenerId)}
            value={listenerName}
          />
        ) : (
          listenerId
        ),
        position: policy.position,
        policy: (
          <div>
            <span
              className="block in-data-[compact-preview=true]:line-clamp-3"
              title={policy.description || label}
            >
              {label}
            </span>
            {!listenerScoped && (
              <span className="hidden text-xs text-muted-foreground in-data-[compact-preview=true]:line-clamp-1">
                {listenerName}
              </span>
            )}
          </div>
        ),
        action: formatOctaviaStatus(policy.action),
        target: pool ? (
          <ResourceNameCell
            href={loadBalancerPoolPath(loadBalancer.id, pool.id)}
            value={pool.name || pool.id}
          />
        ) : (
          policy.redirect_pool_id ||
          policy.redirect_url ||
          policy.redirect_prefix ||
          "-"
        ),
        rules: (
          <div className="space-y-1">
            {ruleSnapshots && ruleSnapshots.length > 1 ? (
              <Badge variant="outline" className="mb-1">
                All must match
              </Badge>
            ) : null}
            {rules.length
              ? rules.map((item, index) => {
                  const snapshot =
                    typeof item.id === "string"
                      ? snapshotById.get(item.id.toLowerCase())
                      : undefined;
                  const ruleLabel =
                    snapshot && formatL7RuleMatch(snapshot.settings);
                  return (
                    <RelatedResourceAnchor
                      key={item.id}
                      id={`l7-rule-${item.id}`}
                      className="flex scroll-mt-24 items-start justify-between gap-2"
                    >
                      <span className="min-w-0 wrap-anywhere">
                        {item.type === "HOST_NAME"
                          ? "Hostname"
                          : item.type === "HEADER"
                            ? "HTTP header"
                            : formatOctaviaStatus(item.type)}{" "}
                        {item.invert ? "not " : ""}
                        {formatOctaviaStatus(item.compare_type)}{" "}
                        {item.key ? (
                          <span className="font-mono">{item.key}: </span>
                        ) : null}
                        <span className="font-mono">{item.value}</span>
                        {!item.admin_state_up ? " (disabled)" : ""}
                        {isOctaviaProvisioning(item) ? " (pending)" : ""}
                      </span>
                      {manageable && disabledPolicy && !failed && snapshot ? (
                        <span className="flex shrink-0 items-center gap-1">
                          <Button
                            type="button"
                            size="icon-sm"
                            variant="ghost"
                            aria-label={`Edit rule ${index + 1}: ${ruleLabel}`}
                            title="Edit rule"
                            data-dialog-focus-key={`octavia-l7-rule-edit:${item.id}`}
                            disabled={!ready || !active || !rulesActive}
                            onClick={(event) =>
                              open(
                                {
                                  action: "edit-rule",
                                  label,
                                  listenerId,
                                  policyId,
                                  sourceRule: snapshot,
                                },
                                event.currentTarget,
                                menuKey,
                              )
                            }
                          >
                            <Pencil />
                          </Button>
                          <Button
                            type="button"
                            size="icon-sm"
                            variant="ghost"
                            tone="danger"
                            aria-label={`Delete rule ${index + 1}: ${ruleLabel}`}
                            title="Delete rule"
                            data-dialog-focus-key={`octavia-l7-rule-delete:${item.id}`}
                            disabled={!ready || !active || !rulesSettled}
                            onClick={(event) =>
                              open(
                                {
                                  action: "confirm",
                                  label,
                                  listenerId,
                                  input: {
                                    action: "delete-rule",
                                    policyId,
                                    sourceRule: snapshot,
                                  },
                                },
                                event.currentTarget,
                                menuKey,
                              )
                            }
                          >
                            <Trash2 />
                          </Button>
                        </span>
                      ) : null}
                    </RelatedResourceAnchor>
                  );
                })
              : ruleIds === null || ruleIds.length
                ? "Unavailable"
                : "No rules"}
          </div>
        ),
        state: policy.admin_state_up ? "Enabled" : "Disabled",
        provisioning: isOctaviaProvisioning(policy) ? (
          <ProgressStatusBadge
            label={formatOctaviaStatus(policy.provisioning_status)}
          />
        ) : (
          <Badge variant={octaviaStatusVariant(policy.provisioning_status)}>
            {formatOctaviaStatus(policy.provisioning_status)}
          </Badge>
        ),
        actions:
          manageable && ruleSnapshots ? (
            <DropdownMenu modal={false}>
              <DropdownMenuTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  title="Routing policy actions"
                  aria-label={`Actions for ${label}`}
                  data-dialog-focus-key={menuKey}
                  disabled={!ready || (!active && !failed)}
                >
                  <Ellipsis className="size-4" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent
                align="end"
                onCloseAutoFocus={(event) => {
                  if (menuHandoff.current !== menuKey) return;
                  menuHandoff.current = null;
                  event.preventDefault();
                }}
              >
                {failed ? (
                  <DropdownMenuItem
                    variant="destructive"
                    disabled={!rulesSettled}
                    onSelect={() =>
                      openFromMenu({
                        action: "confirm",
                        label,
                        listenerId,
                        input: {
                          action: "delete-failed-policy",
                          policyId,
                          poolId: current.redirect_pool_id,
                          sourceRules: ruleSnapshots,
                        },
                      })
                    }
                  >
                    <Trash2 /> Delete failed policy
                  </DropdownMenuItem>
                ) : null}
                {disabledPolicy && !failed ? (
                  <>
                    <DropdownMenuItem
                      disabled={!active || !poolChoices.length || !rulesActive}
                      onSelect={() => {
                        const policyOrder = listener
                          ? readL7PolicyOrder(
                              listener,
                              l7Policies.filter(
                                (entry) => entry.listener_id === listenerId,
                              ),
                            )
                          : null;
                        openFromMenu({
                          action: "edit-policy",
                          listenerId,
                          policyId,
                          source: current,
                          policyOrder:
                            policyOrder && policyOrder.length > 1
                              ? policyOrder
                              : undefined,
                        });
                      }}
                    >
                      <Pencil /> Edit policy
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      disabled={
                        !active ||
                        !rulesActive ||
                        ruleSnapshots.length >= L7_POLICY_MAX_RULES
                      }
                      onSelect={() =>
                        openFromMenu({
                          action: "add-rule",
                          label,
                          listenerId,
                          policyId,
                          sourceRules: ruleSnapshots,
                        })
                      }
                    >
                      <Plus /> Add rule
                    </DropdownMenuItem>
                    {!ruleSnapshots.length ? (
                      <DropdownMenuItem
                        variant="destructive"
                        onSelect={() =>
                          openFromMenu({
                            action: "confirm",
                            label,
                            listenerId,
                            input: {
                              action: "delete-policy",
                              policyId,
                            },
                          })
                        }
                      >
                        <Trash2 /> Delete policy
                      </DropdownMenuItem>
                    ) : null}
                  </>
                ) : null}
                {!failed && (ruleSnapshots.length > 0 || !disabledPolicy) ? (
                  <DropdownMenuItem
                    disabled={
                      !active ||
                      (disabledPolicy
                        ? !rulesActive || !pool || !isL7HttpPool(pool)
                        : !rulesSettled)
                    }
                    onSelect={() =>
                      openFromMenu({
                        action: "confirm",
                        label,
                        listenerId,
                        input: {
                          action: "set-enabled",
                          policyId,
                          enabled: disabledPolicy,
                          poolId: current.redirect_pool_id,
                          sourceRules: ruleSnapshots,
                        },
                      })
                    }
                  >
                    {disabledPolicy ? <Play /> : <Pause />}
                    {disabledPolicy ? "Enable policy" : "Disable policy"}
                  </DropdownMenuItem>
                ) : null}
              </DropdownMenuContent>
            </DropdownMenu>
          ) : null,
      };
    });
  const columns = policyColumns.filter(
    ({ id }) =>
      (id !== "listener" || !listenerScoped) &&
      (id !== "actions" || supportsChanges),
  );
  return (
    <section ref={sectionRef} className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h2 ref={headingRef} tabIndex={-1} className="text-sm font-semibold">
            L7 policies
          </h2>
          <Badge variant="outline">{l7Policies.length}</Badge>
        </div>
        {showCreate ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={busy || !poolChoices.length || !listenerChoices.length}
            title={!poolChoices.length ? "No Active HTTP pools" : undefined}
            onClick={(event) =>
              open({ action: "create-policy" }, event.currentTarget)
            }
          >
            <Plus className="size-4" />
            Create routing policy
          </Button>
        ) : null}
      </div>
      {notice ? (
        <MutationAlert variant="success">{notice}</MutationAlert>
      ) : null}
      <RelatedResourcesTable
        key={tableKey}
        columns={columns}
        data={rows}
        emptyIcon={ListTree}
        emptyMessage="No L7 policies are configured."
        layout={{ ...routingLayout, defaultExpandedRowId: rowId }}
        resourceName="L7 policy"
      />
      {target ? (
        <L7PolicyDialog
          target={target}
          scope={scope}
          loadBalancerId={loadBalancer.id}
          listeners={listenerChoices}
          listenerScoped={listenerScoped}
          pools={poolChoices}
          busy={busy || !supportsChanges}
          onClose={close}
          onCloseAutoFocus={(event) => {
            // The form can become a recovery dialog without closing the workflow.
            if (closing.current) onCloseAutoFocus(event);
            else event.preventDefault();
          }}
          onRefresh={onRefresh}
          onSuccess={async (message) => {
            setNotice(message);
            await onChanged();
            close();
          }}
        />
      ) : null}
    </section>
  );
}
