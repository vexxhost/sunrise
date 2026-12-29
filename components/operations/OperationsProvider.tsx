"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast, Toaster } from "sonner";
import { useCloudContext } from "@/components/cloud/CloudContext";
import { containersQueryOptions, orderQueryOptions, ordersQueryOptions, secretsQueryOptions } from "@/hooks/queries/useBarbican";
import { instanceSnapshotStatusQueryOptions } from "@/hooks/queries/useInstanceSnapshotStatus";
import { loadBalancerDetailsQueryOptions, loadBalancersQueryOptions } from "@/hooks/queries/useLoadBalancers";
import {
  recycledSharesQueryOptions, shareAccessRulesQueryOptions, shareQueryOptions, sharesQueryOptions, shareSnapshotQueryOptions, shareSnapshotsQueryOptions,
} from "@/hooks/queries/useManila";
import { snapshotPagesKey } from "@/hooks/queries/useCinderSnapshotPage";
import { globalSearchIndexKey } from "@/lib/global-search";
import type { MutationResult } from "@/lib/mutations";
import { createOperationHistoryStore, getEmptyOperationHistory } from "@/lib/operation-history";
import {
  isNotificationMuted,
  type NotificationMuteChange,
  type NotificationMuteRules,
} from "@/lib/notification-preferences";
import { OperationToast, operationToastDuration } from "./OperationToast";
import {
  addOperationMessage,
  createOperationMessage,
  DEFAULT_OPERATION_POLL_INTERVAL,
  dismissOperationMessages,
  instanceLifecycleOperations,
  isBatchOperation,
  isInstanceLifecycleKind,
  isObservedOperation,
  isOctaviaComponentDeletion,
  isStorageSnapshotDeletion,
  messagesForScope,
  operationMessageDetails,
  operationReadbackTiming,
  operationScopeKey,
  settleOperationMessage,
  stopBucketRemovalCheck,
  unannouncedOperationMessages,
  updateOperationBatch,
  type BatchOperationMessage,
  type BatchOperationObservation,
  type ObservedOperationMessage,
  type OperationMessage,
  type OperationReadback,
  type OperationRegistrationOptions,
  type OperationSettlement,
  type OperationRequest,
} from "@/lib/operation-messages";
import { getCinderVolumeCreateStatus, getCinderVolumeDeleteBatchStatus, getCinderVolumeDeleteStatus, getCinderVolumeRestoreStatus } from "@/lib/openstack/cinder-volume-status-actions";
import { getCinderBackupCreateStatus } from "@/lib/openstack/cinder-backup-create-actions";
import { getCinderBackupDeleteBatchStatus, getCinderBackupDeleteStatus } from "@/lib/openstack/cinder-backup-delete-actions";
import { getCinderVolumeExtendStatus } from "@/lib/openstack/cinder-volume-extend-actions";
import { getCinderVolumeRetypeStatus } from "@/lib/openstack/cinder-volume-retype-actions";
import { getBarbicanOrderStatus } from "@/lib/openstack/barbican-order-status-actions";
import {
  getDesignateRecordsetStatusAction,
  getDesignateZoneCreateStatusAction,
  getDesignateZoneDeleteStatusAction,
  getDesignateZoneExportStatusAction,
  getDesignateZoneImportStatusAction,
} from "@/lib/openstack/designate-actions";
import { getManilaShareCreateStatus } from "@/lib/openstack/manila-share-create-status-actions";
import { getManilaShareDeleteStatus } from "@/lib/openstack/manila-share-delete-status-actions";
import { getManilaShareRecycleStatus } from "@/lib/openstack/manila-share-recycle-status-actions";
import { getManilaShareAccessStatus } from "@/lib/openstack/manila-share-access-status-actions";
import { getMagnumCreateStatus } from "@/lib/openstack/magnum-create-status-actions";
import { getMagnumBoundsStatus } from "@/lib/openstack/magnum-bounds-status-actions";
import { getMagnumUpgradeStatus } from "@/lib/openstack/magnum-upgrade-status-actions";
import { getMagnumResizeStatus } from "@/lib/openstack/magnum-resize-status-actions";
import {
  getMagnumClusterDeleteStatus,
  getMagnumNodeGroupDeleteStatus,
} from "@/lib/openstack/magnum-delete-status-actions";
import { getNovaLaunchBatchStatus, getNovaLaunchStatus } from "@/lib/openstack/nova-launch-status-actions";
import { novaActivityKeys } from "@/lib/openstack/nova-activity";
import { instanceSnapshotReadback } from "@/lib/openstack/nova-instance-snapshot";
import { getNovaInterfaceStatus } from "@/lib/openstack/nova-interface-status-actions";
import { getNovaLifecycleBatchStatus, getNovaLifecycleStatus } from "@/lib/openstack/nova-lifecycle-status-actions";
import { getOctaviaComponentStatus } from "@/lib/openstack/octavia-component-status-actions";
import { getOctaviaLoadBalancerCreateStatus, getOctaviaLoadBalancerDeleteStatus } from "@/lib/openstack/octavia-load-balancer-status-actions";
import { getCinderSnapshotDeleteBatchStatus, getStorageSnapshotStatus } from "@/lib/openstack/storage-snapshot-status-actions";
import { getResizeStatus } from "@/lib/openstack/resize-status-actions";
import { getVolumeAttachmentStatus } from "@/lib/openstack/volume-attachment-status-actions";

const readOperationStatus = {
  "instance-launch": getNovaLaunchStatus,
  "volume-create": getCinderVolumeCreateStatus,
  "volume-backup-restore": getCinderVolumeRestoreStatus,
  "volume-delete": getCinderVolumeDeleteStatus,
  "load-balancer-create": getOctaviaLoadBalancerCreateStatus,
  "load-balancer-delete": getOctaviaLoadBalancerDeleteStatus,
  "dns-zone-create": getDesignateZoneCreateStatusAction,
  "dns-zone-import": getDesignateZoneImportStatusAction,
  "manila-share-create": getManilaShareCreateStatus,
  "share-delete": getManilaShareDeleteStatus,
};

const OperationsContext = createContext<{
  messages: OperationMessage[];
  registerOperation: (request: OperationRequest, options?: OperationRegistrationOptions) => void;
  stopCheckingBucketRemoval: (key: string) => void;
  markSeen: () => void;
  dismissCompleted: (key?: string) => void;
  clearHistory: () => void;
  notificationsMuted: boolean;
  muteRules: NotificationMuteRules;
  muteChangePending: boolean;
  canSaveMute: boolean;
  muteError: boolean;
  changeMute: (muted: boolean) => void;
  saveMuteRules: (rules: NotificationMuteRules) => Promise<boolean>;
} | null>(null);

type OnOutcome = (message: ObservedOperationMessage, outcome: OperationSettlement) => void;
type SnapshotOperation = Extract<ObservedOperationMessage, { kind: "instance-snapshot-create" }>;
type OnBatchReadback = (
  message: BatchOperationMessage,
  observations: BatchOperationObservation[],
  stopWaiting?: boolean,
) => void;

function operationPollInterval(
  result: MutationResult<OperationReadback> | undefined,
  interval = DEFAULT_OPERATION_POLL_INTERVAL,
): number | false {
  if ((result?.ok && result.data !== "pending") ||
    (result?.ok === false && !result.error.retryable)) return false;
  return interval;
}

function useReportOperationOutcome(
  message: ObservedOperationMessage,
  onOutcome: OnOutcome,
  result: MutationResult<OperationReadback> | undefined,
  updatedAt: number,
) {
  const { acceptedAt } = message;
  const { deadline } = operationReadbackTiming(message);
  const reported = useRef(false);
  const report = useCallback(
    (outcome: OperationSettlement) => {
      if (reported.current) return;
      reported.current = true;
      onOutcome(message, outcome);
    },
    [message, onOutcome],
  );
  const observation = updatedAt >= acceptedAt ? result : undefined;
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
      Math.max(DEFAULT_OPERATION_POLL_INTERVAL, acceptedAt + deadline - Date.now()),
    );
    return () => window.clearTimeout(timer);
  }, [acceptedAt, deadline, report]);
}

function OperationObserver({
  message,
  onOutcome,
}: {
  message: Exclude<ObservedOperationMessage, SnapshotOperation | BatchOperationMessage>;
  onOutcome: OnOutcome;
}) {
  const { scope, resourceId, key } = message;
  const { interval } = operationReadbackTiming(message);
  const query = useQuery({
    queryKey: ["operation-status", key],
    queryFn: () => {
      if (isInstanceLifecycleKind(message.kind) && message.kind !== "instance-rebuild") {
        return getNovaLifecycleStatus(scope, {
          id: resourceId,
          action: instanceLifecycleOperations[message.kind].action,
          requestId: message.requestId,
        });
      }
      switch (message.kind) {
        case "instance-launch-batch":
          return getNovaLaunchBatchStatus(scope, resourceId, message.instanceCount);
        case "instance-resize":
          return getResizeStatus(scope, { kind: message.kind, id: resourceId, flavorId: message.flavorId, requestId: message.requestId });
        case "instance-rebuild":
          return getNovaLifecycleStatus(scope, {
            id: resourceId,
            action: "rebuild",
            imageId: message.imageId,
            bootVolumeId: message.bootVolumeId,
            requestId: message.requestId,
          });
        case "share-resize":
          return getResizeStatus(scope, { kind: message.kind, id: resourceId, size: message.size, direction: message.direction });
        case "volume-extend":
          return getCinderVolumeExtendStatus(scope, {
            id: resourceId, size: message.size, previousSize: message.previousSize, attachment: message.attachment,
          });
        case "volume-retype":
          return getCinderVolumeRetypeStatus(scope, { id: resourceId, previousTypeId: message.previousTypeId, targetTypeId: message.targetTypeId });
        case "share-recycle-change":
          return getManilaShareRecycleStatus(scope, { id: resourceId, action: message.action });
        case "share-access-change":
          return getManilaShareAccessStatus(scope, { action: message.action, shareId: message.shareId, ruleId: resourceId });
        case "dns-zone-export":
          return getDesignateZoneExportStatusAction(scope, message.zoneId, resourceId);
        case "dns-zone-delete":
          return getDesignateZoneDeleteStatusAction(scope, resourceId, message.name);
        case "dns-recordset-change":
          return getDesignateRecordsetStatusAction(scope, {
            zoneId: message.zoneId, zoneAccess: message.zoneAccess, recordsetId: resourceId,
            operation: message.operation, version: message.version,
          });
        case "magnum-cluster-create":
          return getMagnumCreateStatus(scope, { kind: message.kind, id: resourceId });
        case "magnum-node-group-create":
          return getMagnumCreateStatus(scope, { kind: message.kind, id: resourceId, clusterId: message.clusterId });
        case "magnum-cluster-delete":
          return getMagnumClusterDeleteStatus(scope, {
            clusterId: resourceId, canVerifyFailure: message.canVerifyFailure,
          });
        case "magnum-cluster-upgrade":
          return getMagnumUpgradeStatus(scope, {
            clusterId: resourceId,
            previousTemplateId: message.previousTemplateId,
            targetTemplateId: message.targetTemplateId,
          });
        case "magnum-node-group-delete":
          return getMagnumNodeGroupDeleteStatus(scope, {
            clusterId: message.clusterId, nodeGroupId: resourceId,
            canVerifyFailure: message.canVerifyFailure,
          });
        case "magnum-node-group-resize":
          return getMagnumResizeStatus(scope, {
            clusterId: message.clusterId, nodeGroupId: resourceId,
            previousNodeCount: message.previousNodeCount, nodeCount: message.nodeCount,
            canVerifyFailure: message.canVerifyFailure,
          });
        case "magnum-node-group-bounds":
          return getMagnumBoundsStatus(scope, {
            clusterId: message.clusterId, nodeGroupId: resourceId,
            minNodeCount: message.minNodeCount, maxNodeCount: message.maxNodeCount,
          });
        case "barbican-order-create":
          return getBarbicanOrderStatus(scope, { id: resourceId, type: message.orderType });
        case "volume-attachment-change":
          return getVolumeAttachmentStatus(scope, {
            volumeId: resourceId, serverId: message.serverId,
            action: message.action, requestId: message.requestId,
          });
        case "instance-interface-change":
          return getNovaInterfaceStatus(scope, {
            serverId: resourceId, action: message.action, ports: message.ports,
          });
        case "volume-snapshot-create":
        case "share-snapshot-create":
        case "volume-snapshot-delete":
        case "share-snapshot-delete":
          return getStorageSnapshotStatus(scope, message.kind, resourceId, message.sourceId);
        case "volume-backup-create":
          return getCinderBackupCreateStatus(scope, {
            id: resourceId, volumeId: message.sourceId, name: message.name, incremental: message.incremental,
          });
        case "volume-backup-delete":
          return getCinderBackupDeleteStatus(scope, { id: resourceId, volumeId: message.sourceId, name: message.backupName });
        case "octavia-listener-create":
        case "octavia-pool-create":
        case "octavia-listener-delete":
        case "octavia-pool-delete":
          return getOctaviaComponentStatus(scope, {
            kind: message.kind, id: resourceId, loadBalancerId: message.loadBalancerId,
          });
        case "octavia-member-create":
        case "octavia-health-monitor-create":
        case "octavia-member-delete":
        case "octavia-health-monitor-delete":
          return getOctaviaComponentStatus(scope, {
            kind: message.kind, id: resourceId, loadBalancerId: message.loadBalancerId, poolId: message.poolId,
          });
        case "octavia-l7-policy-create":
        case "octavia-l7-policy-delete":
        case "octavia-l7-rule-create":
        case "octavia-l7-rule-delete":
          return getOctaviaComponentStatus(scope, {
            kind: message.kind, id: resourceId, loadBalancerId: message.loadBalancerId,
            listenerId: message.listenerId,
            ...("policyId" in message ? { policyId: message.policyId } : {}),
          });
        default:
          return readOperationStatus[message.kind](scope, resourceId);
      }
    },
    refetchInterval: ({ state: { data } }) => operationPollInterval(data, interval),
    staleTime: 0,
    retry: false,
  });
  useReportOperationOutcome(message, onOutcome, query.data, query.dataUpdatedAt);
  return null;
}

function SnapshotOperationObserver({
  message,
  onOutcome,
}: {
  message: SnapshotOperation;
  onOutcome: OnOutcome;
}) {
  const { scope, resourceId, bootVolumeId } = message;
  const volumeBacked = bootVolumeId !== null;
  const query = useQuery({
    ...instanceSnapshotStatusQueryOptions(scope, resourceId, bootVolumeId),
    select: (data) => instanceSnapshotReadback(data, volumeBacked),
    refetchInterval: ({ state: { data } }) =>
      operationPollInterval(data && instanceSnapshotReadback(data, volumeBacked)),
    staleTime: 0,
  });
  useReportOperationOutcome(message, onOutcome, query.data, query.dataUpdatedAt);
  return null;
}

function BatchOperationObserver({
  message,
  onReadback,
}: {
  message: BatchOperationMessage;
  onReadback: OnBatchReadback;
}) {
  const { acceptedAt, key, scope } = message;
  const { interval, deadline } = operationReadbackTiming(message);
  const { data, dataUpdatedAt } = useQuery({
    queryKey: ["operation-status", key],
    queryFn: (): Promise<MutationResult<BatchOperationObservation[]>> => {
      switch (message.kind) {
        case "instance-lifecycle-batch":
          return getNovaLifecycleBatchStatus(scope, { action: message.action, targets: message.targets.filter(({ outcome }) => !outcome) });
        case "volume-delete-batch":
          return getCinderVolumeDeleteBatchStatus(scope, message.targets.filter(({ outcome }) => !outcome));
        case "volume-snapshot-delete-batch":
          return getCinderSnapshotDeleteBatchStatus(scope, message.targets.filter(({ outcome }) => !outcome));
        case "volume-backup-delete-batch":
          return getCinderBackupDeleteBatchStatus(scope, message.targets.filter(({ outcome }) => !outcome));
      }
    },
    staleTime: 0,
    retry: false,
    refetchInterval: ({ state }) => state.data?.ok === false && !state.data.error.retryable ? false : interval,
  });

  useEffect(() => {
    if (!data || dataUpdatedAt < acceptedAt) return;
    if (data.ok && data.data.length) {
      onReadback(message, data.data);
    } else if (data.ok === false && !data.error.retryable &&
               data.error.code !== "authentication-required" && data.error.code !== "context-changed") {
      onReadback(message, [], true);
    }
  }, [acceptedAt, data, dataUpdatedAt, message, onReadback]);

  useEffect(() => {
    const timer = window.setTimeout(
      () => onReadback(message, [], true),
      Math.max(0, acceptedAt + deadline - Date.now()),
    );
    return () => window.clearTimeout(timer);
  }, [acceptedAt, deadline, message, onReadback]);
  return null;
}

export function OperationsProvider({
  children,
  historySessionKey,
}: {
  children: ReactNode;
  historySessionKey?: string;
}) {
  const { project, region, catalog, notificationPreferences } = useCloudContext();
  const queryClient = useQueryClient();
  const historyStore = useMemo(() => createOperationHistoryStore(historySessionKey), [historySessionKey]);
  const history = useSyncExternalStore(historyStore.subscribe, historyStore.getSnapshot, getEmptyOperationHistory);
  const [notificationsMuted, setNotificationsMuted] = useState(notificationPreferences.muted);
  const [muteRules, setMuteRules] = useState(notificationPreferences.rules);
  const [pendingMuteChange, setPendingMuteChange] = useState<NotificationMuteChange | null>(null);
  const savingMute = useRef(false);
  const [muteError, setMuteError] = useState(false);
  const allToastsMuted = notificationsMuted ||
    (pendingMuteChange !== null && "muted" in pendingMuteChange && pendingMuteChange.muted);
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

  useEffect(() => historyStore.connect(), [historyStore]);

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

  const registerOperation = useCallback((request: OperationRequest, options?: OperationRegistrationOptions) => {
    const message = createOperationMessage(
      request,
      Date.now(),
      crypto.randomUUID(),
    );
    historyStore.update((current) => addOperationMessage(current, message, options));
  }, [historyStore]);

  const stopCheckingBucketRemoval = useCallback((key: string) => {
    historyStore.update((current) => stopBucketRemovalCheck(current, scopeKey, key));
  }, [historyStore, scopeKey]);

  const onOutcome = useCallback(
    (message: ObservedOperationMessage, outcome: OperationSettlement) => {
      if (scopeKey !== operationScopeKey(message.scope)) return;
      if (message.kind === "dns-zone-import") {
        const { regionId, projectId } = message.scope;
        const prefix = [regionId, projectId, "designate"];
        void queryClient.invalidateQueries({ queryKey: [...prefix, "zone-imports"], exact: true });
        if (outcome === "succeeded") {
          void queryClient.invalidateQueries({ queryKey: [...prefix, "zones"], exact: true });
          void queryClient.invalidateQueries({ queryKey: globalSearchIndexKey(regionId, projectId), exact: true });
        }
      }
      if ((message.kind === "magnum-cluster-create" || message.kind === "magnum-node-group-create" || message.kind === "magnum-cluster-upgrade") &&
          (outcome === "succeeded" || outcome === "failed")) {
        const { regionId, projectId } = message.scope;
        const clusterId = message.kind === "magnum-node-group-create" ? message.clusterId : message.resourceId;
        const prefix = [regionId, projectId, "magnum"];
        void queryClient.invalidateQueries({ queryKey: [...prefix, "clusters"] });
        void queryClient.invalidateQueries({ queryKey: [...prefix, "cluster", clusterId] });
      }
      if (message.kind === "magnum-cluster-delete") {
        const { regionId, projectId } = message.scope;
        const prefix = [regionId, projectId, "magnum"];
        void queryClient.invalidateQueries({ queryKey: [...prefix, "clusters"] });
        if (outcome === "failed") {
          void queryClient.invalidateQueries({ queryKey: [...prefix, "cluster", message.resourceId], exact: true });
        }
        if (outcome === "succeeded") {
          void queryClient.invalidateQueries({ queryKey: globalSearchIndexKey(regionId, projectId), exact: true });
        }
      }
      if (message.kind === "magnum-node-group-delete" || message.kind === "magnum-node-group-resize" ||
          message.kind === "magnum-node-group-bounds") {
        const { regionId, projectId } = message.scope;
        const parent = [regionId, projectId, "magnum", "cluster", message.clusterId];
        void queryClient.invalidateQueries({ queryKey: [...parent, "nodegroups"], exact: true });
        if (outcome === "failed" || (outcome === "succeeded" && message.kind !== "magnum-node-group-delete")) {
          void queryClient.invalidateQueries({
            queryKey: [...parent, "nodegroup", message.resourceId], exact: true,
          });
        }
        if (outcome === "succeeded") {
          void queryClient.invalidateQueries({ queryKey: parent, exact: true });
          void queryClient.invalidateQueries({ queryKey: [regionId, projectId, "magnum", "clusters"] });
        }
      }
      if (message.kind === "barbican-order-create" && (outcome === "succeeded" || outcome === "failed")) {
        const { regionId, projectId } = message.scope;
        void queryClient.invalidateQueries({ queryKey: ordersQueryOptions(regionId, projectId).queryKey, exact: true });
        void queryClient.invalidateQueries({ queryKey: orderQueryOptions(regionId, projectId, message.resourceId).queryKey, exact: true });
        if (outcome === "succeeded") {
          void queryClient.invalidateQueries({ queryKey: secretsQueryOptions(regionId, projectId).queryKey, exact: true });
          if (message.orderType === "asymmetric")
            void queryClient.invalidateQueries({ queryKey: containersQueryOptions(regionId, projectId).queryKey, exact: true });
        }
      }
      if (message.kind === "volume-attachment-change" && (outcome === "succeeded" || outcome === "failed")) {
        const { regionId, projectId } = message.scope;
        const keys = [["volumes"], ["volume", message.resourceId], ["servers"], ["server", message.serverId]];
        for (const key of keys)
          void queryClient.invalidateQueries({ queryKey: [regionId, projectId, ...key] });
      }
      if ((message.kind === "volume-delete" || message.kind === "volume-create") &&
        (outcome === "succeeded" || outcome === "failed")) {
        const { regionId, projectId } = message.scope;
        const keys = [["volumes"], ["volume", message.resourceId]];
        if (outcome === "succeeded") keys.push(["project-quotas", "storage"]);
        for (const key of keys)
          void queryClient.invalidateQueries({ queryKey: [regionId, projectId, ...key] });
        if (outcome === "succeeded")
          void queryClient.invalidateQueries({ queryKey: globalSearchIndexKey(regionId, projectId), exact: true });
      }
      if (message.kind === "volume-extend" || message.kind === "volume-retype") {
        const { regionId, projectId } = message.scope;
        const keys = [["volumes"], ["volume", message.resourceId], ["project-quotas", "storage"]];
        if (message.kind === "volume-retype") {
          keys.push(["nova-boot-volume", message.resourceId], ["nova-boot-volume-candidates"], ["nova-boot-snapshot"]);
        }
        for (const key of keys)
          void queryClient.invalidateQueries({ queryKey: [regionId, projectId, ...key] });
      }
      if (message.kind === "volume-backup-create" || message.kind === "volume-backup-restore") {
        const { regionId, projectId } = message.scope;
        const volumeId = message.kind === "volume-backup-create" ? message.sourceId : message.resourceId;
        const keys = [["volume-backups"], ["volume", volumeId], ["volumes"], ["project-quotas", "storage"]];
        for (const key of keys)
          void queryClient.invalidateQueries({ queryKey: [regionId, projectId, ...key] });
        if (message.kind === "volume-backup-restore" && outcome === "succeeded")
          void queryClient.invalidateQueries({ queryKey: globalSearchIndexKey(regionId, projectId), exact: true });
      }
      if (message.kind === "volume-backup-delete") {
        const { regionId, projectId } = message.scope;
        void queryClient.invalidateQueries({ queryKey: [regionId, projectId, "volume-backups"] });
        void queryClient.invalidateQueries({ queryKey: [regionId, projectId, "project-quotas", "storage"] });
      }
      if (message.kind === "instance-interface-change" && (outcome === "succeeded" || outcome === "failed")) {
        const { regionId, projectId } = message.scope;
        const keys = [
          ["servers"], ["server", message.resourceId], ["server-interfaces", message.resourceId],
          ["ports"],
          ...message.ports.map(({ portId }) => ["port", portId]),
        ];
        for (const key of keys)
          void queryClient.invalidateQueries({ queryKey: [regionId, projectId, ...key] });
        void queryClient.invalidateQueries({ queryKey: novaActivityKeys(regionId, projectId, message.resourceId).all });
      }
      if (message.kind === "share-access-change" && (outcome === "succeeded" || outcome === "failed")) {
        const { regionId, projectId } = message.scope;
        const { shareId } = message;
        void queryClient.invalidateQueries({ queryKey: shareQueryOptions(regionId, projectId, shareId).queryKey, exact: true });
        void queryClient.invalidateQueries({ queryKey: shareAccessRulesQueryOptions(regionId, projectId, shareId).queryKey, exact: true });
      }
      if (message.kind === "share-delete" && (outcome === "succeeded" || outcome === "failed")) {
        const { regionId, projectId } = message.scope;
        void queryClient.invalidateQueries({ queryKey: sharesQueryOptions(regionId, projectId).queryKey });
        void queryClient.invalidateQueries({ queryKey: shareQueryOptions(regionId, projectId, message.resourceId).queryKey });
        if (outcome === "succeeded")
          void queryClient.invalidateQueries({ queryKey: globalSearchIndexKey(regionId, projectId), exact: true });
      }
      if (message.kind === "share-recycle-change" && outcome === "succeeded") {
        const { regionId, projectId } = message.scope;
        const keys = [
          sharesQueryOptions(regionId, projectId).queryKey,
          recycledSharesQueryOptions(regionId, projectId).queryKey,
          shareQueryOptions(regionId, projectId, message.resourceId).queryKey,
          globalSearchIndexKey(regionId, projectId),
        ];
        for (const queryKey of keys) void queryClient.invalidateQueries({ queryKey, exact: true });
      }
      if (message.kind === "load-balancer-delete" && (outcome === "succeeded" || outcome === "failed")) {
        const { regionId, projectId } = message.scope;
        const details = loadBalancerDetailsQueryOptions(regionId, projectId, message.resourceId);
        void queryClient.invalidateQueries({ queryKey: loadBalancersQueryOptions(regionId, projectId).queryKey, exact: true });
        void queryClient.invalidateQueries({ queryKey: details.queryKey, refetchType: outcome === "succeeded" ? "none" : "active" });
        if (outcome === "succeeded") {
          void queryClient.invalidateQueries({ queryKey: [regionId, projectId, "project-quotas", "load-balancing"] });
          void queryClient.invalidateQueries({ queryKey: globalSearchIndexKey(regionId, projectId), exact: true });
        }
      }
      if (isOctaviaComponentDeletion(message.kind) && "loadBalancerId" in message &&
          (outcome === "succeeded" || outcome === "failed")) {
        const { regionId, projectId } = message.scope;
        const details = loadBalancerDetailsQueryOptions(regionId, projectId, message.loadBalancerId);
        void queryClient.invalidateQueries({ queryKey: details.queryKey });
        void queryClient.invalidateQueries({ queryKey: loadBalancersQueryOptions(regionId, projectId).queryKey, exact: true });
        if (outcome === "succeeded")
          void queryClient.invalidateQueries({ queryKey: [regionId, projectId, "project-quotas", "load-balancing"] });
      }
      if (message.kind === "dns-recordset-change" && (outcome === "succeeded" || outcome === "failed")) {
        const { regionId, projectId } = message.scope;
        const { zoneId, zoneAccess } = message;
        const zones = zoneAccess === "shared" ? "shared-zones" : "zones";
        void queryClient.invalidateQueries({ queryKey: [regionId, projectId, "designate", zones, zoneId, "recordsets"], exact: true });
        if (zoneAccess === "owned")
          void queryClient.invalidateQueries({ queryKey: [regionId, projectId, "floating-ip-dns"] });
      }
      if (message.kind === "dns-zone-delete" && (outcome === "succeeded" || outcome === "failed")) {
        const { regionId, projectId } = message.scope;
        const prefix = [regionId, projectId, "designate"];
        void queryClient.invalidateQueries({ queryKey: [...prefix, "zones"], exact: true });
        void queryClient.invalidateQueries({
          queryKey: [...prefix, "zones", message.resourceId], refetchType: outcome === "succeeded" ? "none" : "active",
        });
        if (outcome === "succeeded") {
          void queryClient.invalidateQueries({ queryKey: [regionId, projectId, "floating-ip-dns"] });
          void queryClient.invalidateQueries({ queryKey: globalSearchIndexKey(regionId, projectId), exact: true });
        }
      }
      if (isStorageSnapshotDeletion(message.kind) && (outcome === "succeeded" || outcome === "failed")) {
        const { regionId, projectId } = message.scope;
        const volume = message.kind === "volume-snapshot-delete";
        const detailKey = volume
          ? [regionId, projectId, "snapshot", message.resourceId]
          : shareSnapshotQueryOptions(regionId, projectId, message.resourceId).queryKey;
        if (!volume)
          void queryClient.invalidateQueries({
            queryKey: shareSnapshotsQueryOptions(regionId, projectId).queryKey,
            exact: true,
          });
        void queryClient.invalidateQueries({ queryKey: detailKey });
      }
      if ((message.kind === "volume-snapshot-create" || message.kind === "volume-snapshot-delete") &&
        (outcome === "succeeded" || outcome === "failed")) {
        for (const volumeId of [null, message.sourceId])
          void queryClient.invalidateQueries({ queryKey: snapshotPagesKey(message.scope, volumeId) });
      }
      const state = typeof outcome === "string" ? outcome : outcome.state;
      if (isInstanceLifecycleKind(message.kind) && (state === "succeeded" || state === "failed")) {
        const { regionId, projectId } = message.scope;
        const keys = [["servers"], ["server", message.resourceId]];
        if (message.kind === "instance-rebuild" && message.bootVolumeId)
          keys.push(["volume", message.bootVolumeId]);
        for (const key of keys)
          void queryClient.invalidateQueries({ queryKey: [regionId, projectId, ...key] });
        void queryClient.invalidateQueries({ queryKey: novaActivityKeys(regionId, projectId, message.resourceId).all });
      }
      const completedAt = Date.now();
      historyStore.update((current) =>
        settleOperationMessage(current, message.key, outcome, completedAt),
      );
    },
    [historyStore, queryClient, scopeKey],
  );

  const onBatchReadback = useCallback<OnBatchReadback>((message, observations, stopWaiting) => {
    if (scopeKey !== operationScopeKey(message.scope)) return;
    const history = historyStore.getSnapshot();
    const updated = updateOperationBatch(history, message.key, observations, Date.now(), stopWaiting);
    if (updated === history) return;
    historyStore.update(() => updated);
    const previous = history.find((entry) => entry.key === message.key);
    if (!previous || !isBatchOperation(previous)) return;
    const { regionId, projectId } = message.scope;
    const resolved = observations.filter(({ id, requestId, outcome }) =>
      outcome !== "unverified" &&
      previous.targets.some((target) => !target.outcome && target.id === id && target.requestId === requestId),
    );
    if (!resolved.length) return;
    if (message.kind === "volume-backup-delete-batch") {
      void queryClient.invalidateQueries({ queryKey: [regionId, projectId, "volume-backups"] });
      if (resolved.some(({ outcome }) => outcome === "succeeded"))
        void queryClient.invalidateQueries({ queryKey: [regionId, projectId, "project-quotas", "storage"] });
    } else if (message.kind !== "instance-lifecycle-batch") {
      const snapshot = message.kind === "volume-snapshot-delete-batch";
      const list = snapshot ? snapshotPagesKey(message.scope) : [regionId, projectId, "volumes"];
      void queryClient.invalidateQueries({ queryKey: list });
      for (const { id } of resolved) void queryClient.invalidateQueries({ queryKey: [regionId, projectId, snapshot ? "snapshot" : "volume", id] });
      if (resolved.some(({ outcome }) => outcome === "succeeded")) {
        void queryClient.invalidateQueries({ queryKey: [regionId, projectId, "project-quotas", "storage"] });
        if (!snapshot) void queryClient.invalidateQueries({ queryKey: globalSearchIndexKey(regionId, projectId), exact: true });
      }
    } else {
      void queryClient.invalidateQueries({ queryKey: [regionId, projectId, "servers"] });
      for (const { id } of resolved) {
        void queryClient.invalidateQueries({ queryKey: [regionId, projectId, "server", id] });
        void queryClient.invalidateQueries({ queryKey: novaActivityKeys(regionId, projectId, id).all });
      }
    }
  }, [historyStore, queryClient, scopeKey]);

  useEffect(() => {
    const retained = new Set(history.map(({ key }) => key));
    const sent = announced.current;
    for (const key of sent) {
      if (!retained.has(key)) sent.delete(key);
    }
    if (!scopeKey) return;
    const ids = activeToasts.current.get(scopeKey) ?? new Set<string>();
    activeToasts.current.set(scopeKey, ids);
    const visible = new Set<string>();
    for (const message of messages) {
      if (message.dismissed || message.state === "pending") continue;
      const { deletedResource, serviceName } = operationMessageDetails(message);
      if (deletedResource || isNotificationMuted(allToastsMuted, muteRules, serviceName, message.state)) continue;
      visible.add(message.key);
    }
    for (const id of ids) {
      if (!visible.has(id)) {
        ids.delete(id);
        toast.dismiss(id);
      }
    }
    for (const message of unannouncedOperationMessages(messages, sent).reverse()) {
      const { key } = message;
      sent.add(key);
      if (!visible.has(key) || historyStore.isRestoredOutcome(key)) continue;
      ids.add(key);
      const remove = () => ids.delete(key);
      toast.custom(
        (id) => (
          <OperationToast
            message={message}
            onDismiss={() => {
              remove();
              toast.dismiss(id);
            }}
          />
        ),
        {
          id: key,
          toasterId: scopeKey,
          duration: operationToastDuration(message.state),
          onDismiss: remove,
          onAutoClose: remove,
        },
      );
    }
  }, [allToastsMuted, history, historyStore, messages, muteRules, scopeKey]);

  const markSeen = useCallback(() => {
    historyStore.update((current) =>
      current.map((message) =>
        message.unread && operationScopeKey(message.scope) === scopeKey
          ? { ...message, unread: false }
          : message,
      ),
    );
  }, [historyStore, scopeKey]);

  const dismissCompleted = useCallback((key?: string) => {
    historyStore.update((current) => dismissOperationMessages(current, scopeKey, key));
  }, [historyStore, scopeKey]);

  const saveMuteChange = async (change: NotificationMuteChange) => {
    if (!notificationPreferences.canSave || savingMute.current) return false;
    savingMute.current = true;
    setPendingMuteChange(change);
    try {
      const response = await fetch("/api/preferences/notifications", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        redirect: "error",
        body: JSON.stringify(change),
      });
      if (!response.ok) return false;
      if ("muted" in change) setNotificationsMuted(change.muted);
      else setMuteRules(change.rules);
      return true;
    } catch {
      return false;
    } finally {
      savingMute.current = false;
      setPendingMuteChange(null);
    }
  };

  const changeMute = (muted: boolean) => {
    if (!notificationPreferences.canSave || savingMute.current || muted === notificationsMuted) return;
    setMuteError(false);
    void saveMuteChange({ muted }).then((saved) => setMuteError(!saved));
  };

  return (
    <OperationsContext.Provider
      value={{
        messages, registerOperation, stopCheckingBucketRemoval, markSeen, dismissCompleted,
        clearHistory: historyStore.discard,
        notificationsMuted: allToastsMuted,
        muteRules, muteChangePending: pendingMuteChange !== null, muteError, changeMute,
        saveMuteRules: (rules) => saveMuteChange({ rules }),
        canSaveMute: notificationPreferences.canSave,
      }}
    >
      {children}
      {scopeKey ? (
        <Toaster
          id={scopeKey}
          position="bottom-right"
          mobileOffset={{ bottom: 64, left: 16, right: 16 }}
          expand
          visibleToasts={2}
          containerAriaLabel="Operation notifications"
          toastOptions={{
            className: "w-full",
          }}
        />
      ) : null}
      {messages.map((message) => {
        if (message.state !== "pending" || !isObservedOperation(message)) return null;
        if (isBatchOperation(message)) {
          return <BatchOperationObserver key={message.key} message={message} onReadback={onBatchReadback} />;
        }
        return message.kind === "instance-snapshot-create" ? (
          <SnapshotOperationObserver
            key={message.key}
            message={message}
            onOutcome={onOutcome}
          />
        ) : (
          <OperationObserver
            key={message.key}
            message={message}
            onOutcome={onOutcome}
          />
        );
      })}
    </OperationsContext.Provider>
  );
}

export function useOperations() {
  const context = useContext(OperationsContext);
  if (!context) throw new Error("Missing operations provider");
  return context;
}
