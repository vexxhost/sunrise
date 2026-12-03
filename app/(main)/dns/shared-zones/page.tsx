import { Search } from "lucide-react";
import Link from "next/link";
import { IncomingDesignateZonesTable } from "@/components/Dns/DesignateTables";
import { ServiceAvailabilityPage } from "@/components/service-landing/ServiceLanding";
import { buttonVariants } from "@/components/ui/button";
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
      <header className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold">Shared DNS Zones</h1>
        <Link
          href="/dns/recordsets?zoneAccess=shared"
          prefetch={false}
          className={buttonVariants({ variant: "outline" })}
        >
          <Search /> Search recordsets
        </Link>
      </header>
      <IncomingDesignateZonesTable
        key={`${regionId}:${projectId}`}
        regionId={regionId}
        projectId={projectId}
      />
    </div>
  );
}
