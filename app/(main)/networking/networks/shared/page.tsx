import { NetworkViewNav } from "@/components/Network/NetworkViewNav";
import { getSession } from "@/lib/session";
import { SharedNetworksTable } from "./SharedNetworksTable";

export default async function SharedNetworksPage() {
  const { projectId, regionId } = await getSession();

  return (
    <>
      <h1 className="mb-4 text-2xl font-semibold">Shared networks</h1>
      <NetworkViewNav current="shared" />
      {projectId && regionId ? (
        <SharedNetworksTable key={`${regionId}:${projectId}`} scope={{ projectId, regionId }} />
      ) : (
        <p className="text-sm text-muted-foreground">Select a project and region.</p>
      )}
    </>
  );
}
