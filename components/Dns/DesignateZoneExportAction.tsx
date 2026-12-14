"use client";

import { useState, useTransition } from "react";
import { useQuery } from "@tanstack/react-query";
import { Download, RefreshCw } from "lucide-react";
import { useRouter } from "next/navigation";
import { MutationAlert } from "@/components/mutations/MutationAlert";
import { useOperations } from "@/components/operations/OperationsProvider";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Spinner } from "@/components/ui/spinner";
import { useDialogFocusReturn } from "@/hooks/useDialogFocusReturn";
import {
  getDesignateZoneExportAction,
  prepareDesignateZoneExportAction,
} from "@/lib/openstack/designate-actions";
import type { DesignateZoneExport } from "@/lib/openstack/designate-export-server";
import type { DesignateScope } from "@/lib/openstack/designate-server";
import { DNS_ZONE_HEADING_ID } from "@/lib/resource-detail-paths";

export function DesignateZoneExportAction({
  initialExportId,
  scope,
  zone,
}: {
  initialExportId?: string;
  scope: DesignateScope;
  zone: { id: string; name: string; status: string; action: string };
}) {
  const router = useRouter();
  const { triggerRef, onCloseAutoFocus } = useDialogFocusReturn(() =>
    document.getElementById(DNS_ZONE_HEADING_ID),
  );
  const { registerOperation } = useOperations();
  const [open, setOpen] = useState(Boolean(initialExportId));
  const [task, setTask] = useState<DesignateZoneExport>();
  const [error, setError] = useState<string>();
  const [starting, start] = useTransition();
  const [downloading, download] = useTransition();
  const zoneActive = zone.status === "ACTIVE" && zone.action === "NONE";
  const taskId = task?.id ?? initialExportId;
  const checkStatus = open && !!taskId && (!task || task.state === "pending");
  const query = useQuery({
    queryKey: [
      scope.regionId,
      scope.projectId,
      "designate",
      "zones",
      zone.id,
      "export",
      taskId,
    ],
    queryFn: () => getDesignateZoneExportAction(scope, zone.id, taskId!),
    enabled: checkStatus,
    refetchInterval: ({ state }) =>
      !state.error && (state.data?.state ?? task?.state) === "pending"
        ? 2_000
        : false,
    retry: false,
  });
  const status = checkStatus ? (query.data?.state ?? "pending") : task?.state;
  const statusError = checkStatus && query.isError;

  function changeOpen(next: boolean) {
    if (!next && downloading) return;
    setOpen(next);
    if (next && !starting) prepare();
    if (!next && initialExportId) {
      const url = new URL(window.location.href);
      url.searchParams.delete("export");
      router.replace(url.pathname + url.search + url.hash, { scroll: false });
    }
  }

  function prepare() {
    setError(undefined);
    setTask(undefined);
    start(async () => {
      try {
        const result = await prepareDesignateZoneExportAction(scope, zone.id);
        if (!result.ok) {
          setError(result.error.message);
          return;
        }
        setTask(result.data);
        if (result.data.created && result.scope.regionId) {
          registerOperation({
            kind: "dns-zone-export",
            scope: {
              projectId: result.scope.projectId,
              regionId: result.scope.regionId,
            },
            resourceId: result.data.id,
            zoneId: zone.id,
            name: zone.name,
            requestId: result.requestId,
          });
        }
      } catch {
        setError("Could not prepare the zone export. Try again.");
      }
    });
  }

  function saveFile() {
    if (!taskId || !zoneActive || status !== "ready") return;
    setError(undefined);
    download(async () => {
      try {
        const params = new URLSearchParams({
          region: scope.regionId,
          project: scope.projectId,
        });
        const response = await fetch(
          `/api/dns/zones/${zone.id}/exports/${taskId}/file?${params}`,
          { cache: "no-store" },
        );
        const filename =
          /^attachment; filename="([a-zA-Z0-9._-]+\.zone)"$/.exec(
            response.headers.get("content-disposition") ?? "",
          )?.[1];
        if (!response.ok || !filename) {
          setError(
            response.status === 409
              ? "The zone or export is still changing. Try again when it is ready."
              : "Could not download the zone file. Check the active project and try again.",
          );
          return;
        }
        const url = URL.createObjectURL(await response.blob());
        const link = document.createElement("a");
        link.href = url;
        link.download = filename;
        link.click();
        window.setTimeout(() => URL.revokeObjectURL(url), 1_000);
      } catch {
        setError("Could not download the zone file. Try again.");
      }
    });
  }

  return (
    <Dialog open={open} onOpenChange={changeOpen}>
      <DialogTrigger asChild>
        <Button
          ref={triggerRef}
          type="button"
          variant="outline"
          disabled={!zoneActive}
          title={zoneActive ? undefined : "The zone must be active"}
        >
          <Download /> Export zone
        </Button>
      </DialogTrigger>
      <DialogContent
        className="grid-cols-1"
        onCloseAutoFocus={(event) => {
          // Clearing the export link remounts this action, but not the zone heading.
          if (initialExportId) triggerRef.current = null;
          onCloseAutoFocus(event);
        }}
        showCloseButton={!downloading}
      >
        <DialogHeader>
          <DialogTitle>Export zone file</DialogTitle>
          <DialogDescription className="[overflow-wrap:anywhere]">
            {zone.name}
          </DialogDescription>
        </DialogHeader>
        {error && <MutationAlert>{error}</MutationAlert>}
        {statusError && (
          <MutationAlert>Could not check the export status.</MutationAlert>
        )}
        {status === "failed" && (
          <MutationAlert>
            Designate could not prepare the zone export.
          </MutationAlert>
        )}
        {status === "unsupported" && (
          <MutationAlert>
            The export uses storage Sunrise cannot download from.
          </MutationAlert>
        )}
        {status === "unverified" && (
          <MutationAlert>Could not verify the export status.</MutationAlert>
        )}
        {!statusError && (starting || status === "pending") && (
          <p
            role="status"
            className="flex items-center gap-2 text-sm text-muted-foreground"
          >
            <Spinner /> Preparing export...
          </p>
        )}
        {status === "ready" && !statusError && (
          <p role="status" className="text-sm">
            Zone file ready.
          </p>
        )}
        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            disabled={downloading}
            onClick={() => changeOpen(false)}
          >
            Close
          </Button>
          {status === "ready" && !statusError ? (
            <Button
              type="button"
              disabled={!zoneActive}
              loading={downloading}
              onClick={saveFile}
            >
              <Download /> Download zone file
            </Button>
          ) : statusError ||
            status === "failed" ||
            status === "unverified" ||
            (error && !task) ? (
            <Button
              type="button"
              disabled={!zoneActive}
              loading={starting}
              onClick={() => (statusError ? void query.refetch() : prepare())}
            >
              <RefreshCw /> Retry
            </Button>
          ) : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
