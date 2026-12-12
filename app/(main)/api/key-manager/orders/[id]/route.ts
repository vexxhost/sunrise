import { NextRequest, NextResponse } from "next/server";

import { isSameOriginRequest } from "@/lib/request-origin";
import {
  BARBICAN_API_VERSION,
  BARBICAN_SERVICE,
  barbicanResourceId,
} from "@/lib/openstack/barbican-server";
import { executeOpenStackMutation } from "@/lib/openstack/mutations";
import type { MutationScope } from "@/lib/mutations";
import { unavailableServiceRouteResponse } from "@/lib/service-route-guard";

// Keep the receipt separate from RSC rendering: preference-cookie cleanup
// must not rerender the just-deleted detail page before the caller gets it.
export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  if (
    !request.headers.get("origin") ||
    !isSameOriginRequest(request.headers, request.nextUrl.origin)
  ) {
    return NextResponse.json({ error: "Invalid request origin" }, { status: 403 });
  }

  const body: unknown = await request.json().catch(() => null);
  const scope =
    body && typeof body === "object" && "scope" in body
      ? (body.scope as Partial<MutationScope> | null)
      : null;
  if (
    typeof scope?.projectId !== "string" ||
    typeof scope.regionId !== "string"
  ) {
    return NextResponse.json({ error: "Missing project or region context" }, { status: 400 });
  }

  const unavailable = unavailableServiceRouteResponse("key-manager", scope.regionId);
  if (unavailable) return unavailable;

  let id: string;
  try {
    id = barbicanResourceId((await params).id.toLowerCase(), "order ID");
  } catch {
    return NextResponse.json({ error: "Resource ID must be a UUID." }, { status: 400 });
  }

  const result = await executeOpenStackMutation({
    ...BARBICAN_SERVICE,
    apiVersion: BARBICAN_API_VERSION,
    actionLabel: "delete this order",
    scope: { projectId: scope.projectId, regionId: scope.regionId },
    path: `/v1/orders/${id}`,
    method: "DELETE",
    removedResource: { kind: "secret-order", id },
    successMessage: "Order deleted.",
    transform: (_, status) => {
      if (status !== 204) throw new Error("Barbican did not confirm order deletion");
      return { orderId: id };
    },
  });
  return NextResponse.json(result, { status: result.ok ? 200 : 400 });
}
