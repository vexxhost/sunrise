import {
  CircleCheck,
  Clock,
  FileText,
  Globe,
  TriangleAlert,
  Upload,
} from "lucide-react";
import Link from "next/link";
import { unstable_rethrow } from "next/navigation";
import { Suspense } from "react";
import { DesignateProjectLimits } from "@/components/Dns/DesignateProjectLimits";
import { DesignateZoneEditor } from "@/components/Dns/DesignateZoneActions";
import { MutationAlert } from "@/components/mutations/MutationAlert";
import { buttonVariants } from "@/components/ui/button";
import {
  ServiceAvailabilityPage,
  ServiceLandingPage,
  ServiceLandingSection,
  ServiceRecentResources,
  ServiceResourceGrid,
} from "@/components/service-landing/ServiceLanding";
import { loadCloudContext } from "@/lib/cloud-context";
import {
  listDesignateZones,
  type DesignateZone,
} from "@/lib/openstack/designate-server";

export default async function DNSPage() {
  const { snapshot } = await loadCloudContext();
  const { id: regionId } = snapshot.region;
  const { id: projectId } = snapshot.project;
  const service = snapshot.services.find(({ id }) => id === "dns");
  const description = "DNS zones and recordsets in the active project.";
  if (!regionId || !projectId || service?.status === "unavailable") {
    return (
      <ServiceAvailabilityPage
        title="DNS"
        description={description}
        context={snapshot}
        serviceId="dns"
        resourceLabel="Designate"
      />
    );
  }

  let zones: DesignateZone[] | undefined;
  try {
    zones = await listDesignateZones({ regionId, projectId });
  } catch (error) {
    unstable_rethrow(error);
  }
  const metrics = [
    {
      icon: Globe,
      label: "Zones",
      value: zones ? String(zones.length) : "-",
      detail: "Owned by this project",
    },
    {
      icon: CircleCheck,
      label: "Active",
      value: zones
        ? String(zones.filter(({ status }) => status === "ACTIVE").length)
        : "-",
      detail: "Zones in active status",
    },
    {
      icon: TriangleAlert,
      label: "Errors",
      value: zones
        ? String(zones.filter(({ status }) => status === "ERROR").length)
        : "-",
      detail: "Zones reporting an error",
    },
  ];
  return (
    <ServiceLandingPage
      title="DNS"
      description={description}
      context={snapshot}
      serviceId="dns"
      actions={<DesignateZoneEditor scope={{ regionId, projectId }} />}
      metrics={metrics}
    >
      {!zones ? (
        <MutationAlert variant="warning">
          Could not load the DNS zone summary.
        </MutationAlert>
      ) : null}
      <ServiceLandingSection title="Quick access">
        <ServiceResourceGrid
          resources={[
            {
              name: "Zones",
              href: "/dns/zones",
              icon: Globe,
              description: "View DNS zones and their recordsets.",
              meta: zones ? `${zones.length} owned by this project` : undefined,
            },
            {
              name: "Recordsets",
              href: "/dns/recordsets",
              icon: FileText,
              description: "Find DNS records across project-owned zones.",
            },
            {
              name: "Imports",
              href: "/dns/imports",
              icon: Upload,
              description: "Import DNS zone files and view past imports.",
            },
          ]}
        />
      </ServiceLandingSection>
      <ServiceLandingSection title="Recordset health">
        <div className="flex flex-wrap gap-2">
          <Link
            href="/dns/recordsets?status=PENDING"
            prefetch={false}
            className={buttonVariants({ variant: "outline", size: "sm" })}
          >
            <Clock /> Pending recordsets
          </Link>
          <Link
            href="/dns/recordsets?status=ERROR"
            prefetch={false}
            className={buttonVariants({ variant: "outline", size: "sm" })}
          >
            <TriangleAlert /> Recordset errors
          </Link>
        </div>
      </ServiceLandingSection>
      <Suspense
        key={`${regionId}:${projectId}`}
        fallback={
          <p role="status" className="text-sm text-muted-foreground">
            Loading DNS limits...
          </p>
        }
      >
        <DesignateProjectLimits scope={{ regionId, projectId }} />
      </Suspense>
      <ServiceRecentResources
        resources={[
          ...snapshot.personalResources.pinned,
          ...snapshot.personalResources.recent,
        ]}
        kinds={["dns-zone"]}
        emptyMessage="No pinned or recently viewed DNS zones in this project."
      />
    </ServiceLandingPage>
  );
}
