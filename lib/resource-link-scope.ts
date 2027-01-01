import { mutationScopeError, type MutationScope } from "@/lib/mutations";

export type ResourceLinkScope = { projectId: string; regionId: string };
export type ResourceLinkScopeParams = {
  project?: string | string[];
  region?: string | string[];
};

export function readResourceLinkScope({
  project,
  region,
}: ResourceLinkScopeParams) {
  if (project === undefined && region === undefined) return undefined;
  if (
    typeof project !== "string" ||
    !project.trim() ||
    project.length > 255 ||
    typeof region !== "string" ||
    !region.trim() ||
    region.length > 255
  )
    return null;
  return { projectId: project, regionId: region };
}

export function withResourceLinkScope(href: string, scope?: ResourceLinkScope) {
  if (!scope) return href;
  const url = new URL(href, "http://sunrise.local");
  url.searchParams.set("project", scope.projectId);
  url.searchParams.set("region", scope.regionId);
  return `${url.pathname}${url.search}${url.hash}`;
}

export function resourceLinkScopeIssue(
  expected: ResourceLinkScope | null | undefined,
  active: MutationScope,
) {
  if (expected === null) return "This link is invalid.";
  if (expected && mutationScopeError(active, expected))
    return "This link belongs to a different project or region.";
}
