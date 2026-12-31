import { resourceDetailHref } from "@/lib/resource-detail-paths";

export const INSTANCE_DETAIL_TABS = [
  "overview",
  "interfaces",
  "log",
  "action-log",
  "console",
] as const;

export type InstanceDetailTab = (typeof INSTANCE_DETAIL_TABS)[number];

export function isInstanceDetailTab(value: string): value is InstanceDetailTab {
  return (INSTANCE_DETAIL_TABS as readonly string[]).includes(value);
}

export type InstanceLinkScope = { projectId: string; regionId: string };
export type InstanceLinkScopeParams = {
  project?: string | string[];
  region?: string | string[];
};

export function readInstanceLinkScope({
  project,
  region,
}: InstanceLinkScopeParams) {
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

export function withInstanceLinkScope(href: string, scope?: InstanceLinkScope) {
  if (!scope) return href;
  const url = new URL(href, "http://sunrise.local");
  url.searchParams.set("project", scope.projectId);
  url.searchParams.set("region", scope.regionId);
  return `${url.pathname}${url.search}${url.hash}`;
}

export function instanceTabHref(
  id: string,
  tab: InstanceDetailTab,
  scope?: InstanceLinkScope,
) {
  return withInstanceLinkScope(
    resourceDetailHref("instance", id).replace(/\/overview$/, `/${tab}`),
    scope,
  );
}
