import "server-only";

import { getSession } from "@/lib/session";
import { unavailableS3RouteResponse } from "@/lib/object-storage/route-guard";
import { S3InventoryScopeError } from "@/lib/s3/inventory-scope";
import {
  readS3ProxyUploadScope,
  S3_PROXY_UPLOAD_SCOPE_CHANGED,
  S3_PROXY_UPLOAD_SCOPE_MESSAGE,
} from "@/lib/s3/proxy-upload-scope";
import { assertS3SessionScope } from "@/lib/s3/session-scope";

export function s3ProxyUploadScopeChangedResponse() {
  return Response.json({
    ok: false,
    needsAuth: false,
    code: S3_PROXY_UPLOAD_SCOPE_CHANGED,
    error: S3_PROXY_UPLOAD_SCOPE_MESSAGE,
  }, { status: 409 });
}

export async function guardS3ProxyUpload(request: Request) {
  const scope = readS3ProxyUploadScope(request.headers);
  if (!scope) {
    return {
      ok: false as const,
      response: Response.json({
        ok: false,
        needsAuth: false,
        error: "Select an Object Storage project, region, and role before uploading.",
      }, { status: 400 }),
    };
  }

  const session = await getSession();
  try {
    assertS3SessionScope(session, scope);
  } catch (error) {
    if (!(error instanceof S3InventoryScopeError)) throw error;
    return { ok: false as const, response: s3ProxyUploadScopeChangedResponse() };
  }

  const unavailable = await unavailableS3RouteResponse(request);
  if (unavailable) return { ok: false as const, response: unavailable };
  return { ok: true as const, scope };
}
