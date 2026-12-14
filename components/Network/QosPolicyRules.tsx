"use client";

import { useId, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Plus, Trash2 } from "lucide-react";
import { MutationAlert } from "@/components/mutations/MutationAlert";
import { MutationConfirmationDialog } from "@/components/mutations/MutationConfirmationDialog";
import { EditActionButton } from "@/components/resources/EditActionButton";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useDialogFocusReturn } from "@/hooks/useDialogFocusReturn";
import type { NetworkSharingScope } from "@/lib/openstack/neutron-network-sharing";
import { changeQosPolicyRule } from "@/lib/openstack/neutron-qos-policy-actions";
import {
  isManagedQosRuleType,
  qosRuleAttributes,
  qosRuleLabels,
  type QosPolicyRule,
  type QosRuleChange,
  type QosRuleDirection,
  type QosRuleInput,
  type QosRuleOptions,
  type QosRuleType,
} from "@/lib/openstack/neutron-qos-rules";

const directionLabels = { ingress: "Ingress", egress: "Egress" };
const ruleImpact = "Changes can affect any resources using this policy, including resources in other projects.";
const number = new Intl.NumberFormat("en-US");

function ruleLabel(rule: QosPolicyRule) {
  if (isManagedQosRuleType(rule.type)) return qosRuleLabels[rule.type];
  if (!rule.type) return "Unknown rule";
  const name = rule.type.replaceAll("_", " ");
  return name[0].toUpperCase() + name.slice(1);
}

function ruleValues(rule: QosPolicyRule) {
  return [
    rule.max_kbps == null ? null : `${number.format(rule.max_kbps)} kbps max`,
    rule.max_burst_kbps == null ? null : rule.max_burst_kbps === 0
      ? "Automatic burst"
      : `${number.format(rule.max_burst_kbps)} kbit burst`,
    rule.dscp_mark == null ? null : `DSCP ${rule.dscp_mark}`,
    rule.min_kbps == null ? null : `${number.format(rule.min_kbps)} kbps min`,
    rule.max_kpps == null ? null : `${number.format(rule.max_kpps)} kpps max`,
    rule.max_burst_kpps == null ? null : `${number.format(rule.max_burst_kpps)} kpps burst`,
    rule.min_kpps == null ? null : `${number.format(rule.min_kpps)} kpps min`,
  ].filter(Boolean);
}

function integerField(value: string) {
  return /^\d+$/.test(value) && Number.isSafeInteger(Number(value)) ? Number(value) : null;
}

type RuleDialog =
  | { kind: "create" }
  | { kind: "update" | "delete"; rule: QosPolicyRule };

export function QosPolicyRules({
  canManage, options, policyId, rules, scope,
}: {
  canManage: boolean;
  options: QosRuleOptions[] | null;
  policyId: string;
  rules?: QosPolicyRule[];
  scope: NetworkSharingScope;
}) {
  const field = useId();
  const router = useRouter();
  const heading = useRef<HTMLHeadingElement>(null);
  const { triggerRef, onCloseAutoFocus } = useDialogFocusReturn();
  const [dialog, setDialog] = useState<RuleDialog | null>(null);
  const [type, setType] = useState<QosRuleType | "">("");
  const [direction, setDirection] = useState<QosRuleDirection>("egress");
  const [rate, setRate] = useState("");
  const [burst, setBurst] = useState("");
  const [mark, setMark] = useState("");
  const [error, setError] = useState("");
  const [pending, start] = useTransition();
  const inFlight = useRef(false);
  const selected = options?.find((option) => option.type === type);

  function choose(next: QosRuleOptions, existing?: QosPolicyRule) {
    setType(next.type);
    if (next.type !== "dscp_marking") {
      setDirection(existing?.direction === "egress" || existing?.direction === "ingress"
        ? existing.direction : next.directions[0]);
    }
    setRate((next.type === "minimum_bandwidth" ? existing?.min_kbps : existing?.max_kbps)?.toString() ?? "");
    setBurst(existing?.max_burst_kbps?.toString() ?? "");
    setMark(existing?.dscp_mark?.toString() ?? "");
    setError("");
  }

  function show(next: RuleDialog | null, trigger?: HTMLButtonElement) {
    if (inFlight.current) return;
    if (next && next.kind !== "delete") {
      const option = next.kind === "create"
        ? options?.[0]
        : options?.find((candidate) => candidate.type === next.rule.type);
      if (!option) return;
      choose(option, next.kind === "create" ? undefined : next.rule);
    }
    if (trigger) triggerRef.current = trigger;
    setError("");
    setDialog(next);
  }

  function restoreFocus(event: Event) {
    onCloseAutoFocus(event);
    const target = heading.current;
    if (event.defaultPrevented || !target) return;
    target.focus();
    if (target.ownerDocument.activeElement === target) event.preventDefault();
  }

  let input: QosRuleInput | null = null;
  if (selected?.type === "bandwidth_limit") {
    const maxKbps = integerField(rate);
    const burstKbits = selected.burst && (burst || selected.burst.min === 0)
      ? integerField(burst || "0")
      : null;
    if (maxKbps !== null && (!selected.burst || burstKbits !== null)) {
      input = {
        type: "bandwidth_limit", direction, maxKbps,
        ...(burstKbits !== null ? { burstKbits } : {}),
      };
    }
  } else if (selected?.type === "minimum_bandwidth") {
    const minKbps = integerField(rate);
    if (minKbps !== null) input = { type: "minimum_bandwidth", direction, minKbps };
  } else if (selected?.type === "dscp_marking") {
    const dscpMark = integerField(mark);
    if (dscpMark !== null) input = { type: "dscp_marking", dscpMark };
  }
  const valid = !!(input && selected && qosRuleAttributes(input, selected));

  function submit() {
    if (!dialog || !canManage || inFlight.current) return;
    let change: QosRuleChange;
    if (dialog.kind === "delete") {
      if (!isManagedQosRuleType(dialog.rule.type)) return;
      change = { kind: "delete", ruleId: dialog.rule.id, ruleType: dialog.rule.type };
    } else {
      if (!valid || !input) return;
      change = dialog.kind === "create"
        ? { kind: "create", rule: input }
        : { kind: "update", ruleId: dialog.rule.id, rule: input };
    }
    inFlight.current = true;
    setError("");
    start(async () => {
      try {
        const result = await changeQosPolicyRule(scope, policyId, change);
        if (!result.ok) {
          setError(result.error.message);
          return;
        }
        if (change.kind === "delete") triggerRef.current = null;
        setDialog(null);
        router.refresh();
      } catch {
        setError("Could not confirm the rule change. Refresh before trying again.");
      } finally {
        inFlight.current = false;
      }
    });
  }

  const title = dialog?.kind === "update" ? "Edit QoS rule" : "Add QoS rule";
  const saveLabel = dialog?.kind === "update" ? "Save changes" : "Add rule";
  return (
    <section aria-labelledby={`${field}-heading`} className="space-y-3">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h2 ref={heading} id={`${field}-heading`} tabIndex={-1} className="text-sm font-semibold">Rules</h2>
          {rules ? <Badge variant="outline">{rules.length}</Badge> : null}
        </div>
        {canManage && rules && options?.length ? (
          <Button type="button" variant="outline" size="sm" onClick={(event) => show({ kind: "create" }, event.currentTarget)}>
            <Plus /> Add rule
          </Button>
        ) : null}
      </header>
      {canManage && rules && !options?.length ? (
        <MutationAlert variant="info">
          {options ? "No editable QoS rule types are available in this region." : "Could not load supported QoS rule options from Neutron."}
        </MutationAlert>
      ) : null}
      {rules?.length ? (
        <ul className="divide-y rounded-md border">
          {rules.map((rule) => {
            const label = ruleLabel(rule);
            const editable = options?.some((option) => option.type === rule.type);
            const detail = ruleValues(rule);
            const trafficDirection = rule.direction === "egress" || rule.direction === "ingress"
              ? directionLabels[rule.direction]
              : rule.type === "dscp_marking" ? "Egress" : rule.direction;
            return (
              <li key={rule.id} className="flex items-center justify-between gap-3 px-3 py-2.5 text-sm">
                <div className="min-w-0">
                  <p className="font-medium [overflow-wrap:anywhere]">{label}{trafficDirection ? ` · ${trafficDirection}` : ""}</p>
                  {detail.length ? <p className="mt-0.5 text-xs text-muted-foreground">{detail.join(" · ")}</p> : null}
                </div>
                {canManage && isManagedQosRuleType(rule.type) ? (
                  <div className="flex shrink-0 items-center gap-1">
                    {/* A tooltip fading out can still consume Escape. */}
                    {editable ? <EditActionButton compact label={`Edit ${label} rule`} showTooltip={!dialog}
                      onClick={(event) => show({ kind: "update", rule }, event.currentTarget)} /> : null}
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <Button type="button" size="icon-sm" variant="ghost" tone="danger" aria-label={`Delete ${label} rule`}
                          onClick={(event) => show({ kind: "delete", rule }, event.currentTarget)}>
                          <Trash2 />
                        </Button>
                      </TooltipTrigger>
                      {!dialog ? <TooltipContent>Delete rule</TooltipContent> : null}
                    </Tooltip>
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="rounded-md border px-3 py-2.5 text-sm text-muted-foreground">
          {rules ? "No rules configured." : "Neutron did not report the rules for this policy."}
        </p>
      )}
      {dialog && dialog.kind !== "delete" ? (
        <Dialog open onOpenChange={(open) => { if (!open) show(null); }}>
          <DialogContent onCloseAutoFocus={restoreFocus} showCloseButton={!pending}>
            <DialogHeader>
              <DialogTitle>{title}</DialogTitle>
              <DialogDescription>{ruleImpact}</DialogDescription>
            </DialogHeader>
            <form className="space-y-4" onSubmit={(event) => { event.preventDefault(); submit(); }}>
              {dialog.kind === "create" ? (
                <div className="space-y-1.5">
                  <Label htmlFor={`${field}-type`}>Rule type</Label>
                  <Select value={type} onValueChange={(next) => {
                    const option = options?.find((candidate) => candidate.type === next);
                    if (option) choose(option);
                  }} disabled={pending}>
                    <SelectTrigger id={`${field}-type`} className="w-full"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      {options?.map(({ type }) => <SelectItem key={type} value={type}>{qosRuleLabels[type]}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </div>
              ) : null}
              {selected && selected.type !== "dscp_marking" ? (
                <>
                  <div className="space-y-1.5">
                    <Label htmlFor={`${field}-direction`}>Traffic direction</Label>
                    <Select value={direction} onValueChange={(next: QosRuleDirection) => setDirection(next)}
                      disabled={pending || (selected.directions.length === 1 && selected.directions.includes(direction))}>
                      <SelectTrigger id={`${field}-direction`} className="w-full"><SelectValue placeholder="Select direction" /></SelectTrigger>
                      <SelectContent>
                        {selected.directions.map((value) => <SelectItem key={value} value={value}>{directionLabels[value]}</SelectItem>)}
                      </SelectContent>
                    </Select>
                  </div>
                  <div className={selected.type === "bandwidth_limit" && selected.burst ? "grid gap-4 sm:grid-cols-2" : undefined}>
                    <div className="space-y-1.5">
                      <Label htmlFor={`${field}-rate`}>{selected.type === "minimum_bandwidth" ? "Minimum" : "Maximum"} rate (kbps)</Label>
                      <Input id={`${field}-rate`} type="number" inputMode="numeric" min={selected.rate.min}
                        max={selected.rate.max} required disabled={pending} value={rate}
                        onChange={(event) => setRate(event.target.value)} />
                    </div>
                    {selected.type === "bandwidth_limit" && selected.burst ? (
                      <div className="space-y-1.5">
                        <Label htmlFor={`${field}-burst`}>Burst size (kbit)</Label>
                        <Input id={`${field}-burst`} type="number" inputMode="numeric" min={selected.burst.min}
                          max={selected.burst.max} required={selected.burst.min > 0} disabled={pending} value={burst}
                          placeholder={selected.burst.min === 0 ? "Automatic" : undefined}
                          onChange={(event) => setBurst(event.target.value)} />
                      </div>
                    ) : null}
                  </div>
                  {selected.type === "minimum_bandwidth" ? (
                    <p className="text-sm text-muted-foreground">
                      Enforcement depends on the network backend and port configuration.
                    </p>
                  ) : null}
                </>
              ) : selected?.type === "dscp_marking" ? (
                <div className="space-y-1.5">
                  <Label htmlFor={`${field}-mark`}>DSCP value</Label>
                  <Select value={mark} onValueChange={setMark} disabled={pending}>
                    <SelectTrigger id={`${field}-mark`} className="w-full"><SelectValue placeholder="Select DSCP value">{mark}</SelectValue></SelectTrigger>
                    <SelectContent>
                      {selected.marks.map((value) => <SelectItem key={value} value={String(value)}>{value}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </div>
              ) : null}
              {error ? <MutationAlert>{error}</MutationAlert> : null}
              <DialogFooter>
                <Button type="button" variant="outline" disabled={pending} onClick={() => show(null)}>Cancel</Button>
                <Button type="submit" disabled={!valid} loading={pending}>{saveLabel}</Button>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>
      ) : dialog?.kind === "delete" ? (
        <MutationConfirmationDialog
          open
          onCloseAutoFocus={restoreFocus}
          title="Delete QoS rule?"
          description={<>Remove this {ruleLabel(dialog.rule).toLowerCase()} rule. {ruleImpact}</>}
          confirmLabel="Delete rule"
          variant="destructive"
          pending={pending}
          error={error}
          onConfirm={submit}
          onOpenChange={(open) => { if (!open) show(null); }}
        />
      ) : null}
    </section>
  );
}
