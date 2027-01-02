"use server";

import { validationFailure } from "@/lib/mutation-input";

import { unstable_rethrow } from "next/navigation";
import { z } from "zod";
import { getServicePolicy } from "@/lib/deployment-config";
import { guardMutationContext } from "@/lib/mutation-context";
import {
  mutationErrorForStatus,
  mutationFailure,
  mutationSuccess,
  normalizeMutationProjectId,
  type MutationScope,
} from "@/lib/mutations";
import { isServiceEnabled } from "@/lib/service-policy";
import { executeOpenStackMutation } from "./mutations";
import {
  NOVA_SERVER_GROUP_HOST_LIMIT_MAX,
  NOVA_SERVER_GROUP_MEMBER_PAGE_SIZE,
  NOVA_SERVER_GROUP_POLICIES,
  NOVA_SERVER_GROUPS_PATH,
} from "./nova-server-groups";
import { OpenStackConnectionError, OpenStackRequestError } from "./request";
import { openstackRequest } from "./request-server";

const nova = {
  serviceType: "compute",
  serviceName: "nova",
  apiVersion: "compute 2.64",
} as const;
const path = "/os-server-groups";
const idSchema = z.uuid().toLowerCase();
const groupSchema = z.object({
  id: idSchema,
  name: z.string().min(1),
  policy: z.string().min(1),
  project_id: z.string().min(1),
  user_id: z.string().nullish(),
  members: z.array(idSchema),
  rules: z.object({
    max_server_per_host: z.number().int().positive().optional(),
  }),
});
const listSchema = z.object({ server_groups: z.array(groupSchema) });
const detailSchema = z.object({ server_group: groupSchema });
const memberIdsSchema = z.array(idSchema).min(1).max(NOVA_SERVER_GROUP_MEMBER_PAGE_SIZE)
  .refine((ids) => new Set(ids).size === ids.length);
const memberResponse = z.object({
  server: z.object({ id: idSchema, tenant_id: z.string().min(1), name: z.string().nullish() }),
});
const createSchema = z
  .strictObject({
    name: z.string().trim().min(1).max(255),
    policy: z.enum(NOVA_SERVER_GROUP_POLICIES),
    maxServersPerHost: z
      .number()
      .int()
      .min(1)
      .max(NOVA_SERVER_GROUP_HOST_LIMIT_MAX)
      .optional(),
  })
  .refine(
    (value) =>
      value.maxServersPerHost === undefined || value.policy === "anti-affinity",
    { message: "Only anti-affinity supports a per-host limit." },
  );
const deleteSchema = z.strictObject({
  id: idSchema,
  confirmation: z.string().min(1).max(255),
});

export type NovaServerGroup = z.infer<typeof groupSchema>;
export type CreateNovaServerGroupInput = z.input<typeof createSchema>;
type NovaServerGroupMember =
  | { id: string; state: "available"; name: string | null }
  | { id: string; state: "unavailable" | "unverified" };

async function guardServerGroups(scope: MutationScope) {
  const guarded = await guardMutationContext(scope);
  if (!guarded.ok) return guarded;
  const active = guarded.context.scope;
  if (!isServiceEnabled(getServicePolicy(), "compute", active.regionId!)) {
    return {
      ok: false as const,
      result: mutationFailure(
        {
          code: "service-unavailable",
          message: "Compute is unavailable in this region.",
          retryable: false,
        },
        active,
      ),
    };
  }
  return guarded;
}

function isOwned(group: NovaServerGroup, scope: MutationScope) {
  return (
    normalizeMutationProjectId(group.project_id) ===
    normalizeMutationProjectId(scope.projectId)
  );
}

function readFailure(scope: MutationScope, error: unknown, action: string) {
  return mutationFailure(
    error instanceof OpenStackRequestError
      ? error.status === 406
        ? {
            code: "service-unavailable",
            message:
              "This cloud does not support Nova server groups at microversion 2.64.",
            retryable: false,
          }
        : mutationErrorForStatus(error.status, action)
      : {
          code:
            error instanceof OpenStackConnectionError
              ? "network-error"
              : "invalid-response",
          message: `Could not ${action}.`,
          retryable: true,
        },
    scope,
  );
}

export async function listNovaServerGroups(scope: MutationScope) {
  const guarded = await guardServerGroups(scope);
  if (!guarded.ok) return guarded.result;
  const active = guarded.context.scope;
  const groups = new Map<string, NovaServerGroup>();
  const seen = new Set<string>();
  let offset = 0;
  try {
    for (let page = 0; page < 100; page++) {
      const { server_groups: entries } = listSchema.parse(
        await openstackRequest({
          ...nova,
          regionId: active.regionId!,
          path: `${path}?limit=50&offset=${offset}`,
          errorMode: "throw",
        }),
      );
      if (!entries.length) {
        return mutationSuccess({
          data: [...groups.values()],
          message: "Server groups loaded.",
          scope: active,
        });
      }
      const previousSize = seen.size;
      for (const group of entries) {
        seen.add(group.id);
        if (isOwned(group, active)) groups.set(group.id, group);
      }
      if (seen.size === previousSize) break;
      // Nova can cap the requested page size without returning a next link.
      offset += entries.length;
    }
    return readFailure(active, null, "finish listing server groups");
  } catch (error) {
    unstable_rethrow(error);
    return readFailure(active, error, "list server groups");
  }
}

export async function getNovaServerGroup(scope: MutationScope, id: unknown) {
  const validated = idSchema.safeParse(id);
  if (!validated.success)
    return validationFailure(scope, "Invalid server group ID.");
  const guarded = await guardServerGroups(scope);
  if (!guarded.ok) return guarded.result;
  const active = guarded.context.scope;
  try {
    const { server_group: group } = detailSchema.parse(
      await openstackRequest({
        ...nova,
        regionId: active.regionId!,
        path: `${path}/${validated.data}`,
        errorMode: "throw",
      }),
    );
    if (group.id !== validated.data || !isOwned(group, active)) {
      return mutationFailure(
        mutationErrorForStatus(404, "find the server group"),
        active,
      );
    }
    return mutationSuccess({
      data: group,
      message: "Server group loaded.",
      scope: active,
    });
  } catch (error) {
    unstable_rethrow(error);
    return readFailure(active, error, "read the server group");
  }
}

export async function getNovaServerGroupMembers(scope: MutationScope, groupId: unknown, memberIds: unknown) {
  const parsed = memberIdsSchema.safeParse(memberIds);
  if (!parsed.success) return validationFailure(scope, "Invalid server group members.");
  const group = await getNovaServerGroup(scope, groupId);
  if (!group.ok) return group;
  const active = group.scope;
  const owner = normalizeMutationProjectId(active.projectId);
  const currentMembers = new Set(group.data.members);

  async function readMember(id: string): Promise<NovaServerGroupMember> {
    if (!currentMembers.has(id)) return { id, state: "unavailable" };
    try {
      const { server } = memberResponse.parse(await openstackRequest({
        ...nova, regionId: active.regionId!, path: `/servers/${id}`, errorMode: "throw",
      }));
      if (server.id !== id || normalizeMutationProjectId(server.tenant_id) !== owner)
        return { id, state: "unavailable" };
      return { id, state: "available", name: server.name?.trim() || null };
    } catch (error) {
      unstable_rethrow(error);
      if (error instanceof OpenStackRequestError && (error.status === 403 || error.status === 404))
        return { id, state: "unavailable" };
      return { id, state: "unverified" };
    }
  }

  const members: NovaServerGroupMember[] = [];
  const concurrency = 4;
  for (let index = 0; index < parsed.data.length; index += concurrency) {
    members.push(...await Promise.all(parsed.data.slice(index, index + concurrency).map(readMember)));
  }
  return mutationSuccess({ scope: active, data: members, message: "Server group members loaded." });
}

export async function createNovaServerGroup(
  scope: MutationScope,
  input: CreateNovaServerGroupInput,
) {
  const validated = createSchema.safeParse(input);
  if (!validated.success) {
    return validationFailure(
      scope,
      validated.error.issues[0]?.message ?? "Invalid server group.",
    );
  }
  const guarded = await guardServerGroups(scope);
  if (!guarded.ok) return guarded.result;
  const active = guarded.context.scope;
  const { name, policy, maxServersPerHost } = validated.data;
  return executeOpenStackMutation({
    ...nova,
    scope: active,
    actionLabel: "create the server group",
    method: "POST",
    path,
    body: {
      server_group: {
        name,
        policy,
        ...(maxServersPerHost === undefined
          ? {}
          : { rules: { max_server_per_host: maxServersPerHost } }),
      },
    },
    invalidates: [NOVA_SERVER_GROUPS_PATH, "/compute", "/quotas"],
    successMessage: "Server group created.",
    transform: (payload) => {
      const { server_group: group } = detailSchema.parse(payload);
      if (!isOwned(group, active))
        throw new Error("Unexpected server group project.");
      return group;
    },
  });
}

export async function deleteNovaServerGroup(
  scope: MutationScope,
  input: { id: string; confirmation: string },
) {
  const validated = deleteSchema.safeParse(input);
  if (!validated.success)
    return validationFailure(
      scope,
      "Enter the server group name to confirm deletion.",
    );
  const group = await getNovaServerGroup(scope, validated.data.id);
  if (!group.ok) return group;
  const active = group.scope ?? scope;
  if (group.data.name !== validated.data.confirmation) {
    return validationFailure(
      active,
      "Enter the exact server group name to confirm deletion.",
    );
  }
  return executeOpenStackMutation({
    ...nova,
    scope: active,
    actionLabel: "delete the server group",
    method: "DELETE",
    path: `${path}/${group.data.id}`,
    invalidates: [
      NOVA_SERVER_GROUPS_PATH,
      `${NOVA_SERVER_GROUPS_PATH}/${group.data.id}`,
      "/compute",
      "/quotas",
    ],
    successMessage: "Server group deleted.",
  });
}
