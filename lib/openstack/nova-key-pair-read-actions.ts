"use server";

import { z } from "zod";
import { getServicePolicy } from "@/lib/deployment-config";
import { guardMutationContext } from "@/lib/mutation-context";
import {
  mutationFailure,
  mutationSuccess,
  type MutationScope,
} from "@/lib/mutations";
import { isServiceEnabled } from "@/lib/service-policy";
import type { Keypair } from "@/types/openstack";
import {
  collectNovaKeyPairNames,
  collectNovaKeyPairs,
} from "./nova-key-pair-paging";
import { OpenStackConnectionError, OpenStackRequestError } from "./request";
import { openstackRequest } from "./request-server";
import { normalizeOpenStackTimestamp } from "./time";

const keyPairRow = z.object({
  name: z.string().min(1),
  type: z.enum(["ssh", "x509"]),
  public_key: z.string(),
  fingerprint: z.string(),
  created_at: z.string().optional().catch(undefined),
});
const keyPairDetail = z.object({
  keypair: keyPairRow.pick({ name: true, fingerprint: true, created_at: true }),
});

async function novaKeyPairReader(scope: MutationScope) {
  const guarded = await guardMutationContext(scope);
  if (!guarded.ok) return guarded;
  const active = guarded.context.scope;
  const regionId = active.regionId!;
  if (!isServiceEnabled(getServicePolicy(), "compute", regionId)) {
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

  return {
    ok: true as const,
    scope: active,
    read: (path: string) =>
      openstackRequest({
        serviceType: "compute",
        serviceName: "nova",
        regionId,
        apiVersion: "compute 2.79",
        path,
        errorMode: "throw",
      }),
  };
}

export async function listNovaInstanceKeyPairNames(scope: MutationScope) {
  const reader = await novaKeyPairReader(scope);
  if (!reader.ok) return reader.result;
  return mutationSuccess({
    data: await collectNovaKeyPairNames(reader.read),
    message: "Key pairs loaded.",
    scope: reader.scope,
  });
}

export async function listNovaKeyPairTableRows(scope: MutationScope) {
  const reader = await novaKeyPairReader(scope);
  if (!reader.ok) return reader.result;
  const keys = await collectNovaKeyPairs(reader.read, keyPairRow);
  const detailBatchSize = 8;
  const rows: Keypair[] = [];
  for (let offset = 0; offset < keys.length; offset += detailBatchSize) {
    const batch = keys.slice(offset, offset + detailBatchSize);
    rows.push(
      ...(await Promise.all(
        batch.map(async (key) => {
          const created = key.created_at;
          if (
            created &&
            Number.isFinite(Date.parse(normalizeOpenStackTimestamp(created)))
          ) {
            return key;
          }
          const { name, fingerprint } = key;
          if (name === "." || name === ".." || /[\\/]/.test(name)) {
            return key;
          }
          try {
            const result = keyPairDetail.safeParse(
              await reader.read(`/os-keypairs/${encodeURIComponent(name)}`),
            );
            if (
              result.success &&
              result.data.keypair.name === name &&
              result.data.keypair.fingerprint === fingerprint
            ) {
              return { ...key, created_at: result.data.keypair.created_at };
            }
          } catch (error) {
            if (!(
              error instanceof OpenStackRequestError ||
              error instanceof OpenStackConnectionError
            )) {
              throw error;
            }
          }
          return key;
        }),
      )),
    );
  }
  return mutationSuccess({
    data: rows,
    message: "Key pairs loaded.",
    scope: reader.scope,
  });
}
