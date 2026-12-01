import { Search } from "lucide-react";
import Form from "next/form";
import { unstable_rethrow } from "next/navigation";
import { Suspense } from "react";
import { DesignateProjectRecordsetsTable } from "@/components/Dns/DesignateTables";
import { MutationAlert } from "@/components/mutations/MutationAlert";
import { ServiceAvailabilityPage } from "@/components/service-landing/ServiceLanding";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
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
  recordsetLookupSchema,
  recordsetLookupTypes,
  type RecordsetLookup,
} from "@/lib/openstack/designate-recordset-input";
import {
  lookupDesignateRecordsets,
  type DesignateScope,
} from "@/lib/openstack/designate-server";
import { MAX_ZONE_NAME } from "@/lib/openstack/designate-zone-input";

async function RecordsetResults({
  scope,
  filters,
}: {
  scope: DesignateScope;
  filters: RecordsetLookup;
}) {
  let result;
  try {
    result = await lookupDesignateRecordsets(scope, filters);
  } catch (error) {
    unstable_rethrow(error);
    return (
      <MutationAlert>Could not load project DNS recordsets.</MutationAlert>
    );
  }
  const { recordsets, truncated, limit } = result;
  return (
    <div className="space-y-3">
      {truncated && (
        <MutationAlert variant="warning">
          Only the first {limit} results from Designate were checked.
        </MutationAlert>
      )}
      <DesignateProjectRecordsetsTable recordsets={recordsets} />
    </div>
  );
}

export default async function ProjectRecordsetsPage({
  searchParams,
}: {
  searchParams: Promise<{ name?: string | string[]; type?: string | string[] }>;
}) {
  const [{ snapshot }, { name, type }] = await Promise.all([
    loadCloudContext(),
    searchParams,
  ]);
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

  const result = recordsetLookupSchema.safeParse({ name, type });
  const recordName =
    typeof name === "string" ? name.slice(0, MAX_ZONE_NAME) : "";
  const selectedType =
    recordsetLookupTypes.find((option) => option === type) ?? "all";

  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-semibold">Recordsets</h1>
      <Form
        action="/dns/recordsets"
        className="flex flex-wrap items-end gap-3"
        key={JSON.stringify([regionId, projectId, recordName, selectedType])}
      >
        <div className="w-full space-y-1.5 sm:w-80">
          <Label htmlFor="record-name">Full record name</Label>
          <Input
            id="record-name"
            name="name"
            defaultValue={recordName}
            placeholder="www.example.org."
            maxLength={MAX_ZONE_NAME}
            autoCapitalize="none"
            spellCheck={false}
          />
        </div>
        <div className="w-36 space-y-1.5">
          <Label htmlFor="record-type">Type</Label>
          <Select name="type" defaultValue={selectedType}>
            <SelectTrigger id="record-type">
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
        <Button type="submit">
          <Search /> Search
        </Button>
      </Form>
      {result.success ? (
        <Suspense
          key={JSON.stringify([regionId, projectId, result.data])}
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
          />
        </Suspense>
      ) : (
        <MutationAlert variant="warning">
          {result.error.issues[0]?.message ?? "Invalid recordset search."}
        </MutationAlert>
      )}
    </div>
  );
}
