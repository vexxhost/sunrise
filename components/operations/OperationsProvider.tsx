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
  messagesForScope,
  operationKey,
  operationMessageTitle,
  operationScopeKey,
  settleOperationMessage,
  type OperationMessage,
  type OperationOutcome,
  type OperationScope,
} from "@/lib/operation-messages";
import { getNovaLaunchStatus } from "@/lib/openstack/nova-launch-status-actions";

const POLL_INTERVAL = 5_000;
const LAUNCH_DEADLINE = 10 * 60_000;

type LaunchRequest = {
  scope: OperationScope;
  instanceId: string;
  name: string;
  requestId?: string;
};

const OperationsContext = createContext<{
  messages: OperationMessage[];
  registerLaunch: (request: LaunchRequest) => void;
  markSeen: () => void;
} | null>(null);

function LaunchObserver({
  message,
  onOutcome,
}: {
  message: OperationMessage;
  onOutcome: (message: OperationMessage, outcome: OperationOutcome) => void;
}) {
  const { scope, instanceId, key, acceptedAt } = message;
  const reported = useRef(false);
  const query = useQuery({
    queryKey: ["operation-launch-status", key],
    queryFn: () => getNovaLaunchStatus(scope, instanceId),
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
      Math.max(POLL_INTERVAL, acceptedAt + LAUNCH_DEADLINE - Date.now()),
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

  const registerLaunch = useCallback(
    ({ scope, instanceId, name, requestId }: LaunchRequest) => {
      const message: OperationMessage = {
        key: operationKey(scope, instanceId),
        scope,
        service: "compute",
        action: "launch",
        instanceId,
        name,
        requestId:
          requestId && /^[a-zA-Z0-9._:-]{1,128}$/.test(requestId)
            ? requestId
            : undefined,
        acceptedAt: Date.now(),
        state: "pending",
        unread: false,
      };
      setHistory((current) => addOperationMessage(current, message));
    },
    [],
  );

  const onOutcome = useCallback(
    (message: OperationMessage, outcome: OperationOutcome) => {
      if (scopeKey !== operationScopeKey(message.scope)) return;
      setHistory((current) =>
        settleOperationMessage(current, message.key, outcome),
      );
      const ids = activeToasts.current.get(scopeKey) ?? new Set<string>();
      activeToasts.current.set(scopeKey, ids);
      ids.add(message.key);
      const remove = () => ids.delete(message.key);
      const show =
        outcome === "succeeded"
          ? toast.success
          : outcome === "failed"
            ? toast.error
            : toast.warning;
      show(operationMessageTitle(outcome), {
        id: message.key,
        toasterId: scopeKey,
        description: message.name,
        onDismiss: remove,
        onAutoClose: remove,
      });
    },
    [scopeKey],
  );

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
    <OperationsContext.Provider value={{ messages, registerLaunch, markSeen }}>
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
        message.state === "pending" ? (
          <LaunchObserver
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
