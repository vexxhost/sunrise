import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { deleteMagnumCluster } from "@/lib/openstack/magnum-cluster-delete.server";
import { isSameOriginRequest } from "@/lib/request-origin";
import { mutationFailure } from "@/lib/mutations";

const requestScope = z.object({
  projectId: z.string().min(1).max(255),
  regionId: z.string().min(1).max(255),
});

// Return the receipt without rendering a possibly already-removed detail page.
export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  if (
    !request.headers.get("origin") ||
    !isSameOriginRequest(request.headers, request.nextUrl.origin)
  ) {
    return NextResponse.json(mutationFailure({
      code: "permission-denied", message: "Invalid request origin.", retryable: false,
    }), { status: 403 });
  }
  const scope = requestScope.safeParse(await request.json().catch(() => null));
  if (!scope.success) {
    return NextResponse.json(mutationFailure({
      code: "validation-failed", message: "Select a project and region before deleting a cluster.", retryable: false,
    }), { status: 400 });
  }
  const result = await deleteMagnumCluster(scope.data, (await params).id);
  return NextResponse.json(result, { status: result.ok ? 202 : 400 });
}
