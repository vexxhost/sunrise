import "server-only";

import { z } from "zod";
import { guardMutationContext } from "@/lib/mutation-context";
import { mutationFailure, type MutationResult } from "@/lib/mutations";
import {
  designatePreflightFailure,
  parseZoneId,
  readDesignateCollection,
  readOwnedZone,
  resolveDesignate,
  type DesignateScope,
} from "@/lib/openstack/designate-server";
import { zoneShareMutationSchema } from "@/lib/openstack/designate-share-input";
import { canChangePrimaryZone } from "@/lib/openstack/designate-zone-input";
import { executeOpenStackMutation } from "@/lib/openstack/mutations";
import {
  OpenStackPayloadError,
  OpenStackRequestError,
} from "@/lib/openstack/request";
import { normalizeProjectId } from "@/lib/session";

const uuid = z.uuid().toLowerCase();
const shareSchema = z.object({
  id: uuid,
  zone_id: uuid,
  project_id: z.string().min(1),
  target_project_id: z.string().min(1),
  created_at: z.string().nullish(),
});
const sharesPageSchema = z.object({
  shared_zones: z.array(shareSchema),
  links: z.object({ next: z.string().min(1).nullish() }).nullish(),
});
type Share = z.output<typeof shareSchema>;
export type DesignateZoneShare = Pick<
  Share,
  "id" | "target_project_id" | "created_at"
>;

function isOwnedZoneShare(share: Share, zoneId: string, projectId: string) {
  return (
    share.zone_id === zoneId &&
    normalizeProjectId(share.project_id) === normalizeProjectId(projectId)
  );
}

export async function listDesignateZoneShares(
  scope: DesignateScope,
  zoneId: string,
): Promise<DesignateZoneShare[]> {
  const id = parseZoneId(zoneId);
  const { read } = await resolveDesignate(scope);
  await readOwnedZone(read, scope, id);
  return readDesignateCollection(read, `/v2/zones/${id}/shares`, (payload) => {
    const data = sharesPageSchema.parse(payload);
    return {
      items: data.shared_zones
        .filter((share) => isOwnedZoneShare(share, id, scope.projectId))
        .map(({ id, target_project_id, created_at }) => ({
          id,
          target_project_id,
          created_at,
        })),
      next: data.links?.next,
    };
  });
}

export async function mutateDesignateZoneShare(
  expected: DesignateScope,
  zoneId: string,
  input: unknown,
): Promise<MutationResult<null>> {
  const guarded = await guardMutationContext(expected);
  if (!guarded.ok) return guarded.result;
  const scope = {
    ...guarded.context.scope,
    regionId: guarded.context.scope.regionId!,
  };
  const invalid = (message: string) =>
    mutationFailure(
      { code: "validation-failed", message, retryable: false },
      scope,
    );
  const id = uuid.safeParse(zoneId);
  if (!id.success) return invalid("Select a valid DNS zone.");
  const parsed = zoneShareMutationSchema.safeParse(input);
  if (!parsed.success)
    return invalid(
      parsed.error.issues[0]?.message ?? "Select a valid zone share.",
    );

  const change = parsed.data;
  const create = change.operation === "share";
  if (create && change.targetProjectId === normalizeProjectId(scope.projectId))
    return invalid("Select a project other than the zone owner.");

  const actionLabel = create ? "share this DNS zone" : "revoke this zone share";
  const collection = `/v2/zones/${id.data}/shares`;
  const path = create ? collection : `${collection}/${change.shareId}`;
  let connection;
  try {
    connection = await resolveDesignate(scope);
    const { zone } = await readOwnedZone(connection.read, scope, id.data);
    if (create && !canChangePrimaryZone(zone, "update")) {
      return mutationFailure(
        {
          code: "conflict",
          message: "Only active primary zones can be shared here.",
          retryable: true,
        },
        scope,
      );
    }
    if (!create) {
      const current = shareSchema.parse(await connection.read(path));
      if (
        current.id !== change.shareId ||
        !isOwnedZoneShare(current, id.data, scope.projectId)
      )
        throw new OpenStackRequestError(404, "DNS zone share not found");
    }
  } catch (error) {
    return designatePreflightFailure(error, actionLabel, scope);
  }

  return executeOpenStackMutation({
    scope,
    serviceName: "designate",
    serviceType: "dns",
    endpointOverride: connection.endpoint,
    path: connection.path(path),
    method: create ? "POST" : "DELETE",
    actionLabel,
    body: create ? { target_project_id: change.targetProjectId } : undefined,
    invalidates: ["/dns/zones", `/dns/zones/${id.data}`],
    successMessage: create ? "Zone shared." : "Zone share revoked.",
    transform: (payload) => {
      if (create) {
        const share = shareSchema.parse(payload);
        if (
          !isOwnedZoneShare(share, id.data, scope.projectId) ||
          normalizeProjectId(share.target_project_id) !== change.targetProjectId
        )
          throw new OpenStackPayloadError(
            "Designate returned a different zone share",
          );
      }
      return null;
    },
  });
}
