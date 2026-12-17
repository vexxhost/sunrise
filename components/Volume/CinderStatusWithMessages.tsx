import type { ReactElement, ReactNode } from "react";
import { ResourceLink } from "@/components/resources/ResourceLink";
import { parseCinderMessageFilter } from "@/lib/openstack/cinder-message-filter";
import { cinderMessageListHref } from "@/lib/resource-detail-paths";

export function CinderStatusWithMessages({
  resourceId,
  children,
  renderLink,
}: {
  resourceId?: string;
  children: ReactNode;
  renderLink?: (link: ReactElement) => ReactNode;
}) {
  const filter = parseCinderMessageFilter(resourceId);
  if (filter?.field !== "resource_uuid") return children;

  const link = (
    <ResourceLink
      href={cinderMessageListHref(filter.value)}
      prefetch={false}
      className="text-xs text-muted-foreground hover:text-foreground"
    >
      View messages
    </ResourceLink>
  );
  return (
    <span className="inline-flex max-w-full flex-wrap items-center gap-x-3 gap-y-1">
      {children}
      {renderLink ? renderLink(link) : link}
    </span>
  );
}
