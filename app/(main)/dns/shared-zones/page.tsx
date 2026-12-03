import { IncomingDesignateZonesTable } from "@/components/Dns/DesignateTables";
import { ServiceAvailabilityPage } from "@/components/service-landing/ServiceLanding";
import { loadCloudContext } from "@/lib/cloud-context";

export default async function SharedDnsZonesPage() {
  const { snapshot } = await loadCloudContext();
  const regionId = snapshot.region.id;
  const projectId = snapshot.project.id;
  const service = snapshot.services.find(({ id }) => id === "dns");
  if (!regionId || !projectId || service?.status === "unavailable") {
    return (
      <ServiceAvailabilityPage
        title="Shared DNS Zones"
        description="OpenStack Designate"
        context={snapshot}
        serviceId="dns"
        resourceLabel="Designate"
      />
    );
  }
  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-semibold">Shared DNS Zones</h1>
      <IncomingDesignateZonesTable
        key={`${regionId}:${projectId}`}
        regionId={regionId}
        projectId={projectId}
      />
    </div>
  );
}
