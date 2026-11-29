"use client";

import {
  CompactResourceTagList,
  ResourceTagBadge,
  type ResourceTagItem,
} from "@/components/resources/ResourceTagBadge";
import {
  novaTagFilterError,
  novaTagFilterHref,
} from "@/lib/openstack/nova-tag-filters";
import { formatNovaTag } from "@/lib/openstack/nova-tags";

function instanceTagItem(tag: string): ResourceTagItem {
  const label = formatNovaTag(tag);
  const filter = { mode: "all", tags: [tag] } as const;
  if (novaTagFilterError(filter)) {
    return {
      label,
      title:
        "This tag cannot be represented exactly in an instance list filter.",
    };
  }
  return {
    label,
    link: {
      href: novaTagFilterHref("/compute/instances", filter),
      label: `Show instances tagged ${label}`,
    },
  };
}

export function InstanceResourceTag({
  className,
  tag,
  truncate = false,
}: {
  className?: string;
  tag: string;
  truncate?: boolean;
}) {
  return (
    <ResourceTagBadge
      item={instanceTagItem(tag)}
      className={className}
      truncate={truncate}
    />
  );
}

export function InstanceResourceTagList({
  tags,
  visibleCount = 2,
}: {
  tags: string[];
  visibleCount?: number;
}) {
  return (
    <CompactResourceTagList
      items={tags.map(instanceTagItem)}
      visibleCount={visibleCount}
      description="Select a tag to show matching instances."
    />
  );
}
