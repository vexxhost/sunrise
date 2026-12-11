"use client";

import { useEffect, useRef, useState } from "react";
import { Ellipsis, Pencil, Play, Plus, Pause, Trash2 } from "lucide-react";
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
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import type { MutationScope } from "@/lib/mutations";
import {
  canChangeOctaviaListener,
  canChangeOctaviaListeners,
  formatOctaviaStatus,
  isOctaviaProvisioning,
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

export function L7PolicyPanel({
  data,
  supportsChanges,
  busy,
  listenerScoped = false,
  scope,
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
  onChanged: () => void;
}) {
  const [target, setTarget] = useState<L7DialogTarget | null>(null);
  const [notice, setNotice] = useState("");
  const { loadBalancer, listeners, pools, l7Policies, l7Rules } = data;
  const section = useRef<HTMLElement>(null);
  const scrolledHash = useRef("");
  useEffect(() => {
    if (!listenerScoped) return;
    const scrollToRoutingTarget = () => {
      const { hash } = window.location;
      if (!hash.startsWith("#l7-policy-") && !hash.startsWith("#l7-rule-")) {
        scrolledHash.current = "";
        return;
      }
      if (hash === scrolledHash.current) return;
      const element = document.getElementById(hash.slice(1));
      if (!element || !section.current?.contains(element)) return;
      // The routing query can render this anchor after Next.js has handled the hash.
      element.scrollIntoView({ block: "start", inline: "nearest" });
      scrolledHash.current = hash;
    };
    const frame = window.requestAnimationFrame(scrollToRoutingTarget);
    window.addEventListener("hashchange", scrollToRoutingTarget);
    return () => {
      window.cancelAnimationFrame(frame);
      window.removeEventListener("hashchange", scrollToRoutingTarget);
    };
  }, [listenerScoped, l7Policies, l7Rules]);
  const listenerById = new Map(
    listeners.map((listener) => [listener.id, listener]),
  );
  const poolById = new Map(pools.map((pool) => [pool.id, pool]));
  const httpListeners = listeners.filter(isL7HttpListener);
  const listenerChoices = httpListeners.filter(canChangeOctaviaListeners);
  const poolChoices = pools.filter(isL7HttpPool);
  const showCreate = supportsChanges && httpListeners.length > 0;
  const open = (next: L7DialogTarget) => {
    setNotice("");
    setTarget(next);
  };
  if (!showCreate && !l7Policies.length) return null;
  return (
    <section ref={section} className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h2 className="text-sm font-semibold">L7 policies</h2>
          <Badge variant="outline">{l7Policies.length}</Badge>
        </div>
        {showCreate ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={busy || !poolChoices.length || !listenerChoices.length}
            title={!poolChoices.length ? "No Active HTTP pools" : undefined}
            onClick={() => open({ action: "create-policy" })}
          >
            <Plus className="size-4" />
            Create routing policy
          </Button>
        ) : null}
      </div>
      {notice ? (
        <MutationAlert variant="success">{notice}</MutationAlert>
      ) : null}
      <div className="overflow-hidden rounded-md border">
        <Table>
          <TableHeader>
            <TableRow>
              {listenerScoped ? null : <TableHead>Listener</TableHead>}
              <TableHead>Position</TableHead>
              <TableHead>Policy</TableHead>
              <TableHead>Action</TableHead>
              <TableHead>Target</TableHead>
              <TableHead>Rules</TableHead>
              <TableHead>State</TableHead>
              <TableHead>Provisioning</TableHead>
              {supportsChanges ? (
                <TableHead className="text-right">Actions</TableHead>
              ) : null}
            </TableRow>
          </TableHeader>
          <TableBody>
            {!l7Policies.length ? (
              <TableRow>
                <TableCell
                  colSpan={
                    7 + Number(supportsChanges) + Number(!listenerScoped)
                  }
                  className="py-8 text-center text-muted-foreground"
                >
                  No L7 policies are configured.
                </TableCell>
              </TableRow>
            ) : null}
            {l7Policies
              .toSorted(
                (a, b) =>
                  a.listener_id.localeCompare(b.listener_id) ||
                  a.position - b.position,
              )
              .map((policy) => {
                const listener = listenerById.get(policy.listener_id);
                const pool = policy.redirect_pool_id
                  ? poolById.get(policy.redirect_pool_id)
                  : undefined;
                const rules = l7Rules.filter(
                  (rule) => rule.l7policy_id === policy.id,
                );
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
                  !busy &&
                  Boolean(listener && canChangeOctaviaListeners(listener));
                const active = policy.provisioning_status === "ACTIVE";
                const failed = policy.provisioning_status === "ERROR";
                const disabledPolicy = policy.admin_state_up === false;
                const rulesActive = rules.every(canChangeOctaviaListeners);
                const rulesSettled = rules.every(canChangeOctaviaListener);
                const label = policy.name || policy.id;
                const listenerId = policy.listener_id;
                const policyId = policy.id;
                return (
                  <TableRow key={policy.id} id={`l7-policy-${policy.id}`} className="scroll-mt-24">
                    {listenerScoped ? null : (
                      <TableCell className="max-w-36 whitespace-normal wrap-anywhere">
                        {listener?.name || listenerId}
                      </TableCell>
                    )}
                    <TableCell>{policy.position}</TableCell>
                    <TableCell
                      className="max-w-36 whitespace-normal wrap-anywhere"
                      title={policy.description}
                    >
                      {label}
                    </TableCell>
                    <TableCell>{formatOctaviaStatus(policy.action)}</TableCell>
                    <TableCell className="max-w-36 whitespace-normal wrap-anywhere">
                      {pool?.name ||
                        policy.redirect_pool_id ||
                        policy.redirect_url ||
                        policy.redirect_prefix ||
                        "-"}
                    </TableCell>
                    <TableCell className="max-w-56 whitespace-normal wrap-anywhere">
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
                              <div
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
                                    <span className="font-mono">
                                      {item.key}:{" "}
                                    </span>
                                  ) : null}
                                  <span className="font-mono">
                                    {item.value}
                                  </span>
                                  {!item.admin_state_up ? " (disabled)" : ""}
                                  {isOctaviaProvisioning(item)
                                    ? " (pending)"
                                    : ""}
                                </span>
                                {manageable &&
                                disabledPolicy &&
                                !failed &&
                                snapshot ? (
                                  <span className="flex shrink-0 items-center gap-1">
                                    <Button
                                      type="button"
                                      size="icon-sm"
                                      variant="ghost"
                                      aria-label={`Edit rule ${index + 1}: ${ruleLabel}`}
                                      title="Edit rule"
                                      disabled={
                                        !ready || !active || !rulesActive
                                      }
                                      onClick={() =>
                                        open({
                                          action: "edit-rule",
                                          label,
                                          listenerId,
                                          policyId,
                                          sourceRule: snapshot,
                                        })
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
                                      disabled={
                                        !ready || !active || !rulesSettled
                                      }
                                      onClick={() =>
                                        open({
                                          action: "confirm",
                                          label,
                                          listenerId,
                                          input: {
                                            action: "delete-rule",
                                            policyId,
                                            sourceRule: snapshot,
                                          },
                                        })
                                      }
                                    >
                                      <Trash2 />
                                    </Button>
                                  </span>
                                ) : null}
                              </div>
                            );
                          })
                        : ruleIds === null || ruleIds.length
                          ? "Unavailable"
                          : "No rules"}
                    </TableCell>
                    <TableCell>
                      {policy.admin_state_up ? "Enabled" : "Disabled"}
                    </TableCell>
                    <TableCell>
                      {isOctaviaProvisioning(policy) ? (
                        <ProgressStatusBadge
                          label={formatOctaviaStatus(
                            policy.provisioning_status,
                          )}
                        />
                      ) : (
                        <Badge
                          variant={octaviaStatusVariant(
                            policy.provisioning_status,
                          )}
                        >
                          {formatOctaviaStatus(policy.provisioning_status)}
                        </Badge>
                      )}
                    </TableCell>
                    {supportsChanges ? (
                      <TableCell className="text-right">
                        {manageable && ruleSnapshots ? (
                          <DropdownMenu modal={false}>
                            <DropdownMenuTrigger asChild>
                              <Button
                                type="button"
                                variant="ghost"
                                size="icon-sm"
                                title="Routing policy actions"
                                aria-label={`Actions for ${label}`}
                                disabled={!ready || (!active && !failed)}
                              >
                                <Ellipsis className="size-4" />
                              </Button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="end">
                              {failed ? (
                                <DropdownMenuItem
                                  variant="destructive"
                                  disabled={!rulesSettled}
                                  onSelect={() =>
                                    open({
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
                                    disabled={
                                      !active ||
                                      !poolChoices.length ||
                                      !rulesActive
                                    }
                                    onSelect={() => {
                                      const policyOrder = listener
                                        ? readL7PolicyOrder(
                                            listener,
                                            l7Policies.filter(
                                              (entry) =>
                                                entry.listener_id ===
                                                listenerId,
                                            ),
                                          )
                                        : null;
                                      open({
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
                                      ruleSnapshots.length >=
                                        L7_POLICY_MAX_RULES
                                    }
                                    onSelect={() =>
                                      open({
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
                                        open({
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
                              {!failed &&
                              (ruleSnapshots.length > 0 || !disabledPolicy) ? (
                                <DropdownMenuItem
                                  disabled={
                                    !active ||
                                    (disabledPolicy
                                      ? !rulesActive ||
                                        !pool ||
                                        !isL7HttpPool(pool)
                                      : !rulesSettled)
                                  }
                                  onSelect={() =>
                                    open({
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
                                  {disabledPolicy
                                    ? "Enable policy"
                                    : "Disable policy"}
                                </DropdownMenuItem>
                              ) : null}
                            </DropdownMenuContent>
                          </DropdownMenu>
                        ) : null}
                      </TableCell>
                    ) : null}
                  </TableRow>
                );
              })}
          </TableBody>
        </Table>
      </div>
      {target ? (
        <L7PolicyDialog
          target={target}
          scope={scope}
          loadBalancerId={loadBalancer.id}
          listeners={listenerChoices}
          listenerScoped={listenerScoped}
          pools={poolChoices}
          onClose={() => setTarget(null)}
          onSuccess={(message) => {
            setTarget(null);
            setNotice(message);
            onChanged();
          }}
        />
      ) : null}
    </section>
  );
}
