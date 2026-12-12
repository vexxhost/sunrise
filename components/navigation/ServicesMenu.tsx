"use client";

import { useState, type ComponentType } from "react";
import {
  ChevronRight,
  Container,
  Database,
  FolderTree,
  Globe,
  KeyRound,
  Layers,
  LayoutGrid,
  Network,
  Server,
  Vault,
} from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useCloudContext } from "@/components/cloud/CloudContext";
import { Badge } from "@/components/ui/badge";
import { Popover, PopoverTrigger } from "@/components/ui/popover";
import type {
  ServiceDirectoryId,
  ServiceDirectoryItem,
} from "@/lib/openstack/service-directory";
import { cn } from "@/lib/utils";
import { HeaderControl, HeaderPopover, headerMenuRowClass, headerMenuTitleClass } from "./HeaderMenu";

const serviceIcons: Record<
  ServiceDirectoryId,
  ComponentType<{ className?: string }>
> = {
  compute: Server,
  networking: Network,
  kubernetes: Container,
  "object-storage": Database,
  identity: KeyRound,
  orchestration: Layers,
  dns: Globe,
  "shared-file-system": FolderTree,
  "key-manager": Vault,
};

const servicePathPrefixes: Record<ServiceDirectoryId, string> = {
  compute: "/compute",
  networking: "/networking",
  kubernetes: "/kubernetes",
  "object-storage": "/object-storage",
  identity: "/identity",
  orchestration: "/orchestration",
  dns: "/dns",
  "shared-file-system": "/shared-file-systems",
  "key-manager": "/key-manager",
};

function ServiceItem({
  service,
  active,
  onNavigate,
}: {
  service: ServiceDirectoryItem;
  active: boolean;
  onNavigate: () => void;
}) {
  const Icon = serviceIcons[service.id];
  const unavailable = service.status === "unavailable";
  const content = (
    <>
      <span
        className={cn(
          "mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-md border bg-background text-muted-foreground",
          active && !unavailable && "border-primary/40 text-primary",
        )}
      >
        <Icon className="size-4" aria-hidden="true" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex items-center justify-between gap-2">
          <span className="truncate font-medium text-foreground">
            {service.label}
          </span>
          {unavailable ? (
            <Badge variant="outline" className="text-muted-foreground">
              Unavailable
            </Badge>
          ) : active ? (
            <Badge variant="secondary">Current</Badge>
          ) : service.status === "unknown" ? (
            <Badge variant="outline" className="text-muted-foreground">
              Unknown
            </Badge>
          ) : (
            <ChevronRight
              className="size-4 shrink-0 text-muted-foreground"
              aria-hidden="true"
            />
          )}
        </span>
        <span className="mt-0.5 block text-xs leading-5 text-muted-foreground">
          {service.description}
        </span>
      </span>
    </>
  );

  if (unavailable) {
    return (
      <li>
        <div
          className="flex min-h-20 items-start gap-3 rounded-md p-3 opacity-60"
          aria-disabled="true"
          title={service.message}
        >
          {content}
        </div>
      </li>
    );
  }

  return (
    <li>
      <Link
        href={service.href}
        onNavigate={onNavigate}
        aria-current={active ? "location" : undefined}
        className={cn(headerMenuRowClass, "min-h-20 items-start gap-3 p-3")}
        title={service.message}
      >
        {content}
      </Link>
    </li>
  );
}

export function ServicesMenu() {
  const { services } = useCloudContext();
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const availableCount = services.filter(
    ({ status }) => status === "available",
  ).length;
  const availabilityKnown = services.every(
    ({ status }) => status !== "unknown",
  );

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <HeaderControl aria-label="Services" title="Services">
          <LayoutGrid className="size-4" aria-hidden="true" />
        </HeaderControl>
      </PopoverTrigger>
      <HeaderPopover aria-label="Services" align="start" className="w-[34rem]">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b px-3 py-2.5">
          <h2 className={headerMenuTitleClass}>Services</h2>
          <Badge variant="outline" className="text-muted-foreground">
            {availabilityKnown ? `${availableCount} of ${services.length} available` : "Availability unknown"}
          </Badge>
        </div>
        <nav aria-label="Service directory">
          <ul className="grid grid-cols-1 gap-1 p-1 sm:grid-cols-2">
            {services.map((service) => (
              <ServiceItem key={service.id} service={service}
                active={pathname.startsWith(servicePathPrefixes[service.id])}
                onNavigate={() => setOpen(false)}
              />
            ))}
          </ul>
        </nav>
      </HeaderPopover>
    </Popover>
  );
}
