"use server";

import { unstable_rethrow } from "next/navigation";
import { z } from "zod";
import { getServicePolicy } from "@/lib/deployment-config";
import { guardMutationContext } from "@/lib/mutation-context";
import {
  mutationErrorForStatus,
  mutationFailure,
  mutationSuccess,
  normalizeMutationProjectId,
  type MutationResult,
  type MutationScope,
} from "@/lib/mutations";
import { isServiceEnabled } from "@/lib/service-policy";
import {
  parseNovaUsageRange,
  type NovaUsageRange,
  type NovaUsageReport,
} from "./nova-project-usage";
import { OpenStackConnectionError, OpenStackPayloadError, OpenStackRequestError } from "./request";
import { openstackRequest } from "./request-server";

const id = z.uuid().toLowerCase();
const tenant = z.string().regex(/^[A-Za-z0-9-]{1,255}$/);
const measure = z.number().nonnegative();
const pageSize = 50;
const maxPages = 25;

const usagePage = z.object({
  tenant_usage: z.union([
    z.strictObject({}),
    z.object({
      tenant_id: tenant,
      server_usages: z.array(z.object({
        instance_id: id,
        tenant_id: tenant,
        name: z.string().nullable(),
        flavor: z.string(),
        ended_at: z.string().nullable(),
        state: z.string(),
        hours: measure,
        vcpus: measure,
        memory_mb: measure,
        local_gb: measure,
      })).max(pageSize),
      total_hours: measure,
      total_vcpus_usage: measure,
      total_memory_mb_usage: measure,
      total_local_gb_usage: measure,
    }),
  ]),
  tenant_usage_links: z.array(z.object({ rel: z.string(), href: z.string() })).optional(),
});

function nextMarker(
  links: z.infer<typeof usagePage>["tenant_usage_links"],
  lastId: string | undefined,
) {
  const next = links?.filter(({ rel }) => rel === "next") ?? [];
  if (!next.length) return undefined;
  const params = new URL(next[0].href, "http://openstack.invalid").searchParams;
  const markers = params.getAll("marker");
  const marker = id.safeParse(markers[0]);
  if (next.length !== 1 || markers.length !== 1 || !marker.success || marker.data !== lastId) {
    throw new OpenStackPayloadError("Invalid Nova usage continuation.");
  }
  return marker.data;
}

export async function getNovaProjectUsage(
  scope: MutationScope,
  range: NovaUsageRange,
): Promise<MutationResult<NovaUsageReport>> {
  const window = parseNovaUsageRange(range, new Date());
  if ("error" in window) {
    return mutationFailure(
      { code: "validation-failed", message: window.error, retryable: false },
      scope,
    );
  }
  const guarded = await guardMutationContext(scope);
  if (!guarded.ok) return guarded.result;
  const active = guarded.context.scope;
  if (!isServiceEnabled(getServicePolicy(), "compute", active.regionId!)) {
    return mutationFailure(
      { code: "service-unavailable", message: "Compute is unavailable in this region.", retryable: false },
      active,
    );
  }

  const report: NovaUsageReport = {
    window,
    rows: [],
    totals: { hours: 0, vcpuHours: 0, memoryGiBHours: 0, localDiskGiBHours: 0 },
  };
  const activeId = normalizeMutationProjectId(active.projectId);
  const seen = new Set<string>();
  const params = new URLSearchParams({
    start: window.start,
    end: window.end,
    limit: String(pageSize),
  });
  try {
    for (let page = 0; page < maxPages; page++) {
      const { tenant_usage: usage, tenant_usage_links: links } = usagePage.parse(
        await openstackRequest({
          path: `/os-simple-tenant-usage/${encodeURIComponent(tenant.parse(active.projectId))}?${params}`,
          serviceType: "compute",
          serviceName: "nova",
          apiVersion: "compute 2.40",
          regionId: active.regionId!,
          errorMode: "throw",
        }),
      );
      let lastId: string | undefined;
      if ("tenant_id" in usage) {
        if (normalizeMutationProjectId(usage.tenant_id) !== activeId) {
          throw new OpenStackPayloadError("Unexpected project in Nova usage.");
        }
        for (const row of usage.server_usages) {
          if (normalizeMutationProjectId(row.tenant_id) !== activeId || seen.has(row.instance_id)) {
            throw new OpenStackPayloadError("Unexpected or repeated instance in Nova usage.");
          }
          seen.add(row.instance_id);
          lastId = row.instance_id;
          report.rows.push({
            id: row.instance_id,
            name: row.name,
            flavor: row.flavor,
            ended: row.ended_at !== null || row.state === "terminated",
            hours: row.hours,
            vcpuHours: row.vcpus * row.hours,
            memoryGiBHours: row.memory_mb * row.hours / 1024,
            localDiskGiBHours: row.local_gb * row.hours,
          });
        }
        report.totals.hours += usage.total_hours;
        report.totals.vcpuHours += usage.total_vcpus_usage;
        report.totals.memoryGiBHours += usage.total_memory_mb_usage / 1024;
        report.totals.localDiskGiBHours += usage.total_local_gb_usage;
      }

      const marker = nextMarker(links, lastId);
      if (!marker) return mutationSuccess({ data: report, scope: active, message: "Usage report loaded." });
      params.set("marker", marker);
    }

    return mutationFailure(
      { code: "validation-failed", message: "This range contains too many instances. Choose a shorter range.", retryable: false },
      active,
    );
  } catch (error) {
    unstable_rethrow(error);
    return mutationFailure(
      error instanceof OpenStackRequestError
        ? error.status === 406 || error.status === 404
          ? {
              code: "service-unavailable",
              message: "Nova project usage reporting is unavailable in this region.",
              retryable: false,
            }
          : mutationErrorForStatus(error.status, "read project usage")
        : {
            code: error instanceof OpenStackConnectionError ? "network-error" : "invalid-response",
            message: "Could not load a complete Nova usage report.",
            retryable: true,
          },
      active,
    );
  }
}
