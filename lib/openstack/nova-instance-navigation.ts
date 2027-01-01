import { resourceDetailHref } from "@/lib/resource-detail-paths";
import { z } from "zod";

export const INSTANCE_STORAGE_SECTION_ID = "instance-storage";
export const INSTANCE_INTERFACES_HEADING_ID = "instance-interfaces-heading";
export const INSTANCE_VOLUME_PARAM = "volume";
export const INSTANCE_PORT_PARAM = "port";
const attachmentIdSchema = z.uuid().toLowerCase();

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

export function instanceVolumeAttachmentHref(
  instanceId: string,
  volumeId: string,
  scope?: InstanceLinkScope,
) {
  const query = new URLSearchParams({ [INSTANCE_VOLUME_PARAM]: volumeId });
  return withInstanceLinkScope(
    `${instanceTabHref(instanceId, "overview")}?${query}#${INSTANCE_STORAGE_SECTION_ID}`,
    scope,
  );
}

export function instanceInterfaceHref(
  instanceId: string,
  portId: string,
  scope: InstanceLinkScope,
) {
  const query = new URLSearchParams({ [INSTANCE_PORT_PARAM]: portId });
  return withInstanceLinkScope(
    `${instanceTabHref(instanceId, "interfaces")}?${query}#${INSTANCE_INTERFACES_HEADING_ID}`,
    scope,
  );
}

export function readInstanceAttachmentId(values: readonly string[]) {
  if (values.length !== 1) return undefined;
  return attachmentIdSchema.safeParse(values[0]).data;
}
