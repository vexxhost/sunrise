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
} from "@/lib/mutations";
import { recordsetLookupSchema } from "@/lib/openstack/designate-recordset-input";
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
import { OpenStackRequestError } from "@/lib/openstack/request";
import { openstackRequest } from "@/lib/openstack/request-server";

const uuid = z.uuid().toLowerCase();
const ipv4 = z.ipv4();
const DNS_SUMMARY_CONCURRENCY = 10;
const createSchema = z.strictObject({
  floatingIpId: uuid,
  expectedAddress: z.ipv4(),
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

  const { floatingIpId, expectedAddress, zoneId, name, ttl } = parsed.data;
  let current;
  try {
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
    return mutationFailure(
      {
        code: "conflict",
        message:
          "The floating IP address changed. Refresh before creating the DNS record.",
        retryable: true,
      },
      active,
    );
  }

  // A create-only operation lets Designate enforce name conflicts atomically.
  const result = await mutateDesignateRecordset(active, zoneId, {
    operation: "create",
    fields: { name, type: "A", ttl, records: [current.floating_ip_address] },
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
