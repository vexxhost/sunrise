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
  resolveDesignateRecordsetLookup,
  type DesignateScope,
} from "@/lib/openstack/designate-server";
import {
  canChangePrimaryZone,
  MAX_ZONE_NAME,
  MAX_ZONE_TTL,
} from "@/lib/openstack/designate-zone-input";
import { floatingIpAllocationRecordName } from "@/lib/openstack/floating-ip-dns";
import {
  floatingIpConflict,
  floatingIpPortSchema,
} from "@/lib/openstack/neutron-floating-ip-association.server";
import { verifyInstancePort } from "@/lib/openstack/nova-instance-port.server";
import { OpenStackRequestError } from "@/lib/openstack/request";
import { openstackRequest } from "@/lib/openstack/request-server";

const uuid = z.uuid().toLowerCase();
const ipv4 = z.ipv4();
const DNS_SUMMARY_CONCURRENCY = 10;
const instanceBindingSchema = floatingIpPortSchema.extend({ serverId: uuid });
const targetSchema = z.strictObject({
  floatingIpId: uuid,
  expectedAddress: z.ipv4(),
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
): Promise<MutationResult<null>> {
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
): Promise<MutationResult<null>> {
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
    const data = await openstackRequest({
      serviceType: "network",
      serviceName: "neutron",
      regionId: active.regionId,
      path: `/v2.0/floatingips/${floatingIpId}`,
      errorMode: "throw",
    });
    current = neutronResponse.parse(data).floatingip;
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

  if (
    current.id !== floatingIpId ||
    normalizeMutationProjectId(current.project_id ?? current.tenant_id) !==
      normalizeMutationProjectId(active.projectId)
  ) {
    return mutationFailure(
      mutationErrorForStatus(404, "read this floating IP"),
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
