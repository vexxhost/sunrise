"use client";

import { useId, useRef, useState, useTransition } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { RefreshCw, Unlink2, UserPlus } from "lucide-react";

import { useCloudContext } from "@/components/cloud/CloudContext";
import { DetailSection } from "@/components/Instance/DetailFields";
import { MutationConfirmationDialog } from "@/components/mutations/MutationConfirmationDialog";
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
import type { MutationScope } from "@/lib/mutations";
import {
  changeNovaFlavorAccess,
  listNovaFlavorAccess,
} from "@/lib/openstack/nova-flavor-access-actions";

const customProject = "_custom";
type AccessDialog = { kind: "grant" } | { kind: "revoke"; projectId: string };

export function FlavorProjectAccess({
  flavorId,
  scope,
}: {
  flavorId: string;
  scope: MutationScope;
}) {
  const { projects } = useCloudContext();
  const queryClient = useQueryClient();
  const selectId = useId();
  const inputId = useId();
  const query = useQuery({
    queryKey: [scope.regionId, scope.projectId, "flavor-access", flavorId],
    queryFn: () => listNovaFlavorAccess(scope, flavorId),
    retry: false,
  });
  const [dialog, setDialog] = useState<AccessDialog | null>(null);
  const [selection, setSelection] = useState("");
  const [manualId, setManualId] = useState("");
  const [error, setError] = useState("");
  const [pending, startTransition] = useTransition();
  const inFlight = useRef(false);
  const available = query.data?.ok === true && !query.isError;
  const grants = query.data?.ok ? query.data.data : [];
  const projectName = (id: string) => projects.find((project) => project.id === id)?.name;
  const grantedProjects = grants.map((id) => ({ id, name: projectName(id) }));
  grantedProjects.sort((a, b) => (a.name || a.id).localeCompare(b.name || b.id));
  const candidates = projects.filter(({ id }) => !grants.includes(id));
  const manual = selection === customProject || candidates.length === 0;
  const projectId = manual ? manualId.trim() : selection;
  const alreadyGranted = grants.includes(projectId);

  if (!dialog && (
    (!query.data && !query.isError) ||
    (query.data?.ok === false && query.data.error.code === "permission-denied")
  )) return null;

  function show(next: AccessDialog | null) {
    setDialog(next);
    setSelection("");
    setManualId("");
    setError("");
  }

  function submit() {
    if (!dialog || !available || inFlight.current) return;
    if (dialog.kind === "grant" && (!projectId || alreadyGranted)) return;
    const change = dialog.kind === "grant" ? { ...dialog, projectId } : dialog;
    inFlight.current = true;
    setError("");
    startTransition(async () => {
      try {
        const result = await changeNovaFlavorAccess(scope, flavorId, change);
        if (result.ok) {
          await queryClient.invalidateQueries({
            queryKey: [scope.regionId, change.projectId, "flavors"],
          });
          show(null);
        } else {
          setError(result.error.message);
        }
      } catch {
        setError("Could not confirm the change. Check the current access list before retrying.");
      } finally {
        await query.refetch();
        inFlight.current = false;
      }
    });
  }

  const revoking = dialog?.kind === "revoke";
  const action = revoking ? "Revoke access" : "Grant access";
  return (
    <DetailSection
      title="Project access"
      actions={
        <div className="flex items-center gap-2">
          <Button
            type="button"
            size="icon-sm"
            variant="outline"
            aria-label="Refresh project access"
            title="Refresh project access"
            loading={query.isFetching}
            onClick={() => void query.refetch()}
          >
            <RefreshCw />
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={!available || pending || query.isFetching}
            onClick={() => show({ kind: "grant" })}
          >
            <UserPlus />
            Grant access
          </Button>
        </div>
      }
    >
      {!available ? (
        <p role="status" className="px-3 py-2 text-sm text-muted-foreground">
          {query.data?.ok === false ? query.data.error.message : "Could not load project access."}
        </p>
      ) : grantedProjects.length ? (
        <ul className="divide-y">
          {grantedProjects.map(({ id, name }) => (
            <li key={id} className="flex items-center justify-between gap-2 px-3 py-2">
              <div className="min-w-0 text-sm">
                {name ? <span className="block [overflow-wrap:anywhere]">{name}</span> : null}
                <div className="flex items-center gap-1">
                  <span className="min-w-0 font-mono text-xs text-muted-foreground [overflow-wrap:anywhere]">
                    {id}
                  </span>
                  <CopyButton label="Copy project ID" value={id} />
                </div>
              </div>
              <Button
                type="button"
                size="icon-sm"
                variant="outline"
                tone="danger"
                aria-label={`Revoke access for ${name || id}`}
                title="Revoke access"
                disabled={pending || query.isFetching}
                onClick={() => show({ kind: "revoke", projectId: id })}
              >
                <Unlink2 />
              </Button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="px-3 py-2 text-sm text-muted-foreground">No projects granted access.</p>
      )}
      <MutationConfirmationDialog
        open={dialog !== null}
        onOpenChange={(open) => { if (!open) show(null); }}
        onConfirm={submit}
        title={revoking ? "Revoke flavor access" : "Grant flavor access"}
        description={revoking
          ? `Remove access for ${projectName(dialog.projectId) || dialog.projectId}. Existing instances are not deleted.`
          : "Allow the selected project to use this private flavor."}
        confirmLabel={action}
        confirmDisabled={!available || query.isFetching || (!revoking && (!projectId || alreadyGranted))}
        pending={pending}
        pendingLabel={revoking ? "Revoking access" : "Granting access"}
        variant={revoking ? "destructive" : "default"}
        error={error || (!revoking && alreadyGranted ? "This project already has access." : "")}
      >
        {dialog?.kind === "grant" ? (
          <div className="min-w-0 space-y-3">
            {candidates.length ? (
              <div className="space-y-1.5">
                <Label htmlFor={selectId}>Project</Label>
                <Select value={selection} onValueChange={setSelection} disabled={pending}>
                  <SelectTrigger id={selectId}>
                    <SelectValue placeholder="Select a project" />
                  </SelectTrigger>
                  <SelectContent className="w-[var(--radix-select-trigger-width)]">
                    {candidates.map(({ id, name }) => (
                      <SelectItem key={id} value={id} className="[&>span:last-child]:min-w-0">
                        <span className="block truncate">{name} · {id.slice(0, 8)}</span>
                      </SelectItem>
                    ))}
                    <SelectItem value={customProject}>Enter project ID</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            ) : null}
            {manual ? (
              <div className="space-y-1.5">
                <Label htmlFor={inputId}>Project ID</Label>
                <Input
                  id={inputId}
                  maxLength={255}
                  value={manualId}
                  disabled={pending}
                  onChange={(event) => setManualId(event.target.value)}
                />
              </div>
            ) : null}
          </div>
        ) : null}
      </MutationConfirmationDialog>
    </DetailSection>
  );
}
