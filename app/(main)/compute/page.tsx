import {
  Archive,
  Boxes,
  Camera,
  Cpu,
  HardDrive,
  ImageIcon,
  KeyRound,
  Server,
} from "lucide-react";
import {
  ServiceLandingPage,
  ServiceLandingSection,
  ServiceRecentResources,
  ServiceResourceGrid,
  type ServiceLandingMetric,
} from "@/components/service-landing/ServiceLanding";
import { CreateResourceMenu } from "@/components/resources/CreateResourceMenu";
import { createActionsForService } from "@/lib/create-actions";
import { loadCloudContext } from "@/lib/cloud-context";
import { loadCurrentUserKeyPairCount } from "@/lib/openstack/nova-key-pair-count";
import {
  loadProjectOverview,
  type OverviewService,
} from "@/lib/openstack/overview";
import { quotaPercentage, type QuotaMetric } from "@/lib/openstack/quota";

const numberFormatter = new Intl.NumberFormat("en-US", {
  maximumFractionDigits: 1,
});

function formatQuotaValue(value: number, unit?: QuotaMetric["unit"]) {
  return `${numberFormatter.format(value)}${unit ? ` ${unit}` : ""}`;
}

function metricSummary(service: OverviewService | undefined, metricId: string) {
  const metric = service?.metrics.find(({ id }) => id === metricId);
  if (service?.status !== "available" || !metric) {
    return {
      value: "-",
      detail: service?.message ?? "Usage is unavailable",
    };
  }

  const quota =
    metric.limit < 0
      ? "Unlimited quota"
      : `${formatQuotaValue(metric.limit, metric.unit)} quota`;
  const reserved = metric.reserved
    ? `${formatQuotaValue(metric.reserved, metric.unit)} reserved · `
    : "";
  const percentage = quotaPercentage(metric);

  return {
    value: formatQuotaValue(metric.used, metric.unit),
    detail: `${reserved}${quota}`,
    utilization:
      percentage === null || metric.level === "unlimited"
        ? undefined
        : {
            percentage,
            level: metric.level,
          },
  };
}

function currentMeta(summary: ReturnType<typeof metricSummary>) {
  return summary.value === "-" ? summary.detail : `${summary.value} current`;
}

export default async function ComputePage() {
  const cloud = await loadCloudContext();
  const { snapshot } = cloud;
  const resources = [
    ...snapshot.personalResources.pinned,
    ...snapshot.personalResources.recent,
  ];
  const destinationIds = new Set(snapshot.destinations.map(({ id }) => id));
  const novaAvailable = destinationIds.has("compute.instances");
  const keyPairsAvailable = destinationIds.has("compute.key-pairs");
  const imagesAvailable = destinationIds.has("compute.images");
  const volumesAvailable = destinationIds.has("compute.volumes");
  const scope = {
    token: cloud.keystoneToken,
    regionId: snapshot.region.id ?? undefined,
    projectId: snapshot.project.id ?? undefined,
    catalog: cloud.catalog,
  };
  const [services, keyPairCount] = await Promise.all([
    loadProjectOverview({ ...scope, serviceIds: ["compute", "storage"] }),
    keyPairsAvailable ? loadCurrentUserKeyPairCount(scope) : null,
  ]);
  const serviceById = new Map(services.map((service) => [service.id, service]));
  const compute = serviceById.get("compute");
  const storage = serviceById.get("storage");
  const instances = metricSummary(compute, "instances");
  const serverGroups = metricSummary(compute, "server_groups");
  const volumes = metricSummary(storage, "volumes");
  const snapshots = metricSummary(storage, "snapshots");
  const keyPairs =
    keyPairCount === null
      ? { value: "-", detail: "Current user: count unavailable" }
      : { value: numberFormatter.format(keyPairCount), detail: "Current user" };
  const metrics: ServiceLandingMetric[] = [
    ...(novaAvailable
      ? [{ label: "Instances", icon: Server, ...instances }]
      : []),
    ...(keyPairsAvailable
      ? [{ label: "Key pairs", icon: KeyRound, ...keyPairs }]
      : []),
    ...(volumesAvailable
      ? [
          { label: "Volumes", icon: HardDrive, ...volumes },
          { label: "Snapshots", icon: Camera, ...snapshots },
        ]
      : []),
  ];
  const createActions = createActionsForService(
    snapshot.createActions,
    "compute",
  );
  const createById = new Map(
    createActions.map((action) => [action.id, action]),
  );
  const virtualMachineResources = [
    ...(novaAvailable
      ? [
          {
            name: "Instances",
            href: "/compute/instances",
            icon: Server,
            description:
              "Inspect virtual machines, status, addresses, and console access.",
            meta: currentMeta(instances),
            createAction: createById.get("instance"),
          },
          {
            name: "Server groups",
            href: "/compute/server-groups",
            icon: Boxes,
            description: "Manage placement policies for groups of instances.",
            meta: currentMeta(serverGroups),
          },
          {
            name: "Instance flavors",
            href: "/compute/instance-flavors",
            icon: Cpu,
            description: "Compare virtual CPU, memory, and disk profiles.",
            meta: "Nova flavor catalog",
          },
        ]
      : []),
    ...(keyPairsAvailable
      ? [
          {
            name: "Key pairs",
            href: "/compute/key-pairs",
            icon: KeyRound,
            description: "Review SSH public keys registered with Nova.",
            meta:
              keyPairCount === null
                ? "Count unavailable"
                : `${keyPairs.value} for current user`,
            createAction: createById.get("key-pair"),
          },
        ]
      : []),
    ...(imagesAvailable
      ? [
          {
            name: "Images",
            href: "/compute/images",
            icon: ImageIcon,
            description:
              "Browse operating-system and workload images available to instances.",
            meta: "Glance image catalog",
            createAction: createById.get("image"),
          },
        ]
      : []),
  ];
  const storageResources = volumesAvailable
    ? [
        {
          name: "Volumes",
          href: "/compute/volumes",
          icon: HardDrive,
          description:
            "Inspect persistent block devices and their attachments.",
          meta: currentMeta(volumes),
          createAction: createById.get("volume"),
        },
        {
          name: "Snapshots",
          href: "/compute/snapshots",
          icon: Camera,
          description: "Browse reusable point-in-time volume snapshots.",
          meta: currentMeta(snapshots),
          createAction: createById.get("snapshot"),
        },
        {
          name: "Backups",
          href: "/compute/backups",
          icon: Archive,
          description: "Browse full and incremental volume backups.",
        },
      ]
    : [];

  return (
    <ServiceLandingPage
      title="Compute"
      description="Operate virtual machines and the images, block storage, and access credentials that support them."
      context={snapshot}
      serviceId="compute"
      actions={<CreateResourceMenu actions={createActions} />}
      metrics={metrics}
    >
      {virtualMachineResources.length > 0 && (
        <ServiceLandingSection
          title="Virtual machines"
          description="Run instances and inspect the catalogs used to build them."
        >
          <ServiceResourceGrid resources={virtualMachineResources} />
        </ServiceLandingSection>
      )}

      {storageResources.length > 0 && (
        <ServiceLandingSection
          title="Block storage"
          description="Review persistent volumes and point-in-time snapshots."
        >
          <ServiceResourceGrid resources={storageResources} />
        </ServiceLandingSection>
      )}

      <ServiceRecentResources
        resources={resources}
        kinds={["instance", "volume", "image"]}
        emptyMessage="No recently viewed compute resources in this project."
      />
    </ServiceLandingPage>
  );
}
