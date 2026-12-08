import { revalidatePath } from "next/cache";

import { createLogger } from "@/lib/logging";
import { guardMutationContext } from "@/lib/mutation-context";
import {
  mutationErrorForStatus,
  normalizeMutationProjectId,
} from "@/lib/mutations";
import {
  getServiceCatalog,
  resolveServiceEndpoint,
} from "@/lib/openstack/catalog";
import { serviceUrl, serviceVersionedPath } from "@/lib/openstack/request";
import {
  createSunriseRequestId,
  SUNRISE_REQUEST_ID_HEADER,
} from "@/lib/request-correlation";
import { unavailableServiceRouteResponse } from "@/lib/service-route-guard";

const logger = createLogger("glance.upload");

interface RouteContext {
  params: Promise<{ id: string }>;
}

type StreamingRequestInit = RequestInit & { duplex: "half" };

function requestId(response: Response) {
  return response.headers.get("x-openstack-request-id") ?? undefined;
}

function errorResponse(status: number, action: string, id?: string) {
  const error = mutationErrorForStatus(status, action, id);
  return Response.json(
    { ok: false, error: error.message, requestId: error.requestId },
    { status },
  );
}

export async function POST(request: Request, { params }: RouteContext) {
  const sunriseRequestId = createSunriseRequestId();
  const response = await upload(request, (await params).id, sunriseRequestId);
  response.headers.set(SUNRISE_REQUEST_ID_HEADER, sunriseRequestId);
  return response;
}

async function upload(request: Request, id: string, sunriseRequestId: string) {
  const projectId = request.headers.get("x-sunrise-project-id") ?? "";
  const regionId = request.headers.get("x-sunrise-region-id") ?? "";
  const contentLength = request.headers.get("content-length");

  if (
    !id ||
    !request.body ||
    !contentLength ||
    !/^\d+$/.test(contentLength) ||
    !Number.isSafeInteger(Number(contentLength)) ||
    Number(contentLength) <= 0
  ) {
    return Response.json(
      { ok: false, error: "Choose a non-empty image file to upload." },
      { status: 400 },
    );
  }

  const guarded = await guardMutationContext({ projectId, regionId });
  if (!guarded.ok) {
    const { error } = guarded.result;
    return Response.json(
      { ok: false, error: error.message },
      {
        status:
          error.code === "authentication-required"
            ? 401
            : error.code === "context-changed"
              ? 409
              : 400,
      },
    );
  }

  const { projectToken, scope } = guarded.context;
  const unavailable = unavailableServiceRouteResponse("image", scope.regionId);
  if (unavailable) return unavailable;

  const catalog = await getServiceCatalog(projectToken!);
  if (!catalog) {
    return Response.json(
      {
        ok: false,
        error: "Cloud service discovery is temporarily unavailable.",
      },
      { status: 503 },
    );
  }

  const endpoint = resolveServiceEndpoint(
    catalog,
    scope.regionId!,
    "image",
    "glance",
  );
  if (!endpoint) {
    return Response.json(
      { ok: false, error: `Glance is not available in ${scope.regionId}.` },
      { status: 404 },
    );
  }

  const imageUrl = serviceUrl(
    endpoint,
    serviceVersionedPath(
      endpoint,
      "v2",
      `/v2/images/${encodeURIComponent(id)}`,
    ),
  );
  const headers = { "X-Auth-Token": projectToken! };

  try {
    const imageResponse = await fetch(imageUrl, {
      headers,
      cache: "no-store",
      signal: request.signal,
    });
    if (!imageResponse.ok) {
      return errorResponse(
        imageResponse.status,
        "inspect this image before uploading data",
        requestId(imageResponse),
      );
    }

    const image = (await imageResponse.json()) as {
      id?: string;
      owner?: string | null;
      status?: string;
    };
    if (
      image.id !== id ||
      !image.owner ||
      normalizeMutationProjectId(image.owner) !==
        normalizeMutationProjectId(scope.projectId)
    ) {
      return Response.json(
        {
          ok: false,
          error: "Only images owned by the active project can receive data.",
        },
        { status: 403 },
      );
    }
    if (image.status !== "queued") {
      return Response.json(
        {
          ok: false,
          error:
            "This image is not queued. Check its current status before retrying.",
        },
        { status: 409 },
      );
    }

    const uploadRequest: StreamingRequestInit = {
      method: "PUT",
      headers: {
        ...headers,
        "Content-Type": "application/octet-stream",
        "Content-Length": contentLength,
        "X-Openstack-Image-Size": contentLength,
      },
      body: request.body,
      cache: "no-store",
      duplex: "half",
      signal: request.signal,
    };
    const uploadResponse = await fetch(`${imageUrl}/file`, uploadRequest);

    if (!uploadResponse.ok) {
      return errorResponse(
        uploadResponse.status,
        "upload image data",
        requestId(uploadResponse),
      );
    }
    if (uploadResponse.status !== 204) {
      return Response.json(
        {
          ok: false,
          error: "Glance did not confirm the upload. Check the image status.",
        },
        { status: 502 },
      );
    }

    revalidatePath("/compute");
    revalidatePath("/compute/images");
    revalidatePath(`/compute/images/${id}`);
    return Response.json({
      ok: true,
      imageId: id,
      requestId: requestId(uploadResponse),
    });
  } catch (error) {
    logger.error("upload-failed", {
      error,
      regionId: scope.regionId,
      requestId: sunriseRequestId,
    });
    return Response.json(
      { ok: false, error: "Glance could not be reached. Try again shortly." },
      { status: 502 },
    );
  }
}
