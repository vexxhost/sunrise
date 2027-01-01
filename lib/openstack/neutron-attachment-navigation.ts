import { neutronResourceOwnedByProject } from "@/lib/openstack/neutron-access";
import { resourceDetailHref } from "@/lib/resource-detail-paths";
import {
  withResourceLinkScope,
  type ResourceLinkScope,
} from "@/lib/resource-link-scope";

export function neutronAttachmentHref(
  kind: "floating-ip" | "port",
  id: string,
  scope: ResourceLinkScope,
) {
  return withResourceLinkScope(resourceDetailHref(kind, id), scope);
}

export function isOwnedNeutronAttachmentTarget(
  resource: {
    id: string;
    project_id?: string | null;
    tenant_id?: string | null;
  },
  id: string,
  scope: ResourceLinkScope,
) {
  return (
    typeof resource.id === "string" &&
    resource.id.toLowerCase() === id.toLowerCase() &&
    neutronResourceOwnedByProject(resource, scope.projectId)
  );
}
