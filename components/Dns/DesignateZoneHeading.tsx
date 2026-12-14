"use client";

import { useFocusOnFragment } from "@/hooks/useFocusOnFragment";
import { DNS_ZONE_HEADING_ID } from "@/lib/resource-detail-paths";

export function DesignateZoneHeading({ name }: { name: string }) {
  const heading = useFocusOnFragment<HTMLHeadingElement>(DNS_ZONE_HEADING_ID);
  return (
    <h1
      ref={heading}
      id={DNS_ZONE_HEADING_ID}
      tabIndex={-1}
      className="min-w-0 scroll-mt-24 break-words text-2xl font-semibold [overflow-wrap:anywhere]"
    >
      {name}
    </h1>
  );
}
