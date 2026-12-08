import { MutationAlert } from "@/components/mutations/MutationAlert";
import { ShareViewNav } from "@/components/SharedFileSystem/ShareViewNav";
import { manilaRecycleBinSupport } from "@/lib/openstack/capabilities-server";
import { getSession } from "@/lib/session";
import { RecycleBinClient } from "./RecycleBinClient";

export default async function RecycleBinPage() {
  const { projectId, regionId } = await getSession();
  const support =
    regionId && projectId ? await manilaRecycleBinSupport(regionId) : null;

  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-semibold">Share recycle bin</h1>
      <ShareViewNav current="recycle-bin" />
      {regionId && projectId && support?.status === "supported" ? (
        <RecycleBinClient
          key={`${regionId}:${projectId}`}
          regionId={regionId}
          projectId={projectId}
        />
      ) : (
        <MutationAlert variant="info">
          {support?.status === "unknown"
            ? "Recycle bin support could not be verified in this region."
            : (support?.message ??
              "Select a project and region to view the recycle bin.")}
        </MutationAlert>
      )}
    </div>
  );
}
