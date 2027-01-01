"use client";

import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  instanceNetworkCatalogQueryOptions,
  networkSubnetsQueryOptions,
} from "@/hooks/queries/useNetworks";
import { serverInterfacesQueryOptions } from "@/hooks/queries/useServers";
import { useDialogFocusReturn } from "@/hooks/useDialogFocusReturn";
import { useFocusOnFragment } from "@/hooks/useFocusOnFragment";
import { DataTable, type DataTableRowAction } from "@/components/DataTable";
import type { CompactTableLayout } from "@/components/DataTable/CompactTable";
import { ResourceNameCell } from "@/components/DataTable/ResourceNameCell";
import { portTableName } from "@/components/Network/NetworkTableCells";
import { MutationAlert } from "@/components/mutations/MutationAlert";
import { MutationConfirmationDialog } from "@/components/mutations/MutationConfirmationDialog";
import {
  useInstanceInterfaceOperation,
  type AcceptedInterfaceChange,
} from "@/components/operations/useInstanceInterfaceOperation";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { Port } from "@/types/openstack";
import type { ColumnDef } from "@tanstack/react-table";
import { Link2, Link2Off, Network, RefreshCw, ShieldCheck } from "lucide-react";
import { ResourceLink } from "@/components/resources/ResourceLink";
import {
  attachNetworkInterfaceAction,
  attachPortAction,
  detachPortAction,
} from "@/lib/openstack/nova-actions";
import { updatePortAction } from "@/lib/openstack/neutron-actions";
import { normalizeMutationProjectId } from "@/lib/mutations";
import {
  interfaceFixedIpSchema,
  isInstanceAttachmentNetwork,
} from "@/lib/openstack/nova-interface-attachment";
import { waitForInterfaceDetach } from "@/lib/openstack/nova-interface-detach";
import { INSTANCE_INTERFACES_HEADING_ID } from "@/lib/openstack/nova-instance-navigation";
import { resourceDetailHref } from "@/lib/resource-detail-paths";
import {
  couldBeUnconfirmedNovaWrite,
  unconfirmedNovaInterfaceAttachmentMessage,
} from "@/lib/openstack/nova-mutation-outcome";

type InterfacePort = Port & { hasNetworkDetails: boolean };
const compactInterfaceLayout: CompactTableLayout<InterfacePort> = {
  primary: { id: "name", label: "Interface" },
  secondary: { id: "status", label: "Status", widthClassName: "w-20" },
  getRowLabel: portTableName,
  fullWidthDetails: ["id", "fixed_ips"],
};

export const columns: ColumnDef<InterfacePort>[] = [
  {
    accessorKey: "id",
    header: "Port ID",
    enableHiding: false,
    meta: {
      fieldType: "string",
      idResourceKind: "port",
      visible: true,
    },
  },
  {
    id: "name",
    accessorFn: portTableName,
    header: "Name",
    cell: ({ row }) => (
      <ResourceNameCell
        href={resourceDetailHref("port", row.original.id)}
        value={portTableName(row.original)}
      />
    ),
    meta: {
      fieldType: "string",
      visible: false,
    },
  },
  {
    accessorKey: "network_name",
    header: "Network",
    cell: ({ row }) => {
      const { network_id, network_name, hasNetworkDetails } = row.original;
      return hasNetworkDetails ? (
        <ResourceLink
          href={`/networking/networks/${encodeURIComponent(network_id)}`}
          className={network_name ? undefined : "font-mono text-xs"}
        >
          {network_name || network_id}
        </ResourceLink>
      ) : (
        <span className="font-mono text-xs text-muted-foreground">
          {network_id}
        </span>
      );
    },
    meta: {
      fieldType: "string",
      visible: true,
    },
  },
  {
    accessorKey: "fixed_ips",
    header: "Fixed IP addresses",
    cell: ({ row }) =>
      row.original.fixed_ips.length > 0
        ? row.original.fixed_ips.map(({ ip_address }) => ip_address).join(", ")
        : "-",
    meta: {
      fieldType: "string",
      visible: true,
    },
  },
  {
    accessorKey: "mac_address",
    header: "MAC address",
    meta: {
      fieldType: "string",
      visible: true,
      monospace: true,
    },
  },
  {
    accessorKey: "status",
    header: "Status",
    meta: {
      fieldType: "string",
      visible: true,
    },
  },
  {
    accessorKey: "admin_state_up",
    header: "Admin state",
    cell: ({ row }) => (row.original.admin_state_up ? "Up" : "Down"),
    meta: {
      fieldType: "boolean",
      visible: false,
    },
  },
];

interface InterfacesProps {
  canModify: boolean;
  focusedPortId?: string;
  attachmentsLoading: boolean;
  attachmentsComplete: boolean;
  networkPorts: InterfacePort[];
  projectId?: string;
  regionId?: string;
  serverId: string;
  serverName: string;
  showTable: boolean;
}

type InterfaceDialog = "attach" | "detach" | "security-groups" | null;

export function Interfaces({
  canModify,
  focusedPortId,
  attachmentsLoading,
  attachmentsComplete,
  networkPorts,
  projectId,
  regionId,
  serverId,
  serverName,
  showTable,
}: InterfacesProps) {
  const queryClient = useQueryClient();
  const recordInterfaceChange = useInstanceInterfaceOperation();
  const headingRef = useFocusOnFragment<HTMLHeadingElement>(
    INSTANCE_INTERFACES_HEADING_ID,
  );
  const focusedPort = focusedPortId
    ? networkPorts.find((port) => port.id.toLowerCase() === focusedPortId)
    : undefined;
  const displayedPorts = focusedPort
    ? [focusedPort, ...networkPorts.filter((port) => port !== focusedPort)]
    : networkPorts;
  const attachTitleRef = useRef<HTMLHeadingElement>(null);
  const { triggerRef, onCloseAutoFocus } = useDialogFocusReturn(
    () => headingRef.current,
  );
  const inFlight = useRef(false);
  const [dialog, setDialog] = useState<InterfaceDialog>(null);
  const [targets, setTargets] = useState<Port[]>([]);
  const [attachMode, setAttachMode] = useState<"network" | "port">("network");
  const [portId, setPortId] = useState("");
  const [networkId, setNetworkId] = useState("");
  const [fixedIp, setFixedIp] = useState("");
  const [securityGroupIds, setSecurityGroupIds] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [unconfirmedAttach, setUnconfirmedAttach] = useState(false);
  const [unconfirmedDetaches, setUnconfirmedDetaches] = useState<string[]>([]);
  const [pending, startTransition] = useTransition();
  useEffect(() => {
    if (dialog === "attach" && unconfirmedAttach && !pending) {
      attachTitleRef.current?.focus({ preventScroll: true });
    }
  }, [dialog, pending, unconfirmedAttach]);

  const portsQuery = useQuery({
    ...instanceNetworkCatalogQueryOptions(regionId, projectId, "ports"),
    enabled:
      dialog === "attach" &&
      !unconfirmedAttach &&
      attachMode === "port" &&
      Boolean(regionId && projectId),
  });
  const networksQuery = useQuery({
    ...instanceNetworkCatalogQueryOptions(regionId, projectId, "networks"),
    enabled:
      dialog === "attach" &&
      !unconfirmedAttach &&
      Boolean(regionId && projectId),
  });
  const attachableNetworks = useMemo(
    () =>
      (networksQuery.isSuccess ? networksQuery.data : [])
        .filter(
          (network) =>
            projectId && isInstanceAttachmentNetwork(network, projectId),
        )
        .sort((left, right) =>
          (left.name || left.id).localeCompare(right.name || right.id),
        ),
    [networksQuery.data, networksQuery.isSuccess, projectId],
  );
  const selectedNetwork = attachableNetworks.find(({ id }) => id === networkId);
  const subnetsQuery = useQuery({
    ...networkSubnetsQueryOptions(regionId, projectId, networkId),
    enabled:
      dialog === "attach" &&
      !unconfirmedAttach &&
      attachMode === "network" &&
      Boolean(regionId && projectId && selectedNetwork?.subnets.length),
  });
  const subnetCidrs =
    subnetsQuery.data
      ?.filter(
        (subnet) =>
          subnet.network_id === selectedNetwork?.id &&
          selectedNetwork.subnets.includes(subnet.id),
      )
      .map(({ cidr }) => cidr) ?? [];
  const groupsQuery = useQuery({
    ...instanceNetworkCatalogQueryOptions(
      regionId,
      projectId,
      "security-groups",
    ),
    enabled: dialog === "security-groups" && Boolean(regionId && projectId),
  });
  const networkNames = useMemo(
    () =>
      new Map(
        (networksQuery.data ?? []).map((network) => [network.id, network.name]),
      ),
    [networksQuery.data],
  );
  const attachablePorts = useMemo(
    () =>
      (portsQuery.isSuccess ? portsQuery.data : [])
        .filter((port) => !port.device_id && !port.device_owner)
        .sort((left, right) =>
          (left.name || left.id).localeCompare(right.name || right.id),
        ),
    [portsQuery.data, portsQuery.isSuccess],
  );
  const groups = useMemo(
    () =>
      (groupsQuery.isSuccess ? groupsQuery.data : [])
        .filter(
          (group) =>
            normalizeMutationProjectId(group.project_id) ===
            normalizeMutationProjectId(projectId),
        )
        .sort((left, right) => left.name.localeCompare(right.name)),
    [projectId, groupsQuery.data, groupsQuery.isSuccess],
  );
  const currentTarget = networkPorts.find((port) => port.id === targets[0]?.id);
  const selectedPort = attachablePorts.find(({ id }) => id === portId);
  const canAttachPort =
    canModify &&
    portsQuery.isSuccess &&
    !portsQuery.isFetching &&
    Boolean(selectedPort);
  const requestedIp = fixedIp.trim();
  const fixedIpError =
    requestedIp && !interfaceFixedIpSchema.safeParse(requestedIp).success
      ? "Enter a valid IPv4 or IPv6 address."
      : undefined;
  const canAttachNetwork =
    canModify &&
    networksQuery.isSuccess &&
    !networksQuery.isFetching &&
    Boolean(selectedNetwork) &&
    !fixedIpError;
  const canAttach =
    !unconfirmedAttach &&
    (attachMode === "network" ? canAttachNetwork : canAttachPort);
  const canDetach =
    canModify &&
    targets.length > 0 &&
    targets.every(
      ({ id }) =>
        !unconfirmedDetaches.includes(id) &&
        networkPorts.some((port) => port.id === id),
    );
  const canSavePortPolicy =
    canModify &&
    groupsQuery.isSuccess &&
    !groupsQuery.isFetching &&
    Boolean(currentTarget?.port_security_enabled);
  const securityGroupSelectionChanged = useMemo(() => {
    const original = [...(targets[0]?.security_groups ?? [])].sort();
    const selected = [...securityGroupIds].sort();
    return (
      original.length !== selected.length ||
      original.some((groupId, index) => groupId !== selected[index])
    );
  }, [securityGroupIds, targets]);

  const resetDialog = () => {
    setDialog(null);
    setTargets([]);
    setPortId("");
    setNetworkId("");
    setFixedIp("");
    setAttachMode("network");
    setSecurityGroupIds([]);
    setError(null);
  };
  const close = () => {
    if (!pending && !inFlight.current) resetDialog();
  };

  const refresh = async (changedPortIds: string[]) => {
    const attachmentKey = serverInterfacesQueryOptions(
      regionId,
      projectId,
      serverId,
    ).queryKey;
    await Promise.all([
      queryClient.invalidateQueries({
        queryKey: [regionId, projectId, "server", serverId],
      }),
      queryClient.invalidateQueries({
        queryKey: attachmentKey,
      }),
      queryClient.invalidateQueries({
        queryKey: [regionId, projectId, "ports"],
      }),
      ...changedPortIds.map((id) =>
        queryClient.invalidateQueries({
          queryKey: [regionId, projectId, "port", id],
        }),
      ),
    ]);
    const attachments = queryClient.getQueryState(attachmentKey);
    if (attachments?.status === "success" && attachments.data) {
      const currentIds = new Set(
        attachments.data.map(({ port_id }) => port_id),
      );
      setUnconfirmedDetaches((current) =>
        current.length ? current.filter((id) => currentIds.has(id)) : current,
      );
    }
  };

  const openSecurityGroups = (
    ports: Port[],
    trigger: HTMLButtonElement | null,
  ) => {
    const port = ports[0];
    if (!port) return;
    triggerRef.current = trigger;
    setTargets([port]);
    setSecurityGroupIds(port.security_groups);
    setError(null);
    setDialog("security-groups");
  };

  const rowActions: DataTableRowAction<Port>[] = [
    {
      label: "Manage port security groups",
      icon: ShieldCheck,
      onClick: openSecurityGroups,
      isDisabled: (rows) =>
        pending ||
        !canModify ||
        rows.length !== 1 ||
        !rows[0]?.port_security_enabled,
    },
    {
      label: "Detach interfaces",
      icon: Link2Off,
      variant: "destructive",
      onClick: (rows, trigger) => {
        triggerRef.current = trigger;
        setTargets(rows);
        setError(null);
        setDialog("detach");
      },
      isDisabled: (rows) =>
        pending ||
        !canModify ||
        rows.length === 0 ||
        rows.some(({ id }) => unconfirmedDetaches.includes(id)),
    },
  ];

  const submitAttach = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (pending || inFlight.current || !projectId || !regionId || !canAttach)
      return;
    inFlight.current = true;
    startTransition(async () => {
      setError(null);
      const scope = { projectId, regionId };
      try {
        const result = await (
          attachMode === "network"
            ? attachNetworkInterfaceAction(scope, {
                networkId,
                serverId,
                fixedIp: requestedIp || undefined,
              })
            : attachPortAction(scope, { portId, serverId })
        ).catch(() => undefined);
        if (
          !result ||
          (!result.ok && couldBeUnconfirmedNovaWrite(result.error))
        ) {
          setUnconfirmedAttach(true);
          await refresh(portId && attachMode === "port" ? [portId] : []);
          return;
        }
        if (!result.ok) {
          setError(result.error.message);
          await (
            attachMode === "network" ? networksQuery : portsQuery
          ).refetch();
          return;
        }
        setUnconfirmedDetaches((current) =>
          current.filter((id) => id !== result.data.port_id),
        );
        recordInterfaceChange(
          "attach",
          serverId,
          [{ portId: result.data.port_id, result }],
          selectedPort?.name ||
            result.data.fixed_ips?.[0]?.ip_address ||
            serverName,
        );
        await refresh([result.data.port_id]);
        resetDialog();
      } finally {
        inFlight.current = false;
      }
    });
  };

  const submitSecurityGroups = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const port = currentTarget;
    if (
      pending ||
      inFlight.current ||
      !projectId ||
      !regionId ||
      !port ||
      !canSavePortPolicy ||
      !securityGroupSelectionChanged
    )
      return;
    inFlight.current = true;
    startTransition(async () => {
      setError(null);
      try {
        const result = await updatePortAction(
          { projectId, regionId },
          port.id,
          {
            name: port.name,
            description: port.description,
            adminStateUp: port.admin_state_up,
            portSecurityEnabled: port.port_security_enabled,
            securityGroupIds,
          },
        );
        if (!result.ok) {
          setError(result.error.message);
          return;
        }
        await refresh([port.id]);
        resetDialog();
      } finally {
        inFlight.current = false;
      }
    });
  };

  const confirmDetach = () => {
    if (pending || inFlight.current || !projectId || !regionId || !canDetach)
      return;
    inFlight.current = true;
    startTransition(async () => {
      setError(null);
      const receipts: AcceptedInterfaceChange[] = [];
      const noRetry = new Set<string>();
      const awaitingRemoval: string[] = [];
      let failed: string | undefined;
      try {
        for (const port of targets) {
          const result = await detachPortAction(
            { projectId, regionId },
            { portId: port.id, serverId },
          ).catch(() => undefined);
          if (!result || !result.ok) {
            const error = result?.error;
            if (!error || couldBeUnconfirmedNovaWrite(error)) {
              awaitingRemoval.push(port.id);
              noRetry.add(port.id);
              failed = `${port.name || port.id}: Nova did not confirm the detach request. Check the instance interfaces before submitting it again.`;
            } else {
              const canRetry =
                error.retryable &&
                (error.requestAttempted === false ||
                  error.status === 409 ||
                  error.status === 412 ||
                  error.status === 429);
              if (!canRetry) noRetry.add(port.id);
              failed = `${port.name || port.id}: ${error.message}`;
            }
            break;
          }
          noRetry.add(port.id);
          receipts.push({ portId: port.id, result });
        }
        const accepted = receipts.map(({ portId }) => portId);
        if (accepted.length > 0) {
          const single =
            accepted.length === 1
              ? targets.find(({ id }) => id === accepted[0])
              : undefined;
          const name =
            single?.name || single?.fixed_ips[0]?.ip_address || serverName;
          recordInterfaceChange("detach", serverId, receipts, name);
          const options = serverInterfacesQueryOptions(
            regionId,
            projectId,
            serverId,
          );
          const confirmed = await waitForInterfaceDetach(accepted, () =>
            queryClient.fetchQuery({ ...options, retry: false, staleTime: 0 }),
          );
          if (!confirmed) awaitingRemoval.push(...accepted);
        }
        if (accepted.length || awaitingRemoval.length)
          triggerRef.current = null;
        if (awaitingRemoval.length) {
          setUnconfirmedDetaches((current) => [
            ...new Set([...current, ...awaitingRemoval]),
          ]);
        }
        if (failed) {
          setTargets((current) => current.filter(({ id }) => !noRetry.has(id)));
          setError(
            accepted.length ? `${accepted.length} accepted. ${failed}` : failed,
          );
        }
        await refresh([...new Set([...accepted, ...awaitingRemoval])]);
        if (!failed) resetDialog();
      } finally {
        inFlight.current = false;
      }
    });
  };

  return (
    <section
      aria-labelledby={INSTANCE_INTERFACES_HEADING_ID}
      className="space-y-3 p-3"
    >
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <h2
          id={INSTANCE_INTERFACES_HEADING_ID}
          ref={headingRef}
          tabIndex={-1}
          className="scroll-mt-24 text-sm font-semibold"
        >
          Instance interfaces
        </h2>
        <Button
          type="button"
          className="self-start"
          aria-haspopup="dialog"
          disabled={pending || !canModify}
          onClick={(event) => {
            triggerRef.current = event.currentTarget;
            setError(null);
            setPortId("");
            setDialog("attach");
          }}
          size="lg"
        >
          <Link2 className="size-4" />
          Attach interface
        </Button>
      </div>

      {unconfirmedDetaches.some((id) =>
        networkPorts.some((port) => port.id === id),
      ) ? (
        <MutationAlert variant="warning">
          Nova has not confirmed removal of some interfaces.
          <div className="mt-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              loading={pending}
              onClick={() =>
                startTransition(() => refresh(unconfirmedDetaches))
              }
            >
              <RefreshCw />
              Refresh interfaces
            </Button>
          </div>
        </MutationAlert>
      ) : null}

      {focusedPortId && !focusedPort && !attachmentsLoading ? (
        <p role="status" className="text-sm text-muted-foreground">
          {attachmentsComplete
            ? "The linked interface is no longer listed on this instance."
            : "The linked interface could not be verified."}
        </p>
      ) : null}
      {showTable ? (
        <DataTable
          key={focusedPortId}
          columns={columns}
          data={displayedPorts}
          compactLayout={{
            ...compactInterfaceLayout,
            defaultExpandedRowId: focusedPort?.id,
          }}
          currentRowId={focusedPort?.id}
          emptyIcon={Network}
          resourceName="instance interface"
          rowActions={rowActions}
          getRowId={(port) => port.id}
          refetch={() => void refresh(networkPorts.map(({ id }) => id))}
        />
      ) : null}

      <Dialog
        open={dialog === "attach"}
        onOpenChange={(open) => !open && close()}
      >
        <DialogContent
          className="max-h-[calc(100dvh-2rem)] overflow-x-hidden overflow-y-auto sm:max-w-xl"
          onCloseAutoFocus={onCloseAutoFocus}
          showCloseButton={!pending}
        >
          <form className="min-w-0 space-y-5" onSubmit={submitAttach}>
            <DialogHeader>
              <DialogTitle ref={attachTitleRef} tabIndex={-1}>
                {unconfirmedAttach
                  ? "Attachment request unconfirmed"
                  : "Attach interface"}
              </DialogTitle>
              <DialogDescription>
                {unconfirmedAttach
                  ? serverName
                  : "Connect this instance to a network using a new or existing port."}
              </DialogDescription>
            </DialogHeader>
            {unconfirmedAttach ? (
              <MutationAlert variant="warning">
                {unconfirmedNovaInterfaceAttachmentMessage}
              </MutationAlert>
            ) : (
              <Tabs
                value={attachMode}
                onValueChange={(value) => {
                  setAttachMode(value === "port" ? "port" : "network");
                  setError(null);
                }}
              >
                <TabsList className="grid w-full grid-cols-2">
                  <TabsTrigger value="network" disabled={pending}>
                    New port
                  </TabsTrigger>
                  <TabsTrigger value="port" disabled={pending}>
                    Existing port
                  </TabsTrigger>
                </TabsList>
                <TabsContent value="network" className="space-y-4 pt-2">
                  <div className="space-y-1.5">
                    <Label htmlFor="instance-attach-network">Network</Label>
                    <Select
                      value={selectedNetwork?.id ?? ""}
                      onValueChange={(value) => {
                        setNetworkId(value);
                        setFixedIp("");
                        setError(null);
                      }}
                      disabled={
                        pending ||
                        !networksQuery.isSuccess ||
                        networksQuery.isFetching ||
                        !canModify
                      }
                    >
                      <SelectTrigger
                        id="instance-attach-network"
                        className="w-full min-w-0"
                      >
                        <SelectValue placeholder="Choose a network" />
                      </SelectTrigger>
                      <SelectContent>
                        {attachableNetworks.map((network) => (
                          <SelectItem key={network.id} value={network.id}>
                            {network.name || "Unnamed network"} ·{" "}
                            {network.id.slice(0, 8)}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    {networksQuery.isError ? (
                      <MutationAlert>
                        <p>Networks unavailable.</p>
                        <Button
                          type="button"
                          className="mt-2"
                          size="sm"
                          variant="outline"
                          loading={networksQuery.isFetching}
                          onClick={() => void networksQuery.refetch()}
                        >
                          <RefreshCw />
                          Retry networks
                        </Button>
                      </MutationAlert>
                    ) : networksQuery.isPending ? (
                      <p
                        role="status"
                        className="text-sm text-muted-foreground"
                      >
                        Loading networks...
                      </p>
                    ) : networkId && !selectedNetwork ? (
                      <MutationAlert variant="warning">
                        The selected network is no longer available. Choose
                        another network.
                      </MutationAlert>
                    ) : attachableNetworks.length === 0 ? (
                      <p className="text-sm text-muted-foreground">
                        No eligible networks.
                      </p>
                    ) : null}
                  </div>
                  {selectedNetwork ? (
                    <div className="space-y-1.5">
                      <Label htmlFor="instance-attach-fixed-ip">
                        Fixed IP (optional)
                      </Label>
                      <Input
                        id="instance-attach-fixed-ip"
                        value={fixedIp}
                        placeholder="Automatic allocation"
                        maxLength={45}
                        autoComplete="off"
                        spellCheck={false}
                        disabled={pending}
                        aria-invalid={Boolean(fixedIpError)}
                        aria-describedby={
                          fixedIpError || subnetCidrs.length
                            ? "instance-attach-fixed-ip-hint"
                            : undefined
                        }
                        onChange={(event) => {
                          setFixedIp(event.target.value);
                          setError(null);
                        }}
                      />
                      {fixedIpError || subnetCidrs.length ? (
                        <p
                          id="instance-attach-fixed-ip-hint"
                          className={
                            fixedIpError
                              ? "text-sm text-destructive"
                              : "text-sm text-muted-foreground break-words"
                          }
                        >
                          {fixedIpError ??
                            `Network subnets: ${subnetCidrs.join(", ")}`}
                        </p>
                      ) : null}
                    </div>
                  ) : null}
                </TabsContent>
                <TabsContent value="port" className="space-y-1.5 pt-2">
                  <Label htmlFor="instance-port">Port</Label>
                  <Select
                    value={selectedPort?.id ?? ""}
                    onValueChange={(value) => {
                      setPortId(value);
                      setError(null);
                    }}
                    disabled={
                      pending ||
                      !portsQuery.isSuccess ||
                      portsQuery.isFetching ||
                      !canModify
                    }
                  >
                    <SelectTrigger
                      id="instance-port"
                      className="w-full min-w-0"
                    >
                      <SelectValue placeholder="Choose an available port" />
                    </SelectTrigger>
                    <SelectContent>
                      {attachablePorts.map((port) => (
                        <SelectItem key={port.id} value={port.id}>
                          {port.name || port.id} ·{" "}
                          {networkNames.get(port.network_id) || port.network_id}{" "}
                          ·{" "}
                          {port.fixed_ips
                            .map(({ ip_address }) => ip_address)
                            .join(", ") || "IP pending"}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  {portsQuery.isError ? (
                    <MutationAlert>
                      <p>Unbound ports unavailable.</p>
                      <Button
                        type="button"
                        className="mt-2"
                        size="sm"
                        variant="outline"
                        loading={portsQuery.isFetching}
                        onClick={() => void portsQuery.refetch()}
                      >
                        <RefreshCw />
                        Retry ports
                      </Button>
                    </MutationAlert>
                  ) : portsQuery.isPending ? (
                    <p role="status" className="text-sm text-muted-foreground">
                      Loading ports...
                    </p>
                  ) : portId && !selectedPort ? (
                    <MutationAlert variant="warning">
                      The selected port is no longer available. Choose another
                      port.
                    </MutationAlert>
                  ) : attachablePorts.length === 0 ? (
                    <p className="text-xs text-muted-foreground">
                      No unbound project ports are available.{" "}
                      <ResourceLink href="/networking/ports">
                        Create a port in Networking
                      </ResourceLink>
                      , then return to attach it.
                    </p>
                  ) : null}
                </TabsContent>
              </Tabs>
            )}
            {error ? <MutationAlert>{error}</MutationAlert> : null}
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={close}
                disabled={pending}
              >
                {unconfirmedAttach ? "Done" : "Cancel"}
              </Button>
              {!unconfirmedAttach ? (
                <Button
                  type="submit"
                  disabled={pending || !canAttach}
                  loading={pending}
                >
                  {pending ? "Attaching" : "Attach interface"}
                </Button>
              ) : null}
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog
        open={dialog === "security-groups"}
        onOpenChange={(open) => !open && close()}
      >
        <DialogContent
          className="max-h-[calc(100dvh-2rem)] overflow-x-hidden overflow-y-auto sm:max-w-2xl"
          onCloseAutoFocus={onCloseAutoFocus}
          showCloseButton={!pending}
        >
          <form className="min-w-0 space-y-5" onSubmit={submitSecurityGroups}>
            <DialogHeader>
              <DialogTitle>Manage port security groups</DialogTitle>
              <DialogDescription className="break-words [overflow-wrap:anywhere]">
                Replace the security groups enforced on{" "}
                {targets[0]?.name || targets[0]?.id} only.
              </DialogDescription>
            </DialogHeader>
            <MutationAlert variant="info" title="Port-specific policy">
              This does not change the instance&apos;s other interfaces. Neutron
              replaces the complete security-group set on this port.
            </MutationAlert>
            {groupsQuery.isError ? (
              <MutationAlert>
                <p>Security groups unavailable.</p>
                <Button
                  type="button"
                  className="mt-2"
                  size="sm"
                  variant="outline"
                  loading={groupsQuery.isFetching}
                  onClick={() => void groupsQuery.refetch()}
                >
                  <RefreshCw />
                  Retry security groups
                </Button>
              </MutationAlert>
            ) : groupsQuery.isPending ? (
              <p role="status" className="text-sm text-muted-foreground">
                Loading security groups...
              </p>
            ) : (
              <div className="grid max-h-64 min-w-0 gap-2 overflow-y-auto rounded-md border p-3">
                {groups.map((group) => (
                  <label
                    key={group.id}
                    className="flex min-w-0 items-start gap-2 text-sm"
                  >
                    <Checkbox
                      checked={securityGroupIds.includes(group.id)}
                      disabled={pending || !canSavePortPolicy}
                      onCheckedChange={(checked) =>
                        setSecurityGroupIds((current) =>
                          checked === true
                            ? [...current, group.id]
                            : current.filter((id) => id !== group.id),
                        )
                      }
                    />
                    <span className="min-w-0 break-words [overflow-wrap:anywhere]">
                      {group.name || group.id}
                    </span>
                  </label>
                ))}
              </div>
            )}
            {error ? <MutationAlert>{error}</MutationAlert> : null}
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={close}
                disabled={pending}
              >
                Cancel
              </Button>
              <Button
                type="submit"
                disabled={
                  pending ||
                  !canSavePortPolicy ||
                  !securityGroupSelectionChanged
                }
                loading={pending}
              >
                {pending ? "Saving" : "Save port policy"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <MutationConfirmationDialog
        open={dialog === "detach"}
        onOpenChange={(open) => !open && close()}
        title="Detach interfaces?"
        description="Nova deletes ports it created for the instance and releases their fixed IPs. Pre-existing ports are detached and kept."
        confirmLabel="Detach interfaces"
        pendingLabel="Detaching"
        pending={pending}
        error={
          error ??
          (targets.length && !canDetach && canModify
            ? "One or more selected interfaces are no longer available. Close this dialog and select the remaining interfaces."
            : null)
        }
        variant="destructive"
        confirmDisabled={!canDetach}
        cancelLabel={targets.length ? "Cancel" : "Done"}
        onCloseAutoFocus={onCloseAutoFocus}
        onConfirm={confirmDetach}
      >
        {targets.length ? (
          <div className="max-h-36 overflow-y-auto rounded-md border px-3 py-2 text-sm">
            {targets.map((port) => (
              <div key={port.id} className="truncate py-1">
                {port.name || port.id}
              </div>
            ))}
          </div>
        ) : null}
      </MutationConfirmationDialog>
    </section>
  );
}
