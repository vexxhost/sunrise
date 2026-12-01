import { Upload } from "lucide-react";
import Link from "next/link";
import { DesignateZonesTable } from "@/components/Dns/DesignateTables";
import { DesignateZoneEditor } from "@/components/Dns/DesignateZoneActions";
import { ServiceAvailabilityPage } from "@/components/service-landing/ServiceLanding";
import { buttonVariants } from "@/components/ui/button";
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
      <header className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold">DNS Zones</h1>
        <div className="flex flex-wrap gap-2">
          <Link
            href="/dns/imports"
            className={buttonVariants({ variant: "outline" })}
          >
            <Upload /> Zone imports
          </Link>
          <DesignateZoneEditor scope={{ regionId, projectId }} />
        </div>
      </header>
      <DesignateZonesTable
        key={`${regionId}:${projectId}`}
        regionId={regionId}
        projectId={projectId}
      />
    </div>
  );
}
