"use client";

import { useRef, useState, useTransition } from "react";
import { Plus, Save } from "lucide-react";
import { OctaviaComponentRecoveryDialog } from "@/components/LoadBalancer/OctaviaComponentRecoveryDialog";
import { MutationAlert } from "@/components/mutations/MutationAlert";
import { MutationConfirmationDialog } from "@/components/mutations/MutationConfirmationDialog";
import { QuotaImpactPreview } from "@/components/quotas/QuotaImpactPreview";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useProjectQuotaImpact } from "@/hooks/queries/useQuotas";
import { useOctaviaMutationRecovery } from "@/hooks/useOctaviaMutationRecovery";
import { useRegisterOctaviaComponent } from "@/hooks/useRegisterOctaviaComponent";
import {
  couldBeUnconfirmedOpenStackWrite,
  type MutationScope,
} from "@/lib/mutations";
import { getOctaviaComponentStatus } from "@/lib/openstack/octavia-component-status-actions";
import {
  mutateOctaviaL7Action,
  type OctaviaL7Mutation,
} from "@/lib/openstack/octavia-l7-actions";
import {
  formatL7RuleMatch,
  L7_HEADER_FIELD_MAX_LENGTH,
  L7_HOST_VALUE_MAX_LENGTH,
  L7_PATH_MAX_LENGTH,
  l7PoolPolicySchema,
  l7RuleSettingsSchema,
  sameL7PoolPolicy,
  sameL7RuleSettings,
  type L7PoolPolicySettings,
  type L7RuleSettings,
  type L7RuleSnapshot,
  type L7RoutingPool,
} from "@/lib/openstack/octavia-l7-settings";
import type { OctaviaListener } from "@/types/openstack";

type ConfirmationInput = Extract<
  OctaviaL7Mutation,
  {
    action:
      "set-enabled" | "delete-policy" | "delete-failed-policy" | "delete-rule";
  }
>;
type RuleSnapshot = Extract<
  OctaviaL7Mutation,
  { action: "edit-rule" }
>["sourceRule"];

const ruleValueField = {
  PATH: { label: "Path", placeholder: "/api/", maxLength: L7_PATH_MAX_LENGTH },
  HOST_NAME: {
    label: "Host (optional port)",
    placeholder: "app.example.test",
    maxLength: L7_HOST_VALUE_MAX_LENGTH,
  },
  HEADER: {
    label: "Header value",
    placeholder: "preview",
    maxLength: L7_HEADER_FIELD_MAX_LENGTH,
  },
};

const ruleMatchField = {
  PATH: "Path",
  HOST_NAME: "Hostname",
  HEADER: "HTTP header",
};

function emptyRule(type: L7RuleSettings["type"]): L7RuleSettings {
  switch (type) {
    case "PATH":
      return { type, compare_type: "STARTS_WITH", value: "" };
    case "HEADER":
      return { type, compare_type: "EQUAL_TO", key: "", value: "" };
    case "HOST_NAME":
      return { type, compare_type: "EQUAL_TO", value: "" };
  }
}

export type L7DialogTarget =
  | { action: "create-policy" }
  | {
      action: "edit-policy";
      listenerId: string;
      policyId: string;
      source: L7PoolPolicySettings;
      policyOrder?: string[];
    }
  | {
      action: "add-rule";
      listenerId: string;
      policyId: string;
      label: string;
      sourceRules: L7RuleSnapshot[];
    }
  | {
      action: "edit-rule";
      listenerId: string;
      policyId: string;
      label: string;
      sourceRule: RuleSnapshot;
    }
  | {
      action: "confirm";
      listenerId: string;
      label: string;
      input: ConfirmationInput;
    };

function recoveryTarget(
  target: L7DialogTarget,
  loadBalancerId: string,
  listenerId: string,
) {
  const input = target.action === "confirm" ? target.input : target;
  const { action } = input;
  const policyId = "policyId" in input ? input.policyId : undefined;
  const ruleId = "sourceRule" in input ? input.sourceRule.id : undefined;
  const isRule = action === "add-rule" || Boolean(ruleId);
  const parent = { loadBalancerId, listenerId };
  const removal =
    action === "delete-rule"
      ? {
          kind: "octavia-l7-rule-delete" as const,
          ...parent,
          policyId: input.policyId,
          id: input.sourceRule.id,
        }
      : action === "delete-policy" || action === "delete-failed-policy"
        ? {
            kind: "octavia-l7-policy-delete" as const,
            ...parent,
            id: input.policyId,
          }
        : undefined;
  const intent: "delete" | "create" | "edit" = removal
    ? "delete"
    : action === "create-policy" || action === "add-rule"
      ? "create"
      : "edit";

  return {
    action: intent,
    resource: isRule ? ("l7-rule" as const) : ("l7-policy" as const),
    parentId: isRule ? policyId : listenerId,
    resourceId: isRule ? ruleId : policyId,
    label: isRule ? "Routing rule" : "Routing policy",
    removal,
  };
}

export function L7PolicyDialog({
  target,
  scope,
  loadBalancerId,
  listeners,
  listenerScoped = false,
  pools,
  busy,
  onClose,
  onCloseAutoFocus,
  onRefresh,
  onSuccess,
}: {
  target: L7DialogTarget;
  scope: MutationScope;
  loadBalancerId: string;
  listeners: OctaviaListener[];
  listenerScoped?: boolean;
  pools: L7RoutingPool[];
  busy: boolean;
  onClose: () => void;
  onCloseAutoFocus: React.ComponentProps<
    typeof DialogContent
  >["onCloseAutoFocus"];
  onRefresh: () => Promise<void>;
  onSuccess: (message: string) => Promise<void> | void;
}) {
  const registerComponent = useRegisterOctaviaComponent();
  const [original] = useState(() => ({ scope, loadBalancerId, target }));
  const [listenerId, setListenerId] = useState(() =>
    "listenerId" in target
      ? target.listenerId
      : listeners.length === 1
        ? listeners[0].id
        : "",
  );
  const [policy, setPolicy] = useState<L7PoolPolicySettings>(() =>
    target.action === "edit-policy"
      ? target.source
      : { name: "", description: "", redirect_pool_id: "" },
  );
  const policyOrder =
    target.action === "edit-policy" ? target.policyOrder : undefined;
  const currentPosition =
    target.action === "edit-policy" && policyOrder
      ? policyOrder.indexOf(target.policyId) + 1
      : 0;
  const [position, setPosition] = useState(() => String(currentPosition));
  const [rule, setRule] = useState<L7RuleSettings>(() =>
    target.action === "edit-rule"
      ? target.sourceRule.settings
      : emptyRule("PATH"),
  );
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [attempted, setAttempted] = useState(false);
  const inFlight = useRef(false);
  const operation = recoveryTarget(
    original.target,
    original.loadBalancerId,
    listenerId,
  );
  const creating = operation.action === "create";
  const { recovery, setRecovery } = useOctaviaMutationRecovery(
    original.scope,
    operation.resource,
    original.loadBalancerId,
    operation.action,
    operation.resourceId,
    operation.parentId,
  );
  const quota = useProjectQuotaImpact({
    enabled: creating,
    projectId: scope.projectId,
    regionId: scope.regionId,
    requests: [
      {
        metricId: target.action === "create-policy" ? "l7policy" : "l7rule",
        requested: 1,
      },
    ],
    serviceId: "load-balancing",
  });
  const close = () => {
    if (!inFlight.current && !pending) onClose();
  };
  const run = (input: OctaviaL7Mutation) => {
    if (
      pending ||
      inFlight.current ||
      recovery ||
      busy ||
      !listeners.some(({ id }) => id === listenerId)
    )
      return;
    inFlight.current = true;
    setError(null);
    startTransition(async () => {
      try {
        const result = await mutateOctaviaL7Action(
          original.scope,
          original.loadBalancerId,
          listenerId,
          input,
        ).catch(() => undefined);
        if (
          !result ||
          (!result.ok && couldBeUnconfirmedOpenStackWrite(result.error))
        ) {
          setRecovery({
            kind: "unconfirmed",
            message: creating
              ? `Octavia did not confirm creation. Check the current ${operation.label.toLowerCase()} list, then reload this page before trying again.`
              : operation.removal
                ? "Octavia did not confirm removal. Check the removal status before continuing."
                : "Octavia did not confirm the change. Reload the current routing details before editing again.",
          });
          return;
        }
        if (!result.ok) {
          const { code, message } = result.error;
          if (
            code === "conflict" ||
            code === "not-found" ||
            code === "context-changed"
          ) {
            setRecovery({ kind: "stale", message });
          } else {
            setError(message);
          }
          return;
        }
        const parent = { loadBalancerId: original.loadBalancerId, listenerId };
        if (input.action === "create-policy") {
          registerComponent(
            { kind: "octavia-l7-policy-create", ...parent },
            result,
            input.settings.name,
          );
        } else if (input.action === "add-rule") {
          registerComponent(
            {
              kind: "octavia-l7-rule-create",
              ...parent,
              policyId: input.policyId,
            },
            result,
            original.target.action === "add-rule"
              ? original.target.label
              : "Routing rule",
          );
        } else if (operation.removal && original.target.action === "confirm") {
          registerComponent(operation.removal, result, original.target.label);
        }
        await onSuccess(result.message);
      } finally {
        inFlight.current = false;
      }
    });
  };
  const check = () => {
    if (!recovery || pending || inFlight.current) return;
    inFlight.current = true;
    setError(null);
    startTransition(async () => {
      try {
        if (operation.removal && recovery.kind === "unconfirmed") {
          const result = await getOctaviaComponentStatus(
            original.scope,
            operation.removal,
          );
          if (!result.ok || result.data !== "succeeded") {
            setError(
              !result.ok
                ? result.error.message
                : `${operation.label} removal has not been confirmed.`,
            );
            return;
          }
          await onSuccess(`${operation.label} removal confirmed.`);
          setRecovery(null);
          return;
        }
        await onRefresh();
        if (!creating || recovery.kind === "stale") setRecovery(null);
        onClose();
      } catch {
        setError("Could not verify the current routing details. Try again.");
      } finally {
        inFlight.current = false;
      }
    });
  };
  if (recovery) {
    return (
      <OctaviaComponentRecoveryDialog
        label={operation.label}
        action={operation.action}
        recovery={recovery}
        error={error}
        pending={pending}
        onClose={close}
        onCloseAutoFocus={onCloseAutoFocus}
        onCheck={check}
      />
    );
  }
  if (target.action === "confirm") {
    const { label, input } = target;
    const match =
      input.action === "delete-rule"
        ? formatL7RuleMatch(input.sourceRule.settings)
        : undefined;
    const reviewRules =
      input.action === "delete-failed-policy" ||
      (input.action === "set-enabled" && input.enabled)
        ? input.sourceRules
        : [];
    const deleting = input.action !== "set-enabled";
    const command =
      input.action === "set-enabled"
        ? input.enabled
          ? "Enable routing policy"
          : "Disable routing policy"
        : input.action === "delete-policy"
          ? "Delete routing policy"
          : input.action === "delete-failed-policy"
            ? "Delete failed policy"
            : "Delete rule";
    const description =
      input.action === "set-enabled" ? (
        input.enabled ? (
          "Requests that match every rule will be routed to the selected pool when the listener is enabled."
        ) : (
          "Matching requests will no longer be routed by this policy."
        )
      ) : input.action === "delete-policy" ? (
        "The disabled policy will be removed. Its listener and pool will remain."
      ) : input.action === "delete-failed-policy" ? (
        <>
          The failed policy
          {reviewRules.length === 1
            ? " and its rule"
            : reviewRules.length > 1
              ? ` and its ${reviewRules.length} rules`
              : ""}{" "}
          will be permanently removed. Its listener and pool will remain.
        </>
      ) : (
        <>
          The rule <code className="wrap-anywhere">{match}</code> will be
          removed. The policy will stay disabled.
        </>
      );
    return (
      <MutationConfirmationDialog
        open
        onOpenChange={(open) => !open && close()}
        title={command + "?"}
        description={
          <>
            <span className="wrap-anywhere font-medium">{label}</span>:{" "}
            {description}
          </>
        }
        confirmLabel={command}
        variant={deleting ? "destructive" : "default"}
        pending={pending}
        confirmDisabled={busy}
        error={error}
        onConfirm={() => run(input)}
        onCloseAutoFocus={onCloseAutoFocus}
      >
        {reviewRules.length ? (
          <ul className="max-h-36 list-disc space-y-1 overflow-y-auto pl-5 text-sm">
            {reviewRules.map(({ id, settings }) => (
              <li key={id} className="wrap-anywhere">
                {ruleMatchField[settings.type]}{" "}
                {settings.compare_type === "STARTS_WITH"
                  ? "starts with"
                  : "equals"}{" "}
                <code>{formatL7RuleMatch(settings)}</code>
              </li>
            ))}
          </ul>
        ) : null}
      </MutationConfirmationDialog>
    );
  }
  const policyForm =
    target.action === "create-policy" || target.action === "edit-policy";
  const verb = creating ? (policyForm ? "Create" : "Add") : "Edit";
  const title = verb + (policyForm ? " routing policy" : " rule");
  const parsedPolicy = l7PoolPolicySchema.safeParse(policy);
  const parsedRule = l7RuleSettingsSchema.safeParse(rule);
  const valueField = ruleValueField[rule.type];
  const matchingPool = pools.some(({ id }) => id === policy.redirect_pool_id);
  const matchingListener = listeners.some(({ id }) => id === listenerId);
  const nextPosition = Number(position);
  const validPosition =
    !policyOrder ||
    (Number.isInteger(nextPosition) &&
      nextPosition >= 1 &&
      nextPosition <= policyOrder.length);
  const orderChange =
    policyOrder && nextPosition !== currentPosition
      ? { before: policyOrder, position: nextPosition }
      : undefined;
  const changed =
    target.action === "edit-policy"
      ? Boolean(orderChange) || !sameL7PoolPolicy(policy, target.source)
      : target.action === "edit-rule"
        ? !sameL7RuleSettings(rule, target.sourceRule.settings)
        : true;
  const fieldError =
    !policyForm && attempted && !parsedRule.success
      ? parsedRule.error.issues[0]?.message
      : null;
  return (
    <Dialog open onOpenChange={(open) => !open && close()}>
      <DialogContent
        className="max-h-[90dvh] overflow-y-auto sm:max-w-lg"
        onCloseAutoFocus={onCloseAutoFocus}
        showCloseButton={!pending}
      >
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription className="wrap-anywhere">
            {"label" in target
              ? target.label
              : target.action === "edit-policy"
                ? target.source.name || target.policyId
                : "HTTP routing to a pool. New policies start disabled."}
          </DialogDescription>
        </DialogHeader>
        <form
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            setAttempted(true);
            if (
              pending ||
              !changed ||
              !validPosition ||
              (creating && quota.issues.length)
            )
              return;
            if (policyForm && parsedPolicy.success && matchingPool) {
              if (target.action === "create-policy" && matchingListener) {
                run({ action: target.action, settings: parsedPolicy.data });
              } else if (target.action === "edit-policy") {
                run({
                  action: target.action,
                  policyId: target.policyId,
                  settings: parsedPolicy.data,
                  source: target.source,
                  ...(orderChange ? { order: orderChange } : {}),
                });
              }
            } else if (!policyForm && parsedRule.success) {
              if (target.action === "add-rule")
                run({
                  action: target.action,
                  policyId: target.policyId,
                  settings: parsedRule.data,
                  sourceRules: target.sourceRules,
                });
              if (target.action === "edit-rule")
                run({
                  action: target.action,
                  policyId: target.policyId,
                  settings: parsedRule.data,
                  sourceRule: target.sourceRule,
                });
            }
          }}
        >
          {error || fieldError ? (
            <MutationAlert variant="error">{error || fieldError}</MutationAlert>
          ) : null}
          {policyForm ? (
            <>
              {target.action === "create-policy" && !listenerScoped ? (
                <div className="space-y-2">
                  <Label htmlFor="l7-listener">HTTP listener</Label>
                  <Select
                    value={listenerId}
                    onValueChange={(id) => {
                      setError(null);
                      setListenerId(id);
                    }}
                    disabled={pending}
                  >
                    <SelectTrigger id="l7-listener" className="w-full">
                      <SelectValue placeholder="Select an HTTP listener" />
                    </SelectTrigger>
                    <SelectContent>
                      {listeners.map((listener) => (
                        <SelectItem key={listener.id} value={listener.id}>
                          {listener.name || listener.id} :
                          {listener.protocol_port}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              ) : null}
              <div className="space-y-2">
                <Label htmlFor="l7-policy-name">Name</Label>
                <Input
                  id="l7-policy-name"
                  value={policy.name}
                  maxLength={255}
                  disabled={pending}
                  onChange={(event) =>
                    setPolicy({ ...policy, name: event.target.value })
                  }
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="l7-policy-description">Description</Label>
                <Input
                  id="l7-policy-description"
                  value={policy.description}
                  maxLength={255}
                  disabled={pending}
                  onChange={(event) =>
                    setPolicy({ ...policy, description: event.target.value })
                  }
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="l7-target-pool">Target pool</Label>
                <Select
                  value={policy.redirect_pool_id}
                  onValueChange={(id) =>
                    setPolicy({ ...policy, redirect_pool_id: id })
                  }
                  disabled={pending}
                >
                  <SelectTrigger id="l7-target-pool" className="w-full">
                    <SelectValue placeholder="Select an HTTP pool" />
                  </SelectTrigger>
                  <SelectContent>
                    {pools.map((pool) => (
                      <SelectItem key={pool.id} value={pool.id}>
                        {pool.name || pool.id}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              {policyOrder ? (
                <div className="space-y-2">
                  <Label htmlFor="l7-policy-position">Position</Label>
                  <Input
                    id="l7-policy-position"
                    type="number"
                    required
                    min={1}
                    max={policyOrder.length}
                    step={1}
                    value={position}
                    disabled={pending}
                    onChange={(event) => setPosition(event.target.value)}
                  />
                </div>
              ) : null}
            </>
          ) : (
            <>
              <div className="space-y-2">
                <Label htmlFor="l7-rule-type">Match field</Label>
                <Select
                  value={rule.type}
                  onValueChange={(type: L7RuleSettings["type"]) => {
                    setAttempted(false);
                    setRule(emptyRule(type));
                  }}
                  disabled={pending || target.action === "edit-rule"}
                >
                  <SelectTrigger id="l7-rule-type" className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="PATH">Path</SelectItem>
                    <SelectItem value="HOST_NAME">Hostname</SelectItem>
                    <SelectItem value="HEADER">HTTP header</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-2">
                <Label htmlFor="l7-rule-comparison">Comparison</Label>
                {rule.type === "PATH" ? (
                  <Select
                    value={rule.compare_type}
                    onValueChange={(compare_type: typeof rule.compare_type) =>
                      setRule({ ...rule, compare_type })
                    }
                    disabled={pending}
                  >
                    <SelectTrigger id="l7-rule-comparison" className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="STARTS_WITH">Starts with</SelectItem>
                      <SelectItem value="EQUAL_TO">Equals</SelectItem>
                    </SelectContent>
                  </Select>
                ) : (
                  <Input id="l7-rule-comparison" value="Equals" readOnly />
                )}
              </div>
              {rule.type === "HEADER" ? (
                <div className="space-y-2">
                  <Label htmlFor="l7-rule-key">Header name</Label>
                  <Input
                    id="l7-rule-key"
                    required
                    placeholder="X-Release-Channel"
                    value={rule.key}
                    maxLength={L7_HEADER_FIELD_MAX_LENGTH}
                    className="font-mono"
                    disabled={pending}
                    onChange={(event) =>
                      setRule({ ...rule, key: event.target.value })
                    }
                  />
                </div>
              ) : null}
              <div className="space-y-2">
                <Label htmlFor="l7-rule-value">{valueField.label}</Label>
                <Input
                  id="l7-rule-value"
                  required
                  placeholder={valueField.placeholder}
                  value={rule.value}
                  maxLength={valueField.maxLength}
                  className="font-mono"
                  disabled={pending}
                  onChange={(event) =>
                    setRule({ ...rule, value: event.target.value })
                  }
                />
              </div>
            </>
          )}
          {creating ? (
            <QuotaImpactPreview
              impacts={quota.impacts}
              loading={quota.loading}
              unavailableMessage={quota.unavailableMessage}
            />
          ) : null}
          {creating && quota.issues.length ? (
            <MutationAlert>{quota.issues.join(" ")}</MutationAlert>
          ) : null}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={pending}
              onClick={close}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              loading={pending}
              disabled={
                busy ||
                !changed ||
                !validPosition ||
                (creating && quota.issues.length > 0) ||
                (policyForm &&
                  (!matchingPool ||
                    (target.action === "create-policy" && !matchingListener)))
              }
            >
              {creating ? <Plus /> : <Save />}
              {creating ? title : "Save changes"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
