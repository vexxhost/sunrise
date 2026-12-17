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
import { VolumeViewNav } from "@/components/Volume/VolumeViewNav";
import { readCinderMessage } from "@/lib/openstack/cinder-message-server";
import { parseCinderMessageFilter } from "@/lib/openstack/cinder-message-filter";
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

async function CinderMessageDetail({
  id,
  search,
}: {
  id: string | string[];
  search?: string;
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
          href={cinderMessageListHref(search)}
          className="inline-flex items-center gap-2"
        >
          <ArrowLeft className="size-4" aria-hidden />
          {search ? "Matching messages" : "All messages"}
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
            <ResourceDetailFact label="Request ID">
              {result.message.request_id ? (
                <ResourceDetailId
                  id={result.message.request_id}
                  label="Copy request ID"
                />
              ) : null}
            </ResourceDetailFact>
            <ResourceDetailFact label="Resource type">
              {cinderMessageResourceLabel(result.message.resource_type)}
            </ResourceDetailFact>
            <ResourceDetailFact label="Resource ID">
              {result.message.resource_uuid ? (
                <ResourceDetailId
                  id={result.message.resource_uuid}
                  label="Copy resource ID"
                />
              ) : null}
            </ResourceDetailFact>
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
  searchParams: Promise<{ id?: string | string[]; q?: string | string[] }>;
}) {
  const { id, q } = await searchParams;
  const filter = parseCinderMessageFilter(q);
  if (id !== undefined)
    return <CinderMessageDetail id={id} search={filter?.value} />;

  const { projectId, regionId } = await getSession();
  const search = filter?.value;
  const input = search ?? (typeof q === "string" ? q.slice(0, 64) : "");
  const invalid = filter === undefined;
  return (
    <ConfiguredService id="volume">
      <DataTableHeader resourceName="Block Storage message" actions={null} />
      <VolumeViewNav current="messages" />
      <Form
        key={input}
        action={cinderMessageListHref()}
        aria-label="Search Block Storage messages"
        role="search"
        className="mb-4 space-y-2"
      >
        <label htmlFor="cinder-message-search" className="text-sm font-medium">
          Request or resource ID
        </label>
        <div className="flex flex-wrap items-center gap-2">
          <Input
            id="cinder-message-search"
            type="search"
            name="q"
            defaultValue={input}
            className="w-full sm:w-96"
            maxLength={64}
            autoComplete="off"
            spellCheck={false}
            aria-invalid={invalid || undefined}
            aria-describedby={
              invalid ? "cinder-message-search-error" : undefined
            }
          />
          <Button type="submit" variant="outline">
            <Search aria-hidden />
            Search
          </Button>
          {search || invalid ? (
            <ResourceLink
              href={cinderMessageListHref()}
              className="inline-flex min-h-9 items-center px-2 text-sm"
            >
              Clear search
            </ResourceLink>
          ) : null}
        </div>
        {invalid ? (
          <p
            id="cinder-message-search-error"
            role="alert"
            className="text-sm text-status-danger"
          >
            Enter a resource UUID or a request ID beginning with req-.
          </p>
        ) : null}
      </Form>
      {projectId && regionId && !invalid ? (
        <CinderMessagesClient
          key={JSON.stringify([regionId, projectId, search])}
          projectId={projectId}
          regionId={regionId}
          search={search}
        />
      ) : !invalid ? (
        <p className="text-sm text-muted-foreground">
          Select a project and region to view messages.
        </p>
      ) : null}
    </ConfiguredService>
  );
}
