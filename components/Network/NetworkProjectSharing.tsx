"use client";

import { useId, useRef, useState, useTransition } from "react";
import { useQuery } from "@tanstack/react-query";
import { RefreshCw, Share2, Unlink2 } from "lucide-react";

import { useCloudContext } from "@/components/cloud/CloudContext";
import { MutationConfirmationDialog } from "@/components/mutations/MutationConfirmationDialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { CopyButton } from "@/components/ui/copy-button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { normalizeMutationProjectId } from "@/lib/mutations";
import {
  networkShareProjectId,
  type NetworkProjectShare,
  type NetworkProjectShareChange,
  type NetworkSharingScope,
} from "@/lib/openstack/neutron-network-sharing";
import {
  changeNetworkProjectShare,
  listNetworkProjectShares,
} from "@/lib/openstack/neutron-network-sharing-actions";

const custom = "custom";

export function NetworkProjectSharing({
  scope,
  networkId,
}: {
  scope: NetworkSharingScope;
  networkId: string;
}) {
  const { projects } = useCloudContext();
  const field = useId();
  const [dialog, setDialog] = useState<"grant" | NetworkProjectShare | null>(null);
  const [selection, setSelection] = useState("");
  const [manualId, setManualId] = useState("");
  const [error, setError] = useState("");
  const [pending, start] = useTransition();
  const inFlight = useRef(false);
  const query = useQuery({
    queryKey: [scope.regionId, scope.projectId, "network", networkId, "project-shares"],
    queryFn: () => listNetworkProjectShares(scope, networkId),
    retry: false,
  });
  const normalize = normalizeMutationProjectId;
  const ownerId = normalize(scope.projectId);
  const names = new Map(projects.map(({ id, name }) => [normalize(id), name]));
  const shares = query.data?.shares ?? [];
  const existing = new Set(shares.map(({ targetProjectId }) => normalize(targetProjectId)));
  const candidates = projects.filter(({ id }) =>
    networkShareProjectId.safeParse(id).success &&
    normalize(id) !== ownerId &&
    (id === selection || !existing.has(normalize(id))),
  );
  const useManual = !candidates.length || selection === custom;
  const value = useManual ? manualId : selection;
  const target = networkShareProjectId.safeParse(value);
  const targetId = target.success ? normalize(target.data) : "";
  const targetError = value && !target.success
    ? "Enter a valid Keystone project ID."
    : targetId === ownerId
      ? "Choose a project other than the network owner."
      : existing.has(targetId) ? "This network is already shared with that project." : "";

  function show(next: typeof dialog) {
    setDialog(next);
    setSelection("");
    setManualId("");
    setError("");
  }

  function submit() {
    if (!dialog || inFlight.current) return;
    let change: NetworkProjectShareChange;
    if (dialog === "grant") {
      if (!target.success || targetError || !query.isSuccess) return;
      change = { kind: "grant", targetProjectId: target.data };
    } else {
      change = {
        kind: "revoke",
        policyId: dialog.id,
        targetProjectId: dialog.targetProjectId,
      };
    }
    inFlight.current = true;
    setError("");
    start(async () => {
      try {
        const result = await changeNetworkProjectShare(scope, networkId, change);
        if (result.ok) show(null);
        else setError(result.error.message);
        await query.refetch();
      } catch {
        setError("Could not confirm the sharing change. Refresh before retrying.");
        await query.refetch();
      } finally {
        inFlight.current = false;
      }
    });
  }

  const command = dialog === "grant" ? "Share network" : "Revoke network sharing";
  const description = dialog === "grant"
    ? "The selected project can use this network and create ports on it."
    : dialog
      ? `Remove the grant for ${names.get(normalize(dialog.targetProjectId)) || dialog.targetProjectId}. Other grants may still allow access.`
      : "";

  return (
    <section aria-labelledby={`${field}-heading`} className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 id={`${field}-heading`} className="text-sm font-semibold">Network sharing</h3>
        <div className="flex gap-2">
          <Button
            type="button"
            variant="outline"
            size="icon-sm"
            aria-label="Refresh network sharing"
            title="Refresh network sharing"
            loading={query.isFetching && !query.isPending}
            disabled={query.isPending || pending}
            onClick={() => void query.refetch()}
          >
            <RefreshCw />
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={!query.isSuccess || pending}
            onClick={() => show("grant")}
          >
            <Share2 /> Share network
          </Button>
        </div>
      </div>
      <div className="divide-y rounded-md border">
        {query.isPending || query.isError || (!shares.length && !query.data?.sharedWithAll) ? (
          <p role={query.isError ? "alert" : "status"} className="px-3 py-2.5 text-sm text-muted-foreground">
            {query.isPending
              ? "Loading network sharing."
              : query.isError ? "Could not load network sharing." : "Not shared with any project."}
          </p>
        ) : null}
        {query.isSuccess && query.data.sharedWithAll ? (
          <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5 text-sm">
            <span>All projects</span>
            <Badge variant="outline">Read-only</Badge>
          </div>
        ) : null}
        {query.isSuccess && shares.map((share) => {
          const targetProjectId = share.targetProjectId;
          const name = names.get(normalize(targetProjectId));
          const canRevoke = normalize(targetProjectId) !== ownerId && networkShareProjectId.safeParse(targetProjectId).success;
          return (
            <div key={share.id} className="flex items-center justify-between gap-2 px-3 py-2 text-sm">
              <div className="min-w-0">
                {name ? <p className="font-medium [overflow-wrap:anywhere]">{name}</p> : null}
                <div className="flex items-center gap-1">
                  <code className="min-w-0 text-xs text-muted-foreground [overflow-wrap:anywhere]">{targetProjectId}</code>
                  <CopyButton value={targetProjectId} label="Copy project ID" />
                </div>
              </div>
              {canRevoke ? (
                <Button
                  type="button"
                  variant="ghost"
                  tone="danger"
                  size="icon-sm"
                  title="Revoke network sharing"
                  aria-label={`Revoke network sharing for ${name || targetProjectId}`}
                  disabled={pending}
                  onClick={() => show(share)}
                >
                  <Unlink2 />
                </Button>
              ) : <Badge variant="outline">Read-only</Badge>}
            </div>
          );
        })}
      </div>
      {dialog ? (
        <MutationConfirmationDialog
          title={command}
          description={description}
          confirmLabel={command}
          variant={dialog === "grant" ? "default" : "destructive"}
          open
          pending={pending}
          confirmDisabled={dialog === "grant" && (!target.success || !!targetError || !query.isSuccess)}
          error={error || (dialog === "grant" ? targetError : "")}
          onConfirm={submit}
          onOpenChange={(open) => !open && !inFlight.current && show(null)}
        >
          {dialog === "grant" ? (
            <div className="space-y-3">
              {candidates.length ? (
                <div className="space-y-1.5">
                  <Label htmlFor={`${field}-project`}>Target project</Label>
                  <Select value={selection} onValueChange={setSelection} disabled={pending}>
                    <SelectTrigger id={`${field}-project`} className="w-full">
                      <SelectValue placeholder="Select a project" />
                    </SelectTrigger>
                    <SelectContent>
                      {candidates.map(({ id, name }) => (
                        <SelectItem key={id} value={id}>{name} ({id.slice(0, 8)})</SelectItem>
                      ))}
                      <SelectItem value={custom}>Enter project ID</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              ) : null}
              {useManual ? (
                <div className="space-y-1.5">
                  <Label htmlFor={`${field}-id`}>Target project ID</Label>
                  <Input
                    id={`${field}-id`}
                    value={manualId}
                    className="font-mono"
                    disabled={pending}
                    aria-invalid={Boolean(targetError)}
                    autoComplete="off"
                    spellCheck={false}
                    onChange={(event) => setManualId(event.target.value)}
                  />
                </div>
              ) : null}
            </div>
          ) : null}
        </MutationConfirmationDialog>
      ) : null}
    </section>
  );
}
