import { unstable_rethrow } from "next/navigation";
import { z } from "zod";

import { createLogger } from "@/lib/logging";
import { guardMutationContext } from "@/lib/mutation-context";
import { getServiceEndpoint } from "@/lib/openstack/catalog";
import {
  canDownloadImage,
  imageDownloadDisposition,
} from "@/lib/openstack/glance-image-download";
import { glanceImageId } from "@/lib/openstack/glance-image-read";
import { serviceUrl, serviceVersionedPath } from "@/lib/openstack/request";
import { openstackRequestId } from "@/lib/openstack/request-id";
import {
  createSunriseRequestId,
  SUNRISE_REQUEST_ID_HEADER,
  sunriseRequestIdFromHeaders,
} from "@/lib/request-correlation";
import { unavailableServiceRouteResponse } from "@/lib/service-route-guard";

const logger = createLogger("glance.download");
const metadataSchema = z.object({
  id: glanceImageId,
  name: z.string().nullish(),
  disk_format: z.string().nullish(),
  status: z.string(),
  size: z.number().nullish(),
});

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const requestId = sunriseRequestIdFromHeaders(request.headers) ?? createSunriseRequestId();
  const headers = {
    "Cache-Control": "private, no-store",
    "X-Content-Type-Options": "nosniff",
    [SUNRISE_REQUEST_ID_HEADER]: requestId,
  };
  const fail = (status: number, message: string) =>
    new Response(message, { status, headers });
  const id = glanceImageId.safeParse((await params).id);
  const query = new URL(request.url).searchParams;
  const projectId = query.get("project");
  const regionId = query.get("region");
  if (!id.success || !projectId || !regionId) {
    return fail(400, "Open the image in Sunrise before downloading it.");
  }

  const guarded = await guardMutationContext({ projectId, regionId });
  if (!guarded.ok) {
    const { error } = guarded.result;
    return fail(
      error.code === "authentication-required" ? 401 : error.code === "context-changed" ? 409 : 400,
      error.message,
    );
  }
  const { projectToken, scope } = guarded.context;
  const unavailable = unavailableServiceRouteResponse("image", scope.regionId);
  if (unavailable) {
    return fail(404, "The Image service is disabled in this region.");
  }
  if (!projectToken || !scope.regionId) {
    return fail(401, "Your cloud session expired. Sign in and try again.");
  }

  async function upstreamError(response: Response) {
    await response.body?.cancel().catch(() => undefined);
    switch (response.status) {
      case 401: return fail(401, "Your cloud session expired. Sign in and try again.");
      case 403: return fail(403, "Glance did not allow this image download in the active project.");
      case 404: return fail(404, "The image or its file is no longer available.");
      case 204:
      case 409: return fail(409, "This image has no downloadable disk data.");
      default:
        logger.warn("upstream-rejected", {
          imageId: id.data,
          regionId: scope.regionId,
          requestId,
          status: response.status,
          upstreamRequestId: openstackRequestId(response),
        });
        return fail(502, "Glance could not provide the image. Try again shortly.");
    }
  }

  try {
    const endpoint = await getServiceEndpoint(scope.regionId, "image", "glance", projectToken);
    if (!endpoint) return fail(503, "The Image service is unavailable in this region.");
    const path = serviceVersionedPath(endpoint, "v2", `/v2/images/${id.data}`);
    const upstream = {
      headers: { "X-Auth-Token": projectToken, "Accept-Encoding": "identity" },
      cache: "no-store",
      redirect: "error",
      signal: request.signal,
    } satisfies RequestInit;

    const metadata = await fetch(serviceUrl(endpoint, path), upstream);
    if (metadata.status !== 200) return upstreamError(metadata);
    const image = metadataSchema.safeParse(await metadata.json());
    if (!image.success || image.data.id !== id.data) {
      return fail(502, "Glance returned unexpected image details.");
    }
    if (!canDownloadImage(image.data)) {
      return fail(409, "Only active images with disk data can be downloaded.");
    }

    const data = await fetch(serviceUrl(endpoint, `${path}/file`), upstream);
    if (data.status !== 200) return upstreamError(data);
    if (!data.body) return fail(502, "Glance returned no image data.");
    const downloadHeaders = new Headers(headers);
    downloadHeaders.set("Content-Type", "application/octet-stream");
    downloadHeaders.set("Content-Disposition", imageDownloadDisposition(image.data));
    const length = data.headers.get("content-length");
    const encoding = data.headers.get("content-encoding");
    if (length && /^[1-9]\d*$/.test(length) && (!encoding || encoding === "identity")) {
      downloadHeaders.set("Content-Length", length);
    }
    return new Response(data.body, { headers: downloadHeaders });
  } catch (error) {
    unstable_rethrow(error);
    if (!request.signal.aborted) {
      logger.error("request-failed", { error, imageId: id.data, regionId: scope.regionId, requestId });
    }
    return fail(502, "Glance could not provide the image. Try again shortly.");
  }
}

export function HEAD() {
  return new Response(null, { status: 405, headers: { Allow: "GET, OPTIONS" } });
}
