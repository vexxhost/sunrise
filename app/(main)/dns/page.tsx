import { CircleCheck, Globe, TriangleAlert } from "lucide-react";
import { unstable_rethrow } from "next/navigation";
import { DesignateZoneEditor } from "@/components/Dns/DesignateZoneActions";
import { MutationAlert } from "@/components/mutations/MutationAlert";
import {
  ServiceAvailabilityPage,
  ServiceLandingPage,
  ServiceLandingSection,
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
          ]}
        />
      </ServiceLandingSection>
    </ServiceLandingPage>
  );
}
