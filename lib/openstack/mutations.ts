import "server-only";

import { revalidatePath } from "next/cache";
import { createLogger } from "@/lib/logging";
import {
  elapsedSeconds,
  observeOpenStackRequest,
  openStackOutcome,
} from "@/lib/metrics";
import { guardMutationContext } from "@/lib/mutation-context";
import {
  mutationErrorForStatus,
  mutationFailure,
  mutationSuccess,
  type MutationResult,
  type MutationScope,
} from "@/lib/mutations";
import {
  getServiceCatalog,
  resolveServiceEndpoint,
} from "@/lib/openstack/catalog";
import { serviceUrl } from "@/lib/openstack/request";
import { openstackRequestId } from "@/lib/openstack/request-id";
import { currentSunriseRequestId } from "@/lib/request-correlation.server";
import { getApiMicroversionPolicy } from "@/lib/deployment-config";
import { apiMicroversionPolicyViolation } from "@/lib/openstack/microversion-policy";
import {
  removeSavedResourcePreferences,
  type SavedResourceTarget,
} from "@/lib/resource-preference-store";

const logger = createLogger("openstack.mutation");

type OpenStackMutationOptions<T> = {
  actionLabel: string;
  apiVersion?: string;
  apiVersionHeader?: string;
  headers?: Record<string, string>;
  invalidates?: string[];
  method: "POST" | "PUT" | "PATCH" | "DELETE";
  path: string;
  removedResource?: SavedResourceTarget;
  scope: MutationScope;
  serviceName: string;
  serviceType: string;
  successMessage: string;
  transform?: (payload: unknown, status: number) => T;
  endpointOverride?: string;
  requireRegion?: boolean;
} & (
  | { body?: unknown; rawBody?: never }
  | { body?: never; rawBody: { contentType: string; text: string } }
);

async function responsePayload(response: Response): Promise<unknown> {
  const text = await response.text();
  if (!text) return null;

  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

function validationMessage(payload: unknown) {
  if (!payload || typeof payload !== "object") return undefined;

  const record = payload as Record<string, unknown>;
  const firstError = Array.isArray(record.errors)
    ? record.errors.find(
        (entry): entry is Record<string, unknown> =>
          Boolean(entry) && typeof entry === "object",
      )
    : undefined;
  const candidates = [
    firstError?.detail,
    firstError?.message,
    record.faultstring,
    record.message,
    record.error_message,
  ];
  const message = candidates.find(
    (candidate): candidate is string =>
      typeof candidate === "string" && Boolean(candidate.trim()),
  );

  if (!message) return undefined;
  return message.replace(/\s+/g, " ").trim().slice(0, 1_000);
}

export async function executeOpenStackMutation<T = null>({
  actionLabel,
  apiVersion,
  apiVersionHeader = "OpenStack-API-Version",
  body,
  rawBody,
  headers: customHeaders,
  invalidates = [],
  method,
  path,
  removedResource,
  scope,
  serviceName,
  serviceType,
  successMessage,
  transform,
  endpointOverride,
  requireRegion = true,
}: OpenStackMutationOptions<T>): Promise<MutationResult<T>> {
  const requestId = await currentSunriseRequestId();
  const guarded = await guardMutationContext(scope, { requireRegion });
  if (!guarded.ok) return guarded.result;

  const { projectToken, scope: activeScope } = guarded.context;
  const microversionViolation = apiMicroversionPolicyViolation(
    getApiMicroversionPolicy(),
    serviceType,
    activeScope.regionId,
    apiVersion,
  );
  if (microversionViolation) {
    return mutationFailure(
      {
        code: "service-unavailable",
        message: microversionViolation,
        retryable: false,
      },
      activeScope,
    );
  }

  let endpoint = endpointOverride;
  if (!endpoint) {
    const catalog = await getServiceCatalog(projectToken!);
    if (!catalog) {
      return mutationFailure(
        {
          code: "service-error",
          message:
            "Cloud service discovery is temporarily unavailable. Try again shortly.",
          retryable: true,
          requestAttempted: false,
        },
        activeScope,
      );
    }

    endpoint =
      resolveServiceEndpoint(
        catalog,
        activeScope.regionId!,
        serviceType,
        serviceName,
      ) ?? undefined;
  }

  if (!endpoint) {
    return mutationFailure(
      {
        code: "service-unavailable",
        message: `${serviceName} is not available in ${activeScope.regionId}.`,
        retryable: false,
      },
      activeScope,
    );
  }

  const url = serviceUrl(endpoint, path);
  const headers: Record<string, string> = {
    "X-Auth-Token": projectToken!,
    ...customHeaders,
  };
  if (apiVersion) headers[apiVersionHeader] = apiVersion;
  if (rawBody) {
    headers["Content-Type"] = rawBody.contentType;
  } else if (body !== undefined && !headers["Content-Type"]) {
    headers["Content-Type"] = "application/json";
  }

  const startedAt = performance.now();
  let response: Response;
  try {
    response = await fetch(url, {
      method,
      headers,
      body:
        rawBody?.text ??
        (body === undefined ? undefined : JSON.stringify(body)),
      ...(rawBody ? { redirect: "error" as const } : {}),
      cache: "no-store",
    });
  } catch (error) {
    observeOpenStackRequest({
      durationSeconds: elapsedSeconds(startedAt),
      method,
      outcome: "network_error",
      serviceType,
    });
    logger.error("unreachable", {
      error,
      method,
      regionId: activeScope.regionId,
      requestId,
      serviceName,
      serviceType,
    });
    return mutationFailure(
      {
        code: "network-error",
        message: `${serviceName} could not be reached. Try again shortly.`,
        retryable: true,
      },
      activeScope,
    );
  }

  const upstreamRequestId = openstackRequestId(response);
  let payload: unknown;
  try {
    payload = await responsePayload(response);
  } catch (error) {
    observeOpenStackRequest({
      durationSeconds: elapsedSeconds(startedAt),
      method,
      outcome: "body_error",
      serviceType,
      status: response.status,
    });
    logger.error("response-body-failed", {
      error,
      method,
      regionId: activeScope.regionId,
      requestId,
      serviceName,
      serviceType,
      status: response.status,
      upstreamRequestId,
    });
    return mutationFailure(
      {
        code: "invalid-response",
        message:
          "The service response could not be read. Refresh before continuing.",
        requestId: upstreamRequestId,
        retryable: true,
      },
      activeScope,
    );
  }

  if (!response.ok) {
    observeOpenStackRequest({
      durationSeconds: elapsedSeconds(startedAt),
      method,
      outcome: openStackOutcome(response.status),
      serviceType,
      status: response.status,
    });
    const error = mutationErrorForStatus(
      response.status,
      actionLabel,
      upstreamRequestId,
    );
    if ([400, 409, 422].includes(response.status)) {
      error.message = validationMessage(payload) ?? error.message;
    }
    const fields = {
      method,
      regionId: activeScope.regionId,
      requestId,
      serviceName,
      serviceType,
      status: response.status,
      upstreamRequestId,
    };
    if (response.status >= 500) logger.error("rejected", fields);
    else logger.warn("rejected", fields);
    return mutationFailure(error, activeScope);
  }

  let data: T;
  try {
    data = transform ? transform(payload, response.status) : (payload as T);
  } catch (error) {
    observeOpenStackRequest({
      durationSeconds: elapsedSeconds(startedAt),
      method,
      outcome: "payload_error",
      serviceType,
      status: response.status,
    });
    logger.error("invalid-response", {
      error,
      method,
      regionId: activeScope.regionId,
      requestId,
      serviceName,
      serviceType,
      upstreamRequestId,
    });
    return mutationFailure(
      {
        code: "invalid-response",
        message:
          "The service returned an unexpected response. Refresh before continuing.",
        requestId: upstreamRequestId,
        retryable: true,
      },
      activeScope,
    );
  }

  observeOpenStackRequest({
    durationSeconds: elapsedSeconds(startedAt),
    method,
    outcome: "success",
    serviceType,
    status: response.status,
  });

  for (const invalidatedPath of new Set(invalidates)) {
    revalidatePath(invalidatedPath);
  }

  if (removedResource && activeScope.regionId) {
    try {
      await removeSavedResourcePreferences([removedResource], {
        projectId: activeScope.projectId,
        regionId: activeScope.regionId,
      });
    } catch (error) {
      logger.warn("preference-cleanup-failed", {
        error,
        requestId,
        resourceKind: removedResource.kind,
      });
    }
  }

  return mutationSuccess({
    data,
    message: successMessage,
    requestId: upstreamRequestId,
    scope: activeScope,
  });
}
