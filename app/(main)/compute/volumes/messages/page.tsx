import { ArrowLeft } from "lucide-react";
import {
  ResourceDetailFact,
  ResourceDetailId,
} from "@/components/resources/ResourceDetailSections";
import { ResourceLink } from "@/components/resources/ResourceLink";
import { ResourceStatusBadge } from "@/components/resources/ResourceStatusBadge";
import { readCinderMessage } from "@/lib/openstack/cinder-message-server";
import { cinderMessageResourceLabel } from "@/lib/openstack/cinder-messages";
import { formatUtcTimestamp } from "@/lib/openstack/time";

const messageStates = {
  invalid: "This Block Storage message link is invalid.",
  missing: "This message is no longer available in this project.",
  forbidden: "Your current role does not have permission to view this message.",
  unavailable: "Could not load this Block Storage message. Try again shortly.",
};

export default async function CinderMessagePage({
  searchParams,
}: {
  searchParams: Promise<{ id?: string | string[] }>;
}) {
  const { id } = await searchParams;
  const result = await readCinderMessage(id);
  const message = result.status === "available" ? result.message : null;
  const level = message?.message_level?.trim().toUpperCase();

  return (
    <div className="max-w-screen-xl space-y-4">
      <ResourceLink
        href="/"
        className="inline-flex items-center gap-2 text-sm text-muted-foreground"
      >
        <ArrowLeft className="size-4" aria-hidden />
        Project overview
      </ResourceLink>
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
