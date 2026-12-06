"use server";

import { unstable_rethrow } from "next/navigation";
import { z } from "zod";
import {
  designateAddressMatchKey,
  designateAddressMatchSchema,
  MAX_DESIGNATE_ADDRESS_MATCHES,
  type DesignateAddressMatch,
} from "./designate-address-matches";
import {
  resolveDesignateRecordsetLookup,
  type DesignateScope,
} from "./designate-server";

export async function listDesignateAddressMatchesAction(
  scope: DesignateScope,
  inputs: DesignateAddressMatch[],
) {
  const pairs = z
    .array(designateAddressMatchSchema)
    .min(1)
    .max(MAX_DESIGNATE_ADDRESS_MATCHES)
    .parse(inputs);
  const unique = [
    ...new Map(pairs.map((pair) => [designateAddressMatchKey(pair), pair])),
  ];
  // This is a project recordset lookup only. It grants no access to Nova or Neutron.
  const { lookup } = await resolveDesignateRecordsetLookup(scope);
  const concurrency = 4;
  async function check([key, pair]: (typeof unique)[number]) {
    try {
      const { recordsets, next } = await lookup({
        ...pair,
        nameMatch: "exact",
        type: pair.address.includes(":") ? "AAAA" : "A",
      });
      return [
        key,
        {
          recordsets: recordsets.map(({ id, zone_id, zoneName, status }) => ({
            id,
            zoneId: zone_id,
            zoneName,
            status,
          })),
          more: Boolean(next),
        },
      ] as const;
    } catch (error) {
      unstable_rethrow(error);
      return [key, null] as const;
    }
  }

  const results: Awaited<ReturnType<typeof check>>[] = [];
  for (let index = 0; index < unique.length; index += concurrency) {
    results.push(
      ...(await Promise.all(
        unique.slice(index, index + concurrency).map(check),
      )),
    );
  }
  return Object.fromEntries(results);
}
