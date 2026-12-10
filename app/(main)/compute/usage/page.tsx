import { ConfiguredService } from "@/components/services/ServiceGuards";
import { defaultNovaUsageRange } from "@/lib/openstack/nova-project-usage";
import { getSession } from "@/lib/session";
import { ProjectUsageClient } from "./ProjectUsageClient";

export default async function ProjectUsagePage() {
  const { projectId, regionId } = await getSession();
  const now = new Date();
  return (
    <ConfiguredService id="compute">
      {projectId && regionId ? (
        <ProjectUsageClient
          key={`${regionId}:${projectId}`}
          scope={{ projectId, regionId }}
          initialRange={defaultNovaUsageRange(now)}
          today={now.toISOString().slice(0, 10)}
        />
      ) : (
        <p className="text-sm text-muted-foreground">Select a project and region.</p>
      )}
    </ConfiguredService>
  );
}
