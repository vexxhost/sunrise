"use client";

import { useId, useRef, useState, useTransition, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowRightLeft, KeyRound, RefreshCw, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { useCloudContext } from "@/components/cloud/CloudContext";
import { MutationAlert } from "@/components/mutations/MutationAlert";
import { MutationConfirmationDialog } from "@/components/mutations/MutationConfirmationDialog";
import { ResourceLink } from "@/components/resources/ResourceLink";
import { Button } from "@/components/ui/button";
import { CopyButton } from "@/components/ui/copy-button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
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
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useDialogFocusReturn } from "@/hooks/useDialogFocusReturn";
import { useFocusOnFragment } from "@/hooks/useFocusOnFragment";
import { normalizeMutationProjectId } from "@/lib/mutations";
import {
  getDesignateZoneTransferKeyAction,
  listDesignateZoneTransfersAction,
  mutateDesignateZoneTransferAction,
} from "@/lib/openstack/designate-actions";
import type {
  DesignateScope,
  DesignateZone,
} from "@/lib/openstack/designate-server";
import { zoneShareProjectId } from "@/lib/openstack/designate-share-input";
import { transferKey } from "@/lib/openstack/designate-transfer-input";
import type { DesignateZoneTransfer } from "@/lib/openstack/designate-transfer-server";
import { canChangePrimaryZone } from "@/lib/openstack/designate-zone-input";
import { formatUtcTimestamp } from "@/lib/openstack/time";
import {
  DNS_ZONE_HEADING_ID,
  resourceDetailHref,
} from "@/lib/resource-detail-paths";

const transfersHeadingId = "dns-zone-transfers";
const transfersKey = ({ regionId, projectId }: DesignateScope) =>
  [regionId, projectId, "designate", "transfers"] as const;
const customProject = "custom";

export function DesignateZoneTransferOffer({
  scope,
  zone,
}: {
  scope: DesignateScope;
  zone: DesignateZone;
}) {
  const { projects } = useCloudContext();
  const router = useRouter();
  const queryClient = useQueryClient();
  const { triggerRef, onCloseAutoFocus, skipFocusReturn } =
    useDialogFocusReturn();
  const fieldId = useId();
  const [open, setOpen] = useState(false);
  const [selection, setSelection] = useState("");
  const [customId, setCustomId] = useState("");
  const [error, setError] = useState("");
  const [pending, start] = useTransition();
  const projectId = normalizeMutationProjectId(scope.projectId);
  const candidates = projects.filter(({ id }) => {
    const target = zoneShareProjectId.safeParse(id).data;
    return target && target !== projectId;
  });
  const custom = selection === customProject || candidates.length === 0;
  const typed = custom ? customId : selection;
  const target = zoneShareProjectId.safeParse(typed).data;
  const targetError =
    target === projectId
      ? "Select a project other than the zone owner."
      : typed && !target
        ? "Enter a valid Keystone project ID."
        : "";

  if (zone.type !== "PRIMARY") return null;

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (
      pending ||
      !target ||
      targetError ||
      !canChangePrimaryZone(zone, "update")
    )
      return;
    setError("");
    start(async () => {
      try {
        const result = await mutateDesignateZoneTransferAction(scope, {
          operation: "offer",
          zoneId: zone.id,
          targetProjectId: target,
        });
        if (!result.ok) {
          setError(result.error.message);
          return;
        }
        await queryClient.invalidateQueries({ queryKey: transfersKey(scope) });
        skipFocusReturn();
        setOpen(false);
        router.push(`/dns/transfers#${transfersHeadingId}`);
      } catch {
        setError(
          "Could not confirm the transfer request. Check Transfers before trying again.",
        );
      }
    });
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (pending) return;
        setOpen(next);
        setSelection("");
        setCustomId("");
        setError("");
      }}
    >
      <DialogTrigger asChild>
        <Button
          ref={triggerRef}
          variant="outline"
          disabled={!canChangePrimaryZone(zone, "update")}
        >
          <ArrowRightLeft /> Transfer ownership
        </Button>
      </DialogTrigger>
      <DialogContent
        className="min-w-0 grid-cols-1"
        onCloseAutoFocus={onCloseAutoFocus}
        showCloseButton={!pending}
      >
        <form className="min-w-0 space-y-4" onSubmit={submit}>
          <DialogHeader>
            <DialogTitle>Start zone transfer</DialogTitle>
            <DialogDescription className="[overflow-wrap:anywhere]">
              The target project will own <strong>{zone.name}</strong> and its
              recordsets after accepting. Until then, ownership stays with this
              project.
            </DialogDescription>
          </DialogHeader>
          {candidates.length > 0 && (
            <div className="grid gap-1.5">
              <Label htmlFor={`${fieldId}-project`}>Target project</Label>
              <Select
                value={selection}
                onValueChange={(value) => {
                  setSelection(value);
                  setError("");
                }}
                disabled={pending}
              >
                <SelectTrigger id={`${fieldId}-project`}>
                  <SelectValue placeholder="Select a project" />
                </SelectTrigger>
                <SelectContent>
                  {candidates.map(({ id, name }) => (
                    <SelectItem key={id} value={id}>
                      {name} · {id.slice(0, 8)}
                    </SelectItem>
                  ))}
                  <SelectItem value={customProject}>
                    Enter project ID
                  </SelectItem>
                </SelectContent>
              </Select>
            </div>
          )}
          {custom && (
            <div className="grid gap-1.5">
              <Label htmlFor={`${fieldId}-custom`}>Target project ID</Label>
              <Input
                id={`${fieldId}-custom`}
                value={customId}
                maxLength={36}
                disabled={pending}
                autoCapitalize="none"
                spellCheck={false}
                onChange={(event) => {
                  setCustomId(event.target.value);
                  setError("");
                }}
              />
            </div>
          )}
          {(targetError || error) && !pending && (
            <MutationAlert>{targetError || error}</MutationAlert>
          )}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={pending}
              onClick={() => setOpen(false)}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              loading={pending}
              disabled={!target || !!targetError}
            >
              <ArrowRightLeft /> Create transfer request
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

type TransferDialog = {
  kind: "reveal" | "cancel" | "accept";
  offer: DesignateZoneTransfer;
};

export function DesignateZoneTransfers({ scope }: { scope: DesignateScope }) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const heading = useFocusOnFragment<HTMLHeadingElement>(transfersHeadingId);
  const inFlight = useRef(false);
  const { triggerRef, onCloseAutoFocus, skipFocusReturn } =
    useDialogFocusReturn(() => heading.current);
  const { projects } = useCloudContext();
  const fieldId = useId();
  const projectId = normalizeMutationProjectId(scope.projectId);
  const query = useQuery({
    queryKey: transfersKey(scope),
    queryFn: () => listDesignateZoneTransfersAction(scope),
    retry: false,
  });
  const [dialog, setDialog] = useState<TransferDialog | null>(null);
  const [key, setKey] = useState("");
  const [error, setError] = useState("");
  const [pending, start] = useTransition();
  const projectName = (id: string) =>
    projects.find((project) => normalizeMutationProjectId(project.id) === id)
      ?.name ?? id;

  function resetDialog() {
    setDialog(null);
    setKey("");
    setError("");
  }

  function close() {
    if (!pending && !inFlight.current) resetDialog();
  }

  function open(next: TransferDialog, trigger: HTMLButtonElement) {
    if (pending || inFlight.current) return;
    triggerRef.current = trigger;
    setKey("");
    setError("");
    setDialog(next);
    if (next.kind !== "reveal") return;
    inFlight.current = true;
    start(async () => {
      try {
        setKey(await getDesignateZoneTransferKeyAction(scope, next.offer.id));
      } catch {
        setError(
          "Could not retrieve the transfer key. Refresh Transfers and try again.",
        );
      } finally {
        inFlight.current = false;
      }
    });
  }

  function submit() {
    if (pending || inFlight.current || !dialog || dialog.kind === "reveal")
      return;
    const parsedKey = transferKey.safeParse(key);
    if (dialog.kind === "accept" && !parsedKey.success) return;
    const requestId = dialog.offer.id;
    const change =
      dialog.kind === "accept"
        ? { operation: "accept" as const, requestId, key: key.trim() }
        : { operation: "cancel" as const, requestId };
    inFlight.current = true;
    setError("");
    start(async () => {
      try {
        const result = await mutateDesignateZoneTransferAction(scope, change);
        if (!result.ok) {
          setError(result.error.message);
          return;
        }
        triggerRef.current = null;
        await queryClient.invalidateQueries({ queryKey: transfersKey(scope) });
        if (result.data) {
          skipFocusReturn();
          resetDialog();
          router.push(
            `${resourceDetailHref("dns-zone", result.data.zoneId)}#${DNS_ZONE_HEADING_ID}`,
          );
        } else {
          start(resetDialog);
        }
      } catch {
        setError(
          "Could not confirm the transfer change. Refresh before trying again.",
        );
      } finally {
        inFlight.current = false;
      }
    });
  }

  return (
    <div className="space-y-4">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <h1
          ref={heading}
          id={transfersHeadingId}
          tabIndex={-1}
          className="scroll-mt-24 text-2xl font-semibold"
        >
          Zone Transfers
        </h1>
        <Button
          variant="outline"
          loading={query.isFetching}
          onClick={() => void query.refetch()}
        >
          <RefreshCw /> Refresh
        </Button>
      </header>
      {query.isError && (
        <MutationAlert>Could not load DNS zone transfers.</MutationAlert>
      )}
      {query.isPending ? (
        <p className="text-sm text-muted-foreground" role="status">
          Loading transfers...
        </p>
      ) : query.data?.length ? (
        <div className="overflow-x-auto rounded-md border">
          <Table aria-label="Pending zone transfers">
            <TableHeader>
              <TableRow>
                <TableHead>Zone</TableHead>
                <TableHead>Direction</TableHead>
                <TableHead>Other project</TableHead>
                <TableHead>Requested</TableHead>
                <TableHead className="text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {query.data.map((offer) => {
                const outgoing = offer.project_id === projectId;
                const other = outgoing
                  ? offer.target_project_id
                  : offer.project_id;
                return (
                  <TableRow key={offer.id}>
                    <TableCell className="min-w-32 whitespace-normal [overflow-wrap:anywhere]">
                      {outgoing ? (
                        <ResourceLink
                          href={resourceDetailHref("dns-zone", offer.zone_id)}
                        >
                          {offer.zone_name}
                        </ResourceLink>
                      ) : (
                        offer.zone_name
                      )}
                    </TableCell>
                    <TableCell>{outgoing ? "Outgoing" : "Incoming"}</TableCell>
                    <TableCell className="max-w-56 whitespace-normal [overflow-wrap:anywhere]">
                      {other ? projectName(other) : "-"}
                    </TableCell>
                    <TableCell>
                      {formatUtcTimestamp(offer.created_at)}
                    </TableCell>
                    <TableCell>
                      <div className="flex flex-wrap justify-end gap-2">
                        {outgoing ? (
                          <>
                            <Button
                              variant="outline"
                              size="sm"
                              aria-haspopup="dialog"
                              onClick={(event) =>
                                open(
                                  { kind: "reveal", offer },
                                  event.currentTarget,
                                )
                              }
                            >
                              <KeyRound /> Show key
                            </Button>
                            <Button
                              variant="ghost"
                              tone="danger"
                              size="sm"
                              aria-haspopup="dialog"
                              onClick={(event) =>
                                open(
                                  { kind: "cancel", offer },
                                  event.currentTarget,
                                )
                              }
                            >
                              <X /> Cancel transfer
                            </Button>
                          </>
                        ) : (
                          <Button
                            variant="outline"
                            size="sm"
                            aria-haspopup="dialog"
                            onClick={(event) =>
                              open(
                                { kind: "accept", offer },
                                event.currentTarget,
                              )
                            }
                          >
                            <ArrowRightLeft /> Accept transfer
                          </Button>
                        )}
                      </div>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
      ) : (
        !query.isError && (
          <p className="text-sm text-muted-foreground">No pending transfers.</p>
        )
      )}

      {dialog?.kind === "reveal" && (
        <Dialog
          open
          onOpenChange={(next) => {
            if (!next) close();
          }}
        >
          <DialogContent
            className="grid-cols-1"
            showCloseButton={!pending}
            onCloseAutoFocus={onCloseAutoFocus}
          >
            <DialogHeader>
              <DialogTitle>Transfer credentials</DialogTitle>
              <DialogDescription className="[overflow-wrap:anywhere]">
                Share only with the intended recipient for{" "}
                <strong>{dialog.offer.zone_name}</strong>.
              </DialogDescription>
            </DialogHeader>
            {pending && (
              <p className="text-sm text-muted-foreground" role="status">
                Loading transfer key...
              </p>
            )}
            {error && <MutationAlert>{error}</MutationAlert>}
            {key && (
              <dl className="space-y-2 text-sm">
                <div>
                  <dt className="text-muted-foreground">Request ID</dt>
                  <dd className="flex items-center gap-2">
                    <code className="min-w-0 [overflow-wrap:anywhere]">
                      {dialog.offer.id}
                    </code>
                    <CopyButton
                      value={dialog.offer.id}
                      label="Copy request ID"
                    />
                  </dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">Transfer key</dt>
                  <dd className="flex items-center gap-2">
                    <code
                      aria-label="Transfer key"
                      className="min-w-0 [overflow-wrap:anywhere]"
                    >
                      {key}
                    </code>
                    <CopyButton value={key} label="Copy transfer key" />
                  </dd>
                </div>
              </dl>
            )}
            <DialogFooter>
              <Button variant="outline" disabled={pending} onClick={close}>
                Close
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
      {dialog && dialog.kind !== "reveal" && (
        <MutationConfirmationDialog
          open
          onCloseAutoFocus={onCloseAutoFocus}
          onOpenChange={(next) => {
            if (!next) close();
          }}
          title={
            dialog.kind === "accept"
              ? "Accept zone ownership?"
              : "Cancel transfer request?"
          }
          description={
            <>
              <strong className="[overflow-wrap:anywhere]">
                {dialog.offer.zone_name}
              </strong>{" "}
              {dialog.kind === "accept"
                ? "and its recordsets will move to this project. The current owner will lose ownership."
                : "will stay with this project and the transfer key will no longer work."}
            </>
          }
          confirmLabel={
            dialog.kind === "accept" ? "Accept transfer" : "Cancel transfer"
          }
          pendingLabel={
            dialog.kind === "accept"
              ? "Accepting transfer"
              : "Canceling transfer"
          }
          variant={dialog.kind === "cancel" ? "destructive" : "default"}
          pending={pending}
          error={pending ? undefined : error}
          confirmDisabled={
            dialog.kind === "accept" && !transferKey.safeParse(key).success
          }
          onConfirm={submit}
        >
          {dialog.kind === "accept" && (
            <div className="grid gap-1.5">
              <Label htmlFor={fieldId}>Transfer key</Label>
              <Input
                id={fieldId}
                type="password"
                autoComplete="off"
                value={key}
                maxLength={128}
                disabled={pending}
                onChange={(event) => {
                  setKey(event.target.value);
                  setError("");
                }}
              />
            </div>
          )}
        </MutationConfirmationDialog>
      )}
    </div>
  );
}
