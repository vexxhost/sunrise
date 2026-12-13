import "server-only";

import { unstable_rethrow } from "next/navigation";
import { z } from "zod";
import {
  mutationErrorForStatus,
  mutationFailure,
  mutationSuccess,
  normalizeMutationProjectId,
  type MutationResult,
  type MutationScope,
} from "@/lib/mutations";
import { magnumNodeGroupBounds, type MagnumBoundsReceipt } from "./magnum-bounds-receipt";
import {
  buildClusterResizeRequest, buildNodeGroupPatch, planNodeGroupAutoscalerTransition,
} from "./magnum-lifecycle";
import { MAGNUM_BASELINE_API_VERSION } from "./magnum-microversions";
import { guardMagnumMutationContext } from "./magnum-mutation-context";
import { getOwnedClusterStatus, getOwnedNodeGroupStatus } from "./magnum-server";
import { executeOpenStackMutation } from "./mutations";
import { OpenStackConnectionError, OpenStackRequestError } from "./request";

const uuid = z.uuid().toLowerCase();
const boundsRequest = magnumNodeGroupBounds.refine(
  ({ minNodeCount, maxNodeCount }) => minNodeCount <= maxNodeCount,
  "Maximum capacity cannot be lower than the minimum.",
);
const groupAck = z.object({
  uuid, cluster_id: uuid.nullish(), project_id: z.string().min(1).nullish(),
});
const groupResponse = z.union([
  groupAck,
  z.object({ nodegroup: groupAck }).transform(({ nodegroup }) => nodegroup),
]);

export async function updateMagnumNodeGroupBounds(
  scope: MutationScope, clusterId: string, nodeGroupId: string, input: unknown,
): Promise<MutationResult<MagnumBoundsReceipt>> {
  const ids = z.tuple([uuid, uuid]).safeParse([clusterId, nodeGroupId]);
  const requested = boundsRequest.safeParse(input);
  if (!ids.success || !requested.success) {
    return mutationFailure({
      code: "validation-failed",
      message: !ids.success ? "Select a valid cluster and node group."
        : requested.error?.issues[0]?.message ?? "Review the requested capacity limits.",
      retryable: false,
    }, scope);
  }
  const [parent, id] = ids.data;
  const target = requested.data;
  const guarded = await guardMagnumMutationContext(scope);
  if (!guarded.ok) return guarded.result;
  const active = guarded.context.scope;
  const regionId = active.regionId!;
  const readGroup = () => getOwnedNodeGroupStatus(parent, id, regionId, active.projectId);
  let observed;
  try {
    const cluster = await getOwnedClusterStatus(parent, regionId, active.projectId);
    if (cluster?.status && !cluster.status.startsWith("DELETE_")) observed = await readGroup();
  } catch (error) {
    unstable_rethrow(error);
    return mutationFailure(
      error instanceof OpenStackRequestError
        ? mutationErrorForStatus(error.status, "verify this node group")
        : { code: "service-error", message: "Could not verify this node group. Refresh and try again.", retryable: true },
      active,
    );
  }
  if (!observed || observed.nodeCount === undefined) {
    return mutationFailure({
      code: "not-found", message: "Could not verify this node group in the active project.", retryable: false,
    }, active);
  }
  if (observed.role === "master") {
    return mutationFailure({
      code: "validation-failed", message: "Capacity limits apply only to worker node groups.", retryable: false,
    }, active);
  }
  if (observed.status?.startsWith("DELETE_") || observed.status?.endsWith("_IN_PROGRESS")) {
    return mutationFailure({
      code: "conflict", message: "Wait for the current node-group operation before changing its limits.", retryable: true,
    }, active);
  }
  const transitions = planNodeGroupAutoscalerTransition({
    node_count: observed.nodeCount,
    min_node_count: observed.minNodeCount,
    max_node_count: observed.maxNodeCount ?? observed.labeledMaxNodeCount,
  }, target);
  if (!transitions.length) {
    return mutationFailure({
      code: "validation-failed", message: "No node-group capacity limits changed.", retryable: false,
    }, active);
  }

  const base = {
    scope: active,
    serviceType: "container-infra",
    serviceName: "magnum",
    apiVersion: MAGNUM_BASELINE_API_VERSION,
  };
  let requestId: string | undefined;
  const deadline = Date.now() + 20_000;
  for (const [index, transition] of transitions.entries()) {
    const final = index === transitions.length - 1;
    const bounds = transition.type === "bounds";
    const body = bounds ? buildNodeGroupPatch(transition, {
      min_node_count: observed.minNodeCount,
      max_node_count: observed.maxNodeCount,
    }) : buildClusterResizeRequest({ nodeGroup: id, nodeCount: transition.nodeCount });
    if (Array.isArray(body) && !body.length) {
      return mutationFailure({
        code: "conflict",
        message: "The node-group limits changed during this request. Refresh before retrying.",
        retryable: true,
        requestId,
      }, active);
    }

    const result = await executeOpenStackMutation({
      ...base,
      actionLabel: bounds ? "update these node-group limits" : "prepare the node count for these limits",
      path: bounds ? `/clusters/${parent}/nodegroups/${id}` : `/clusters/${parent}/actions/resize`,
      method: bounds ? "PATCH" : "POST",
      body,
      invalidates: final ? ["/kubernetes", `/kubernetes/clusters/${parent}`] : [],
      successMessage: "Magnum accepted the node-group change.",
      transform: (payload, status) => {
        const ack = bounds ? groupResponse.parse(payload) : z.object({ uuid }).parse(payload);
        const wrongParent = "cluster_id" in ack && ack.cluster_id != null && ack.cluster_id !== parent;
        const wrongOwner = "project_id" in ack && typeof ack.project_id === "string" &&
          normalizeMutationProjectId(ack.project_id) !== normalizeMutationProjectId(active.projectId);
        if (status !== 202 || ack.uuid !== (bounds ? id : parent) || wrongParent || wrongOwner) {
          throw new Error("Magnum did not acknowledge the expected node-group change");
        }
        return null;
      },
    });
    if (!result.ok) {
      if (index === 0) return result;
      return mutationFailure({
        ...result.error,
        requestId: result.error.requestId ?? requestId,
        message: `${result.error.message} An earlier change was accepted. Refresh before retrying the limits.`,
      }, active);
    }
    requestId = result.requestId ?? requestId;

    if (!final) {
      // The next API call validates its input against stored bounds and desired
      // capacity, not the values echoed by a queued PATCH or resize response.
      let verified = false;
      do {
        try {
          const current = await readGroup();
          if (!current || current.status?.startsWith("DELETE_")) break;
          verified = transition.type === "bounds"
            ? current.minNodeCount === transition.minNodeCount && current.maxNodeCount === transition.maxNodeCount
            : current.nodeCount === transition.nodeCount;
          if (verified) {
            observed = current;
            break;
          }
        } catch (error) {
          unstable_rethrow(error);
          if (!(error instanceof OpenStackConnectionError) &&
              !(error instanceof OpenStackRequestError && (error.status === 429 || error.status >= 500))) break;
        }
        if (Date.now() >= deadline) break;
        await new Promise((resolve) => setTimeout(resolve, 1_000));
      } while (Date.now() < deadline);
      if (!verified) {
        return mutationFailure({
          code: "service-error",
          message: "Magnum accepted a preparatory change, but it could not be verified. Refresh before retrying the limits.",
          requestId,
          retryable: true,
        }, active);
      }
    }
  }

  return mutationSuccess({
    data: { clusterId: parent, nodeGroupId: id, ...target },
    message: "Node group limits update requested.",
    requestId,
    scope: active,
  });
}
