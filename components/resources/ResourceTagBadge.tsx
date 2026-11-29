"use client";

import { useState } from "react";
import Link from "next/link";
import { ListFilter } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { cn } from "@/lib/utils";

export type ResourceTagItem = {
  label: string;
  link?: { href: string; label: string };
  title?: string;
};

export function ResourceTagBadge({
  item,
  className,
  onNavigate,
  truncate = false,
}: {
  item: ResourceTagItem;
  className?: string;
  onNavigate?: () => void;
  truncate?: boolean;
}) {
  const content = (
    <span
      className={cn(
        "min-w-0 font-mono",
        truncate ? "truncate" : "break-all whitespace-pre-wrap",
      )}
    >
      {item.label}
    </span>
  );
  const badgeClassName = cn("max-w-full", className);
  if (!item.link) {
    return (
      <Badge
        variant="secondary"
        className={badgeClassName}
        title={item.title ?? item.label}
      >
        {content}
      </Badge>
    );
  }

  return (
    <Badge asChild variant="secondary" className={badgeClassName}>
      <Link
        href={item.link.href}
        aria-label={item.link.label}
        title={item.link.label}
        prefetch={false}
        onNavigate={onNavigate}
      >
        <ListFilter aria-hidden="true" className="shrink-0" />
        {content}
      </Link>
    </Badge>
  );
}

export function CompactResourceTagList({
  description,
  items,
  visibleCount = 2,
}: {
  description?: string;
  items: ResourceTagItem[];
  visibleCount?: number;
}) {
  const [open, setOpen] = useState(false);
  const visible = items.slice(0, visibleCount);
  const additional = items.slice(visibleCount);

  return (
    <div className="flex max-w-64 flex-wrap gap-1">
      {visible.map((item, index) => (
        <ResourceTagBadge
          key={`${index}-${item.label}`}
          item={item}
          className="max-w-48"
          truncate
        />
      ))}
      {additional.length ? (
        <Popover open={open} onOpenChange={setOpen}>
          <PopoverTrigger asChild>
            <Badge
              asChild
              variant="outline"
              className="cursor-pointer hover:bg-accent hover:text-accent-foreground"
            >
              <button
                type="button"
                aria-label={`Show ${additional.length} more ${additional.length === 1 ? "tag" : "tags"}`}
              >
                +{additional.length}
              </button>
            </Badge>
          </PopoverTrigger>
          <PopoverContent
            align="start"
            className="w-[min(24rem,calc(100vw-2rem))] space-y-3"
            aria-label="Additional tags"
          >
            <div>
              <p className="text-sm font-medium">Additional tags</p>
              {description ? (
                <p className="text-xs text-muted-foreground">{description}</p>
              ) : null}
            </div>
            <div className="flex max-h-56 flex-wrap gap-2 overflow-y-auto p-1">
              {additional.map((item, index) => (
                <ResourceTagBadge
                  key={`${index}-${item.label}`}
                  item={item}
                  onNavigate={() => setOpen(false)}
                />
              ))}
            </div>
          </PopoverContent>
        </Popover>
      ) : null}
    </div>
  );
}
