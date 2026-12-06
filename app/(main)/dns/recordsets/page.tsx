import { ChevronLeft, ChevronRight, Search } from "lucide-react";
import Form from "next/form";
import Link from "next/link";
import { unstable_rethrow } from "next/navigation";
import { Suspense } from "react";
import { z } from "zod";
import { DesignateProjectRecordsetsTable } from "@/components/Dns/DesignateTables";
import { MutationAlert } from "@/components/mutations/MutationAlert";
import { ResourceLink } from "@/components/resources/ResourceLink";
import { ServiceAvailabilityPage } from "@/components/service-landing/ServiceLanding";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Pagination,
  PaginationContent,
  PaginationItem,
} from "@/components/ui/pagination";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { loadCloudContext } from "@/lib/cloud-context";
import {
  MAX_RECORDSET_ADDRESS_LENGTH,
  recordsetLookupSchema,
  recordsetLookupStatuses,
  recordsetLookupTypes,
  recordsetPageCursorSchema,
  type RecordsetLookup,
  type RecordsetPageCursor,
  type RecordsetPageMarker,
} from "@/lib/openstack/designate-recordset-input";
import {
  DesignateRecordsetCursorError,
  lookupDesignateRecordsets,
  lookupSharedDesignateRecordsets,
  type DesignateScope,
} from "@/lib/openstack/designate-server";
import { MAX_ZONE_NAME } from "@/lib/openstack/designate-zone-input";

const recordsetsPath = "/dns/recordsets";
const zoneAccessSchema = z.enum(["owned", "shared"]).default("owned");
type ZoneAccess = z.output<typeof zoneAccessSchema>;

function recordsetsHref(
  filters: RecordsetLookup,
  zoneAccess: ZoneAccess,
  cursor?: RecordsetPageCursor,
) {
  const query = new URLSearchParams();
  if (zoneAccess === "shared") query.set("zoneAccess", zoneAccess);
  if (filters.name) query.set("name", filters.name);
  if (filters.nameMatch === "contains") query.set("nameMatch", "contains");
  if (filters.type !== "all") query.set("type", filters.type);
  if (filters.address) query.set("address", filters.address);
  if (filters.status && filters.status !== "all")
    query.set("status", filters.status);
  if (cursor) {
    query.set(cursor.direction, `${cursor.marker.zoneId}:${cursor.marker.id}`);
  }
  return query.size ? `${recordsetsPath}?${query}` : recordsetsPath;
}

function RecordsetPageUnavailable({
  filters,
  zoneAccess,
}: {
  filters: RecordsetLookup;
  zoneAccess: ZoneAccess;
}) {
  return (
    <MutationAlert variant="warning">
      This recordset page is no longer available.{" "}
      <ResourceLink href={recordsetsHref(filters, zoneAccess)} prefetch={false}>
        Back to first page
      </ResourceLink>
    </MutationAlert>
  );
}

function RecordsetPageControl({
  href,
  backwards = false,
}: {
  href?: string;
  backwards?: boolean;
}) {
  const label = backwards ? "previous" : "next";
  const ariaLabel = `Go to ${label} recordset page`;
  const content = (
    <>
      {backwards && <ChevronLeft />}
      <span className="hidden capitalize sm:inline">{label}</span>
      {!backwards && <ChevronRight />}
    </>
  );
  return href ? (
    <Link
      href={href}
      prefetch={false}
      className={buttonVariants({ variant: "ghost" })}
      aria-label={ariaLabel}
    >
      {content}
    </Link>
  ) : (
    <Button type="button" disabled variant="ghost" aria-label={ariaLabel}>
      {content}
    </Button>
  );
}

function RecordsetsPagination({
  filters,
  zoneAccess,
  previous,
  next,
}: {
  filters: RecordsetLookup;
  zoneAccess: ZoneAccess;
  previous?: RecordsetPageMarker;
  next?: RecordsetPageMarker;
}) {
  if (!previous && !next) return null;
  return (
    <Pagination aria-label="Recordset pages" className="mx-0 w-auto">
      <PaginationContent>
        <PaginationItem>
          <RecordsetPageControl
            backwards
            href={
              previous &&
              recordsetsHref(filters, zoneAccess, {
                direction: "before",
                marker: previous,
              })
            }
          />
        </PaginationItem>
        <PaginationItem>
          <RecordsetPageControl
            href={
              next &&
              recordsetsHref(filters, zoneAccess, {
                direction: "after",
                marker: next,
              })
            }
          />
        </PaginationItem>
      </PaginationContent>
    </Pagination>
  );
}

async function RecordsetResults({
  scope,
  filters,
  zoneAccess,
  cursor,
}: {
  scope: DesignateScope;
  filters: RecordsetLookup;
  zoneAccess: ZoneAccess;
  cursor?: RecordsetPageCursor;
}) {
  let result;
  try {
    result = await (zoneAccess === "shared"
      ? lookupSharedDesignateRecordsets(scope, filters, cursor)
      : lookupDesignateRecordsets(scope, filters, cursor));
  } catch (error) {
    unstable_rethrow(error);
    if (error instanceof DesignateRecordsetCursorError) {
      return (
        <RecordsetPageUnavailable filters={filters} zoneAccess={zoneAccess} />
      );
    }
    return (
      <MutationAlert>
        {zoneAccess === "shared"
          ? "Could not load recordsets in shared zones."
          : "Could not load project DNS recordsets."}
      </MutationAlert>
    );
  }
  const { recordsets, previous, next } = result;
  if (cursor && !recordsets.length) {
    return (
      <RecordsetPageUnavailable filters={filters} zoneAccess={zoneAccess} />
    );
  }
  return (
    <div className="space-y-3">
      <DesignateProjectRecordsetsTable
        recordsets={recordsets}
        zoneAccess={zoneAccess}
        showAction={filters.status === "PENDING" || filters.status === "ERROR"}
        pagination={
          <RecordsetsPagination
            filters={filters}
            zoneAccess={zoneAccess}
            previous={previous}
            next={next}
          />
        }
      />
    </div>
  );
}

export default async function ProjectRecordsetsPage({
  searchParams,
}: {
  searchParams: Promise<{
    zoneAccess?: string | string[];
    name?: string | string[];
    nameMatch?: string | string[];
    type?: string | string[];
    address?: string | string[];
    status?: string | string[];
    after?: string | string[];
    before?: string | string[];
  }>;
}) {
  const [
    { snapshot },
    { zoneAccess, name, nameMatch, type, address, status, after, before },
  ] = await Promise.all([loadCloudContext(), searchParams]);
  const { id: regionId } = snapshot.region;
  const { id: projectId } = snapshot.project;
  const service = snapshot.services.find(({ id }) => id === "dns");
  if (!regionId || !projectId || service?.status === "unavailable") {
    return (
      <ServiceAvailabilityPage
        title="Recordsets"
        description="OpenStack Designate"
        context={snapshot}
        serviceId="dns"
        resourceLabel="Designate"
      />
    );
  }

  const result = recordsetLookupSchema.safeParse({
    name,
    nameMatch,
    type,
    address,
    status,
  });
  const cursor = recordsetPageCursorSchema.safeParse({ after, before });
  const access = zoneAccessSchema.safeParse(zoneAccess);
  const selectedZoneAccess = access.data ?? "owned";
  const recordName =
    typeof name === "string" ? name.slice(0, MAX_ZONE_NAME) : "";
  const selectedNameMatch = nameMatch === "contains" ? "contains" : "exact";
  const recordAddress =
    typeof address === "string"
      ? address.slice(0, MAX_RECORDSET_ADDRESS_LENGTH)
      : "";
  const selectedType =
    recordsetLookupTypes.find((option) => option === type) ?? "all";
  const selectedStatus =
    recordsetLookupStatuses.find((option) => option === status) ?? "all";

  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-semibold">Recordsets</h1>
      <Form
        action={recordsetsPath}
        className="flex flex-wrap items-end gap-3"
        key={JSON.stringify([
          regionId,
          projectId,
          recordName,
          selectedNameMatch,
          selectedType,
          recordAddress,
          selectedStatus,
          selectedZoneAccess,
        ])}
      >
        <div className="grid w-40 max-w-full gap-1.5">
          <Label htmlFor="record-zones">Zones</Label>
          <Select name="zoneAccess" defaultValue={selectedZoneAccess}>
            <SelectTrigger id="record-zones" className="h-9">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="owned">Owned zones</SelectItem>
              <SelectItem value="shared">Shared zones</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div className="grid w-full min-w-0 gap-1.5 sm:w-80">
          <Label htmlFor="record-name">Record name</Label>
          <div className="grid min-w-0 grid-cols-[7rem_minmax(0,1fr)] items-center gap-2">
            <Select name="nameMatch" defaultValue={selectedNameMatch}>
              <SelectTrigger aria-label="Name match" className="h-9 w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="exact">Exact</SelectItem>
                <SelectItem value="contains">Contains</SelectItem>
              </SelectContent>
            </Select>
            <Input
              id="record-name"
              name="name"
              defaultValue={recordName}
              placeholder={
                selectedNameMatch === "contains" ? "www" : "www.example.org."
              }
              maxLength={MAX_ZONE_NAME}
              autoCapitalize="none"
              spellCheck={false}
            />
          </div>
        </div>
        <div className="grid w-36 max-w-full gap-1.5">
          <Label htmlFor="record-type">Type</Label>
          <Select name="type" defaultValue={selectedType}>
            <SelectTrigger id="record-type" className="h-9">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {recordsetLookupTypes.map((option) => (
                <SelectItem key={option} value={option}>
                  {option === "all" ? "All types" : option}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="grid w-full min-w-0 gap-1.5 sm:w-56">
          <Label htmlFor="record-address">IPv4 or IPv6 address</Label>
          <Input
            id="record-address"
            name="address"
            defaultValue={recordAddress}
            placeholder="192.0.2.10"
            maxLength={MAX_RECORDSET_ADDRESS_LENGTH}
            autoCapitalize="none"
            spellCheck={false}
          />
        </div>
        <div className="grid w-36 max-w-full gap-1.5">
          <Label htmlFor="record-status">Status</Label>
          <Select name="status" defaultValue={selectedStatus}>
            <SelectTrigger id="record-status" className="h-9">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {recordsetLookupStatuses.map((option) => (
                <SelectItem key={option} value={option}>
                  {option === "all"
                    ? "All statuses"
                    : option[0] + option.slice(1).toLowerCase()}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <Button type="submit">
          <Search /> Search
        </Button>
      </Form>
      {!access.success ? (
        <MutationAlert variant="warning">
          Select owned or shared zones.
        </MutationAlert>
      ) : !result.success ? (
        <MutationAlert variant="warning">
          {result.error.issues[0]?.message ?? "Invalid recordset search."}
        </MutationAlert>
      ) : !cursor.success ? (
        <RecordsetPageUnavailable
          filters={result.data}
          zoneAccess={access.data}
        />
      ) : (
        <Suspense
          key={JSON.stringify([
            regionId,
            projectId,
            access.data,
            result.data,
            cursor.data,
          ])}
          fallback={
            <p
              role="status"
              className="flex items-center gap-2 text-sm text-muted-foreground"
            >
              <Spinner /> Loading recordsets...
            </p>
          }
        >
          <RecordsetResults
            scope={{ regionId, projectId }}
            filters={result.data}
            zoneAccess={access.data}
            cursor={cursor.data}
          />
        </Suspense>
      )}
    </div>
  );
}
