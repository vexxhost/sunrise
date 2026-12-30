import { z } from "zod";

import { guardMutationContext } from "@/lib/mutation-context";
import { normalizeMutationProjectId } from "@/lib/mutations";
import { getServiceEndpoint } from "@/lib/openstack/catalog";
import { createImageAction } from "@/lib/openstack/glance-actions";
import { glanceImageId } from "@/lib/openstack/glance-image-read";
import { serviceUrl, serviceVersionedPath } from "@/lib/openstack/request";
import { getTrustedRequestOrigin } from "@/lib/request-origin";
import { unavailableServiceRouteResponse } from "@/lib/service-route-guard";

const scope = z.object({
  projectId: z.string().min(1).max(255),
  regionId: z.string().min(1).max(255),
});

const input = z.discriminatedUnion("mode", [
  z.object({
    mode: z.literal("create"),
    scope,
    metadata: z.record(z.string(), z.unknown()),
  }),
  z.object({ mode: z.literal("retry"), scope, imageId: glanceImageId }),
]);

const imageSchema = z.object({
  id: glanceImageId,
  owner: z.string().nullish(),
  status: z.string(),
  name: z.string().nullish(),
});

const headers = {
  "Cache-Control": "private, no-store",
  "X-Content-Type-Options": "nosniff",
};

function fail(status: number, error: string) {
  return Response.json({ ok: false, error }, { status, headers });
}

function imageUrl(endpoint: string, id: string) {
  return serviceUrl(
    endpoint,
    serviceVersionedPath(endpoint, "v2", `/v2/images/${id}`),
  );
}

function safeCatalogEndpoint(endpoint: string | null) {
  const url = endpoint && URL.parse(endpoint);
  if (!url || url.username || url.password || url.search || url.hash)
    return null;
  if (url.protocol === "https:") return url.href;
  // Only loopback test endpoints may receive a token without TLS.
  return url.protocol === "http:" &&
    ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
    ? url.href
    : null;
}

export async function POST(request: Request) {
  const origin = getTrustedRequestOrigin(
    request.headers,
    process.env.SUNRISE_DASHBOARD_URL,
    process.env.SUNRISE_ALLOWED_DASHBOARD_ORIGINS,
  );
  if (!origin || request.headers.get("origin") !== origin) {
    return fail(403, "Open Sunrise before requesting an upload.");
  }
  if (
    request.headers.get("content-type")?.split(";", 1)[0] !== "application/json"
  ) {
    return fail(415, "Only image details are accepted here.");
  }
  const parsed = input.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return fail(400, "Invalid image upload details.");

  const guarded = await guardMutationContext(parsed.data.scope);
  if (!guarded.ok) {
    const { error } = guarded.result;
    return fail(
      error.code === "authentication-required"
        ? 401
        : error.code === "context-changed"
          ? 409
          : 400,
      error.message,
    );
  }
  const { projectToken, scope: active } = guarded.context;
  if (!projectToken || !active.regionId)
    return fail(401, "Your cloud session expired. Sign in and try again.");
  if (unavailableServiceRouteResponse("image", active.regionId)) {
    return fail(404, "The Image service is unavailable in this region.");
  }

  const endpoint = safeCatalogEndpoint(
    await getServiceEndpoint(active.regionId, "image", "glance", projectToken),
  );
  if (!endpoint)
    return fail(503, "Image uploads are unavailable in this region.");

  let payload: unknown;
  if (parsed.data.mode === "create") {
    const created = await createImageAction(active, parsed.data.metadata);
    if (!created.ok)
      return fail(created.error.status ?? 400, created.error.message);
    payload = created.data;
  } else {
    const metadata = await fetch(imageUrl(endpoint, parsed.data.imageId), {
      headers: { "X-Auth-Token": projectToken },
      cache: "no-store",
      redirect: "error",
      signal: request.signal,
    }).catch(() => null);
    if (!metadata?.ok) {
      if (metadata?.status === 401)
        return fail(401, "Your cloud session expired. Sign in and try again.");
      if (metadata?.status === 403 || metadata?.status === 404) {
        return fail(
          metadata.status,
          "This image is no longer available to the active project.",
        );
      }
      return fail(502, "Could not check the image status. Try again shortly.");
    }
    payload = await metadata.json().catch(() => null);
  }

  const image = imageSchema.safeParse(payload);
  if (
    !image.success ||
    (parsed.data.mode === "retry" && image.data.id !== parsed.data.imageId)
  ) {
    return fail(
      502,
      "Glance returned unexpected image details. Check the image list before retrying.",
    );
  }
  if (
    normalizeMutationProjectId(image.data.owner) !==
    normalizeMutationProjectId(active.projectId)
  ) {
    return fail(
      403,
      "Only images owned by the active project can receive data.",
    );
  }
  if (image.data.status !== "queued") {
    return fail(
      409,
      "This image is not queued. Check its current status before retrying.",
    );
  }

  return Response.json(
    {
      ok: true,
      id: image.data.id,
      name: image.data.name,
      url: `${imageUrl(endpoint, image.data.id)}/file`,
      token: projectToken,
    },
    { headers },
  );
}
