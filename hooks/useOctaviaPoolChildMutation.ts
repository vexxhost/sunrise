"use client";

import { useRef, useState, useTransition } from "react";
import {
  couldBeUnconfirmedOpenStackWrite,
  type MutationError,
  type MutationResult,
  type MutationScope,
} from "@/lib/mutations";
import { getOctaviaComponentStatus } from "@/lib/openstack/octavia-component-status-actions";
import { useOctaviaMutationRecovery } from "./useOctaviaMutationRecovery";
import { useRegisterOctaviaComponent } from "./useRegisterOctaviaComponent";

const kinds = {
  member: { create: "octavia-member-create", delete: "octavia-member-delete" },
  "health-monitor": {
    create: "octavia-health-monitor-create",
    delete: "octavia-health-monitor-delete",
  },
} as const;
type PoolChild = keyof typeof kinds;
type Action = "create" | "edit" | "delete";

export function useOctaviaPoolChildMutation<T extends { action: Action }>({
  resource,
  scope,
  loadBalancerId,
  poolId,
  resourceId,
  action,
  changesAvailable,
  mutate,
  onClose,
  onRefresh,
  onSuccess,
  onRejected,
}: {
  resource: PoolChild;
  scope: MutationScope;
  loadBalancerId: string;
  poolId: string;
  resourceId?: string;
  action: Action;
  changesAvailable: boolean;
  mutate: (input: T) => Promise<MutationResult<{ id: string } | null>>;
  onClose: () => void;
  onRefresh: () => Promise<void>;
  onSuccess: (message: string) => Promise<void> | void;
  onRejected?: (error: MutationError) => Promise<unknown>;
}) {
  const noun = resource === "member" ? "pool member" : "health monitor";
  const registerComponent = useRegisterOctaviaComponent();
  const { recovery, setRecovery } = useOctaviaMutationRecovery(
    scope,
    resource,
    loadBalancerId,
    action,
    resourceId,
    poolId,
  );
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const inFlight = useRef(false);

  const close = () => {
    if (!pending && !inFlight.current) onClose();
  };
  const run = (input: T, name = "") => {
    if (pending || inFlight.current || recovery || !changesAvailable) return;
    inFlight.current = true;
    setError(null);
    startTransition(async () => {
      try {
        const result = await mutate(input).catch(() => undefined);
        if (
          !result ||
          (!result.ok && couldBeUnconfirmedOpenStackWrite(result.error))
        ) {
          setRecovery({
            kind: "unconfirmed",
            message:
              action === "create"
                ? `Octavia did not confirm the request to add a ${noun}. Check the pool, then reload this page before trying again.`
                : action === "delete"
                  ? "Octavia did not confirm the removal request. Check the removal status before continuing."
                  : `Octavia did not confirm the update. Reload the current ${noun} before editing again.`,
          });
          return;
        }
        if (!result.ok) {
          const { code, message } = result.error;
          if (
            code === "context-changed" ||
            (action !== "create" &&
              (code === "conflict" || code === "not-found")) ||
            (action === "create" &&
              resource === "health-monitor" &&
              code === "conflict")
          ) {
            setRecovery({ kind: "stale", message });
          } else {
            setError(message);
            await onRejected?.(result.error)?.catch(() => undefined);
          }
          return;
        }
        if (input.action !== "edit") {
          registerComponent(
            { kind: kinds[resource][input.action], loadBalancerId, poolId },
            result,
            name,
          );
        }
        await onSuccess(result.message);
      } finally {
        inFlight.current = false;
      }
    });
  };
  const check = () => {
    if (!recovery || pending || inFlight.current) return;
    inFlight.current = true;
    setError(null);
    startTransition(async () => {
      try {
        if (
          action === "delete" &&
          recovery.kind === "unconfirmed" &&
          resourceId
        ) {
          const result = await getOctaviaComponentStatus(scope, {
            kind: kinds[resource].delete,
            loadBalancerId,
            poolId,
            id: resourceId,
          });
          if (!result.ok || result.data !== "succeeded") {
            setError(
              !result.ok
                ? result.error.message
                : `The ${noun} has not been confirmed removed.`,
            );
            return;
          }
          await onSuccess(
            resource === "member"
              ? "Pool member removal confirmed."
              : "Health monitor deletion confirmed.",
          );
          setRecovery(null);
          return;
        }
        await onRefresh();
        if (action !== "create" || recovery.kind === "stale") setRecovery(null);
        onClose();
      } catch {
        setError(`Could not verify the current ${noun} state. Try again.`);
      } finally {
        inFlight.current = false;
      }
    });
  };
  return { recovery, error, pending, close, run, check };
}
