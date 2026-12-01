import { DesignateZoneImports } from "@/components/Dns/DesignateZoneImports";
import { ServiceAvailabilityPage } from "@/components/service-landing/ServiceLanding";
import { loadCloudContext } from "@/lib/cloud-context";

export default async function DesignateZoneImportsPage() {
  const { snapshot } = await loadCloudContext();
  const { id: regionId } = snapshot.region;
  const { id: projectId } = snapshot.project;
  const service = snapshot.services.find(({ id }) => id === "dns");
  if (!regionId || !projectId || service?.status === "unavailable") {
    return (
      <ServiceAvailabilityPage
        title="Zone Imports"
        description="OpenStack Designate"
        context={snapshot}
        serviceId="dns"
        resourceLabel="Designate"
      />
    );
  }
  return (
    <DesignateZoneImports
      key={`${regionId}:${projectId}`}
      scope={{ regionId, projectId }}
    />
  );
}
