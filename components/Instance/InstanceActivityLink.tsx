import { ExternalLink } from "lucide-react";
import { ResourceLink } from "@/components/resources/ResourceLink";
import { novaActivityHref } from "@/lib/openstack/nova-activity";
import type { InstanceLinkScope } from "@/lib/openstack/nova-instance-navigation";
import { cn } from "@/lib/utils";

export function InstanceActivityLink({
  instanceId,
  scope,
  requestId,
  instanceName,
  className,
}: {
  instanceId: string;
  scope: InstanceLinkScope;
  requestId?: string;
  instanceName?: string;
  className?: string;
}) {
  return (
    <ResourceLink
      href={novaActivityHref(instanceId, requestId, scope)}
      target="_blank"
      rel="noopener noreferrer"
      prefetch={false}
      aria-label={`View activity${instanceName ? ` for ${instanceName}` : ""} (opens in a new tab)`}
      className={cn("inline-flex min-h-6 w-fit max-w-full items-center gap-1 text-xs underline", className)}
    >
      View activity <ExternalLink aria-hidden="true" className="size-3 shrink-0" />
    </ResourceLink>
  );
}
