"use client";

import { useMemo, useRef, useState } from "react";
import {
  ChevronDown,
  CircleAlert,
  Container,
  FolderTree,
  Gauge,
  HardDrive,
  Network,
  Search,
  Server,
  Waypoints,
  Vault,
  X,
} from "lucide-react";

import { QuotaTable, quotaStateLabels } from "@/components/quotas/QuotaTable";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@/components/ui/input-group";
import type {
  OverviewService,
  OverviewServiceId,
} from "@/lib/openstack/overview";
import {
  buildQuotaRows,
  filterQuotaRows,
  isAttentionLevel,
  type QuotaStatusFilter,
} from "@/lib/openstack/quota-view";

const serviceIcons = {
  compute: Server,
  storage: HardDrive,
  network: Network,
  "shared-file-system": FolderTree,
  "container-infra": Container,
  "load-balancing": Waypoints,
  "key-manager": Vault,
} satisfies Record<OverviewServiceId, typeof Server>;

const reportingLabels: Record<OverviewService["status"], string> = {
  available: "Available",
  forbidden: "Permission required",
  unavailable: "Unavailable",
  error: "Not reporting",
};

type FilterOption<Value extends string> = { value: Value; label: string };

const statusOptions: FilterOption<QuotaStatusFilter>[] = [
  { value: "all", label: "All states" },
  { value: "attention", label: "Needs attention" },
  { value: "critical", label: quotaStateLabels.critical },
  { value: "warning", label: quotaStateLabels.warning },
  { value: "normal", label: quotaStateLabels.normal },
  { value: "disabled", label: quotaStateLabels.disabled },
  { value: "unlimited", label: quotaStateLabels.unlimited },
];

function QuotaFilter<Value extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: Value;
  options: FilterOption<Value>[];
  onChange: (value: Value) => void;
}) {
  const selectedLabel = options.find((option) => option.value === value)?.label;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="outline"
          aria-label={`${label}: ${selectedLabel ?? value}`}
          className="h-auto min-h-9 w-full min-w-0 justify-between gap-1 text-left whitespace-normal wrap-anywhere has-[>svg]:px-2"
        >
          <span className="min-w-0">{selectedLabel ?? value}</span>
          <ChevronDown className="size-3 text-muted-foreground" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="min-w-44">
        <DropdownMenuLabel>{label}</DropdownMenuLabel>
        <DropdownMenuRadioGroup
          value={value}
          onValueChange={(next) => {
            const option = options.find(
              (candidate) => candidate.value === next,
            );
            if (option) onChange(option.value);
          }}
        >
          {options.map((option) => (
            <DropdownMenuRadioItem key={option.value} value={option.value}>
              {option.label}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function ServiceAvailability({ service }: { service: OverviewService }) {
  const Icon = serviceIcons[service.id];
  const available = service.status === "available";
  const count = service.metrics.length;

  return (
    <div className="flex min-w-0 items-start gap-3 px-3 py-3">
      <Icon
        className="mt-0.5 size-4 shrink-0 text-muted-foreground"
        aria-hidden="true"
      />
      <div className="min-w-0 flex-1 wrap-anywhere">
        <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
          <h3 className="text-sm font-medium">{service.label}</h3>
          <Badge variant={available ? "secondary" : "outline"}>
            {reportingLabels[service.status]}
          </Badge>
        </div>
        <p className="mt-1 text-xs text-muted-foreground">
          {available
            ? `${count} ${count === 1 ? "quota" : "quotas"} reported`
            : service.message}
        </p>
      </div>
    </div>
  );
}

export function QuotaExplorer({ services }: { services: OverviewService[] }) {
  const search = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [serviceFilter, setServiceFilter] = useState<"all" | OverviewServiceId>(
    "all",
  );
  const [statusFilter, setStatusFilter] = useState<QuotaStatusFilter>("all");
  const rows = useMemo(() => buildQuotaRows(services), [services]);
  const filteredRows = useMemo(
    () =>
      filterQuotaRows(rows, {
        query,
        service: serviceFilter,
        status: statusFilter,
      }),
    [query, rows, serviceFilter, statusFilter],
  );
  const serviceOptions: FilterOption<"all" | OverviewServiceId>[] = [
    { value: "all", label: "All services" },
    ...services.map(({ id, label }) => ({ value: id, label })),
  ];
  const attentionCount = rows.filter((row) =>
    isAttentionLevel(row.level),
  ).length;
  const activeFilters =
    query.trim() !== "" || serviceFilter !== "all" || statusFilter !== "all";

  const clearFilters = () => {
    setQuery("");
    setServiceFilter("all");
    setStatusFilter("all");
    search.current?.focus();
  };

  return (
    <div className="space-y-9">
      <section aria-labelledby="quota-table-heading" className="space-y-3">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h2 id="quota-table-heading" className="text-sm font-semibold">
              Project quotas
            </h2>
            <p className="mt-1 text-sm text-muted-foreground" role="status">
              {filteredRows.length} of {rows.length} quotas shown
            </p>
          </div>
          {attentionCount > 0 ? (
            <Badge
              variant="outline"
              className="border-status-warning-border bg-status-warning-soft text-status-warning"
            >
              <CircleAlert />
              {attentionCount} need attention
            </Badge>
          ) : null}
        </div>

        <div className="@container/quota-filters border-y bg-muted/20 p-3">
          <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] items-start gap-2 @min-[40rem]/quota-filters:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_minmax(0,1fr)_auto]">
            <InputGroup className="col-span-full w-full bg-background @min-[40rem]/quota-filters:col-span-1">
              <InputGroupAddon>
                <Search />
              </InputGroupAddon>
              <InputGroupInput
                ref={search}
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Search quotas"
                aria-label="Search quotas"
              />
            </InputGroup>
            <QuotaFilter
              label="Service"
              value={serviceFilter}
              options={serviceOptions}
              onChange={setServiceFilter}
            />
            <QuotaFilter
              label="Quota state"
              value={statusFilter}
              options={statusOptions}
              onChange={setStatusFilter}
            />
            <Button
              type="button"
              variant="ghost"
              size="icon"
              disabled={!activeFilters}
              onClick={clearFilters}
              aria-label="Clear quota filters"
              title="Clear quota filters"
            >
              <X />
            </Button>
          </div>
        </div>

        {filteredRows.length > 0 ? (
          <QuotaTable rows={filteredRows} />
        ) : (
          <Empty className="min-h-72 rounded-md border">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <Gauge />
              </EmptyMedia>
              <EmptyTitle>
                {rows.length === 0
                  ? "No project quotas available"
                  : "No matching quotas"}
              </EmptyTitle>
              <EmptyDescription>
                {rows.length === 0
                  ? "No quota metrics are available for the current project and region."
                  : "No quotas match the current search and filters."}
              </EmptyDescription>
            </EmptyHeader>
            {activeFilters ? (
              <EmptyContent>
                <Button variant="outline" onClick={clearFilters}>
                  Clear filters
                </Button>
              </EmptyContent>
            ) : null}
          </Empty>
        )}
      </section>

      <section aria-labelledby="quota-services-heading" className="space-y-3">
        <h2 id="quota-services-heading" className="text-sm font-semibold">
          Reporting services
        </h2>
        <div className="grid grid-cols-1 divide-y overflow-hidden rounded-md border md:grid-cols-2 md:divide-y-0 md:gap-px md:bg-border md:[&>*:last-child:nth-child(odd)]:col-span-full [&>*]:bg-background">
          {services.length ? (
            services.map((service) => (
              <ServiceAvailability key={service.id} service={service} />
            ))
          ) : (
            <p className="px-3 py-3 text-sm text-muted-foreground">
              No services are configured to report quotas in this region.
            </p>
          )}
        </div>
      </section>
    </div>
  );
}
