"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { useQuery } from "@tanstack/react-query";
import { useTheme } from "next-themes";
import { toast, Toaster } from "sonner";
import { useCloudContext } from "@/components/cloud/CloudContext";
import {
  addOperationMessage,
  createOperationMessage,
  isObservedOperation,
  messagesForScope,
  operationMessageDetails,
  operationScopeKey,
  settleOperationMessage,
  type ObservedOperationMessage,
  type OperationMessage,
  type OperationOutcome,
  type OperationRequest,
} from "@/lib/operation-messages";
import { getCinderVolumeCreateStatus } from "@/lib/openstack/cinder-volume-create-status-actions";
import { getDesignateZoneCreateStatusAction } from "@/lib/openstack/designate-actions";
import { getManilaShareCreateStatus } from "@/lib/openstack/manila-share-create-status-actions";
import { getNovaLaunchStatus } from "@/lib/openstack/nova-launch-status-actions";
import { getOctaviaLoadBalancerCreateStatus } from "@/lib/openstack/octavia-load-balancer-create-status-actions";

const POLL_INTERVAL = 5_000;
const READBACK_DEADLINE = 10 * 60_000;
const readOperationStatus = {
  "instance-launch": getNovaLaunchStatus,
  "volume-create": getCinderVolumeCreateStatus,
  "load-balancer-create": getOctaviaLoadBalancerCreateStatus,
  "dns-zone-create": getDesignateZoneCreateStatusAction,
  "manila-share-create": getManilaShareCreateStatus,
};

const OperationsContext = createContext<{
  messages: OperationMessage[];
  registerOperation: (request: OperationRequest) => void;
  markSeen: () => void;
} | null>(null);

function OperationObserver({
  message,
  onOutcome,
}: {
  message: ObservedOperationMessage;
  onOutcome: (
    message: ObservedOperationMessage,
    outcome: OperationOutcome,
  ) => void;
}) {
  const { scope, kind, resourceId, key, acceptedAt } = message;
  const reported = useRef(false);
  const query = useQuery({
    queryKey: ["operation-status", key],
    queryFn: () => readOperationStatus[kind](scope, resourceId),
    refetchInterval: ({ state: { data } }) =>
      data?.ok === true && data.data !== "pending"
        ? false
        : data?.ok === false && !data.error.retryable
          ? false
          : POLL_INTERVAL,
    staleTime: 0,
    retry: false,
  });
  const report = useCallback(
    (outcome: OperationOutcome) => {
      if (reported.current) return;
      reported.current = true;
      onOutcome(message, outcome);
    },
    [message, onOutcome],
  );
  const result = query.data;
  const observation = query.dataUpdatedAt >= acceptedAt ? result : undefined;
  useEffect(() => {
    if (observation?.ok && observation.data !== "pending") {
      report(observation.data);
    } else if (
      observation?.ok === false &&
      !observation.error.retryable &&
      observation.error.code !== "context-changed" &&
      observation.error.code !== "authentication-required"
    ) {
      report("unverified");
    }
  }, [observation, report]);

  useEffect(() => {
    const timer = window.setTimeout(
      () => report("unverified"),
      Math.max(POLL_INTERVAL, acceptedAt + READBACK_DEADLINE - Date.now()),
    );
    return () => window.clearTimeout(timer);
  }, [acceptedAt, report]);

  return null;
}

const toastTheme = {
  "--normal-bg": "var(--popover)",
  "--normal-text": "var(--popover-foreground)",
  "--normal-border": "var(--border)",
} as CSSProperties;

export function OperationsProvider({ children }: { children: ReactNode }) {
  const { project, region, catalog } = useCloudContext();
  const { resolvedTheme } = useTheme();
  const [history, setHistory] = useState<OperationMessage[]>([]);
  const scope = useMemo(
    () =>
      project.id && region.id && catalog.status !== "authentication-required"
        ? { projectId: project.id, regionId: region.id }
        : null,
    [project.id, region.id, catalog.status],
  );
  const scopeKey = scope && operationScopeKey(scope);
  const messages = useMemo(
    () => messagesForScope(history, scope),
    [history, scope],
  );
  const activeToasts = useRef(new Map<string, Set<string>>());
  const announced = useRef(new Set<string>());
  const sequence = useRef(0);

  useEffect(() => {
    const toasts = activeToasts.current;
    return () => {
      if (!scopeKey) return;
      for (const id of toasts.get(scopeKey) ?? []) {
        toast.dismiss(id);
      }
      toasts.delete(scopeKey);
    };
  }, [scopeKey]);

  const registerOperation = useCallback((request: OperationRequest) => {
    const message = createOperationMessage(
      request,
      Date.now(),
      ++sequence.current,
    );
    setHistory((current) => addOperationMessage(current, message));
  }, []);

  const onOutcome = useCallback(
    (message: ObservedOperationMessage, outcome: OperationOutcome) => {
      if (scopeKey !== operationScopeKey(message.scope)) return;
      setHistory((current) =>
        settleOperationMessage(current, message.key, outcome),
      );
    },
    [scopeKey],
  );

  useEffect(() => {
    const retained = new Set(history.map(({ key }) => key));
    const sent = announced.current;
    for (const key of sent) {
      if (!retained.has(key)) sent.delete(key);
    }
    if (!scopeKey) return;
    const ids = activeToasts.current.get(scopeKey) ?? new Set<string>();
    activeToasts.current.set(scopeKey, ids);
    for (const message of messages.toReversed()) {
      const { state, key } = message;
      if (state === "pending" || !message.unread || sent.has(key)) continue;
      sent.add(key);
      ids.add(key);
      const remove = () => ids.delete(key);
      const show =
        state === "succeeded"
          ? toast.success
          : state === "failed"
            ? toast.error
            : toast.warning;
      show(operationMessageDetails(message).title, {
        id: key,
        toasterId: scopeKey,
        description: message.name,
        onDismiss: remove,
        onAutoClose: remove,
      });
    }
  }, [history, messages, scopeKey]);

  const markSeen = useCallback(() => {
    setHistory((current) =>
      current.map((message) =>
        message.unread && operationScopeKey(message.scope) === scopeKey
          ? { ...message, unread: false }
          : message,
      ),
    );
  }, [scopeKey]);

  return (
    <OperationsContext.Provider
      value={{ messages, registerOperation, markSeen }}
    >
      {children}
      {scopeKey ? (
        <Toaster
          id={scopeKey}
          theme={resolvedTheme === "dark" ? "dark" : "light"}
          position="bottom-right"
          mobileOffset={{ bottom: 64, left: 16, right: 16 }}
          visibleToasts={2}
          closeButton
          containerAriaLabel="Operation notifications"
          toastOptions={{
            duration: 6_000,
            style: toastTheme,
            classNames: { description: "break-all" },
          }}
        />
      ) : null}
      {messages.map((message) =>
        message.state === "pending" && isObservedOperation(message) ? (
          <OperationObserver
            key={message.key}
            message={message}
            onOutcome={onOutcome}
          />
        ) : null,
      )}
    </OperationsContext.Provider>
  );
}

export function useOperations() {
  const context = useContext(OperationsContext);
  if (!context) throw new Error("Missing operations provider");
  return context;
}
