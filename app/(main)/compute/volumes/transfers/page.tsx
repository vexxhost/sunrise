import { DataTableHeader } from "@/components/DataTable/Header";
import { ConfiguredService } from "@/components/services/ServiceGuards";
import { VolumeViewNav } from "@/components/Volume/VolumeViewNav";
import { VolumeTransferAcceptance } from "@/components/Volume/VolumeTransferAcceptance";
import { getSession } from "@/lib/session";
import { VolumeTransfersClient } from "./VolumeTransfersClient";

export default async function VolumeTransfersPage() {
  const { projectId, regionId } = await getSession();
  return (
    <ConfiguredService id="volume">
      <DataTableHeader
        resourceName="volume transfer"
        actions={
          projectId && regionId ? (
            <VolumeTransferAcceptance
              key={JSON.stringify([regionId, projectId])}
              scope={{ regionId, projectId }}
            />
          ) : null
        }
      />
      <VolumeViewNav current="transfers" />
      <VolumeTransfersClient
        key={JSON.stringify([regionId, projectId])}
        projectId={projectId}
        regionId={regionId}
      />
    </ConfiguredService>
  );
}
