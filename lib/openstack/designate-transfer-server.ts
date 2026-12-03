import "server-only";

import { z } from "zod";
import { guardMutationContext } from "@/lib/mutation-context";
import { mutationFailure, type MutationResult } from "@/lib/mutations";
import { zoneShareProjectId } from "@/lib/openstack/designate-share-input";
import {
  designatePreflightFailure,
  readDesignateCollection,
  readOwnedZone,
  resolveDesignate,
  type DesignateScope,
} from "@/lib/openstack/designate-server";
import {
  transferId,
  transferKey,
  zoneTransferMutationSchema,
} from "@/lib/openstack/designate-transfer-input";
import { canChangePrimaryZone } from "@/lib/openstack/designate-zone-input";
import { executeOpenStackMutation } from "@/lib/openstack/mutations";
import {
  OpenStackPayloadError,
  OpenStackRequestError,
} from "@/lib/openstack/request";
import { normalizeProjectId } from "@/lib/session";

const requestsPath = "/v2/zones/tasks/transfer_requests";
const acceptsPath = "/v2/zones/tasks/transfer_accepts";
const summarySchema = z.object({
  id: transferId,
  zone_id: transferId,
  zone_name: z.string().min(1),
  project_id: zoneShareProjectId,
  target_project_id: zoneShareProjectId.nullish(),
  status: z.string(),
  created_at: z.string().nullish(),
});
const pageSchema = z.object({
  transfer_requests: z.array(summarySchema),
  links: z.object({ next: z.string().min(1).nullish() }).nullish(),
});
const acceptedSchema = z.object({
  zone_id: transferId,
  zone_transfer_request_id: transferId,
  project_id: zoneShareProjectId,
});

export type DesignateZoneTransfer = z.output<typeof summarySchema>;
type Connection = Awaited<ReturnType<typeof resolveDesignate>>;

function isTargetedOffer(offer: DesignateZoneTransfer) {
  return (
    offer.status === "ACTIVE" &&
    !!offer.target_project_id &&
    offer.target_project_id !== offer.project_id
  );
}

export async function listDesignateZoneTransfers(scope: DesignateScope) {
  const { read } = await resolveDesignate(scope);
  const projectId = normalizeProjectId(scope.projectId);
  return readDesignateCollection(read, requestsPath, (payload) => {
    const { transfer_requests, links } = pageSchema.parse(payload);
    // Scoped admin tokens can see other projects' offers and keys in Designate.
    return {
      items: transfer_requests.filter(
        (offer) =>
          isTargetedOffer(offer) &&
          (offer.project_id === projectId ||
            offer.target_project_id === projectId),
      ),
      next: links?.next,
    };
  });
}

async function readTransfer(
  connection: Connection,
  requestId: string,
  projectId: string,
  side: "owner" | "recipient",
) {
  const path = `${requestsPath}/${requestId}`;
  const payload = await connection.read(path);
  const offer = summarySchema.parse(payload);
  if (
    offer.id !== requestId ||
    !isTargetedOffer(offer) ||
    projectId !==
      (side === "owner" ? offer.project_id : offer.target_project_id)
  ) {
    throw new OpenStackRequestError(404, "DNS zone transfer not found");
  }
  return { path, offer, payload };
}

export async function getDesignateZoneTransferKey(
  scope: DesignateScope,
  requestId: string,
) {
  const id = transferId.safeParse(requestId);
  if (!id.success)
    throw new OpenStackRequestError(404, "DNS zone transfer not found");
  const connection = await resolveDesignate(scope);
  const { offer, payload } = await readTransfer(
    connection,
    id.data,
    normalizeProjectId(scope.projectId),
    "owner",
  );
  await readOwnedZone(connection.read, scope, offer.zone_id);
  return z.object({ key: transferKey }).parse(payload).key;
}

const transferOperations = {
  offer: ["POST", "start this zone transfer", "Transfer request created."],
  accept: ["POST", "accept this DNS zone", "Zone ownership transferred."],
  cancel: [
    "DELETE",
    "cancel this transfer request",
    "Transfer request canceled.",
  ],
} as const;

export async function mutateDesignateZoneTransfer(
  expected: DesignateScope,
  input: unknown,
): Promise<MutationResult<{ zoneId: string } | null>> {
  const guarded = await guardMutationContext(expected);
  if (!guarded.ok) return guarded.result;
  const scope = {
    ...guarded.context.scope,
    regionId: guarded.context.scope.regionId!,
  };
  const projectId = normalizeProjectId(scope.projectId);
  const parsed = zoneTransferMutationSchema.safeParse(input);
  const invalid = (message: string) =>
    mutationFailure(
      { code: "validation-failed", message, retryable: false },
      scope,
    );
  if (!parsed.success)
    return invalid("Enter a valid zone, target project, or transfer key.");
  const change = parsed.data;
  const [method, actionLabel, successMessage] =
    transferOperations[change.operation];
  if (change.operation === "offer" && change.targetProjectId === projectId)
    return invalid("Select a project other than the zone owner.");

  let connection: Connection;
  let zoneId: string;
  let path: string;
  let body: Record<string, string> | undefined;
  try {
    connection = await resolveDesignate(scope);
    if (change.operation === "offer") {
      zoneId = change.zoneId;
      const { zone } = await readOwnedZone(connection.read, scope, zoneId);
      if (!canChangePrimaryZone(zone, "update"))
        return invalid(
          "A transfer can only be started for an active primary zone.",
        );
      path = `/v2/zones/${zoneId}/tasks/transfer_requests`;
      body = { target_project_id: change.targetProjectId };
    } else {
      const accept = change.operation === "accept";
      const transfer = await readTransfer(
        connection,
        change.requestId,
        projectId,
        accept ? "recipient" : "owner",
      );
      zoneId = transfer.offer.zone_id;
      if (accept) {
        path = acceptsPath;
        body = { key: change.key, zone_transfer_request_id: change.requestId };
      } else {
        await readOwnedZone(connection.read, scope, zoneId);
        path = transfer.path;
      }
    }
  } catch (error) {
    return designatePreflightFailure(error, actionLabel, scope);
  }

  const result = await executeOpenStackMutation({
    scope,
    serviceName: "designate",
    serviceType: "dns",
    endpointOverride: connection.endpoint,
    path: connection.path(path),
    method,
    actionLabel,
    body,
    invalidates: ["/dns/transfers", "/dns/zones", `/dns/zones/${zoneId}`],
    successMessage,
    transform: (payload) => {
      if (change.operation === "offer") {
        const offer = summarySchema.parse(payload);
        if (
          offer.zone_id !== zoneId ||
          offer.project_id !== projectId ||
          offer.target_project_id !== change.targetProjectId ||
          !isTargetedOffer(offer)
        )
          throw new OpenStackPayloadError(
            "Designate returned a different transfer request",
          );
      }
      if (change.operation === "accept") {
        const accepted = acceptedSchema.parse(payload);
        if (
          accepted.zone_id !== zoneId ||
          accepted.zone_transfer_request_id !== change.requestId ||
          accepted.project_id !== projectId
        )
          throw new OpenStackPayloadError(
            "Designate returned a different transfer acceptance",
          );
        return { zoneId };
      }
      return null;
    },
  });
  if (
    !result.ok &&
    change.operation === "accept" &&
    [400, 409, 422].includes(result.error.status ?? 0)
  ) {
    return mutationFailure(
      {
        ...result.error,
        message:
          "Could not accept this transfer. Check the transfer key and refresh Transfers.",
      },
      scope,
    );
  }
  return result;
}
