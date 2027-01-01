import { resourceDetailHref } from "@/lib/resource-detail-paths";
import {
  withResourceLinkScope as withInstanceLinkScope,
  type ResourceLinkScope as InstanceLinkScope,
} from "@/lib/resource-link-scope";
import { z } from "zod";

export {
  readResourceLinkScope as readInstanceLinkScope,
  withResourceLinkScope as withInstanceLinkScope,
  type ResourceLinkScope as InstanceLinkScope,
  type ResourceLinkScopeParams as InstanceLinkScopeParams,
} from "@/lib/resource-link-scope";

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
