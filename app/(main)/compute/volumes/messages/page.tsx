import Form from "next/form";
import { ArrowLeft, Search } from "lucide-react";
import { DataTableHeader } from "@/components/DataTable/Header";
import {
  ResourceDetailFact,
  ResourceDetailId,
} from "@/components/resources/ResourceDetailSections";
import { ResourceLink } from "@/components/resources/ResourceLink";
import { ResourceStatusBadge } from "@/components/resources/ResourceStatusBadge";
import { ConfiguredService } from "@/components/services/ServiceGuards";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { VolumeViewNav } from "@/components/Volume/VolumeViewNav";
import { readCinderMessage } from "@/lib/openstack/cinder-message-server";
import {
  cinderMessageResourceTypes,
  parseCinderMessageFilter,
  parseCinderMessageResourceType,
  type CinderMessageFilter,
  type CinderMessageResourceType,
} from "@/lib/openstack/cinder-message-filter";
import { cinderMessageResourceLabel } from "@/lib/openstack/storage-status";
import { formatUtcTimestamp } from "@/lib/openstack/time";
import { cinderMessageListHref } from "@/lib/resource-detail-paths";
import { getSession } from "@/lib/session";
import { CinderMessagesClient } from "./CinderMessagesClient";

const messageStates = {
  invalid: "This Block Storage message link is invalid.",
  missing: "This message is no longer available in this project.",
  forbidden: "Your current role does not have permission to view this message.",
  unavailable: "Could not load this Block Storage message. Try again shortly.",
};

function MessageCorrelation({
  field,
  value,
  search,
  resourceType,
}: {
  field: CinderMessageFilter["field"];
  value?: string | null;
  search?: string;
  resourceType: CinderMessageResourceType | null;
}) {
  const parsed = parseCinderMessageFilter(value);
  const request = field === "request_id";
  const label = request ? "Request ID" : "Resource ID";
  return (
    <ResourceDetailFact
      label={label}
      detail={parsed?.field === field && (parsed.value !== search || resourceType) ? (
        <ResourceLink href={cinderMessageListHref(parsed.value)} prefetch={false}>
          {request ? "Messages for this request" : "Messages for this resource"}
        </ResourceLink>
      ) : null}
    >
      {value ? <ResourceDetailId id={value} label={request ? "Copy request ID" : "Copy resource ID"} /> : null}
    </ResourceDetailFact>
  );
}

async function CinderMessageDetail({
  id,
  search,
  resourceType,
}: {
  id: string | string[];
  search?: string;
  resourceType: CinderMessageResourceType | null;
}) {
  const result = await readCinderMessage(id);
  const message = result.status === "available" ? result.message : null;
  const level = message?.message_level?.trim().toUpperCase();

  return (
    <div className="max-w-screen-xl space-y-4">
      <nav
        aria-label="Message navigation"
        className="flex flex-wrap gap-x-4 gap-y-2 text-sm"
      >
        <ResourceLink
          href={cinderMessageListHref(search, resourceType)}
          prefetch={false}
          className="inline-flex items-center gap-2"
        >
          <ArrowLeft className="size-4" aria-hidden />
          {search || resourceType ? "Matching messages" : "All messages"}
        </ResourceLink>
        <ResourceLink href="/" className="text-muted-foreground">
          Project overview
        </ResourceLink>
      </nav>
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-2xl font-semibold">Block Storage message</h1>
        {level ? (
          <ResourceStatusBadge
            label={level === "ERROR" ? "Error" : level}
            variant={level === "ERROR" ? "destructive" : "outline"}
          />
        ) : null}
      </div>
      {result.status !== "available" ? (
        <p role="alert" className="border-y py-4 text-sm">
          {messageStates[result.status]}
        </p>
      ) : (
        <>
          <p className="border-t pt-4 text-sm whitespace-pre-wrap wrap-anywhere">
            {result.message.user_message?.trim() ||
              "No error details were reported."}
          </p>
          <dl className="grid gap-4 border-y py-4 sm:grid-cols-2">
            <ResourceDetailFact label="Message ID">
              <ResourceDetailId
                id={result.message.id}
                label="Copy message ID"
              />
            </ResourceDetailFact>
            <MessageCorrelation
              field="request_id"
              value={result.message.request_id}
              search={search}
              resourceType={resourceType}
            />
            <ResourceDetailFact label="Resource type">
              {cinderMessageResourceLabel(result.message.resource_type)}
            </ResourceDetailFact>
            <MessageCorrelation
              field="resource_uuid"
              value={result.message.resource_uuid}
              search={search}
              resourceType={resourceType}
            />
            <ResourceDetailFact label="Event ID">
              {result.message.event_id}
            </ResourceDetailFact>
            <ResourceDetailFact label="Created">
              {formatUtcTimestamp(result.message.created_at)}
            </ResourceDetailFact>
            {result.message.guaranteed_until ? (
              <ResourceDetailFact label="Guaranteed until">
                {formatUtcTimestamp(result.message.guaranteed_until)}
              </ResourceDetailFact>
            ) : null}
          </dl>
        </>
      )}
    </div>
  );
}

export default async function CinderMessagesPage({
  searchParams,
}: {
  searchParams: Promise<{ id?: string | string[]; q?: string | string[]; type?: string | string[] }>;
}) {
  const { id, q, type } = await searchParams;
  const filter = parseCinderMessageFilter(q);
  const resourceType = parseCinderMessageResourceType(type);
  if (id !== undefined)
    return <CinderMessageDetail id={id} search={filter?.value} resourceType={resourceType ?? null} />;

  const { projectId, regionId } = await getSession();
  const search = filter?.value;
  const input = search ?? (typeof q === "string" ? q.slice(0, 64) : "");
  const invalidId = filter === undefined;
  const invalidType = resourceType === undefined;
  const invalid = invalidId || invalidType;
  return (
    <ConfiguredService id="volume">
      <DataTableHeader resourceName="Block Storage message" actions={null} />
      <VolumeViewNav current="messages" />
      <Form
        key={JSON.stringify([input, resourceType])}
        action={cinderMessageListHref()}
        aria-label="Search Block Storage messages"
        role="search"
        className="mb-4 space-y-2"
      >
        <div className="flex flex-wrap items-end gap-2">
          <div className="grid w-full gap-1.5 sm:w-96">
            <Label htmlFor="cinder-message-search">Request or resource ID</Label>
            <Input
              id="cinder-message-search"
              type="search"
              name="q"
              defaultValue={input}
              maxLength={64}
              autoComplete="off"
              spellCheck={false}
              aria-invalid={invalidId || undefined}
              aria-describedby={invalidId ? "cinder-message-search-error" : undefined}
            />
          </div>
          <div className="grid w-44 max-w-full gap-1.5">
            <Label htmlFor="cinder-message-type">Resource type</Label>
            <Select name="type" defaultValue={resourceType ?? "all"}>
              <SelectTrigger
                id="cinder-message-type"
                className="h-9 w-full"
                aria-invalid={invalidType || undefined}
                aria-describedby={invalidType ? "cinder-message-type-error" : undefined}
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All types</SelectItem>
                {cinderMessageResourceTypes.map((option) => (
                  <SelectItem value={option} key={option}>
                    {cinderMessageResourceLabel(option)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <Button type="submit" variant="outline">
            <Search aria-hidden />
            Search
          </Button>
          {search || resourceType || invalid ? (
            <ResourceLink
              href={cinderMessageListHref()}
              className="inline-flex min-h-9 items-center px-2 text-sm"
            >
              {resourceType || invalidType ? "Clear filters" : "Clear search"}
            </ResourceLink>
          ) : null}
        </div>
        {invalidId ? (
          <p
            id="cinder-message-search-error"
            role="alert"
            className="text-sm text-status-danger"
          >
            Enter a resource UUID or a request ID beginning with req-.
          </p>
        ) : null}
        {invalidType ? (
          <p id="cinder-message-type-error" role="alert" className="text-sm text-status-danger">
            Select a valid resource type.
          </p>
        ) : null}
      </Form>
      {projectId && regionId && !invalid ? (
        <CinderMessagesClient
          key={JSON.stringify([regionId, projectId, search, resourceType])}
          projectId={projectId}
          regionId={regionId}
          search={search}
          resourceType={resourceType}
        />
      ) : !invalid ? (
        <p className="text-sm text-muted-foreground">
          Select a project and region to view messages.
        </p>
      ) : null}
    </ConfiguredService>
  );
}
