"use server";

import { unstable_rethrow } from "next/navigation";
import { z } from "zod";
import { MAX_DATA_TABLE_PAGE_SIZE } from "@/lib/data-table-pagination";
import { guardMutationContext } from "@/lib/mutation-context";
import {
  mutationErrorForStatus,
  mutationFailure,
  normalizeMutationProjectId,
  type MutationResult,
  type MutationScope,
} from "@/lib/mutations";
import {
  recordsetLookupSchema,
  recordsetMutationSchema,
  type RecordsetMutation,
} from "@/lib/openstack/designate-recordset-input";
import {
  mutateDesignateRecordset,
  resolveDesignate,
  resolveDesignateRecordsetLookup,
  type DesignateScope,
} from "@/lib/openstack/designate-server";
import {
  canChangePrimaryZone,
  MAX_ZONE_NAME,
  MAX_ZONE_TTL,
} from "@/lib/openstack/designate-zone-input";
import {
  editableFloatingIpPtrState,
  floatingIpAllocationRecordName,
  hasDesignatePtrWriterRole,
  hasFloatingIpAllocationDns,
  normalizeFloatingIpPtrName,
} from "@/lib/openstack/floating-ip-dns";
import { executeOpenStackMutation } from "@/lib/openstack/mutations";
import {
  floatingIpConflict,
  floatingIpPortSchema,
} from "@/lib/openstack/neutron-floating-ip-association.server";
import { verifyInstancePort } from "@/lib/openstack/nova-instance-port.server";
import {
  OpenStackPayloadError,
  OpenStackRequestError,
} from "@/lib/openstack/request";
import { openstackRequest } from "@/lib/openstack/request-server";
import { getSession } from "@/lib/session";

const uuid = z.uuid().toLowerCase();
const ipv4 = z.ipv4();
const DNS_SUMMARY_CONCURRENCY = 10;
const instanceBindingSchema = floatingIpPortSchema.extend({ serverId: uuid });
const addressTargetSchema = z.strictObject({
  floatingIpId: uuid,
  expectedAddress: ipv4,
});
const targetSchema = addressTargetSchema.extend({
  instance: instanceBindingSchema.optional(),
});
const createSchema = targetSchema.extend({
  zoneId: uuid,
  name: z.string().trim().min(1).max(MAX_ZONE_NAME),
  ttl: z.int().min(0).max(MAX_ZONE_TTL).nullable(),
});

const neutronResponse = z.object({
  floatingip: z.object({
    id: uuid,
    floating_ip_address: z.ipv4(),
    project_id: z.string().nullish(),
    tenant_id: z.string().nullish(),
    port_id: uuid.nullish(),
    fixed_ip_address: z.string().nullish(),
    dns_name: z.string().nullish(),
    dns_domain: z.string().nullish(),
  }),
});

const reverseDnsSchema = z.object({
  id: z.string().min(1),
  address: ipv4,
  ptrdname: z.string().max(MAX_ZONE_NAME).nullish(),
  ttl: z.int().nonnegative().nullish(),
  description: z.string().nullish(),
  status: z.string().min(1),
  action: z.string().min(1),
});

const ptrTtl = z.int().min(0).max(MAX_ZONE_TTL).nullable();
const ptrChangeSchema = targetSchema.extend({
  previous: z.strictObject({
    name: z.string().max(MAX_ZONE_NAME).nullable(),
    ttl: ptrTtl,
    description: z.string().max(160).nullable(),
  }),
  change: z.discriminatedUnion("operation", [
    z.strictObject({
      operation: z.literal("set"),
      name: z.string().trim().min(1).max(MAX_ZONE_NAME),
      ttl: ptrTtl,
    }),
    z.strictObject({ operation: z.literal("clear") }),
  ]),
});

function ptrPath(regionId: string, floatingIpId: string) {
  return `/v2/reverse/floatingips/${encodeURIComponent(regionId)}:${floatingIpId}`;
}

async function readVerifiedPtr(
  connection: Awaited<ReturnType<typeof resolveDesignate>>,
  regionId: string,
  floatingIpId: string,
  address: string,
) {
  const ptr = reverseDnsSchema.parse(
    await connection.read(ptrPath(regionId, floatingIpId)),
  );
  if (ptr.id !== `${regionId}:${floatingIpId}` || ptr.address !== address) {
    throw new OpenStackPayloadError(
      "Designate returned a different floating IP",
    );
  }
  return {
    name: ptr.ptrdname?.trim() || null,
    ttl: ptr.ttl ?? null,
    description: ptr.description ?? null,
    status: ptr.status,
    action: ptr.action,
  };
}

export async function getFloatingIpReverseDnsAction(
  scope: DesignateScope,
  input: z.input<typeof targetSchema>,
) {
  const target = targetSchema.parse(input);
  const connection = await resolveDesignate(scope);
  const verified = await verifyDnsTarget(scope, target);
  if (!verified.ok) {
    throw new OpenStackRequestError(
      verified.error.status ?? (verified.error.code === "conflict" ? 409 : 503),
      verified.error.message,
    );
  }

  const ptr = await readVerifiedPtr(
    connection,
    scope.regionId,
    target.floatingIpId,
    target.expectedAddress,
  );
  const session = await getSession();
  const writeAccess = hasFloatingIpAllocationDns(verified.current)
    ? "allocation-dns"
    : hasDesignatePtrWriterRole(session.keystoneProjectRoles)
      ? "allowed"
      : "read-only-role";
  return { ...ptr, writeAccess };
}

export async function changeFloatingIpReverseDnsAction(
  scope: DesignateScope,
  input: z.input<typeof ptrChangeSchema>,
): Promise<MutationResult<null>> {
  const guarded = await guardMutationContext(scope);
  if (!guarded.ok) return guarded.result;
  const active = { ...guarded.context.scope, regionId: scope.regionId };
  if (!hasDesignatePtrWriterRole((await getSession()).keystoneProjectRoles)) {
    return mutationFailure(
      mutationErrorForStatus(403, "change reverse DNS"),
      active,
    );
  }

  const parsed = ptrChangeSchema.safeParse(input);
  const name =
    parsed.success && parsed.data.change.operation === "set"
      ? normalizeFloatingIpPtrName(parsed.data.change.name)
      : null;
  if (!parsed.success || (parsed.data.change.operation === "set" && !name)) {
    return mutationFailure(
      {
        code: "validation-failed",
        message: "Enter a valid fully qualified PTR target and TTL.",
        retryable: false,
      },
      active,
    );
  }

  const { floatingIpId, expectedAddress, previous, change } = parsed.data;
  let connection;
  let latest;
  try {
    connection = await resolveDesignate(active);
    const target = await verifyDnsTarget(active, parsed.data);
    if (!target.ok) return target;
    if (hasFloatingIpAllocationDns(target.current)) {
      return floatingIpConflict(
        active,
        "This Floating IP has Neutron allocation DNS settings. Its PTR cannot be changed here.",
      );
    }
    latest = await readVerifiedPtr(
      connection,
      active.regionId,
      floatingIpId,
      expectedAddress,
    );
  } catch (error) {
    unstable_rethrow(error);
    return mutationFailure(
      error instanceof OpenStackRequestError
        ? mutationErrorForStatus(error.status, "read reverse DNS")
        : {
            code: "service-error",
            message:
              "Could not verify the current PTR. No DNS changes were sent.",
            retryable: true,
          },
      active,
    );
  }

  const state = editableFloatingIpPtrState(latest);
  if (
    !state ||
    (change.operation === "clear" && state !== "configured") ||
    latest.name !== previous.name ||
    latest.ttl !== previous.ttl ||
    latest.description !== previous.description
  ) {
    return floatingIpConflict(
      active,
      "The PTR changed or is not ready. Refresh reverse DNS before trying again.",
    );
  }

  const clearing = change.operation === "clear";
  return executeOpenStackMutation({
    serviceName: "designate",
    serviceType: "dns",
    scope: active,
    method: "PATCH",
    actionLabel: clearing ? "clear the PTR" : "set the PTR",
    successMessage: clearing
      ? "PTR removal requested."
      : "PTR change requested.",
    endpointOverride: connection.endpoint,
    path: connection.path(ptrPath(active.regionId, floatingIpId)),
    body:
      change.operation === "clear"
        ? { ptrdname: null }
        : { ptrdname: name, ttl: change.ttl, description: latest.description },
    transform: () => null,
  });
}

export async function listFloatingIpDnsRecordsAction(
  scope: DesignateScope,
  address: string,
) {
  // An empty lookup would return unrelated records from the project.
  const filters = addressLookup(ipv4.parse(address));
  const { lookup, getZones } = await resolveDesignateRecordsetLookup(scope);
  const result = await lookup(filters);
  const zones = result.recordsets.length ? await getZones() : undefined;
  return {
    ...result,
    recordsets: result.recordsets.map((recordset) => {
      const zone = zones?.get(recordset.zone_id);
      return {
        ...recordset,
        zoneReady: !!zone && canChangePrimaryZone(zone, "update"),
      };
    }),
  };
}

function addressLookup(address: string) {
  return recordsetLookupSchema.parse({ address, type: "A" });
}

export async function listFloatingIpDnsSummariesAction(
  scope: DesignateScope,
  requestedAddresses: string[],
) {
  // The list requests one page of floating IPs, not the entire project.
  const addresses = [
    ...new Set(
      z
        .array(ipv4)
        .min(1)
        .max(MAX_DATA_TABLE_PAGE_SIZE)
        .parse(requestedAddresses),
    ),
  ];
  const { lookup } = await resolveDesignateRecordsetLookup(scope);
  async function summarize(address: string) {
    try {
      const { recordsets, next } = await lookup(addressLookup(address));
      const first = recordsets[0];
      return {
        address,
        match: first
          ? { id: first.id, name: first.name, zoneId: first.zone_id }
          : null,
        more: recordsets.length > 1 || !!next,
        unavailable: false,
      };
    } catch (error) {
      unstable_rethrow(error);
      return { address, match: null, more: false, unavailable: true };
    }
  }
  const summaries: Awaited<ReturnType<typeof summarize>>[] = [];
  for (
    let index = 0;
    index < addresses.length;
    index += DNS_SUMMARY_CONCURRENCY
  ) {
    const batch = addresses.slice(index, index + DNS_SUMMARY_CONCURRENCY);
    summaries.push(...(await Promise.all(batch.map(summarize))));
  }
  return summaries;
}

export async function createFloatingIpDnsRecordAction(
  scope: DesignateScope,
  input: z.input<typeof createSchema>,
): ReturnType<typeof mutateDesignateRecordset> {
  const guarded = await guardMutationContext(scope);
  if (!guarded.ok) return guarded.result;
  const active = { ...guarded.context.scope, regionId: scope.regionId };
  const parsed = createSchema.safeParse(input);
  if (!parsed.success) {
    return mutationFailure(
      {
        code: "validation-failed",
        message:
          "Choose a floating IPv4 address and enter a valid zone, name, and TTL.",
        retryable: false,
      },
      active,
    );
  }

  const { zoneId, name, ttl } = parsed.data;
  const target = await verifyDnsTarget(active, parsed.data);
  if (!target.ok) return target;

  // A create-only operation lets Designate enforce name conflicts atomically.
  const result = await mutateDesignateRecordset(active, zoneId, {
    operation: "create",
    fields: {
      name,
      type: "A",
      ttl,
      records: [target.current.floating_ip_address],
    },
  });
  if (!result.ok && result.error.status === 409) {
    return {
      ...result,
      error: {
        ...result.error,
        message:
          "A DNS record or a pending change conflicts with this request. Check the zone before retrying.",
      },
    };
  }
  return result;
}

export async function changeInstanceFloatingIpDnsRecordAction(
  scope: DesignateScope,
  target: z.input<typeof targetSchema>,
  zoneId: string,
  input: RecordsetMutation,
): ReturnType<typeof mutateDesignateRecordset> {
  const guarded = await guardMutationContext(scope);
  if (!guarded.ok) return guarded.result;
  const active = { ...guarded.context.scope, regionId: scope.regionId };
  const parsed = targetSchema.safeParse(target);
  const change = recordsetMutationSchema.safeParse(input);
  if (
    !parsed.success ||
    !parsed.data.instance ||
    !change.success ||
    change.data.operation === "create"
  ) {
    return mutationFailure(
      {
        code: "validation-failed",
        message: "Select an attached Floating IP and a DNS record to change.",
        retryable: false,
      },
      active,
    );
  }

  return mutateDesignateRecordset(active, zoneId, change.data, {
    verifyRecordset: async (recordset) => {
      const binding = await verifyDnsTarget(active, parsed.data);
      if (!binding.ok) return binding;
      if (
        recordset.type !== "A" ||
        !recordset.records.includes(binding.current.floating_ip_address)
      ) {
        return floatingIpConflict(
          active,
          "This recordset no longer references the selected Floating IP. Refresh before trying again.",
        );
      }
      if (
        recordset.name.toLowerCase() ===
        floatingIpAllocationRecordName(binding.current)
      ) {
        return mutationFailure(
          {
            code: "validation-failed",
            message:
              "Records published by Neutron at allocation are read-only here.",
            retryable: false,
          },
          active,
        );
      }
      return null;
    },
  });
}

async function verifyDnsTarget(
  active: MutationScope & { regionId: string },
  { floatingIpId, expectedAddress, instance }: z.output<typeof targetSchema>,
) {
  let current;
  try {
    if (instance) {
      const failure = await verifyInstancePort(
        active,
        instance.serverId,
        instance,
        "dns",
      );
      if (failure) return failure;
    }
    current = await readOwnedFloatingIpForDns(active, floatingIpId);
  } catch (error) {
    unstable_rethrow(error);
    return mutationFailure(
      error instanceof OpenStackRequestError
        ? mutationErrorForStatus(error.status, "read this floating IP")
        : {
            code: "service-error",
            message:
              "Could not verify this floating IP. No DNS changes were sent.",
            retryable: true,
          },
      active,
    );
  }

  if (current.floating_ip_address !== expectedAddress) {
    return floatingIpConflict(
      active,
      "The Floating IP address changed. Refresh before changing DNS.",
    );
  }
  if (
    instance &&
    (current.port_id !== instance.portId ||
      current.fixed_ip_address !== instance.fixedIpAddress)
  ) {
    return floatingIpConflict(
      active,
      "This Floating IP is no longer associated with the selected instance port and fixed IP. Refresh before changing DNS.",
    );
  }
  return { ok: true as const, current };
}

async function readOwnedFloatingIpForDns(
  scope: DesignateScope,
  floatingIpId: string,
) {
  const data = await openstackRequest({
    serviceType: "network",
    serviceName: "neutron",
    regionId: scope.regionId,
    path: `/v2.0/floatingips/${floatingIpId}`,
    errorMode: "throw",
  });
  const { floatingip } = neutronResponse.parse(data);
  if (
    floatingip.id !== floatingIpId ||
    normalizeMutationProjectId(
      floatingip.project_id ?? floatingip.tenant_id,
    ) !== normalizeMutationProjectId(scope.projectId)
  ) {
    throw new OpenStackRequestError(404, "Floating IP not found");
  }
  return floatingip;
}
