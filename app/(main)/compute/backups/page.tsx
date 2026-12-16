import { DataTableHeader } from "@/components/DataTable/Header";
import { ConfiguredService } from "@/components/services/ServiceGuards";
import { getSession } from "@/lib/session";
import { BackupsClient } from "./BackupsClient";

export default async function BackupsPage() {
  const { regionId, projectId } = await getSession();
  return (
    <ConfiguredService id="volume">
      <DataTableHeader resourceName="backup" actions={null} />
      <BackupsClient
        key={JSON.stringify([regionId, projectId])}
        projectId={projectId}
        regionId={regionId}
      />
    </ConfiguredService>
  );
}
