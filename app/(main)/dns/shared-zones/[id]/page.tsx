import { notFound, unstable_rethrow } from "next/navigation";
import { z } from "zod";
import { DesignateRecordsetsTable } from "@/components/Dns/DesignateTables";
import { MutationAlert } from "@/components/mutations/MutationAlert";
import { ResourceLink } from "@/components/resources/ResourceLink";
import { getIncomingDesignateZone } from "@/lib/openstack/designate-server";
import { OpenStackRequestError } from "@/lib/openstack/request";
import { getSession } from "@/lib/session";

export default async function SharedDnsZonePage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ recordset?: string | string[] }>;
}) {
  const [{ id }, { regionId, projectId }, { recordset }] = await Promise.all([
    params,
    getSession(),
    searchParams,
  ]);
  if (!regionId || !projectId) notFound();

  let zone;
  try {
    zone = await getIncomingDesignateZone({ regionId, projectId }, id);
  } catch (error) {
    unstable_rethrow(error);
    const unavailable =
      error instanceof OpenStackRequestError &&
      [403, 404].includes(error.status);
    return (
      <div className="space-y-4">
        <h1 className="text-2xl font-semibold">Shared DNS Zone</h1>
        <MutationAlert variant={unavailable ? "warning" : "error"}>
          {unavailable
            ? "This DNS zone is not available to the active project."
            : "Could not load this shared DNS zone."}
        </MutationAlert>
        <ResourceLink href="/dns/shared-zones">
          Back to shared zones
        </ResourceLink>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <DesignateRecordsetsTable
        key={`${regionId}:${projectId}:${zone.id}`}
        regionId={regionId}
        projectId={projectId}
        zone={zone}
        focusId={z.uuid().toLowerCase().safeParse(recordset).data}
        shared
      />
    </div>
  );
}
