"use client";

import { useId, useRef, useState, useTransition } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { ColumnDef } from "@tanstack/react-table";
import { Plus, RefreshCw, Trash2, Wrench } from "lucide-react";

import type { CompactTableLayout } from "@/components/DataTable/CompactTable";
import { RelatedResourcesTable } from "@/components/DataTable/RelatedResourcesTable";
import { OperatorAdvisory } from "@/components/cloud/OperatorAdvisory";
import { MutationAlert } from "@/components/mutations/MutationAlert";
import { MutationConfirmationDialog } from "@/components/mutations/MutationConfirmationDialog";
import { EditActionButton } from "@/components/resources/EditActionButton";
import { Badge } from "@/components/ui/badge";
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
import { routerConntrackHelpersQueryOptions } from "@/hooks/queries/useNetworks";
import type { OpenStackFeatureSupport } from "@/lib/openstack/capabilities";
import {
  createRouterConntrackHelperAction,
  deleteRouterConntrackHelperAction,
  updateRouterConntrackHelperAction,
} from "@/lib/openstack/neutron-router-conntrack-helper-actions";
import {
  NEUTRON_CONNTRACK_HELPER_PROTOCOLS,
  neutronConntrackHelperProtocolLabel,
  type NeutronConntrackHelperProtocol,
} from "@/lib/openstack/neutron-router-conntrack-helpers";
import type { RouterConntrackHelper } from "@/types/openstack";

type DialogState =
  | { kind: "create" }
  | { kind: "delete"; helper: RouterConntrackHelper }
  | { kind: "edit"; helper: RouterConntrackHelper }
  | null;

function knownProtocol(value: string): NeutronConntrackHelperProtocol {
  return NEUTRON_CONNTRACK_HELPER_PROTOCOLS.includes(
    value as NeutronConntrackHelperProtocol,
  )
    ? (value as NeutronConntrackHelperProtocol)
    : "tcp";
}

function helperEndpoint(helper: RouterConntrackHelper) {
  return `${helper.port} / ${neutronConntrackHelperProtocolLabel(knownProtocol(helper.protocol))}`;
}

type HelperRow = {
  id: string;
  helper: RouterConntrackHelper;
  open: (
    kind: "edit" | "delete",
    helper: RouterConntrackHelper,
    trigger: HTMLButtonElement,
  ) => void;
};

const helperLayout: CompactTableLayout<HelperRow> = {
  primary: { id: "helper", label: "Helper", includeInDetails: true },
  secondary: {
    id: "endpoint",
    label: "Port / protocol",
    widthClassName: "w-28",
  },
  getRowLabel: ({ helper }) => `${helper.helper} (${helperEndpoint(helper)})`,
  fullWidthDetails: ["actions"],
};

const helperColumns: ColumnDef<HelperRow>[] = [
  {
    id: "helper",
    header: "Helper",
    cell: ({ row }) => (
      <span className="block font-medium wrap-anywhere in-data-[compact-preview=true]:line-clamp-3">
        {row.original.helper.helper}
      </span>
    ),
  },
  {
    id: "endpoint",
    header: "Port / protocol",
    cell: ({ row }) => (
      <span className="text-xs">{helperEndpoint(row.original.helper)}</span>
    ),
  },
  {
    id: "actions",
    header: "Actions",
    cell: ({ row }) => {
      const { helper, open } = row.original;
      const label = helperLayout.getRowLabel(row.original);
      return (
        <div className="flex items-center gap-1">
          <EditActionButton
            compact
            label="Edit conntrack helper"
            aria-label={`Edit conntrack helper ${label}`}
            onClick={(event) => open("edit", helper, event.currentTarget)}
          />
          <Button
            size="icon-sm"
            variant="ghost"
            tone="danger"
            title="Delete conntrack helper"
            aria-label={`Delete conntrack helper ${label}`}
            onClick={(event) => open("delete", helper, event.currentTarget)}
          >
            <Trash2 className="size-4" aria-hidden="true" />
          </Button>
        </div>
      );
    },
  },
];

export function RouterConntrackHelperSection({
  owned,
  projectId,
  regionId,
  routerId,
  support,
}: {
  owned: boolean;
  projectId: string;
  regionId: string;
  routerId: string;
  support: OpenStackFeatureSupport;
}) {
  const headingId = useId();
  const addTrigger = useRef<HTMLButtonElement>(null);
  const lastTrigger = useRef<HTMLButtonElement | null>(null);
  const queryClient = useQueryClient();
  const query = useQuery({
    ...routerConntrackHelpersQueryOptions(regionId, projectId, routerId),
    enabled: owned && support.status !== "unsupported",
  });
  const [dialog, setDialog] = useState<DialogState>(null);
  const [helperName, setHelperName] = useState("");
  const [port, setPort] = useState("");
  const [protocol, setProtocol] =
    useState<NeutronConntrackHelperProtocol>("tcp");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const selectedHelper =
    dialog?.kind === "edit" || dialog?.kind === "delete" ? dialog.helper : null;
  const parsedPort = Number(port);
  const validPort =
    Number.isInteger(parsedPort) && parsedPort >= 1 && parsedPort <= 65_535;
  const duplicate = Boolean(
    query.data?.some(
      (candidate) =>
        candidate.id !== selectedHelper?.id &&
        candidate.helper === helperName.trim() &&
        candidate.port === parsedPort &&
        candidate.protocol === protocol,
    ),
  );
  const unchanged = Boolean(
    selectedHelper &&
    selectedHelper.helper === helperName.trim() &&
    selectedHelper.port === parsedPort &&
    selectedHelper.protocol === protocol,
  );

  const resetForm = (helper?: RouterConntrackHelper) => {
    setHelperName(helper?.helper ?? "");
    setPort(helper ? String(helper.port) : "");
    setProtocol(knownProtocol(helper?.protocol ?? "tcp"));
    setError(null);
  };
  const openCreate = () => {
    lastTrigger.current = addTrigger.current;
    resetForm();
    setDialog({ kind: "create" });
  };
  const openRowAction: HelperRow["open"] = (kind, helper, trigger) => {
    lastTrigger.current = trigger;
    if (kind === "edit") resetForm(helper);
    else setError(null);
    setDialog({ kind, helper });
  };
  const restoreFocus = (event: Event) => {
    const last = lastTrigger.current;
    const target = last?.getClientRects().length ? last : addTrigger.current;
    if (!target?.getClientRects().length || target.disabled) return;
    event.preventDefault();
    target.focus({ preventScroll: true });
  };
  const refresh = () =>
    queryClient.invalidateQueries({
      queryKey: [regionId, projectId, "router-conntrack-helpers", routerId],
    });
  const submit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (duplicate) {
      setError("This exact conntrack helper is already configured.");
      return;
    }
    startTransition(async () => {
      const input = { helper: helperName, port: parsedPort, protocol };
      const result =
        dialog?.kind === "edit"
          ? await updateRouterConntrackHelperAction(
              { projectId, regionId },
              routerId,
              dialog.helper.id,
              input,
            )
          : await createRouterConntrackHelperAction(
              { projectId, regionId },
              routerId,
              input,
            );
      if (!result.ok) {
        setError(result.error.message);
        return;
      }
      setDialog(null);
      await refresh();
    });
  };
  const confirmDelete = () => {
    if (dialog?.kind !== "delete") return;
    startTransition(async () => {
      const result = await deleteRouterConntrackHelperAction(
        { projectId, regionId },
        routerId,
        dialog.helper.id,
      );
      if (!result.ok) {
        setError(result.error.message);
        return;
      }
      lastTrigger.current = addTrigger.current;
      setDialog(null);
      await refresh();
    });
  };

  if (support.status === "unsupported") {
    return (
      <OperatorAdvisory
        id="networking.conntrack-helpers-unsupported"
        regionId={regionId}
      >
        <section aria-labelledby={headingId} className="space-y-3">
          <div className="flex items-center gap-2">
            <Wrench className="size-4 text-muted-foreground" />
            <h3 id={headingId} className="text-sm font-semibold">
              Conntrack helpers
            </h3>
          </div>
          <MutationAlert variant="info" title="Conntrack helpers unavailable">
            {support.message}
          </MutationAlert>
        </section>
      </OperatorAdvisory>
    );
  }

  return (
    <section aria-labelledby={headingId} className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <Wrench className="size-4 text-muted-foreground" />
          <h3 id={headingId} className="text-sm font-semibold">
            Conntrack helpers
          </h3>
          {owned && !query.isError && query.data !== undefined && (
            <Badge variant="outline">{query.data.length}</Badge>
          )}
        </div>
        {owned ? (
          <Button
            ref={addTrigger}
            size="sm"
            variant="outline"
            onClick={openCreate}
            disabled={query.isError || query.data === undefined}
          >
            <Plus className="size-4" />
            Add helper
          </Button>
        ) : null}
      </div>
      {support.status === "unknown" ? (
        <MutationAlert variant="info" title="Support could not be verified">
          {support.message}
        </MutationAlert>
      ) : null}
      {!owned ? (
        <MutationAlert variant="info" title="Read-only context">
          Conntrack helpers are shown only for routers owned by the active
          project.
        </MutationAlert>
      ) : query.isError ? (
        <div className="space-y-2">
          <MutationAlert title="Conntrack helpers could not be loaded">
            {query.error instanceof Error
              ? query.error.message
              : "Refresh and try again."}
          </MutationAlert>
          <Button
            size="sm"
            variant="outline"
            loading={query.isFetching}
            onClick={() => void query.refetch()}
          >
            <RefreshCw className="size-4" />
            Retry
          </Button>
        </div>
      ) : query.isLoading ? (
        <div className="rounded-md border border-dashed px-4 py-8 text-center text-sm text-muted-foreground">
          Loading conntrack helpers...
        </div>
      ) : (
        <RelatedResourcesTable
          columns={helperColumns}
          data={(query.data ?? []).map((helper) => ({
            id: helper.id,
            helper,
            open: openRowAction,
          }))}
          layout={helperLayout}
          emptyIcon={Wrench}
          emptyMessage="No conntrack helpers are configured on this router."
          resourceName="conntrack helper"
        />
      )}
      <Dialog
        open={dialog?.kind === "create" || dialog?.kind === "edit"}
        onOpenChange={(isOpen) => !pending && !isOpen && setDialog(null)}
      >
        <DialogContent
          className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-xl"
          showCloseButton={!pending}
          onCloseAutoFocus={restoreFocus}
        >
          <form className="min-w-0 space-y-5" onSubmit={submit}>
            <DialogHeader>
              <DialogTitle>
                {dialog?.kind === "edit"
                  ? "Edit conntrack helper"
                  : "Add conntrack helper"}
              </DialogTitle>
              <DialogDescription>
                Track related connections for protocols such as FTP, TFTP, or
                SIP through this router.
              </DialogDescription>
            </DialogHeader>
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1.5 sm:col-span-2">
                <Label htmlFor="conntrack-helper-name">Helper</Label>
                <Input
                  id="conntrack-helper-name"
                  required
                  maxLength={64}
                  placeholder="ftp"
                  value={helperName}
                  disabled={pending}
                  onChange={(event) => setHelperName(event.target.value)}
                />
                <p className="text-xs text-muted-foreground">
                  Allowed helper and protocol combinations are configured by the
                  cloud operator.
                </p>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="conntrack-helper-protocol">Protocol</Label>
                <Select
                  value={protocol}
                  disabled={pending}
                  onValueChange={(value) =>
                    setProtocol(value as NeutronConntrackHelperProtocol)
                  }
                >
                  <SelectTrigger id="conntrack-helper-protocol">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {NEUTRON_CONNTRACK_HELPER_PROTOCOLS.map((value) => (
                      <SelectItem key={value} value={value}>
                        {neutronConntrackHelperProtocolLabel(value)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="conntrack-helper-port">Port</Label>
                <Input
                  id="conntrack-helper-port"
                  type="number"
                  min={1}
                  max={65_535}
                  required
                  placeholder="21"
                  value={port}
                  disabled={pending}
                  onChange={(event) => setPort(event.target.value)}
                />
              </div>
            </div>
            {duplicate ? (
              <MutationAlert>
                This exact conntrack helper is already configured.
              </MutationAlert>
            ) : error ? (
              <MutationAlert>{error}</MutationAlert>
            ) : null}
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                disabled={pending}
                onClick={() => setDialog(null)}
              >
                Cancel
              </Button>
              <Button
                type="submit"
                loading={pending}
                disabled={
                  !helperName.trim() ||
                  !validPort ||
                  duplicate ||
                  (dialog?.kind === "edit" && unchanged)
                }
              >
                {dialog?.kind === "edit" ? "Save changes" : "Add helper"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
      <MutationConfirmationDialog
        open={dialog?.kind === "delete"}
        onOpenChange={(isOpen) => !isOpen && setDialog(null)}
        onCloseAutoFocus={restoreFocus}
        title="Delete conntrack helper?"
        description="Related protocol connections through this router may stop working."
        confirmLabel="Delete helper"
        pendingLabel="Deleting"
        pending={pending}
        error={error}
        variant="destructive"
        onConfirm={confirmDelete}
      >
        {selectedHelper ? (
          <div className="space-y-1 rounded-md border px-3 py-2 text-sm wrap-anywhere">
            <p className="font-medium">{selectedHelper.helper}</p>
            <p className="text-xs text-muted-foreground">
              {helperEndpoint(selectedHelper)}
            </p>
          </div>
        ) : null}
      </MutationConfirmationDialog>
    </section>
  );
}
