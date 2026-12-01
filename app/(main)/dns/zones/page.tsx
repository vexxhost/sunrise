import { DesignateZonesTable } from "@/components/Dns/DesignateTables";
import { ServiceAvailabilityPage } from "@/components/service-landing/ServiceLanding";
import { loadCloudContext } from "@/lib/cloud-context";

export default async function DesignateZonesPage() {
  const { snapshot } = await loadCloudContext();
  const { id: regionId } = snapshot.region;
  const { id: projectId } = snapshot.project;
  const service = snapshot.services.find(({ id }) => id === "dns");
  if (!regionId || !projectId || service?.status === "unavailable") {
    return (
      <ServiceAvailabilityPage
        title="DNS Zones"
        description="OpenStack Designate"
        context={snapshot}
        serviceId="dns"
        resourceLabel="Designate"
      />
    );
  }
  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-semibold">DNS Zones</h1>
      <DesignateZonesTable regionId={regionId} projectId={projectId} />
    </div>
  );
}
