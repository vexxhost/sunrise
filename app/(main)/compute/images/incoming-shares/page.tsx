import { ImageViewNav } from "@/components/Image/ImageViewNav";
import { getSession } from "@/lib/session";
import { IncomingSharesTable } from "./IncomingSharesTable";

export default async function IncomingImageSharesPage() {
  const { projectId, regionId } = await getSession();

  return (
    <div className="min-w-0 space-y-4">
      <h1 className="text-2xl font-semibold">Incoming image shares</h1>
      <ImageViewNav current="incoming-shares" />
      {projectId && regionId ? (
        <IncomingSharesTable
          key={`${regionId}:${projectId}`}
          projectId={projectId}
          regionId={regionId}
        />
      ) : (
        <p className="text-sm text-muted-foreground">Select a project and region.</p>
      )}
    </div>
  );
}
