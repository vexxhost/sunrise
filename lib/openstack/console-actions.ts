"use server";

import { unstable_rethrow } from "next/navigation";
import { z } from "zod";
import { getServicePolicy } from "@/lib/deployment-config";
import { guardMutationContext } from "@/lib/mutation-context";
import { validationFailure } from "@/lib/mutation-input";
import {
  mutationErrorForStatus,
  mutationFailure,
  mutationSuccess,
  normalizeMutationProjectId,
  type MutationError,
  type MutationResult,
  type MutationScope,
} from "@/lib/mutations";
import { isServiceEnabled } from "@/lib/service-policy";
import { OpenStackConnectionError, OpenStackRequestError } from "./request";
import { openstackRequest } from "./request-server";

const protocolSchema = z.enum(["vnc", "serial"]);
export type ConsoleProtocol = z.infer<typeof protocolSchema>;
export type ConsoleConnection =
  | { ok: true; url: string }
  | { ok: false; error: MutationError };

type RemoteConsole = {
  name: string;
  ipv4?: string;
  protocol: ConsoleProtocol;
  connection: ConsoleConnection;
};

const consoleScope = z.object({
  projectId: z.string().min(1).max(128),
  regionId: z.string().min(1).max(255),
});
const instanceId = z.uuid().toLowerCase();
const serverResponse = z.object({
  server: z.object({
    id: instanceId,
    tenant_id: z.string().min(1),
    name: z.string(),
    addresses: z.unknown(),
  }),
});
const ipv4Address = z.ipv4();
const addresses = z.record(
  z.string(),
  z.array(z.object({ addr: z.string(), "OS-EXT-IPS:type": z.string().optional() })),
);
const remoteConsoleResponse = z.object({
  remote_console: z.object({ protocol: protocolSchema, type: z.string(), url: z.string() }),
});

function preferredIpv4(value: unknown) {
  const parsed = addresses.safeParse(value);
  if (!parsed.success) return undefined;
  const ipv4 = Object.values(parsed.data).flat().filter(({ addr }) => ipv4Address.safeParse(addr).success);
  return (ipv4.find((address) => address["OS-EXT-IPS:type"] === "floating") ?? ipv4[0])?.addr;
}

function consoleError(error: unknown): MutationError {
  unstable_rethrow(error);
  if (error instanceof OpenStackRequestError) {
    if (error.status === 409) {
      return {
        code: "conflict",
        message: "The instance console is not ready yet.",
        retryable: true,
      };
    }
    return mutationErrorForStatus(error.status, "open the instance console");
  }
  return {
    code: error instanceof OpenStackConnectionError ? "network-error" : "invalid-response",
    message: "Could not open the instance console. Try again shortly.",
    retryable: true,
  };
}

export async function getRemoteConsoleAction(
  scope: MutationScope,
  serverId: unknown,
  protocol: unknown = "vnc",
): Promise<MutationResult<RemoteConsole>> {
  const expected = consoleScope.safeParse(scope);
  const id = instanceId.safeParse(serverId);
  const selected = protocolSchema.safeParse(protocol);
  if (!expected.success || !id.success || !selected.success) {
    return validationFailure(expected.data ?? { projectId: "" }, "Invalid console request.");
  }
  const guarded = await guardMutationContext(expected.data);
  if (!guarded.ok) {
    return guarded.result.error.code === "context-changed"
      ? mutationFailure({
          code: "context-changed",
          message: "This console belongs to a different project or region.",
          retryable: false,
        })
      : guarded.result;
  }
  const active = guarded.context.scope;
  const regionId = active.regionId!;
  if (!isServiceEnabled(getServicePolicy(), "compute", regionId)) {
    return mutationFailure({
      code: "service-unavailable",
      message: "Compute is unavailable in this region.",
      retryable: false,
    }, active);
  }

  const path = `/servers/${id.data}`;
  const request = {
    regionId,
    serviceType: "compute",
    serviceName: "nova",
    apiVersion: "compute 2.79",
    errorMode: "throw" as const,
  };
  try {
    const { server } = serverResponse.parse(await openstackRequest({ ...request, path }));
    if (
      server.id !== id.data ||
      normalizeMutationProjectId(server.tenant_id) !==
        normalizeMutationProjectId(active.projectId)
    ) {
      return mutationFailure(mutationErrorForStatus(404, "open the instance console"), active);
    }

    const type = selected.data === "vnc" ? "novnc" : "serial";
    let connection: ConsoleConnection;
    try {
      const { remote_console: remote } = remoteConsoleResponse.parse(
        await openstackRequest({
          ...request,
          path: `${path}/remote-consoles`,
          method: "POST",
          body: { remote_console: { protocol: selected.data, type } },
        }),
      );
      const url = URL.parse(remote.url.trim());
      if (
        remote.protocol !== selected.data || remote.type !== type ||
        !url || url.username || url.password ||
        !(url.protocol === "http:" || url.protocol === "https:" ||
          (type === "serial" && (url.protocol === "ws:" || url.protocol === "wss:")))
      ) {
        throw new Error("Invalid remote console response");
      }
      connection = { ok: true, url: remote.url.trim() };
    } catch (error) {
      connection = { ok: false, error: consoleError(error) };
    }
    return mutationSuccess({
      data: {
        name: server.name || id.data,
        ipv4: preferredIpv4(server.addresses),
        protocol: selected.data,
        connection,
      },
      message: "Console session requested.",
      scope: active,
    });
  } catch (error) {
    return mutationFailure(consoleError(error), active);
  }
}
