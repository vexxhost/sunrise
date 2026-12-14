"use client";

import { useCallback, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  useQuery,
  useQueryClient,
  useSuspenseQuery,
} from "@tanstack/react-query";
import { Link2, Plus, Trash2, Unlink } from "lucide-react";

import { DetailField, DetailSection } from "@/components/Instance/DetailFields";
import { EditActionButton } from "@/components/resources/EditActionButton";
import { ResourceLink } from "@/components/resources/ResourceLink";
import {
  ShareNetworkDeleteDialog,
  ShareNetworkSecurityServiceAttachDialog,
  ShareNetworkSecurityServiceDetachDialog,
  ShareNetworkSubnetCreateDialog,
  ShareNetworkSubnetDeleteDialog,
} from "@/components/SharedFileSystem/ShareNetworkLifecycleDialogs";
import { ShareNetworkMutationDialog } from "@/components/SharedFileSystem/ShareNetworkMutationDialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  securityServicesQueryOptions,
  shareNetworkQueryOptions,
  shareNetworkSecurityServicesQueryOptions,
  shareNetworkSubnetsQueryOptions,
} from "@/hooks/queries/useManila";
import {
  networksQueryOptions,
  visibleSubnetsQueryOptions,
} from "@/hooks/queries/useNetworks";
import { useDialogFocusReturn } from "@/hooks/useDialogFocusReturn";
import { formatUtcTimestamp } from "@/lib/openstack/time";
import { compareMicroversions } from "@/lib/openstack/capabilities";
import { MANILA_SECURITY_SERVICE_UPDATE_MICROVERSION } from "@/lib/openstack/manila-microversions";
import { shareNetworkListHref } from "@/lib/resource-detail-paths";
import type {
  ManilaSecurityService,
  ManilaShareNetworkSubnet,
} from "@/types/openstack";

function emptyToDash(value: unknown) {
  return value === null || value === undefined || value === ""
    ? "-"
    : String(value);
}

function securityServiceType(type: ManilaSecurityService["type"]) {
  return type === "active_directory"
    ? "Active Directory"
    : type === "kerberos"
      ? "Kerberos"
      : "LDAP";
}

function formatOptionalBoolean(value: boolean | null | undefined) {
  if (value === undefined || value === null) return "-";
  return value ? "Supported" : "Not supported";
}

export function ShareNetworkDetailClient({
  apiVersion,
  networkId,
  projectId,
  regionId,
}: {
  apiVersion: string;
  networkId: string;
  projectId?: string;
  regionId?: string;
}) {
  const router = useRouter();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const subnetsHeadingRef = useRef<HTMLHeadingElement>(null);
  const servicesHeadingRef = useRef<HTMLHeadingElement>(null);
  const { triggerRef, onCloseAutoFocus, skipFocusReturn } = useDialogFocusReturn(
    () => headingRef.current,
  );
  const {
    triggerRef: subnetTriggerRef,
    onCloseAutoFocus: onSubnetCloseAutoFocus,
  } = useDialogFocusReturn(() => subnetsHeadingRef.current);
  const {
    triggerRef: serviceTriggerRef,
    onCloseAutoFocus: onServiceCloseAutoFocus,
  } = useDialogFocusReturn(() => servicesHeadingRef.current);
  const queryClient = useQueryClient();
  const query = useMemo(
    () => shareNetworkQueryOptions(regionId, projectId, networkId, apiVersion),
    [apiVersion, networkId, projectId, regionId],
  );
  const { data: network } = useSuspenseQuery(query);
  const subnetsQuery = useQuery({
    ...shareNetworkSubnetsQueryOptions(regionId, projectId, networkId),
    initialData: network.share_network_subnets ?? [],
  });
  const securityServicesQuery = useQuery(
    securityServicesQueryOptions(regionId, projectId),
  );
  const attachedServicesQuery = useQuery(
    shareNetworkSecurityServicesQueryOptions(regionId, projectId, networkId),
  );
  const neutronNetworksQuery = useQuery(
    networksQueryOptions(regionId, projectId),
  );
  const neutronSubnetsQuery = useQuery(
    visibleSubnetsQueryOptions(regionId, projectId),
  );
  const [editing, setEditing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [addingSubnet, setAddingSubnet] = useState(false);
  const [deletingSubnet, setDeletingSubnet] =
    useState<ManilaShareNetworkSubnet | null>(null);
  const [attachingService, setAttachingService] = useState(false);
  const [detachingService, setDetachingService] =
    useState<ManilaSecurityService | null>(null);
  const scope = useMemo(
    () => (projectId ? { projectId, regionId } : null),
    [projectId, regionId],
  );
  const subnets = subnetsQuery.data ?? [];
  const attachedServices = attachedServicesQuery.data ?? [];
  const neutronNetworksById = useMemo(
    () =>
      new Map(
        (neutronNetworksQuery.data ?? []).map((candidate) => [
          candidate.id,
          candidate,
        ]),
      ),
    [neutronNetworksQuery.data],
  );
  const neutronSubnetsById = useMemo(
    () =>
      new Map(
        (neutronSubnetsQuery.data ?? []).map((candidate) => [
          candidate.id,
          candidate,
        ]),
      ),
    [neutronSubnetsQuery.data],
  );
  const networkStatus = network.status?.toLowerCase();
  const networkChangeInProgress = networkStatus === "network_change";
  const networkInError = networkStatus === "error";
  const networkInUse = networkStatus === "active" || networkChangeInProgress;
  const inUseSubnetUpdatesAvailable =
    compareMicroversions(apiVersion, "2.70") >= 0 &&
    network.network_allocation_update_support === true;
  const addSubnetUnavailable =
    networkInError ||
    networkChangeInProgress ||
    (networkInUse && !inUseSubnetUpdatesAvailable);
  const addSubnetMessage = networkInError
    ? "This share network is in an error state. Resolve it before adding network allocations."
    : networkChangeInProgress
      ? "A network allocation change is already in progress."
      : networkInUse && !inUseSubnetUpdatesAvailable
        ? "This share network is in use and its backend does not support adding network allocations."
        : undefined;
  const securityServiceChecksAvailable =
    compareMicroversions(
      apiVersion,
      MANILA_SECURITY_SERVICE_UPDATE_MICROVERSION,
    ) >= 0;
  const attachSecurityServiceUnavailable =
    networkInError ||
    networkChangeInProgress ||
    (securityServiceChecksAvailable &&
      network.security_service_update_support === false);
  const attachSecurityServiceMessage = networkInError
    ? "This share network is in an error state. Resolve it before changing security services."
    : networkChangeInProgress
      ? "A share network security-service change is already in progress."
      : securityServiceChecksAvailable &&
          network.security_service_update_support === false
        ? "At least one share server on this network does not support security-service updates."
        : undefined;

  const refreshNetwork = useCallback(async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: query.queryKey }),
      queryClient.invalidateQueries({
        queryKey: [regionId, projectId, "manila", "share-networks"],
      }),
      queryClient.invalidateQueries({
        queryKey: shareNetworkSubnetsQueryOptions(
          regionId,
          projectId,
          networkId,
        ).queryKey,
      }),
      queryClient.invalidateQueries({
        queryKey: shareNetworkSecurityServicesQueryOptions(
          regionId,
          projectId,
          networkId,
        ).queryKey,
      }),
      queryClient.invalidateQueries({
        queryKey: securityServicesQueryOptions(regionId, projectId).queryKey,
      }),
    ]);
  }, [networkId, projectId, query.queryKey, queryClient, regionId]);

  const finishDelete = async () => {
    await queryClient.invalidateQueries({
      queryKey: [regionId, projectId, "manila", "share-networks"],
    });
    skipFocusReturn();
    router.replace(shareNetworkListHref());
  };

  return (
    <div className="max-w-screen-xl space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0 space-y-1">
          <h1
            ref={headingRef}
            tabIndex={-1}
            className="truncate text-2xl font-semibold"
          >
            {network.name || "Unnamed share network"}
          </h1>
          <p className="truncate font-mono text-sm text-muted-foreground">
            {network.id}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <EditActionButton
            label="Edit share network"
            aria-haspopup="dialog"
            disabled={!scope}
            onClick={(event) => {
              triggerRef.current = event.currentTarget;
              setEditing(true);
            }}
          />
          <Button
            size="icon"
            variant="outline"
            title="Delete share network"
            aria-haspopup="dialog"
            disabled={!scope}
            onClick={(event) => {
              triggerRef.current = event.currentTarget;
              setDeleting(true);
            }}
            tone="danger"
          >
            <Trash2 className="size-4" />
            <span className="sr-only">Delete share network</span>
          </Button>
        </div>
      </div>

      <div className="grid gap-6 xl:grid-cols-2">
        <DetailSection title="Share Network">
          <DetailField label="Name">{emptyToDash(network.name)}</DetailField>
          <DetailField label="ID" className="font-mono text-xs">
            {network.id}
          </DetailField>
          <DetailField label="Description">
            {emptyToDash(network.description)}
          </DetailField>
          <DetailField label="Project ID" className="font-mono text-xs">
            {emptyToDash(network.project_id)}
          </DetailField>
          <DetailField label="Status">
            {emptyToDash(network.status)}
          </DetailField>
        </DetailSection>
        <DetailSection title="Record Properties">
          <DetailField label="Created">
            {formatUtcTimestamp(network.created_at)}
          </DetailField>
          <DetailField label="Updated">
            {formatUtcTimestamp(network.updated_at)}
          </DetailField>
          <DetailField label="Network subnets">{subnets.length}</DetailField>
          <DetailField label="Security services">
            {attachedServices.length}
          </DetailField>
          <DetailField label="Security service updates while in use">
            {formatOptionalBoolean(network.security_service_update_support)}
          </DetailField>
          <DetailField label="Network allocation updates while in use">
            {formatOptionalBoolean(network.network_allocation_update_support)}
          </DetailField>
        </DetailSection>
      </div>

      <section className="space-y-3">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 ref={subnetsHeadingRef} tabIndex={-1} className="text-base font-semibold">
              Network Subnets
            </h2>
            <p className="text-sm text-muted-foreground">
              Neutron placements used by Manila share servers in each storage
              availability zone.
            </p>
          </div>
          <Button
            size="sm"
            variant="outline"
            aria-haspopup="dialog"
            disabled={!scope || addSubnetUnavailable}
            onClick={(event) => {
              subnetTriggerRef.current = event.currentTarget;
              setAddingSubnet(true);
            }}
          >
            <Plus className="size-4" />
            Add subnet
          </Button>
        </div>
        {addSubnetMessage ? (
          <p className="text-sm text-muted-foreground">{addSubnetMessage}</p>
        ) : null}
        <div className="overflow-hidden rounded-md border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Availability Zone</TableHead>
                <TableHead>Neutron Network</TableHead>
                <TableHead>Neutron Subnet</TableHead>
                <TableHead>CIDR</TableHead>
                <TableHead>IP Version</TableHead>
                <TableHead className="w-16">
                  <span className="sr-only">Actions</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {subnetsQuery.isError ? (
                <TableRow>
                  <TableCell colSpan={6} className="text-muted-foreground">
                    Network subnets are unavailable for the current role.
                  </TableCell>
                </TableRow>
              ) : subnets.length ? (
                subnets.map((subnet) => {
                  const neutronNetwork = subnet.neutron_net_id
                    ? neutronNetworksById.get(subnet.neutron_net_id)
                    : undefined;
                  const neutronSubnet = subnet.neutron_subnet_id
                    ? neutronSubnetsById.get(subnet.neutron_subnet_id)
                    : undefined;
                  const networkName = neutronNetwork?.name?.trim();
                  const subnetName = neutronSubnet?.name?.trim();

                  return (
                    <TableRow key={subnet.id}>
                      <TableCell>
                        {subnet.availability_zone || "All storage zones"}
                      </TableCell>
                      <TableCell>
                        {subnet.neutron_net_id ? (
                          <div className="min-w-0 space-y-0.5">
                            <ResourceLink
                              href={`/networking/networks/${encodeURIComponent(subnet.neutron_net_id)}`}
                              className={
                                networkName ? undefined : "font-mono text-xs"
                              }
                            >
                              {networkName || subnet.neutron_net_id}
                            </ResourceLink>
                            {networkName ? (
                              <div className="truncate font-mono text-xs text-muted-foreground">
                                {subnet.neutron_net_id}
                              </div>
                            ) : null}
                          </div>
                        ) : (
                          "Service managed"
                        )}
                      </TableCell>
                      <TableCell>
                        {subnet.neutron_subnet_id ? (
                          <div className="min-w-0 space-y-0.5">
                            <div
                              className={
                                subnetName ? undefined : "font-mono text-xs"
                              }
                            >
                              {subnetName || subnet.neutron_subnet_id}
                            </div>
                            {subnetName ? (
                              <div className="truncate font-mono text-xs text-muted-foreground">
                                {subnet.neutron_subnet_id}
                              </div>
                            ) : null}
                          </div>
                        ) : (
                          "Service managed"
                        )}
                      </TableCell>
                      <TableCell>
                        {emptyToDash(subnet.cidr || neutronSubnet?.cidr)}
                      </TableCell>
                      <TableCell>
                        {emptyToDash(
                          subnet.ip_version ?? neutronSubnet?.ip_version,
                        )}
                      </TableCell>
                      <TableCell>
                        <Button
                          size="icon-sm"
                          variant="ghost"
                          title="Delete network subnet"
                          disabled={!scope}
                          aria-haspopup="dialog"
                          onClick={(event) => {
                            subnetTriggerRef.current = event.currentTarget;
                            setDeletingSubnet(subnet);
                          }}
                          tone="danger"
                        >
                          <Trash2 className="size-4" />
                          <span className="sr-only">Delete network subnet</span>
                        </Button>
                      </TableCell>
                    </TableRow>
                  );
                })
              ) : (
                <TableRow>
                  <TableCell colSpan={6} className="text-muted-foreground">
                    No network subnets are attached.
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
        </div>
      </section>

      <section className="space-y-3">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 ref={servicesHeadingRef} tabIndex={-1} className="text-base font-semibold">
              Security Services
            </h2>
            <p className="text-sm text-muted-foreground">
              Directory and authentication settings available to share servers
              on this network.
            </p>
          </div>
          <Button
            size="sm"
            variant="outline"
            disabled={
              !scope ||
              securityServicesQuery.isLoading ||
              attachSecurityServiceUnavailable
            }
            aria-haspopup="dialog"
            onClick={(event) => {
              serviceTriggerRef.current = event.currentTarget;
              setAttachingService(true);
            }}
          >
            <Link2 className="size-4" />
            Attach service
          </Button>
        </div>
        {attachSecurityServiceMessage ? (
          <p className="text-sm text-muted-foreground">
            {attachSecurityServiceMessage}
          </p>
        ) : null}
        <div className="overflow-hidden rounded-md border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Name</TableHead>
                <TableHead>Type</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Server</TableHead>
                <TableHead className="w-16">
                  <span className="sr-only">Actions</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {attachedServicesQuery.isError ? (
                <TableRow>
                  <TableCell colSpan={5} className="text-muted-foreground">
                    Security-service attachments are unavailable for the current
                    role.
                  </TableCell>
                </TableRow>
              ) : attachedServices.length ? (
                attachedServices.map((service) => (
                  <TableRow key={service.id}>
                    <TableCell>
                      <ResourceLink
                        href={`/shared-file-systems/security-services/${encodeURIComponent(service.id)}`}
                      >
                        {service.name || service.id}
                      </ResourceLink>
                    </TableCell>
                    <TableCell>{securityServiceType(service.type)}</TableCell>
                    <TableCell>
                      <Badge variant="outline">
                        {service.status || "Unknown"}
                      </Badge>
                    </TableCell>
                    <TableCell>{emptyToDash(service.server)}</TableCell>
                    <TableCell>
                      <Button
                        size="icon-sm"
                        variant="ghost"
                        title="Detach security service"
                        disabled={!scope}
                        aria-haspopup="dialog"
                        onClick={(event) => {
                          serviceTriggerRef.current = event.currentTarget;
                          setDetachingService(service);
                        }}
                        tone="danger"
                      >
                        <Unlink className="size-4" />
                        <span className="sr-only">Detach security service</span>
                      </Button>
                    </TableCell>
                  </TableRow>
                ))
              ) : (
                <TableRow>
                  <TableCell colSpan={5} className="text-muted-foreground">
                    No security services are attached.
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
        </div>
      </section>

      {editing && scope ? (
        <ShareNetworkMutationDialog
          network={network}
          onCloseAutoFocus={onCloseAutoFocus}
          onComplete={refreshNetwork}
          onOpenChange={() => setEditing(false)}
          scope={scope}
          securityServices={{
            attachedServices,
            attachDisabled: attachSecurityServiceUnavailable,
            attachDisabledMessage: attachSecurityServiceMessage,
            isError:
              securityServicesQuery.isError || attachedServicesQuery.isError,
            isLoading:
              securityServicesQuery.isLoading ||
              attachedServicesQuery.isLoading,
            onAttach: () => {
              skipFocusReturn();
              serviceTriggerRef.current = null;
              setEditing(false);
              setAttachingService(true);
            },
            onDetach: (service) => {
              skipFocusReturn();
              serviceTriggerRef.current = null;
              setEditing(false);
              setDetachingService(service);
            },
          }}
        />
      ) : null}
      {addingSubnet && scope ? (
        <ShareNetworkSubnetCreateDialog
          existingSubnets={subnets}
          network={network}
          onCloseAutoFocus={onSubnetCloseAutoFocus}
          onComplete={refreshNetwork}
          onOpenChange={() => setAddingSubnet(false)}
          scope={scope}
        />
      ) : null}
      {deletingSubnet && scope ? (
        <ShareNetworkSubnetDeleteDialog
          network={network}
          subnet={deletingSubnet}
          onCloseAutoFocus={onSubnetCloseAutoFocus}
          onComplete={() => {
            subnetTriggerRef.current = null;
            return refreshNetwork();
          }}
          onOpenChange={() => setDeletingSubnet(null)}
          scope={scope}
        />
      ) : null}
      {attachingService && scope ? (
        <ShareNetworkSecurityServiceAttachDialog
          apiVersion={apiVersion}
          attachedServices={attachedServices}
          availableServices={securityServicesQuery.data ?? []}
          network={network}
          onCloseAutoFocus={onServiceCloseAutoFocus}
          onComplete={refreshNetwork}
          onOpenChange={() => setAttachingService(false)}
          scope={scope}
        />
      ) : null}
      {detachingService && scope ? (
        <ShareNetworkSecurityServiceDetachDialog
          network={network}
          service={detachingService}
          onCloseAutoFocus={onServiceCloseAutoFocus}
          onComplete={() => {
            serviceTriggerRef.current = null;
            return refreshNetwork();
          }}
          onOpenChange={() => setDetachingService(null)}
          scope={scope}
        />
      ) : null}
      {deleting && scope ? (
        <ShareNetworkDeleteDialog
          network={network}
          onCloseAutoFocus={onCloseAutoFocus}
          onComplete={finishDelete}
          onOpenChange={() => setDeleting(false)}
          scope={scope}
        />
      ) : null}
    </div>
  );
}
