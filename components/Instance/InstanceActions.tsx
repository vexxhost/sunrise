"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useTransition,
} from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  HardDrive,
  History,
  Image as ImageIcon,
  Plus,
  RefreshCw,
  Server,
  Trash2,
} from "lucide-react";

import { useCloudContext } from "@/components/cloud/CloudContext";
import { GlanceImagePicker } from "@/components/Image/GlanceImagePicker";
import { InstanceKeyPairPicker } from "@/components/Instance/InstanceKeyPairPicker";
import { InstanceLaunchPorts } from "@/components/Instance/InstanceLaunchPorts";
import { InstanceBlockStorageSourcePicker } from "@/components/Instance/InstanceBlockStorageSourcePicker";
import { InstanceServerGroupPicker } from "@/components/Instance/InstanceServerGroupPicker";
import { NetworkPickerLabel } from "@/components/Network/NetworkPickerLabel";
import { useOperations } from "@/components/operations/OperationsProvider";
import { MutationAlert } from "@/components/mutations/MutationAlert";
import { QuotaImpactPreview } from "@/components/quotas/QuotaImpactPreview";
import { ResourceLink } from "@/components/resources/ResourceLink";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  WizardDialog,
  WizardDialogContent,
  WizardDialogDescription,
  WizardDialogFooter,
  WizardDialogForm,
  WizardDialogHeader,
  WizardReviewStatus,
  WizardDialogTitle,
  WizardDialogTrigger,
  WizardReviewRow,
} from "@/components/ui/wizard-dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import {
  instanceNetworkCatalogQueryOptions,
  securityGroupsQueryOptions,
} from "@/hooks/queries/useNetworks";
import {
  flavorsQueryOptions,
  serverAvailabilityZonesQueryOptions,
} from "@/hooks/queries/useServers";
import { serverGroupsQueryOptions } from "@/hooks/queries/useNovaServerGroups";
import { volumeTypesQueryOptions } from "@/hooks/queries/useVolumes";
import {
  projectQuotaQueryOptions,
  quotaQueryUnavailableMessage,
} from "@/hooks/queries/useQuotas";
import { formatFlavorRam } from "@/lib/openstack/flavor";
import type { GlanceImageChoice } from "@/lib/openstack/glance-image-picker";
import {
  novaImageDiskGiB,
  novaLaunchImageFlavorBlocker,
} from "@/lib/openstack/nova-image-source";
import {
  cinderVolumeQuotaImpacts,
  novaQuotaImpacts,
  quotaImpactIssues,
  quotaUnavailableReason,
} from "@/lib/openstack/quota-impact";
import { useClearCreateActionIntent } from "@/hooks/useClearCreateActionIntent";
import { createServerAction } from "@/lib/openstack/nova-actions";
import { getNovaHostnameSupport } from "@/lib/openstack/nova-instance-configuration-actions";
import {
  NOVA_CUSTOM_HOSTNAME_SINGLE_INSTANCE,
  novaHostname,
  novaHostnameNeedsFqdnVersion,
} from "@/lib/openstack/nova-hostname";
import { getNovaBootSnapshotAction } from "@/lib/openstack/nova-launch-snapshot-actions";
import { getNovaBootVolumeAction } from "@/lib/openstack/nova-launch-volume-actions";
import {
  novaServerGroupHref,
  novaServerGroupPolicyLabel,
} from "@/lib/openstack/nova-server-groups";
import {
  MAX_NOVA_LAUNCH_NETWORKS,
  MAX_NOVA_LAUNCH_SECURITY_GROUPS,
  isAvailableNovaLaunchPort,
  novaLaunchNetworkLabels,
  novaLaunchNetworkModes,
  novaUserDataFits,
  novaUserDataSizeError,
  type NovaLaunchNetworkMode,
} from "@/lib/openstack/nova-launch";
import { normalizeMutationProjectId } from "@/lib/mutations";
import { resourcePickerOwnerLabel } from "@/lib/resource-picker-identity";
import type {
  Flavor,
  Network,
  SecurityGroup,
  ComputeAvailabilityZone,
} from "@/types/openstack";

interface InstanceActionsProps {
  initiallyOpen?: boolean;
  initialSnapshotId?: string;
  projectId?: string;
  regionId?: string;
}

type MetadataEntry = { id: number; key: string; value: string };
type BootSource = "image" | "image-volume" | "volume" | "volume-snapshot";

interface LaunchFormState {
  name: string;
  hostname: string;
  description: string;
  count: string;
  bootSource: BootSource;
  sourceImage: GlanceImageChoice | null;
  volumeRef: string;
  snapshotRef: string;
  snapshotVolumeSize: string | null;
  bootVolumeSize: string;
  bootVolumeType: string;
  deleteOnTermination: boolean;
  flavorRef: string;
  keyName: string | null;
  networkMode: NovaLaunchNetworkMode;
  networkIds: string[];
  portIds: string[];
  securityGroupIds: string[];
  availabilityZone: string;
  serverGroupId: string;
  metadata: MetadataEntry[];
  userData: string;
  configDrive: boolean;
}

const INITIAL_FORM: LaunchFormState = {
  name: "",
  hostname: "",
  description: "",
  count: "1",
  bootSource: "image",
  sourceImage: null,
  volumeRef: "",
  snapshotRef: "",
  snapshotVolumeSize: null,
  bootVolumeSize: "1",
  bootVolumeType: "default",
  deleteOnTermination: false,
  flavorRef: "",
  keyName: null,
  networkMode: "selected",
  networkIds: [],
  portIds: [],
  securityGroupIds: [],
  availabilityZone: "",
  serverGroupId: "",
  metadata: [],
  userData: "",
  configDrive: false,
};

const SCHEDULER_DEFAULT_ZONE = "scheduler-default";

function minimumBootVolumeSize(image: GlanceImageChoice | null) {
  return Math.max(1, novaImageDiskGiB(image));
}

function formatLaunchFlavor(flavor: Flavor) {
  return `${flavor.name} · ${flavor.vcpus} vCPU · ${formatFlavorRam(flavor.ram)} RAM · ${flavor.disk} GiB root disk`;
}

function metadataRecord(entries: MetadataEntry[]) {
  return Object.fromEntries(
    entries
      .map(({ key, value }) => [key.trim(), value] as const)
      .filter(([key]) => key),
  );
}

function projectNetworks(networks: Network[], projectId?: string) {
  const activeProject = normalizeMutationProjectId(projectId);
  return networks
    .filter(
      (network) =>
        normalizeMutationProjectId(network.project_id) === activeProject ||
        network.shared,
    )
    .sort((left, right) => {
      const leftOwned =
        normalizeMutationProjectId(left.project_id) === activeProject;
      const rightOwned =
        normalizeMutationProjectId(right.project_id) === activeProject;
      return (
        Number(rightOwned) - Number(leftOwned) ||
        left.name.localeCompare(right.name)
      );
    });
}

function projectSecurityGroups(
  securityGroups: SecurityGroup[],
  projectId?: string,
) {
  const activeProject = normalizeMutationProjectId(projectId);
  return securityGroups.filter(
    (group) => normalizeMutationProjectId(group.project_id) === activeProject,
  );
}

function initialLaunchForm(snapshotId?: string): LaunchFormState {
  return snapshotId
    ? { ...INITIAL_FORM, bootSource: "volume-snapshot", snapshotRef: snapshotId }
    : INITIAL_FORM;
}

export function InstanceActions({
  initiallyOpen = false,
  initialSnapshotId,
  projectId,
  regionId,
}: InstanceActionsProps) {
  const { projects } = useCloudContext();
  const queryClient = useQueryClient();
  const { registerOperation } = useOperations();
  const clearCreateActionIntent = useClearCreateActionIntent();
  const nameInputRef = useRef<HTMLInputElement>(null);
  const tabBodyRef = useRef<HTMLDivElement>(null);
  const launchIntent = initiallyOpen ? initialSnapshotId ?? "instance" : null;
  const [intent, setIntent] = useState({ key: launchIntent, dismissed: false });
  const [manuallyOpen, setManuallyOpen] = useState(false);
  const openFromIntent = launchIntent !== null && !intent.dismissed;
  const isOpen = manuallyOpen || openFromIntent;
  const [activeTab, setActiveTab] = useState("details");
  const [form, setForm] = useState(() => initialLaunchForm(initialSnapshotId));
  const [nextMetadataId, setNextMetadataId] = useState(1);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [flavors, setFlavors] = useState<Flavor[]>([]);
  const [networks, setNetworks] = useState<Network[]>([]);
  const [networkCatalogStatus, setNetworkCatalogStatus] = useState<
    "loading" | "ready" | "error"
  >("loading");
  const [securityGroups, setSecurityGroups] = useState<SecurityGroup[]>([]);
  const [availabilityZones, setAvailabilityZones] = useState<
    ComputeAvailabilityZone[]
  >([]);
  const [optionsLoading, setOptionsLoading] = useState(initiallyOpen);
  const [isPending, startTransition] = useTransition();

  function resetWizard(snapshotId?: string) {
    setForm(initialLaunchForm(snapshotId));
    setActiveTab("details");
    setNextMetadataId(1);
    setErrorMessage(null);
    setOptionsLoading(true);
  }

  // Keep the focus target mounted when the URL intent is cleared or replaced.
  if (intent.key !== launchIntent) {
    setIntent({ key: launchIntent, dismissed: false });
    if (launchIntent !== null) {
      setManuallyOpen(false);
      resetWizard(initialSnapshotId);
    }
  }
  const usesSnapshot = form.bootSource === "volume-snapshot";
  const usesExistingPorts = form.networkMode === "ports";
  const hostnameSupportQuery = useQuery({
    queryKey: [regionId, projectId, "nova-launch-hostname-support"],
    queryFn: () => getNovaHostnameSupport({ regionId, projectId: projectId! }),
    enabled: isOpen && Boolean(regionId && projectId),
    retry: false,
  });
  const hostnameSupport = hostnameSupportQuery.data?.ok
    ? hostnameSupportQuery.data.data
    : undefined;
  const customHostnameAvailable = hostnameSupport?.short.status === "supported";
  const hostnameSupportMessage = hostnameSupportQuery.isPending
    ? "Checking hostname support..."
    : hostnameSupport?.short.status === "unsupported"
      ? hostnameSupport.short.message
      : "Could not verify custom hostname support.";
  const serverGroupOptions = serverGroupsQueryOptions({
    regionId,
    projectId: projectId ?? "",
  });
  const serverGroupsQuery = useQuery({
    ...serverGroupOptions,
    enabled:
      isOpen &&
      Boolean(regionId && projectId) &&
      (activeTab === "advanced" || Boolean(form.serverGroupId)),
    retry: false,
  });
  const serverGroupCatalog = serverGroupsQuery.data?.ok
    ? serverGroupsQuery.data.data
    : [];
  const selectedServerGroup = serverGroupCatalog.find(
    ({ id }) => id === form.serverGroupId,
  );
  const serverGroupError = serverGroupsQuery.isError
    ? "Could not load server groups."
    : serverGroupsQuery.data && !serverGroupsQuery.data.ok
      ? serverGroupsQuery.data.error.message
      : undefined;
  const applyLaunchSecurityGroups =
    form.networkMode !== "none" && !usesExistingPorts;
  const portsQuery = useQuery({
    ...instanceNetworkCatalogQueryOptions(regionId, projectId, "ports"),
    enabled: isOpen && usesExistingPorts && Boolean(regionId && projectId),
  });
  const availablePorts = useMemo(
    () =>
      (portsQuery.data ?? [])
        .filter(
          (port) => projectId && isAvailableNovaLaunchPort(port, projectId),
        )
        .sort((left, right) =>
          (left.name || left.id).localeCompare(right.name || right.id),
        ),
    [portsQuery.data, projectId],
  );
  const unavailableSelectedPorts = form.portIds.filter(
    (id) => !availablePorts.some((port) => port.id === id),
  );
  const unavailablePortCount = unavailableSelectedPorts.length;
  const allocatesBootVolume =
    usesSnapshot || form.bootSource === "image-volume";
  const snapshotQuery = useQuery({
    queryKey: [regionId, projectId, "nova-boot-snapshot", form.snapshotRef],
    queryFn: () =>
      getNovaBootSnapshotAction(
        { regionId, projectId: projectId! },
        form.snapshotRef,
      ),
    enabled:
      isOpen &&
      usesSnapshot &&
      Boolean(regionId && projectId && form.snapshotRef),
    retry: false,
  });
  const snapshot = snapshotQuery.data?.ok ? snapshotQuery.data.data : undefined;
  const snapshotError = snapshotQuery.isError
    ? "The selected volume snapshot could not be verified."
    : snapshotQuery.data && !snapshotQuery.data.ok
      ? snapshotQuery.data.error.message
      : null;
  const volumeTypes = useQuery({
    ...volumeTypesQueryOptions(regionId, projectId),
    enabled: isOpen && Boolean(regionId && projectId),
  });
  const volumeQuery = useQuery({
    queryKey: [regionId, projectId, "nova-boot-volume", form.volumeRef],
    queryFn: () =>
      getNovaBootVolumeAction(
        { regionId, projectId: projectId! },
        form.volumeRef,
      ),
    enabled:
      isOpen &&
      form.bootSource === "volume" &&
      Boolean(regionId && projectId && form.volumeRef),
    retry: false,
  });
  const selectedVolume = volumeQuery.data?.ok
    ? volumeQuery.data.data
    : undefined;
  const volumeError = volumeQuery.isError
    ? "The selected boot volume could not be verified."
    : volumeQuery.data && !volumeQuery.data.ok
      ? volumeQuery.data.error.message
      : null;
  const quota = useQuery({
    ...projectQuotaQueryOptions(regionId, projectId, "compute"),
    enabled: isOpen && Boolean(regionId && projectId),
  });
  const storageQuota = useQuery({
    ...projectQuotaQueryOptions(regionId, projectId, "storage"),
    enabled: isOpen && allocatesBootVolume && Boolean(regionId && projectId),
  });
  const visibleNetworks = useMemo(
    () => projectNetworks(networks, projectId),
    [networks, projectId],
  );
  const visibleSecurityGroups = useMemo(
    () => projectSecurityGroups(securityGroups, projectId),
    [projectId, securityGroups],
  );
  const securityGroupLabels = useMemo(() => {
    const counts = new Map<string, number>();
    for (const { name } of visibleSecurityGroups) {
      counts.set(name, (counts.get(name) ?? 0) + 1);
    }
    return new Map(
      visibleSecurityGroups.map(({ name, id }) => [
        id,
        !name
          ? id
          : (counts.get(name) ?? 0) > 1
            ? `${name} (${id.slice(0, 8)})`
            : name,
      ]),
    );
  }, [visibleSecurityGroups]);
  const selectedImage = form.sourceImage;
  const selectedVolumeType = (volumeTypes.data ?? []).find(
    ({ id }) => id === form.bootVolumeType,
  );
  const selectedFlavor = flavors.find(
    ({ id }) => String(id) === form.flavorRef,
  );
  const imageBootSource =
    form.bootSource === "image" || form.bootSource === "image-volume"
      ? form.bootSource
      : null;
  const selectedFlavorImageBlocker =
    selectedFlavor && selectedImage && imageBootSource
      ? novaLaunchImageFlavorBlocker(
          selectedImage,
          selectedFlavor,
          imageBootSource,
        )
      : null;
  const count = usesExistingPorts ? 1 : Number(form.count);
  const hostname = form.hostname.trim();
  const parsedHostname = hostname ? novaHostname.safeParse(hostname) : null;
  const hostnameIssue = !parsedHostname
    ? undefined
    : !parsedHostname.success
      ? parsedHostname.error.issues[0]?.message
      : count !== 1
        ? NOVA_CUSTOM_HOSTNAME_SINGLE_INSTANCE
        : !customHostnameAvailable
          ? "Clear the hostname or retry the support check in Details."
          : novaHostnameNeedsFqdnVersion(hostname) &&
              hostnameSupport.qualified.status !== "supported"
            ? "Enter a short hostname of 2 to 63 characters. This cloud does not support fully qualified or single-character hostnames."
            : undefined;
  const projectedGroupMembers =
    selectedServerGroup && Number.isInteger(count) && count > 0
      ? selectedServerGroup.members.length + count
      : null;
  const userDataTooLarge = !novaUserDataFits(form.userData);
  const bootVolumeSizeValue = usesSnapshot
    ? (form.snapshotVolumeSize ?? (snapshot ? String(snapshot.size) : ""))
    : form.bootVolumeSize;
  const bootVolumeSize = Number(bootVolumeSizeValue);
  const minimumVolumeSize = usesSnapshot
    ? (snapshot?.size ?? 1)
    : minimumBootVolumeSize(selectedImage);
  const bootVolumeQuotaType = usesSnapshot
    ? (snapshot?.volumeType ?? undefined)
    : selectedVolumeType?.name;
  const configuredMetadata = form.metadata.filter(({ key }) => key.trim());
  const configuredMetadataCount = configuredMetadata.length;
  const quotaMetrics = useMemo(
    () => (quota.data?.status === "available" ? quota.data.metrics : []),
    [quota.data],
  );
  const quotaImpacts = useMemo(
    () =>
      novaQuotaImpacts(
        quotaMetrics,
        selectedFlavor,
        count,
        configuredMetadataCount,
      ),
    [configuredMetadataCount, count, quotaMetrics, selectedFlavor],
  );
  const computeQuotaIssues = useMemo(
    () => quotaImpactIssues(quotaImpacts),
    [quotaImpacts],
  );
  const quotaUnavailableMessage = quotaQueryUnavailableMessage(
    quota,
    "Compute quotas are unavailable. Nova will validate the request when it is submitted.",
  );
  const storageQuotaMetrics = useMemo(
    () =>
      storageQuota.data?.status === "available"
        ? storageQuota.data.metrics
        : [],
    [storageQuota.data],
  );
  const storageQuotaImpacts = useMemo(
    () =>
      allocatesBootVolume && (!usesSnapshot || snapshot)
        ? cinderVolumeQuotaImpacts(
            storageQuotaMetrics,
            bootVolumeSize,
            bootVolumeQuotaType,
            count,
          )
        : [],
    [
      bootVolumeSize,
      count,
      allocatesBootVolume,
      bootVolumeQuotaType,
      snapshot,
      storageQuotaMetrics,
      usesSnapshot,
    ],
  );
  const storageQuotaIssues = useMemo(
    () => quotaImpactIssues(storageQuotaImpacts),
    [storageQuotaImpacts],
  );
  const storageQuotaUnavailableMessage = quotaQueryUnavailableMessage(
    storageQuota,
    "Block Storage quotas are unavailable. Cinder will validate the boot volume request when it is submitted.",
  );
  const volumeTypeQuotaReasons = useMemo(
    () =>
      new Map(
        (volumeTypes.data ?? []).map((volumeType) => {
          const reason = quotaUnavailableReason(
            cinderVolumeQuotaImpacts(
              storageQuotaMetrics,
              bootVolumeSize,
              volumeType.name,
              count,
            ),
          );
          return [
            volumeType.id,
            reason ? `Insufficient ${reason} quota` : null,
          ];
        }),
      ),
    [bootVolumeSize, count, storageQuotaMetrics, volumeTypes.data],
  );
  const flavorUnavailableReasons = useMemo(
    () =>
      new Map(
        flavors.map((flavor) => {
          if (flavor["OS-FLV-DISABLED:disabled"]) {
            return [String(flavor.id), "Disabled by the cloud operator"];
          }
          if (selectedImage && imageBootSource) {
            const blocker = novaLaunchImageFlavorBlocker(
              selectedImage,
              flavor,
              imageBootSource,
            );
            if (blocker) return [String(flavor.id), blocker];
          }
          const reason = quotaUnavailableReason(
            novaQuotaImpacts(quotaMetrics, flavor, count),
          );
          return [
            String(flavor.id),
            reason ? `Insufficient ${reason} quota` : null,
          ];
        }),
      ),
    [count, flavors, imageBootSource, quotaMetrics, selectedImage],
  );
  const reviewIssues = useMemo(() => {
    const issues: string[] = [];
    if (!form.name.trim()) issues.push("Enter an instance name.");
    if (hostnameIssue) issues.push(hostnameIssue);
    if (form.bootSource === "volume") {
      if (!form.volumeRef) issues.push("Select an existing boot volume.");
      else if (volumeError) issues.push(volumeError);
      else if (!selectedVolume)
        issues.push("Wait for the boot volume to be verified.");
      if (count !== 1) {
        issues.push("An existing boot volume can launch only one instance.");
      }
    } else if (usesSnapshot) {
      if (!form.snapshotRef) issues.push("Select a volume snapshot.");
      else if (snapshotError) issues.push(snapshotError);
      else if (!snapshot)
        issues.push("Wait for the volume snapshot to be verified.");
    } else if (!form.sourceImage) {
      issues.push("Select a source image.");
    }
    if (
      allocatesBootVolume &&
      (!usesSnapshot || snapshot) &&
      (!Number.isInteger(bootVolumeSize) || bootVolumeSize < minimumVolumeSize)
    ) {
      issues.push(
        `Enter a boot volume size of at least ${minimumVolumeSize} GiB.`,
      );
    }
    if (!selectedFlavor) issues.push("Select an instance flavor.");
    else if (selectedFlavorImageBlocker)
      issues.push(selectedFlavorImageBlocker);
    if (!Number.isInteger(count) || count < 1) {
      issues.push("Enter an instance count of at least 1.");
    }
    if (form.serverGroupId && !selectedServerGroup) {
      issues.push(
        serverGroupError
          ? "Retry the server group lookup in Advanced or select No server group."
          : serverGroupsQuery.isPending
            ? "Wait for server groups to finish loading."
            : "Select an available server group in Advanced or select No server group.",
      );
    }
    if (form.networkMode === "selected") {
      if (networkCatalogStatus === "error")
        issues.push(
          "The network list is unavailable. Retry from Network & security.",
        );
      else if (networkCatalogStatus === "loading")
        issues.push("Wait for the network list to finish loading.");
      else if (form.networkIds.length === 0)
        issues.push("Select at least one network.");
      if (form.networkIds.length > MAX_NOVA_LAUNCH_NETWORKS) {
        issues.push(
          `Select no more than ${MAX_NOVA_LAUNCH_NETWORKS} networks.`,
        );
      }
    }
    if (usesExistingPorts) {
      if (form.portIds.length === 0)
        issues.push("Select at least one existing port.");
      if (form.portIds.length > MAX_NOVA_LAUNCH_NETWORKS)
        issues.push(`Select no more than ${MAX_NOVA_LAUNCH_NETWORKS} ports.`);
      if (portsQuery.isError)
        issues.push(
          "The port list is unavailable. Retry from Network & security.",
        );
      else if (unavailablePortCount)
        issues.push("Remove unavailable ports or refresh the port list.");
    }
    if (
      applyLaunchSecurityGroups &&
      form.securityGroupIds.length > MAX_NOVA_LAUNCH_SECURITY_GROUPS
    ) {
      issues.push(
        `Select no more than ${MAX_NOVA_LAUNCH_SECURITY_GROUPS} security groups.`,
      );
    }
    if (userDataTooLarge) issues.push(novaUserDataSizeError);
    issues.push(...computeQuotaIssues, ...storageQuotaIssues);
    return issues;
  }, [
    allocatesBootVolume,
    applyLaunchSecurityGroups,
    bootVolumeSize,
    computeQuotaIssues,
    count,
    form.bootSource,
    form.sourceImage,
    form.name,
    form.networkIds.length,
    form.networkMode,
    form.portIds.length,
    form.securityGroupIds.length,
    form.serverGroupId,
    form.snapshotRef,
    form.volumeRef,
    hostnameIssue,
    minimumVolumeSize,
    networkCatalogStatus,
    portsQuery.isError,
    selectedFlavor,
    selectedFlavorImageBlocker,
    selectedServerGroup,
    selectedVolume,
    serverGroupError,
    serverGroupsQuery.isPending,
    snapshot,
    snapshotError,
    storageQuotaIssues,
    unavailablePortCount,
    userDataTooLarge,
    usesSnapshot,
    usesExistingPorts,
    volumeError,
  ]);

  const loadNetworkOptions = useCallback(async () => {
    setNetworkCatalogStatus("loading");
    try {
      const nextNetworks = await queryClient.fetchQuery({
        ...instanceNetworkCatalogQueryOptions(regionId, projectId, "networks"),
        staleTime: 0,
      });
      const scopedNetworks = projectNetworks(nextNetworks, projectId);
      setNetworks(nextNetworks);
      setForm((current) => ({
        ...current,
        networkIds: current.networkIds.length
          ? current.networkIds
          : scopedNetworks.length === 1
            ? [scopedNetworks[0].id]
            : [],
      }));
      setNetworkCatalogStatus("ready");
    } catch {
      setNetworks([]);
      setNetworkCatalogStatus("error");
    }
  }, [projectId, queryClient, regionId]);

  const loadOptions = useCallback(async () => {
    void loadNetworkOptions();
    try {
      const [nextFlavors, nextSecurityGroups, nextAvailabilityZones] =
        await Promise.all([
          queryClient.fetchQuery(flavorsQueryOptions(regionId, projectId)),
          queryClient.fetchQuery(
            securityGroupsQueryOptions(regionId, projectId),
          ),
          queryClient.fetchQuery(
            serverAvailabilityZonesQueryOptions(regionId, projectId),
          ),
        ]);
      setFlavors(nextFlavors);
      setSecurityGroups(nextSecurityGroups);
      setAvailabilityZones(nextAvailabilityZones);
    } catch {
      setErrorMessage("Unable to load launch options. Refresh and try again.");
    } finally {
      setOptionsLoading(false);
    }
  }, [loadNetworkOptions, projectId, queryClient, regionId]);

  const handleOpenChange = (open: boolean) => {
    if (!open) {
      setErrorMessage(null);
      setActiveTab("details");
      setManuallyOpen(false);
      if (launchIntent !== null && !intent.dismissed) {
        setIntent({ key: launchIntent, dismissed: true });
        clearCreateActionIntent();
      }
      return;
    }

    setManuallyOpen(true);
    resetWizard();
    void loadOptions();
  };

  useEffect(() => {
    if (!openFromIntent) return;

    let cancelled = false;
    void (async () => {
      await Promise.resolve();
      if (!cancelled) await loadOptions();
    })();

    return () => {
      cancelled = true;
    };
  }, [launchIntent, openFromIntent, loadOptions]);

  const toggleString = (values: string[], value: string) =>
    values.includes(value)
      ? values.filter((item) => item !== value)
      : [...values, value];

  const setBootSource = (bootSource: BootSource) => {
    setForm((current) => ({
      ...current,
      bootSource,
      count: bootSource === "volume" ? "1" : current.count,
      deleteOnTermination:
        bootSource === current.bootSource && current.deleteOnTermination,
      bootVolumeSize:
        bootSource === "image-volume"
          ? String(
              Math.max(
                Number(current.bootVolumeSize) || 0,
                minimumBootVolumeSize(current.sourceImage),
              ),
            )
          : current.bootVolumeSize,
    }));
  };

  const changeTab = (tab: string) => {
    setActiveTab(tab);
    if (tabBodyRef.current) tabBodyRef.current.scrollTop = 0;
  };

  const setSourceImage = (sourceImage: GlanceImageChoice) => {
    const minimumSize = minimumBootVolumeSize(sourceImage);
    setForm((current) => ({
      ...current,
      sourceImage,
      bootVolumeSize:
        current.bootSource === "image-volume"
          ? String(Math.max(Number(current.bootVolumeSize) || 0, minimumSize))
          : current.bootVolumeSize,
    }));
  };

  const addMetadata = () => {
    setForm((current) => ({
      ...current,
      metadata: [
        ...current.metadata,
        { id: nextMetadataId, key: "", value: "" },
      ],
    }));
    setNextMetadataId((value) => value + 1);
  };

  const updateMetadata = (
    id: number,
    field: "key" | "value",
    value: string,
  ) => {
    setForm((current) => ({
      ...current,
      metadata: current.metadata.map((entry) =>
        entry.id === id ? { ...entry, [field]: value } : entry,
      ),
    }));
  };

  const createInstance = () => {
    if (activeTab !== "review") return;
    if (reviewIssues.length || optionsLoading || !projectId || !regionId)
      return;
    const imageRef = form.sourceImage?.id ?? "";
    if (
      (form.bootSource === "image" || form.bootSource === "image-volume") &&
      !imageRef
    )
      return;

    startTransition(async () => {
      setErrorMessage(null);
      const sourceInput =
        form.bootSource === "image"
          ? {
              bootSource: "image" as const,
              imageRef,
            }
          : form.bootSource === "image-volume"
            ? {
                bootSource: "image-volume" as const,
                imageRef,
                volumeSize: Number(form.bootVolumeSize),
                volumeType:
                  form.bootVolumeType === "default"
                    ? undefined
                    : form.bootVolumeType,
                deleteOnTermination: form.deleteOnTermination,
              }
            : form.bootSource === "volume-snapshot"
              ? {
                  bootSource: "volume-snapshot" as const,
                  snapshotRef: form.snapshotRef,
                  volumeSize: bootVolumeSize,
                  deleteOnTermination: form.deleteOnTermination,
                }
              : {
                  bootSource: "volume" as const,
                  volumeRef: form.volumeRef,
                  deleteOnTermination: form.deleteOnTermination,
                };
      const result = await createServerAction(
        { projectId, regionId },
        {
          name: form.name,
          hostname: hostname || undefined,
          description: form.description || undefined,
          count,
          flavorRef: form.flavorRef,
          keyName: form.keyName ?? undefined,
          networks:
            form.networkMode === "selected"
              ? { mode: "selected", ids: form.networkIds }
              : form.networkMode === "ports"
                ? { mode: "ports", ids: form.portIds }
                : { mode: form.networkMode },
          securityGroupIds: applyLaunchSecurityGroups
            ? form.securityGroupIds
            : [],
          availabilityZone: form.availabilityZone || undefined,
          serverGroupId: form.serverGroupId || undefined,
          metadata: metadataRecord(form.metadata),
          userData: form.userData || undefined,
          configDrive: form.configDrive,
          ...sourceInput,
        },
      );

      if (!result.ok) {
        setErrorMessage(result.error.message);
        if (hostname && result.error.code === "service-unavailable") {
          void hostnameSupportQuery.refetch();
        }
        if (form.serverGroupId) {
          void queryClient.invalidateQueries({
            queryKey: serverGroupOptions.queryKey,
            exact: true,
          });
        }
        return;
      }

      if (result.data.instanceId && result.scope.regionId) {
        registerOperation({
          kind: "instance-launch",
          scope: {
            regionId: result.scope.regionId,
            projectId: result.scope.projectId,
          },
          resourceId: result.data.instanceId,
          name: form.name.trim(),
          requestId: result.requestId,
        });
      } else if (result.data.reservationId && result.scope.regionId) {
        registerOperation({
          kind: "instance-launch-batch",
          scope: {
            regionId: result.scope.regionId,
            projectId: result.scope.projectId,
          },
          resourceId: result.data.reservationId,
          instanceCount: count,
          name: form.name.trim(),
          requestId: result.requestId,
        });
      }
      handleOpenChange(false);
      setForm(INITIAL_FORM);
      void queryClient.invalidateQueries({
        queryKey: [regionId, projectId, "servers"],
      });
      void queryClient.invalidateQueries({
        queryKey: [regionId, projectId, "project-quotas", "compute"],
      });
      if (form.serverGroupId) {
        void queryClient.invalidateQueries({
          queryKey: serverGroupOptions.queryKey,
        });
      }
      if (usesExistingPorts) {
        void queryClient.invalidateQueries({
          queryKey: [regionId, projectId, "ports"],
        });
        for (const id of form.portIds) {
          void queryClient.invalidateQueries({
            queryKey: [regionId, projectId, "port", id],
          });
        }
      }
      if (form.bootSource !== "image") {
        void queryClient.invalidateQueries({
          queryKey: [regionId, projectId, "volumes"],
        });
      }
      if (form.bootSource === "volume") {
        void queryClient.invalidateQueries({
          queryKey: [regionId, projectId, "volume", form.volumeRef],
        });
        void queryClient.invalidateQueries({
          queryKey: [regionId, projectId, "nova-boot-volume", form.volumeRef],
        });
        void queryClient.invalidateQueries({
          queryKey: [regionId, projectId, "nova-boot-volume-candidates"],
        });
      }
      if (allocatesBootVolume) {
        void queryClient.invalidateQueries({
          queryKey: [regionId, projectId, "project-quotas", "storage"],
        });
      }
    });
  };

  const selectedNetworks = visibleNetworks.filter(({ id }) =>
    form.networkIds.includes(id),
  );
  const selectedNetworksReview = selectedNetworks.length ? (
    <ul className="space-y-2">
      {selectedNetworks.map((network) => (
        <li key={network.id}>
          <NetworkPickerLabel fullId network={network} />
        </li>
      ))}
    </ul>
  ) : (
    "None selected"
  );
  const selectedSecurityGroupNames = form.securityGroupIds.map(
    (id) => securityGroupLabels.get(id) ?? id,
  );
  const networkNames = new Map(
    visibleNetworks.map(({ id, name }) => [id, name]),
  );
  const portNames = new Map(
    (portsQuery.data ?? []).map(({ id, name }) => [id, name]),
  );
  const selectedPortNames = form.portIds.map((id) =>
    portNames.get(id) ? `${portNames.get(id)} (${id.slice(0, 8)})` : id,
  );

  return (
    <>
      <WizardDialog open={isOpen} onOpenChange={handleOpenChange}>
        <WizardDialogTrigger asChild>
          <Button
            disabled={!projectId || !regionId}
            title={
              projectId && regionId
                ? "Launch an instance"
                : "Select a project and region first"
            }
            size="lg"
          >
            <Plus className="size-4" />
            Launch instance
          </Button>
        </WizardDialogTrigger>
        <WizardDialogContent
          onOpenAutoFocus={(event) => {
            if (nameInputRef.current?.disabled !== false) return;
            event.preventDefault();
            nameInputRef.current.focus({ preventScroll: true });
          }}
        >
          <WizardDialogForm className="flex min-h-0 flex-1 flex-col">
            <WizardDialogHeader>
              <WizardDialogTitle className="flex items-center gap-2">
                <Server className="size-5" />
                Launch instance
              </WizardDialogTitle>
              <WizardDialogDescription>
                Configure identity, source, capacity, and project connectivity.
              </WizardDialogDescription>
            </WizardDialogHeader>

            <Tabs
              className="flex min-h-0 flex-1 flex-col px-4 pt-4"
              value={activeTab}
              onValueChange={changeTab}
            >
              <TabsList className="grid h-auto w-full grid-cols-2 md:grid-cols-5">
                <TabsTrigger value="details">Details</TabsTrigger>
                <TabsTrigger value="source">Source</TabsTrigger>
                <TabsTrigger value="networking">
                  Network &amp; security
                </TabsTrigger>
                <TabsTrigger value="advanced">Advanced</TabsTrigger>
                <TabsTrigger value="review">Review</TabsTrigger>
              </TabsList>

              <div
                ref={tabBodyRef}
                className="min-h-0 flex-1 overflow-y-auto pb-6"
              >
                <TabsContent className="space-y-7 pt-3" value="details">
                  <section className="space-y-4">
                    <div>
                      <h3 className="text-sm font-semibold">Identity</h3>
                      <p className="text-xs text-muted-foreground">
                        Name the server or the numbered group created from this
                        configuration.
                      </p>
                    </div>
                    <div className="grid gap-4 md:grid-cols-2">
                      <div className="space-y-1.5">
                        <Label htmlFor="launch-name">Name</Label>
                        <Input
                          id="launch-name"
                          ref={nameInputRef}
                          maxLength={255}
                          value={form.name}
                          onChange={(event) =>
                            setForm((current) => ({
                              ...current,
                              name: event.target.value,
                            }))
                          }
                          disabled={isPending}
                          required
                        />
                      </div>
                      <div className="space-y-1.5">
                        <Label htmlFor="launch-count">Instance count</Label>
                        <Input
                          id="launch-count"
                          min={1}
                          step={1}
                          type="number"
                          value={usesExistingPorts ? "1" : form.count}
                          onChange={(event) =>
                            setForm((current) => ({
                              ...current,
                              count: event.target.value,
                            }))
                          }
                          disabled={
                            isPending ||
                            form.bootSource === "volume" ||
                            usesExistingPorts
                          }
                          required
                        />
                        <p className="text-xs text-muted-foreground">
                          {usesExistingPorts
                            ? "Existing ports can launch only one instance."
                            : form.bootSource === "volume"
                              ? "An existing boot volume can be attached to one new instance."
                              : "Nova creates this many instances with identical settings, subject to project quota."}
                        </p>
                      </div>
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor="launch-hostname">Instance hostname</Label>
                      <Input
                        id="launch-hostname"
                        autoCapitalize="none"
                        spellCheck={false}
                        value={form.hostname}
                        onChange={(event) =>
                          setForm((current) => ({
                            ...current,
                            hostname: event.target.value,
                          }))
                        }
                        disabled={
                          isPending ||
                          (!customHostnameAvailable && !form.hostname)
                        }
                        aria-invalid={Boolean(hostnameIssue)}
                        aria-describedby="launch-hostname-hint"
                        placeholder={
                          hostnameSupport?.qualified.status === "supported"
                            ? "Automatic, or web-01.example.org"
                            : "Automatic, or web-01"
                        }
                      />
                      <div className="flex items-center gap-1">
                        <p
                          id="launch-hostname-hint"
                          className={
                            hostnameIssue
                              ? "text-xs text-destructive"
                              : "text-xs text-muted-foreground"
                          }
                        >
                          {hostnameIssue ??
                            (customHostnameAvailable
                              ? "Optional. Set in Nova metadata; guest configuration and DNS publication are separate."
                              : hostnameSupportMessage)}
                        </p>
                        {!customHostnameAvailable &&
                        !hostnameSupportQuery.isPending &&
                        hostnameSupport?.short.status !== "unsupported" ? (
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-xs"
                            aria-label="Retry hostname support"
                            title="Retry hostname support"
                            loading={hostnameSupportQuery.isFetching}
                            onClick={() => void hostnameSupportQuery.refetch()}
                          >
                            <RefreshCw />
                          </Button>
                        ) : null}
                      </div>
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor="launch-description">Description</Label>
                      <Textarea
                        id="launch-description"
                        className="min-h-24"
                        maxLength={255}
                        value={form.description}
                        onChange={(event) =>
                          setForm((current) => ({
                            ...current,
                            description: event.target.value,
                          }))
                        }
                        disabled={isPending}
                        placeholder="Optional purpose or workload context"
                      />
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor="launch-az">Availability zone</Label>
                      <Select
                        value={form.availabilityZone || SCHEDULER_DEFAULT_ZONE}
                        onValueChange={(availabilityZone) =>
                          setForm((current) => ({
                            ...current,
                            availabilityZone:
                              availabilityZone === SCHEDULER_DEFAULT_ZONE
                                ? ""
                                : availabilityZone,
                          }))
                        }
                        disabled={optionsLoading || isPending}
                      >
                        <SelectTrigger className="w-full" id="launch-az">
                          <SelectValue placeholder="Use the scheduler default" />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value={SCHEDULER_DEFAULT_ZONE}>
                            Scheduler default
                          </SelectItem>
                          {availabilityZones.map((zone) => (
                            <SelectItem
                              key={zone.zoneName}
                              value={zone.zoneName}
                            >
                              {zone.zoneName}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      <p className="text-xs text-muted-foreground">
                        Leave the scheduler default selected unless placement in
                        a specific compute zone is required.
                      </p>
                    </div>
                  </section>
                </TabsContent>

                <TabsContent className="space-y-7 pt-3" value="source">
                  <section className="space-y-5">
                    <div>
                      <h3 className="text-sm font-semibold">
                        Boot source and capacity
                      </h3>
                      <p className="text-xs text-muted-foreground">
                        Select the source for the instance&apos;s root disk.
                      </p>
                    </div>
                    <RadioGroup
                      className="grid gap-3 md:grid-cols-2"
                      value={form.bootSource}
                      onValueChange={(value) =>
                        setBootSource(value as BootSource)
                      }
                      disabled={isPending}
                    >
                      <label
                        className={`flex cursor-pointer items-start gap-3 rounded-md border p-3 transition-colors ${form.bootSource === "image" ? "border-primary bg-primary/5" : "hover:bg-muted/40"}`}
                        htmlFor="boot-source-image"
                      >
                        <RadioGroupItem
                          className="mt-0.5"
                          id="boot-source-image"
                          value="image"
                        />
                        <span className="min-w-0">
                          <span className="flex items-center gap-2 text-sm font-medium">
                            <ImageIcon className="size-4" aria-hidden="true" />
                            Local image disk
                          </span>
                          <span className="mt-1 block text-xs text-muted-foreground">
                            Boot from an image on the flavor&apos;s local root
                            disk.
                          </span>
                        </span>
                      </label>
                      <label
                        className={`flex cursor-pointer items-start gap-3 rounded-md border p-3 transition-colors ${form.bootSource === "image-volume" ? "border-primary bg-primary/5" : "hover:bg-muted/40"}`}
                        htmlFor="boot-source-image-volume"
                      >
                        <RadioGroupItem
                          className="mt-0.5"
                          id="boot-source-image-volume"
                          value="image-volume"
                        />
                        <span className="min-w-0">
                          <span className="flex items-center gap-2 text-sm font-medium">
                            <HardDrive className="size-4" aria-hidden="true" />
                            New boot volume
                          </span>
                          <span className="mt-1 block text-xs text-muted-foreground">
                            Create an image-backed Cinder volume for each
                            instance.
                          </span>
                        </span>
                      </label>
                      <label
                        className={`flex cursor-pointer items-start gap-3 rounded-md border p-3 transition-colors ${form.bootSource === "volume" ? "border-primary bg-primary/5" : "hover:bg-muted/40"}`}
                        htmlFor="boot-source-volume"
                      >
                        <RadioGroupItem
                          className="mt-0.5"
                          id="boot-source-volume"
                          value="volume"
                        />
                        <span className="min-w-0">
                          <span className="flex items-center gap-2 text-sm font-medium">
                            <HardDrive className="size-4" aria-hidden="true" />
                            Existing boot volume
                          </span>
                          <span className="mt-1 block text-xs text-muted-foreground">
                            Attach one available bootable volume as the root
                            disk.
                          </span>
                        </span>
                      </label>
                      <label
                        className={`flex cursor-pointer items-start gap-3 rounded-md border p-3 transition-colors ${usesSnapshot ? "border-primary bg-primary/5" : "hover:bg-muted/40"}`}
                        htmlFor="boot-source-volume-snapshot"
                      >
                        <RadioGroupItem
                          className="mt-0.5"
                          id="boot-source-volume-snapshot"
                          value="volume-snapshot"
                        />
                        <span className="min-w-0">
                          <span className="flex items-center gap-2 text-sm font-medium">
                            <History
                              className="size-4 shrink-0"
                              aria-hidden="true"
                            />
                            Volume snapshot
                          </span>
                          <span className="mt-1 block text-xs text-muted-foreground">
                            Create each boot volume from a Cinder snapshot. The
                            snapshot and source volume stay unchanged.
                          </span>
                        </span>
                      </label>
                    </RadioGroup>

                    {form.bootSource === "volume" ? (
                      <div className="space-y-3">
                        <InstanceBlockStorageSourcePicker
                          key="volume"
                          kind="volume"
                          scope={{ regionId, projectId: projectId! }}
                          value={form.volumeRef}
                          selectedName={selectedVolume?.name}
                          disabled={isPending}
                          onSelect={(volumeRef) =>
                            setForm((current) => ({ ...current, volumeRef }))
                          }
                        />
                        <p className="text-xs text-muted-foreground">
                          Only unattached volumes marked bootable by Cinder are
                          available. Existing volumes do not consume new storage
                          quota.
                        </p>
                        {volumeError ? (
                          <div className="space-y-2">
                            <MutationAlert>{volumeError}</MutationAlert>
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              disabled={isPending}
                              loading={volumeQuery.isFetching}
                              onClick={() => void volumeQuery.refetch()}
                            >
                              <RefreshCw /> Check boot volume again
                            </Button>
                          </div>
                        ) : form.volumeRef && !selectedVolume ? (
                          <p
                            role="status"
                            className="text-sm text-muted-foreground"
                          >
                            Verifying boot volume...
                          </p>
                        ) : null}
                      </div>
                    ) : usesSnapshot ? (
                      <div className="space-y-3">
                        <InstanceBlockStorageSourcePicker
                          key="snapshot"
                          kind="snapshot"
                          scope={{ regionId, projectId: projectId! }}
                          value={form.snapshotRef}
                          selectedName={snapshot?.name}
                          disabled={isPending}
                          onSelect={(snapshotRef) =>
                            setForm((current) => ({
                              ...current,
                              snapshotRef,
                              snapshotVolumeSize: null,
                            }))
                          }
                        />
                        {snapshotError ? (
                          <div className="space-y-2">
                            <MutationAlert>{snapshotError}</MutationAlert>
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              disabled={isPending}
                              loading={snapshotQuery.isFetching}
                              onClick={() => void snapshotQuery.refetch()}
                            >
                              <RefreshCw /> Check snapshot again
                            </Button>
                          </div>
                        ) : form.snapshotRef && !snapshot ? (
                          <p
                            role="status"
                            className="text-sm text-muted-foreground"
                          >
                            Verifying volume snapshot...
                          </p>
                        ) : null}
                      </div>
                    ) : (
                      <div className="space-y-1.5">
                        <Label htmlFor="launch-image">Image</Label>
                        <GlanceImagePicker
                          disabled={optionsLoading || isPending}
                          id="launch-image"
                          projectId={projectId}
                          regionId={regionId}
                          onSelect={setSourceImage}
                          value={selectedImage}
                        />
                      </div>
                    )}

                    {allocatesBootVolume ? (
                      <div className="grid gap-4 md:grid-cols-2">
                        <div className="space-y-1.5">
                          <Label htmlFor="launch-boot-volume-size">
                            Boot volume size (GiB)
                          </Label>
                          <Input
                            id="launch-boot-volume-size"
                            min={minimumVolumeSize}
                            step={1}
                            type="number"
                            value={bootVolumeSizeValue}
                            onChange={(event) =>
                              setForm((current) => ({
                                ...current,
                                ...(usesSnapshot
                                  ? { snapshotVolumeSize: event.target.value }
                                  : { bootVolumeSize: event.target.value }),
                              }))
                            }
                            disabled={isPending || (usesSnapshot && !snapshot)}
                            required
                          />
                          <p className="text-xs text-muted-foreground">
                            {usesSnapshot
                              ? snapshot &&
                                `The selected snapshot requires at least ${minimumVolumeSize} GiB.`
                              : `The selected image requires at least ${minimumVolumeSize} GiB.`}
                          </p>
                        </div>
                        {usesSnapshot ? (
                          <div className="space-y-1.5">
                            <p className="text-sm font-medium">Volume type</p>
                            <p className="break-words text-sm text-muted-foreground">
                              {snapshot?.volumeType ||
                                "Inherited from the source volume"}
                            </p>
                          </div>
                        ) : (
                          <div className="space-y-1.5">
                            <Label htmlFor="launch-boot-volume-type">
                              Volume type
                            </Label>
                            <Select
                              value={form.bootVolumeType}
                              onValueChange={(bootVolumeType) =>
                                setForm((current) => ({
                                  ...current,
                                  bootVolumeType,
                                }))
                              }
                              disabled={volumeTypes.isLoading || isPending}
                            >
                              <SelectTrigger
                                className="w-full"
                                id="launch-boot-volume-type"
                              >
                                <SelectValue />
                              </SelectTrigger>
                              <SelectContent>
                                <SelectItem value="default">
                                  Project default
                                </SelectItem>
                                {(volumeTypes.data ?? []).map((volumeType) => {
                                  const reason = volumeTypeQuotaReasons.get(
                                    volumeType.id,
                                  );
                                  return (
                                    <SelectItem
                                      key={volumeType.id}
                                      value={volumeType.id}
                                      textValue={volumeType.name}
                                      disabled={Boolean(reason)}
                                      className="py-2"
                                    >
                                      <span className="flex min-w-0 flex-col">
                                        <span className="truncate">
                                          {volumeType.name}
                                        </span>
                                        {reason ? (
                                          <span className="truncate text-xs text-status-danger">
                                            {reason}
                                          </span>
                                        ) : volumeType.description ? (
                                          <span className="truncate text-xs text-muted-foreground">
                                            {volumeType.description}
                                          </span>
                                        ) : null}
                                      </span>
                                    </SelectItem>
                                  );
                                })}
                              </SelectContent>
                            </Select>
                          </div>
                        )}
                      </div>
                    ) : null}

                    {form.bootSource !== "image" ? (
                      <label className="flex cursor-pointer items-start gap-2 text-sm">
                        <Checkbox
                          checked={form.deleteOnTermination}
                          onCheckedChange={(value) =>
                            setForm((current) => ({
                              ...current,
                              deleteOnTermination: Boolean(value),
                            }))
                          }
                          disabled={isPending}
                        />
                        <span>
                          Delete the boot volume when the instance is deleted
                          <span className="mt-0.5 block text-xs text-muted-foreground">
                            Leave disabled to preserve the volume independently
                            of the instance lifecycle.
                          </span>
                        </span>
                      </label>
                    ) : null}

                    <div className="space-y-1.5">
                      <Label htmlFor="launch-flavor">Flavor</Label>
                      <Select
                        value={form.flavorRef}
                        onValueChange={(flavorRef) =>
                          setForm((current) => ({ ...current, flavorRef }))
                        }
                        disabled={optionsLoading || isPending}
                        required
                      >
                        <SelectTrigger
                          className="w-full"
                          id="launch-flavor"
                          aria-invalid={Boolean(selectedFlavorImageBlocker)}
                          aria-describedby={
                            selectedFlavorImageBlocker
                              ? "launch-flavor-issue"
                              : undefined
                          }
                        >
                          <SelectValue
                            placeholder={
                              optionsLoading
                                ? "Loading flavors"
                                : "Choose capacity"
                            }
                          >
                            {selectedFlavor
                              ? formatLaunchFlavor(selectedFlavor)
                              : undefined}
                          </SelectValue>
                        </SelectTrigger>
                        <SelectContent className="w-[var(--radix-select-trigger-width)]">
                          {flavors.map((flavor) => {
                            const reason = flavorUnavailableReasons.get(
                              String(flavor.id),
                            );
                            return (
                              <SelectItem
                                key={flavor.id}
                                value={String(flavor.id)}
                                textValue={formatLaunchFlavor(flavor)}
                                disabled={Boolean(reason)}
                                className="py-2 [&>span:last-child]:min-w-0"
                              >
                                <span className="flex min-w-0 flex-col">
                                  <span className="whitespace-normal [overflow-wrap:anywhere]">
                                    {formatLaunchFlavor(flavor)}
                                  </span>
                                  {reason ? (
                                    <span className="whitespace-normal text-xs text-status-danger">
                                      {reason}
                                    </span>
                                  ) : null}
                                </span>
                              </SelectItem>
                            );
                          })}
                        </SelectContent>
                      </Select>
                      {selectedFlavorImageBlocker ? (
                        <p
                          id="launch-flavor-issue"
                          className="text-xs text-status-danger"
                        >
                          {selectedFlavorImageBlocker}
                        </p>
                      ) : null}
                    </div>
                    <QuotaImpactPreview
                      impacts={quotaImpacts}
                      loading={quota.isLoading}
                      unavailableMessage={quotaUnavailableMessage}
                      title="Compute quota impact"
                    />
                    {allocatesBootVolume ? (
                      <QuotaImpactPreview
                        impacts={storageQuotaImpacts}
                        loading={storageQuota.isLoading}
                        unavailableMessage={storageQuotaUnavailableMessage}
                        title="Block Storage quota impact"
                        description="Nova creates one boot volume per instance. The request must fit aggregate, per-volume, and selected volume-type limits."
                      />
                    ) : null}
                  </section>
                </TabsContent>

                <TabsContent className="space-y-7 pt-3" value="networking">
                  <section className="space-y-4">
                    <div>
                      <h3 className="text-sm font-semibold">
                        Network &amp; security
                      </h3>
                      <p className="text-xs text-muted-foreground">
                        Attach project networks, apply security groups, and
                        choose the SSH key installed at boot.
                      </p>
                    </div>
                    <InstanceKeyPairPicker
                      id="launch-keypair"
                      regionId={regionId}
                      projectId={projectId}
                      value={form.keyName}
                      onChange={(keyName) =>
                        setForm((current) => ({
                          ...current,
                          keyName: keyName ?? null,
                        }))
                      }
                      disabled={isPending}
                    />
                    <fieldset className="min-w-0 space-y-2">
                      <legend className="text-sm font-medium">
                        Network attachment
                      </legend>
                      <RadioGroup
                        aria-label="Network attachment"
                        value={form.networkMode}
                        onValueChange={(mode: NovaLaunchNetworkMode) =>
                          setForm((current) => ({
                            ...current,
                            networkMode: mode,
                          }))
                        }
                        disabled={optionsLoading || isPending}
                        className="flex flex-wrap gap-x-5 gap-y-2"
                      >
                        {novaLaunchNetworkModes.map((mode) => (
                          <label
                            key={mode}
                            className="flex min-h-8 cursor-pointer items-center gap-2 text-sm"
                          >
                            <RadioGroupItem value={mode} />
                            {novaLaunchNetworkLabels[mode]}
                          </label>
                        ))}
                      </RadioGroup>
                      {form.networkMode === "auto" ? (
                        <p className="text-xs text-muted-foreground">
                          Nova may create a project network if no suitable
                          network exists.
                        </p>
                      ) : null}
                      {usesExistingPorts ? (
                        <p className="text-xs text-muted-foreground">
                          Existing ports keep their fixed IPs and security
                          groups. One instance per launch.
                        </p>
                      ) : null}
                    </fieldset>
                    <div
                      className={`grid gap-5 ${form.networkMode === "selected" ? "md:grid-cols-2" : ""}`}
                    >
                      {form.networkMode === "selected" ? (
                        <div className="space-y-2">
                          <Label>Networks</Label>
                          {networkCatalogStatus === "error" ? (
                            <MutationAlert>
                              <p>Networks unavailable.</p>
                              <Button
                                type="button"
                                className="mt-2"
                                size="sm"
                                variant="outline"
                                onClick={() => void loadNetworkOptions()}
                              >
                                <RefreshCw />
                                Retry networks
                              </Button>
                            </MutationAlert>
                          ) : (
                            <div className="max-h-64 space-y-1 overflow-y-auto rounded-md border p-2">
                              {networkCatalogStatus === "loading" ? (
                                <p className="px-2 py-1 text-sm text-muted-foreground">
                                  Loading networks.
                                </p>
                              ) : visibleNetworks.length ? (
                                visibleNetworks.map((network) => (
                                  <label
                                    key={network.id}
                                    className="flex min-h-12 cursor-pointer items-center gap-2 rounded px-2 py-1 text-sm hover:bg-muted"
                                  >
                                    <Checkbox
                                      checked={form.networkIds.includes(
                                        network.id,
                                      )}
                                      onCheckedChange={() =>
                                        setForm((current) => ({
                                          ...current,
                                          networkIds: toggleString(
                                            current.networkIds,
                                            network.id,
                                          ),
                                        }))
                                      }
                                      disabled={isPending}
                                    />
                                    <NetworkPickerLabel network={network} />
                                  </label>
                                ))
                              ) : (
                                <p className="px-2 py-1 text-sm text-muted-foreground">
                                  No project networks are available.
                                </p>
                              )}
                            </div>
                          )}
                        </div>
                      ) : null}
                      {usesExistingPorts ? (
                        <InstanceLaunchPorts
                          availablePorts={availablePorts}
                          unavailableIds={unavailableSelectedPorts}
                          networkNames={networkNames}
                          selectedIds={form.portIds}
                          disabled={isPending}
                          loading={portsQuery.isPending}
                          refreshing={portsQuery.isFetching}
                          error={portsQuery.isError}
                          onRefresh={() => void portsQuery.refetch()}
                          onToggle={(id) =>
                            setForm((current) => ({
                              ...current,
                              portIds: toggleString(current.portIds, id),
                            }))
                          }
                        />
                      ) : null}
                      {applyLaunchSecurityGroups ? (
                        <div className="space-y-2">
                          <Label>Security groups</Label>
                          <div className="max-h-64 space-y-1 overflow-y-auto rounded-md border p-2">
                            {optionsLoading ? (
                              <p className="px-2 py-1 text-sm text-muted-foreground">
                                Loading security groups.
                              </p>
                            ) : visibleSecurityGroups.length ? (
                              visibleSecurityGroups.map((group) => (
                                <label
                                  key={group.id}
                                  className="flex min-h-8 cursor-pointer items-center gap-2 rounded px-2 text-sm hover:bg-muted"
                                >
                                  <Checkbox
                                    checked={form.securityGroupIds.includes(
                                      group.id,
                                    )}
                                    onCheckedChange={() =>
                                      setForm((current) => ({
                                        ...current,
                                        securityGroupIds: toggleString(
                                          current.securityGroupIds,
                                          group.id,
                                        ),
                                      }))
                                    }
                                    disabled={isPending}
                                  />
                                  <span className="min-w-0 [overflow-wrap:anywhere]">
                                    {securityGroupLabels.get(group.id)}
                                  </span>
                                </label>
                              ))
                            ) : (
                              <p className="px-2 py-1 text-sm text-muted-foreground">
                                No security groups are available.
                              </p>
                            )}
                          </div>
                        </div>
                      ) : null}
                    </div>
                  </section>
                </TabsContent>

                <TabsContent className="space-y-7 pt-3" value="advanced">
                  <section className="space-y-3">
                    <h3 className="text-sm font-semibold">Placement</h3>
                    <InstanceServerGroupPicker
                      groups={serverGroupCatalog}
                      selected={selectedServerGroup}
                      value={form.serverGroupId}
                      onChange={(serverGroupId) =>
                        setForm((current) => ({ ...current, serverGroupId }))
                      }
                      error={serverGroupError}
                      loading={serverGroupsQuery.isPending}
                      refreshing={serverGroupsQuery.isFetching}
                      onRetry={() => void serverGroupsQuery.refetch()}
                      disabled={isPending}
                    />
                  </section>
                  <section className="space-y-5">
                    <div>
                      <h3 className="text-sm font-semibold">
                        Guest configuration
                      </h3>
                      <p className="text-xs text-muted-foreground">
                        Pass workload metadata and initialization data to every
                        server in this launch.
                      </p>
                    </div>
                    <div className="space-y-2">
                      <div className="flex items-center justify-between">
                        <Label>Metadata</Label>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={addMetadata}
                        >
                          <Plus className="size-4" />
                          Add metadata
                        </Button>
                      </div>
                      {form.metadata.length ? (
                        <div className="space-y-2">
                          {form.metadata.map((entry) => (
                            <div
                              key={entry.id}
                              className="grid grid-cols-[1fr_1fr_auto] gap-2"
                            >
                              <Input
                                aria-label="Metadata key"
                                placeholder="Key"
                                maxLength={255}
                                value={entry.key}
                                onChange={(event) =>
                                  updateMetadata(
                                    entry.id,
                                    "key",
                                    event.target.value,
                                  )
                                }
                              />
                              <Input
                                aria-label="Metadata value"
                                placeholder="Value"
                                maxLength={255}
                                value={entry.value}
                                onChange={(event) =>
                                  updateMetadata(
                                    entry.id,
                                    "value",
                                    event.target.value,
                                  )
                                }
                              />
                              <Button
                                type="button"
                                variant="ghost"
                                size="icon"
                                aria-label="Remove metadata"
                                onClick={() =>
                                  setForm((current) => ({
                                    ...current,
                                    metadata: current.metadata.filter(
                                      (item) => item.id !== entry.id,
                                    ),
                                  }))
                                }
                              >
                                <Trash2 className="size-4" />
                              </Button>
                            </div>
                          ))}
                        </div>
                      ) : (
                        <p className="text-sm text-muted-foreground">
                          No metadata added.
                        </p>
                      )}
                    </div>

                    <div className="space-y-1.5">
                      <Label htmlFor="launch-userdata">User data</Label>
                      <Textarea
                        id="launch-userdata"
                        aria-invalid={userDataTooLarge || undefined}
                        aria-describedby="launch-userdata-limit"
                        className="min-h-36 font-mono text-xs"
                        value={form.userData}
                        onChange={(event) =>
                          setForm((current) => ({
                            ...current,
                            userData: event.target.value,
                          }))
                        }
                        disabled={isPending}
                        placeholder="#cloud-config"
                      />
                      <p
                        id="launch-userdata-limit"
                        className={`text-xs ${userDataTooLarge ? "text-destructive" : "text-muted-foreground"}`}
                      >
                        {userDataTooLarge
                          ? novaUserDataSizeError
                          : "Maximum 49,149 UTF-8 bytes."}
                      </p>
                    </div>

                    <label className="flex cursor-pointer items-center gap-2 text-sm">
                      <Checkbox
                        checked={form.configDrive}
                        onCheckedChange={(value) =>
                          setForm((current) => ({
                            ...current,
                            configDrive: Boolean(value),
                          }))
                        }
                        disabled={isPending}
                      />
                      Provide metadata and user data through a config drive
                    </label>
                  </section>
                </TabsContent>

                <TabsContent className="space-y-5 pt-3" value="review">
                  <WizardReviewStatus issues={reviewIssues} />
                  <div>
                    <h3 className="text-sm font-semibold">Review instance</h3>
                    <p className="text-xs text-muted-foreground">
                      Confirm the instance configuration before asking Nova to
                      create resources.
                    </p>
                  </div>
                  <dl className="rounded-md border px-4">
                    <WizardReviewRow label="Name" value={form.name || "-"} />
                    <WizardReviewRow
                      label="Instance hostname"
                      value={
                        hostname ? (
                          <span className="[overflow-wrap:anywhere]">
                            {hostname}
                          </span>
                        ) : (
                          "Automatic"
                        )
                      }
                    />
                    <WizardReviewRow
                      label="Instance count"
                      value={usesExistingPorts ? "1" : form.count || "-"}
                    />
                    <WizardReviewRow
                      label="Boot source"
                      value={
                        form.bootSource === "image"
                          ? "Local image disk"
                          : form.bootSource === "image-volume"
                            ? "New image-backed boot volume"
                            : usesSnapshot
                              ? "Volume snapshot"
                              : "Existing boot volume"
                      }
                    />
                    {form.bootSource === "volume" ? (
                      <WizardReviewRow
                        label="Volume"
                        value={
                          selectedVolume
                            ? `${selectedVolume.name || selectedVolume.id} · ${selectedVolume.size} GiB`
                            : form.volumeRef || "-"
                        }
                      />
                    ) : usesSnapshot ? (
                      <WizardReviewRow
                        label="Volume snapshot"
                        value={
                          snapshot
                            ? `${snapshot.name || snapshot.id} (${snapshot.size} GiB)`
                            : form.snapshotRef || "-"
                        }
                      />
                    ) : (
                      <WizardReviewRow
                        label="Image"
                        value={
                          selectedImage ? (
                            <span className="block">
                              <span className="block [overflow-wrap:anywhere]">
                                {selectedImage.name || "Unnamed image"}
                              </span>
                              <span className="flex flex-wrap gap-x-2 text-xs font-normal text-muted-foreground [overflow-wrap:anywhere]">
                                <span>
                                  {resourcePickerOwnerLabel(
                                    selectedImage.owner,
                                    projects,
                                  )}
                                </span>
                                <span className="font-mono">
                                  {selectedImage.id}
                                </span>
                              </span>
                            </span>
                          ) : (
                            "-"
                          )
                        }
                      />
                    )}
                    {allocatesBootVolume ? (
                      <>
                        <WizardReviewRow
                          label="Boot volume"
                          value={`${bootVolumeSizeValue || "-"} GiB · ${bootVolumeQuotaType || (usesSnapshot ? "Inherited volume type" : "Project default type")}`}
                        />
                        <WizardReviewRow
                          label="Delete with instance"
                          value={
                            form.deleteOnTermination ? "Enabled" : "Disabled"
                          }
                        />
                      </>
                    ) : form.bootSource === "volume" ? (
                      <WizardReviewRow
                        label="Delete with instance"
                        value={
                          form.deleteOnTermination ? "Enabled" : "Disabled"
                        }
                      />
                    ) : null}
                    <WizardReviewRow
                      label="Flavor"
                      value={
                        selectedFlavor
                          ? formatLaunchFlavor(selectedFlavor)
                          : form.flavorRef || "-"
                      }
                    />
                    <WizardReviewRow
                      label="Availability zone"
                      value={form.availabilityZone || "Scheduler default"}
                    />
                    <WizardReviewRow
                      label="Server group"
                      value={
                        selectedServerGroup ? (
                          <div className="space-y-0.5">
                            <ResourceLink
                              href={novaServerGroupHref(
                                selectedServerGroup.id,
                                projectId && regionId ? { projectId, regionId } : undefined,
                              )}
                              prefetch={false}
                              target="_blank"
                              rel="noopener noreferrer"
                            >
                              {selectedServerGroup.name}
                            </ResourceLink>
                            <div className="text-xs text-muted-foreground">
                              {novaServerGroupPolicyLabel(
                                selectedServerGroup.policy,
                              )}
                              {selectedServerGroup.policy === "anti-affinity"
                                ? ` · Max ${selectedServerGroup.rules.max_server_per_host ?? 1} per host`
                                : null}
                              {projectedGroupMembers !== null
                                ? ` · ${projectedGroupMembers} projected ${projectedGroupMembers === 1 ? "member" : "members"}`
                                : null}
                            </div>
                          </div>
                        ) : form.serverGroupId ? (
                          "Selected group unavailable"
                        ) : (
                          "No server group"
                        )
                      }
                    />
                    <WizardReviewRow
                      label={usesExistingPorts ? "Ports" : "Networks"}
                      value={
                        form.networkMode === "selected"
                          ? selectedNetworksReview
                          : usesExistingPorts
                            ? selectedPortNames.join(", ") || "None selected"
                            : novaLaunchNetworkLabels[form.networkMode]
                      }
                    />
                    <WizardReviewRow
                      label="Security groups"
                      value={
                        form.networkMode === "none"
                          ? "Not applicable"
                          : usesExistingPorts
                            ? "From the selected ports"
                            : selectedSecurityGroupNames.join(", ") ||
                              "Project default"
                      }
                    />
                    <WizardReviewRow
                      label="Key pair"
                      value={form.keyName ?? "No key pair"}
                    />
                    <WizardReviewRow
                      label="Metadata"
                      value={
                        configuredMetadata.length
                          ? `${configuredMetadata.length} entr${configuredMetadata.length === 1 ? "y" : "ies"}`
                          : "None"
                      }
                    />
                    <WizardReviewRow
                      label="User data"
                      value={form.userData ? "Configured" : "Not configured"}
                    />
                    <WizardReviewRow
                      label="Config drive"
                      value={form.configDrive ? "Enabled" : "Disabled"}
                    />
                  </dl>
                  <QuotaImpactPreview
                    impacts={quotaImpacts}
                    loading={quota.isLoading}
                    unavailableMessage={quotaUnavailableMessage}
                    title="Compute quota impact"
                  />
                  {allocatesBootVolume ? (
                    <QuotaImpactPreview
                      impacts={storageQuotaImpacts}
                      loading={storageQuota.isLoading}
                      unavailableMessage={storageQuotaUnavailableMessage}
                      title="Block Storage quota impact"
                      description="Nova creates one boot volume per instance. The request must fit aggregate, per-volume, and selected volume-type limits."
                    />
                  ) : null}
                </TabsContent>
              </div>
            </Tabs>

            {errorMessage ? (
              <div className="px-4 pb-4">
                <MutationAlert>{errorMessage}</MutationAlert>
              </div>
            ) : null}

            <WizardDialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => handleOpenChange(false)}
                disabled={isPending}
              >
                Cancel
              </Button>
              {activeTab === "review" ? (
                <Button
                  type="button"
                  disabled={
                    reviewIssues.length > 0 || optionsLoading || isPending
                  }
                  onClick={createInstance}
                >
                  {isPending ? "Creating" : "Create instance"}
                </Button>
              ) : (
                <Button
                  type="button"
                  disabled={isPending}
                  onClick={() => changeTab("review")}
                >
                  Review instance
                </Button>
              )}
            </WizardDialogFooter>
          </WizardDialogForm>
        </WizardDialogContent>
      </WizardDialog>
    </>
  );
}
