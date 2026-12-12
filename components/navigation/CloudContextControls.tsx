"use client";

import { useCloudContext } from "@/components/cloud/CloudContext";
import { ProjectSelector } from "./ProjectSelector";
import { RegionSelector } from "./RegionSelector";

export function CloudContextControls() {
  const { project, region } = useCloudContext();
  const hasRegion = region.status === "selected";
  const hasProject = project.status === "selected";
  if (!hasRegion && !hasProject) return null;

  return (
    <>
      <div role="group" aria-label="Cloud context" className="flex items-center gap-1">
        {hasRegion ? <RegionSelector /> : null}
        {hasProject ? <ProjectSelector /> : null}
      </div>
      <span aria-hidden="true" className="mx-1 hidden h-5 w-px shrink-0 bg-border sm:block" />
    </>
  );
}
