"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { useQuery } from "@tanstack/react-query";
import { Plus, Save } from "lucide-react";

import { OctaviaBarbicanReference } from "@/components/LoadBalancer/OctaviaBarbicanReference";
import { OctaviaMutationReloadDialog } from "@/components/LoadBalancer/OctaviaMutationReloadDialog";
import { OctaviaTlsReferenceField } from "@/components/LoadBalancer/OctaviaTlsReferenceField";
import { MutationAlert } from "@/components/mutations/MutationAlert";
import { MutationConfirmationDialog } from "@/components/mutations/MutationConfirmationDialog";
import { QuotaImpactPreview } from "@/components/quotas/QuotaImpactPreview";
import { ResourceLink } from "@/components/resources/ResourceLink";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { useProjectQuotaImpact } from "@/hooks/queries/useQuotas";
import { useRegisterOctaviaComponent } from "@/hooks/useRegisterOctaviaComponent";
import { useOctaviaBarbicanNames } from "@/hooks/queries/useOctaviaBarbicanNames";
import { useOctaviaMutationRecovery } from "@/hooks/useOctaviaMutationRecovery";
import {
  couldBeUnconfirmedOpenStackWrite,
  type MutationScope,
} from "@/lib/mutations";
import type { OpenStackServiceCapabilities } from "@/lib/openstack/capabilities";
import {
  listOctaviaTlsSecretsAction,
  mutateLoadBalancerPoolAction,
  type OctaviaPoolMutation,
} from "@/lib/openstack/octavia-actions";
import { getOctaviaComponentStatus } from "@/lib/openstack/octavia-component-status-actions";
import {
  canChangeOctaviaListener,
  isOctaviaAmphoraProvider,
} from "@/lib/openstack/octavia";
import { octaviaTlsSecretId } from "@/lib/openstack/octavia-listener-settings";
import {
  availablePoolPersistenceModes,
  availablePoolProtocols,
  canAttachNewOctaviaPool,
  canEditPoolTlsReferences,
  describePoolPersistence,
  formatPoolAlgorithm,
  formatPoolPersistence,
  OCTAVIA_POOL_ALGORITHMS,
  octaviaPoolDeletionBlock,
  poolPersistenceError,
  poolTlsEditBlock,
  poolTlsReadApiVersion,
  readPoolPersistence,
  readPoolTls,
  type OctaviaPoolAlgorithm,
  type OctaviaPoolPersistenceMode,
  type OctaviaPoolProtocol,
  type PoolTlsReferenceKind,
} from "@/lib/openstack/octavia-pool-settings";
import type {
  OctaviaL7Policy,
  OctaviaListener,
  OctaviaPool,
} from "@/types/openstack";

export type PoolDialogAction =
  | { action: "create" }
  | { action: "edit"; pool: OctaviaPool }
  | { action: "delete"; pool: OctaviaPool };

type PoolDialogOperations =
  | {
      target: Extract<PoolDialogAction, { action: "create" }>;
      creation: {
        provider?: string;
        capabilities: OpenStackServiceCapabilities;
        listeners: OctaviaListener[];
      };
      l7Policies?: never;
    }
  | {
      target: Extract<PoolDialogAction, { action: "edit" }>;
      creation?: never;
      l7Policies?: never;
    }
  | {
      target: Extract<PoolDialogAction, { action: "delete" }>;
      creation?: never;
      l7Policies:
        | ReadonlyArray<Pick<OctaviaL7Policy, "redirect_pool_id">>
        | null
        | undefined;
    };

const NO_LISTENER = "none";
const NO_PERSISTENCE = "none";
const KEEP_MEMBER_CA = "keep-member-ca";

export function PoolMutationDialog({
  target,
  loadBalancerId,
  creation,
  backendTlsSupported,
  changesAvailable,
  l7Policies,
  scope,
  onClose,
  onCloseAutoFocus,
  onRefresh,
  onSuccess,
}: {
  loadBalancerId: string;
  backendTlsSupported?: boolean;
  changesAvailable: boolean;
  scope: MutationScope;
  onClose: () => void;
  onCloseAutoFocus?: React.ComponentProps<
    typeof DialogContent
  >["onCloseAutoFocus"];
  onRefresh: () => Promise<void>;
  onSuccess: (message: string) => Promise<void> | void;
} & PoolDialogOperations) {
  const creating = target.action === "create";
  const registerComponent = useRegisterOctaviaComponent();
  const pool = creating ? undefined : target.pool;
  const [initial] = useState(() => ({
    name: pool?.name ?? "",
    description: pool?.description ?? "",
    adminStateUp: pool?.admin_state_up ?? true,
    algorithm: pool?.lb_algorithm ?? "ROUND_ROBIN",
    persistence: readPoolPersistence(pool?.session_persistence),
    tls: pool ? readPoolTls(pool) : null,
  }));
  const [name, setName] = useState(initial.name);
  const [description, setDescription] = useState(initial.description);
  const [adminStateUp, setAdminStateUp] = useState(initial.adminStateUp);
  const [algorithm, setAlgorithm] = useState(initial.algorithm);
  const [listenerId, setListenerId] = useState(NO_LISTENER);
  const [protocol, setProtocol] = useState<OctaviaPoolProtocol>("HTTP");
  const [tlsEnabled, setTlsEnabled] = useState(initial.tls?.enabled ?? false);
  const [caSecretId, setCaSecretId] = useState("");
  const [referenceChange, setReferenceChange] = useState<{
    kind: PoolTlsReferenceKind;
    after: string | null;
  } | null>(null);
  const chooseProtocol = (next: OctaviaPoolProtocol) => {
    setProtocol(next);
    if (next !== "HTTP") {
      setTlsEnabled(false);
      setCaSecretId("");
    }
  };
  const initialPersistenceMode = initial.persistence?.type ?? NO_PERSISTENCE;
  const initialCookieName = initial.persistence?.cookie_name ?? "";
  const [persistenceMode, setPersistenceMode] = useState(
    initialPersistenceMode,
  );
  const [cookieName, setCookieName] = useState(initialCookieName);
  const [error, setError] = useState<string | null>(null);
  const [submission] = useState(() => ({ scope, loadBalancerId }));
  const { recovery, setRecovery } = useOctaviaMutationRecovery(
    submission.scope,
    "pool",
    submission.loadBalancerId,
    target.action,
    pool?.id,
  );
  const [pending, startTransition] = useTransition();
  const inFlight = useRef(false);
  const recoveryFocus = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (recovery && !pending) recoveryFocus.current?.focus();
  }, [recovery, pending]);
  const canChange =
    changesAvailable && (!pool || canChangeOctaviaListener(pool));
  const quota = useProjectQuotaImpact({
    enabled: creating && !recovery,
    projectId: scope.projectId,
    regionId: scope.regionId,
    requests: [{ metricId: "pool", requested: 1 }],
    serviceId: "load-balancing",
  });
  const protocolsFor = (listenerProtocol?: string) =>
    creation
      ? availablePoolProtocols(
          creation.provider,
          creation.capabilities,
          listenerProtocol,
        )
      : [];
  const eligibleListeners =
    creation?.listeners.filter(
      (listener) =>
        canAttachNewOctaviaPool(listener) &&
        protocolsFor(listener.protocol).length > 0,
    ) ?? [];
  const selectedListener = eligibleListeners.find(
    ({ id }) => id === listenerId,
  );
  const protocols = protocolsFor(selectedListener?.protocol);
  const staleListener = listenerId !== NO_LISTENER && !selectedListener;
  const activeProtocol = creating ? protocol : (pool?.protocol ?? "");
  const showBackendTls =
    activeProtocol === "HTTP" &&
    (creation
      ? isOctaviaAmphoraProvider(creation.provider) &&
        Boolean(poolTlsReadApiVersion(creation.capabilities))
      : target.action === "edit" && backendTlsSupported);
  const tlsBlock = creating ? null : poolTlsEditBlock(initial.tls);
  const barbicanNames = useOctaviaBarbicanNames(
    submission.scope.regionId,
    submission.scope.projectId,
    !recovery && showBackendTls && initial.tls
      ? [initial.tls.caRef, initial.tls.clientRef, initial.tls.crlRef]
      : [],
  );
  const showTlsReferences =
    target.action === "edit" &&
    showBackendTls &&
    canEditPoolTlsReferences(initial.tls);
  const tlsSecrets = useQuery({
    queryKey: [
      submission.scope.regionId,
      submission.scope.projectId,
      "octavia",
      "tls-secrets",
    ],
    queryFn: () => listOctaviaTlsSecretsAction(submission.scope),
    enabled:
      !recovery &&
      Boolean(showTlsReferences || (showBackendTls && !tlsBlock && tlsEnabled)),
    staleTime: 0,
    retry: false,
  });
  const close = () => {
    if (!pending && !inFlight.current) onClose();
  };
  const run = (input: OctaviaPoolMutation) => {
    if (pending || inFlight.current || recovery || !canChange) return;
    inFlight.current = true;
    setError(null);
    startTransition(async () => {
      try {
        const result = await mutateLoadBalancerPoolAction(
          submission.scope,
          submission.loadBalancerId,
          input,
        ).catch(() => undefined);
        if (
          !result ||
          (!result.ok && couldBeUnconfirmedOpenStackWrite(result.error))
        ) {
          setRecovery({
            kind: "unconfirmed",
            message:
              input.action === "create"
                ? "Octavia did not confirm pool creation. Check the pools, then reload this page before trying again."
                : input.action === "delete"
                  ? "Octavia did not confirm the deletion request. Check the deletion status before continuing."
                  : "Octavia did not confirm the update. Reload the current pool before editing again.",
          });
          return;
        }
        if (result.ok) {
          if (input.action === "create") {
            registerComponent(
              {
                kind: "octavia-pool-create",
                loadBalancerId: submission.loadBalancerId,
              },
              result,
              input.name ?? "",
            );
          } else if (input.action === "delete" && target.action === "delete") {
            registerComponent(
              {
                kind: "octavia-pool-delete",
                loadBalancerId: submission.loadBalancerId,
              },
              result,
              target.pool.name ?? "",
            );
          }
          await onSuccess(result.message);
          return;
        }
        const { code, message } = result.error;
        if (
          code === "context-changed" ||
          (!creating && (code === "conflict" || code === "not-found"))
        ) {
          setRecovery({ kind: "stale", message });
          return;
        }
        setError(message);
        if (
          creating &&
          (code === "conflict" ||
            code === "validation-failed" ||
            code === "not-found")
        ) {
          await onRefresh().catch(() => undefined);
        }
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
        if (target.action === "delete" && recovery.kind === "unconfirmed") {
          const result = await getOctaviaComponentStatus(submission.scope, {
            kind: "octavia-pool-delete",
            id: target.pool.id,
            loadBalancerId: submission.loadBalancerId,
          });
          if (!result.ok || result.data !== "succeeded") {
            setError(
              !result.ok
                ? result.error.message
                : "The pool has not been confirmed deleted.",
            );
            return;
          }
          await onSuccess("Pool deletion confirmed.");
          setRecovery(null);
          return;
        }
        await onRefresh();
        if (!creating || recovery.kind === "stale") setRecovery(null);
        onClose();
      } catch {
        setError("Could not verify the current pool state. Try again.");
      } finally {
        inFlight.current = false;
      }
    });
  };

  if (
    recovery &&
    !(target.action === "delete" && recovery.kind === "unconfirmed")
  ) {
    const creationUnknown = creating && recovery.kind === "unconfirmed";
    return (
      <OctaviaMutationReloadDialog
        title={
          creationUnknown ? "Pool creation unconfirmed" : "Reload pool details"
        }
        reason={recovery.message}
        confirmLabel={creationUnknown ? "Refresh and close" : undefined}
        error={error}
        pending={pending}
        onClose={close}
        onCloseAutoFocus={onCloseAutoFocus}
        onReload={check}
      />
    );
  }

  if (target.action === "delete") {
    const dependencyBlock = octaviaPoolDeletionBlock(
      target.pool,
      l7Policies ?? [],
    );
    const checking = !dependencyBlock && l7Policies === undefined;
    const blocked =
      dependencyBlock ??
      (checking
        ? "Checking L7 policy dependencies."
        : l7Policies === null
          ? "The pool's L7 policy dependencies could not be verified. Close this dialog and retry."
          : null);
    return (
      <MutationConfirmationDialog
        open
        onOpenChange={(open) => !open && close()}
        onCloseAutoFocus={onCloseAutoFocus}
        title={recovery ? "Pool deletion unconfirmed" : "Delete pool?"}
        description={
          recovery ? (
            <span ref={recoveryFocus} tabIndex={-1}>
              {recovery.message}
            </span>
          ) : (
            <>
              <span className="wrap-anywhere font-medium">
                {target.pool.name || target.pool.id}
              </span>{" "}
              will be permanently deleted.
              {target.pool.listeners?.length
                ? " Listeners using this as their default pool will lose that default route."
                : ""}
            </>
          )
        }
        confirmLabel={recovery ? "Check deletion status" : "Delete pool"}
        pendingLabel={recovery ? "Checking deletion status" : "Deleting pool"}
        variant={recovery ? "default" : "destructive"}
        pending={pending}
        error={error}
        confirmDisabled={!recovery && (!canChange || Boolean(blocked))}
        onConfirm={
          recovery
            ? check
            : () => {
                if (!blocked)
                  run({
                    action: "delete",
                    id: target.pool.id,
                    listenerIds: target.pool.listeners!.map(({ id }) => id),
                  });
              }
        }
      >
        {blocked && !recovery ? (
          <MutationAlert variant={checking ? "info" : "warning"}>
            {blocked}
          </MutationAlert>
        ) : null}
      </MutationConfirmationDialog>
    );
  }

  const supportedAlgorithm = OCTAVIA_POOL_ALGORITHMS.includes(
    algorithm as OctaviaPoolAlgorithm,
  );
  const persistenceModes = availablePoolPersistenceModes(activeProtocol);
  const canEditPersistence =
    persistenceModes.length > 0 && initial.persistence !== undefined;
  const persistence =
    persistenceMode === NO_PERSISTENCE
      ? null
      : {
          type: persistenceMode as OctaviaPoolPersistenceMode,
          ...(persistenceMode === "APP_COOKIE"
            ? { cookie_name: cookieName }
            : {}),
        };
  const persistenceChanged =
    canEditPersistence &&
    (persistenceMode !== initialPersistenceMode ||
      (persistenceMode === "APP_COOKIE" && cookieName !== initialCookieName));
  const persistenceError = persistenceChanged
    ? poolPersistenceError(activeProtocol, persistence)
    : null;
  const tlsChanged =
    tlsEnabled !== (initial.tls?.enabled ?? false) || Boolean(caSecretId);
  const tlsUnavailable = tlsChanged && (!showBackendTls || tlsBlock);
  const currentCaId = octaviaTlsSecretId(initial.tls?.caRef);
  const currentCrlId = octaviaTlsSecretId(initial.tls?.crlRef);
  const currentClientId = octaviaTlsSecretId(initial.tls?.clientRef);
  const caOptions = tlsSecrets.isError
    ? []
    : (tlsSecrets.data ?? []).filter(({ id }) => id !== currentCaId);
  const selectedCa = caOptions.find(({ id }) => id === caSecretId);
  const referenceOptions = caOptions.filter(
    ({ id }) => id !== currentCrlId && id !== currentClientId,
  );
  const referenceUnavailable =
    referenceChange && (!showTlsReferences || tlsChanged);
  const referenceError =
    referenceChange?.after != null &&
    !referenceOptions.some(({ id }) => id === referenceChange.after);
  const tlsError =
    tlsChanged && tlsEnabled
      ? caSecretId && !selectedCa
        ? "The selected member CA is no longer available."
        : !initial.tls?.caRef && !selectedCa
          ? "Select a member CA certificate."
          : null
      : null;
  const unchanged =
    name === initial.name &&
    description === initial.description &&
    adminStateUp === initial.adminStateUp &&
    algorithm === initial.algorithm &&
    !persistenceChanged &&
    !tlsChanged &&
    !referenceChange;
  const disabled =
    !canChange ||
    Boolean(persistenceError) ||
    Boolean(tlsError) ||
    Boolean(tlsUnavailable) ||
    Boolean(referenceUnavailable) ||
    referenceError ||
    (creating
      ? staleListener ||
        !protocols.includes(protocol) ||
        quota.issues.length > 0
      : unchanged);
  return (
    <Dialog open onOpenChange={(open) => !open && close()}>
      <DialogContent
        className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-lg"
        onCloseAutoFocus={onCloseAutoFocus}
        showCloseButton={!pending}
      >
        <DialogHeader>
          <DialogTitle>{creating ? "Create pool" : "Edit pool"}</DialogTitle>
          <DialogDescription>
            {creating
              ? "Configure an Octavia backend pool."
              : pool?.name || pool?.id}
          </DialogDescription>
        </DialogHeader>
        <form
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (pending || disabled) return;
            const fields = { name, description, adminStateUp, algorithm };
            if (target.action === "create" && supportedAlgorithm) {
              run({
                ...fields,
                action: "create",
                protocol,
                algorithm: algorithm as OctaviaPoolAlgorithm,
                listenerId: selectedListener?.id,
                ...(persistence ? { persistence } : {}),
                ...(tlsChanged && selectedCa
                  ? { backendTls: { caSecretId: selectedCa.id } }
                  : {}),
              });
            } else if (target.action === "edit") {
              run({
                ...fields,
                action: "edit",
                id: target.pool.id,
                source: {
                  name: initial.name,
                  description: initial.description,
                  adminStateUp: initial.adminStateUp,
                  algorithm: initial.algorithm,
                },
                ...(persistenceChanged && initial.persistence !== undefined
                  ? {
                      persistence: {
                        before: initial.persistence,
                        after: persistence,
                      },
                    }
                  : {}),
                ...(tlsChanged && initial.tls
                  ? {
                      backendTls: {
                        before: initial.tls,
                        enabled: tlsEnabled,
                        ...(selectedCa ? { caSecretId: selectedCa.id } : {}),
                      },
                    }
                  : {}),
                ...(referenceChange && initial.tls
                  ? {
                      [referenceChange.kind === "crl"
                        ? "backendCrl"
                        : "backendClientCertificate"]: {
                        before: initial.tls,
                        after: referenceChange.after,
                      },
                    }
                  : {}),
              });
            }
          }}
        >
          {error ? (
            <MutationAlert variant="error">{error}</MutationAlert>
          ) : null}
          {tlsUnavailable || referenceUnavailable ? (
            <MutationAlert variant="warning">
              Backend TLS settings are no longer available. Reopen the form to
              review your changes.
            </MutationAlert>
          ) : null}
          <div className="space-y-2">
            <Label htmlFor="pool-name">Name</Label>
            <Input
              id="pool-name"
              value={name}
              maxLength={255}
              onChange={(event) => setName(event.target.value)}
              disabled={pending}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="pool-description">Description</Label>
            <Textarea
              id="pool-description"
              value={description}
              maxLength={255}
              onChange={(event) => setDescription(event.target.value)}
              disabled={pending}
            />
          </div>
          {creating ? (
            <div className="space-y-2">
              <Label htmlFor="pool-listener">Default pool for</Label>
              <Select
                value={listenerId}
                disabled={pending}
                onValueChange={(next) => {
                  setListenerId(next);
                  const listener = eligibleListeners.find(
                    ({ id }) => id === next,
                  );
                  const allowed = protocolsFor(listener?.protocol);
                  if (!allowed.includes(protocol) && allowed[0]) {
                    chooseProtocol(
                      listener?.protocol === "HTTPS" &&
                        allowed.includes("HTTPS")
                        ? "HTTPS"
                        : allowed[0],
                    );
                  }
                }}
              >
                <SelectTrigger id="pool-listener" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={NO_LISTENER}>No listener</SelectItem>
                  {staleListener ? (
                    <SelectItem value={listenerId} disabled>
                      Listener no longer available
                    </SelectItem>
                  ) : null}
                  {eligibleListeners.map((listener) => (
                    <SelectItem key={listener.id} value={listener.id}>
                      {listener.name || listener.id} ({listener.protocol}:
                      {listener.protocol_port})
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          ) : null}
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="min-w-0 space-y-2">
              <Label htmlFor="pool-protocol">Protocol</Label>
              {creating ? (
                <Select
                  value={protocol}
                  onValueChange={(next) =>
                    chooseProtocol(next as OctaviaPoolProtocol)
                  }
                  disabled={pending}
                >
                  <SelectTrigger id="pool-protocol" className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {protocols.map((value) => (
                      <SelectItem key={value} value={value}>
                        {value}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              ) : (
                <Input
                  id="pool-protocol"
                  value={pool?.protocol ?? ""}
                  readOnly
                />
              )}
            </div>
            <div className="min-w-0 space-y-2">
              <Label htmlFor="pool-algorithm">Algorithm</Label>
              <Select
                value={algorithm}
                onValueChange={setAlgorithm}
                disabled={pending}
              >
                <SelectTrigger id="pool-algorithm" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {!OCTAVIA_POOL_ALGORITHMS.includes(
                    initial.algorithm as OctaviaPoolAlgorithm,
                  ) ? (
                    <SelectItem value={initial.algorithm}>
                      {initial.algorithm}
                    </SelectItem>
                  ) : null}
                  {OCTAVIA_POOL_ALGORITHMS.map((value) => (
                    <SelectItem key={value} value={value}>
                      {formatPoolAlgorithm(value)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
          {showBackendTls ? (
            <fieldset className="min-w-0 space-y-2">
              <legend className="text-sm font-medium">Backend TLS</legend>
              {initial.tls?.caRef ? (
                <OctaviaBarbicanReference
                  reference={initial.tls.caRef}
                  names={barbicanNames}
                  alternate="Open current member CA"
                  newTab
                  className="text-xs"
                />
              ) : null}
              {tlsBlock ? (
                <p className="text-sm text-muted-foreground">{tlsBlock}</p>
              ) : (
                <>
                  <Label
                    htmlFor="pool-tls-enabled"
                    className="flex items-center gap-2"
                  >
                    <Checkbox
                      id="pool-tls-enabled"
                      checked={tlsEnabled}
                      disabled={pending || referenceChange !== null}
                      onCheckedChange={(checked) => {
                        setTlsEnabled(checked === true);
                        if (checked !== true) setCaSecretId("");
                      }}
                    />
                    Encrypt connections to members
                  </Label>
                  {tlsEnabled ? (
                    <>
                      <Label htmlFor="pool-member-ca">
                        Member CA certificate
                      </Label>
                      <Select
                        disabled={pending || referenceChange !== null}
                        value={
                          selectedCa?.id ?? (caSecretId ? "" : KEEP_MEMBER_CA)
                        }
                        onValueChange={(id) =>
                          setCaSecretId(id === KEEP_MEMBER_CA ? "" : id)
                        }
                      >
                        <SelectTrigger
                          id="pool-member-ca"
                          className="w-full"
                          aria-invalid={Boolean(tlsError)}
                          aria-describedby="pool-member-ca-help"
                        >
                          <SelectValue placeholder="Selected member CA unavailable" />
                        </SelectTrigger>
                        <SelectContent className="max-w-[var(--radix-select-content-available-width)]">
                          <SelectItem value={KEEP_MEMBER_CA}>
                            {initial.tls?.caRef
                              ? "Keep current member CA"
                              : "Select a Barbican secret"}
                          </SelectItem>
                          {caOptions.map(({ id, name }) => (
                            <SelectItem
                              key={id}
                              value={id}
                              className="wrap-anywhere"
                            >
                              {name ? `${name} (${id.slice(0, 8)})` : id}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      <p
                        id="pool-member-ca-help"
                        className="text-xs text-muted-foreground"
                      >
                        A PEM CA certificate stored as a binary secret in{" "}
                        <ResourceLink
                          href="/key-manager/secrets"
                          target="_blank"
                        >
                          Key Manager
                        </ResourceLink>
                        .
                      </p>
                      {tlsError ? (
                        <MutationAlert>{tlsError}</MutationAlert>
                      ) : null}
                    </>
                  ) : null}
                  {tlsChanged && !creating && !tlsEnabled ? (
                    <MutationAlert variant="warning">
                      Disabling TLS sends member traffic unencrypted. The member
                      CA stays configured.
                    </MutationAlert>
                  ) : tlsChanged && !creating && pool?.members?.length ? (
                    <MutationAlert variant="warning">
                      This change affects connections to existing pool members.
                    </MutationAlert>
                  ) : null}
                </>
              )}
              {showTlsReferences
                ? (["client", "crl"] as const).map((kind) => (
                    <OctaviaTlsReferenceField
                      key={kind}
                      names={barbicanNames}
                      id={`pool-backend-${kind}`}
                      kind={kind}
                      current={
                        kind === "client"
                          ? initial.tls?.clientRef
                          : initial.tls?.crlRef
                      }
                      after={
                        referenceChange?.kind === kind
                          ? referenceChange.after
                          : undefined
                      }
                      choices={referenceOptions}
                      disabled={
                        pending ||
                        tlsChanged ||
                        Boolean(
                          referenceChange && referenceChange.kind !== kind,
                        )
                      }
                      onChange={(after) =>
                        setReferenceChange(
                          after === undefined ? null : { kind, after },
                        )
                      }
                    />
                  ))
                : null}
              {tlsSecrets.isError &&
              (showTlsReferences || (tlsEnabled && !tlsBlock)) ? (
                <MutationAlert variant="warning">
                  Could not load Barbican secrets.
                </MutationAlert>
              ) : null}
            </fieldset>
          ) : null}
          <div className="space-y-2">
            <Label
              htmlFor={
                canEditPersistence ? "pool-session-persistence" : undefined
              }
            >
              Session persistence
            </Label>
            {canEditPersistence ? (
              <Select
                value={persistenceMode}
                onValueChange={setPersistenceMode}
                disabled={pending}
              >
                <SelectTrigger id="pool-session-persistence" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={NO_PERSISTENCE}>None</SelectItem>
                  {persistence &&
                  !persistenceModes.some((mode) => mode === persistenceMode) ? (
                    <SelectItem value={persistenceMode} disabled>
                      {formatPoolPersistence(persistenceMode)} (not available)
                    </SelectItem>
                  ) : null}
                  {persistenceModes.map((mode) => (
                    <SelectItem key={mode} value={mode}>
                      {formatPoolPersistence(mode)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            ) : (
              <p className="text-sm text-muted-foreground">
                {describePoolPersistence(pool?.session_persistence)}
              </p>
            )}
            {canEditPersistence &&
            persistenceMode === "APP_COOKIE" &&
            activeProtocol === "HTTP" ? (
              <div className="space-y-2">
                <Label htmlFor="pool-cookie-name">Cookie name</Label>
                <Input
                  id="pool-cookie-name"
                  value={cookieName}
                  maxLength={255}
                  onChange={(event) => setCookieName(event.target.value)}
                  disabled={pending}
                  aria-invalid={Boolean(persistenceError)}
                  autoComplete="off"
                />
              </div>
            ) : null}
            {persistenceError ? (
              <MutationAlert variant="error">{persistenceError}</MutationAlert>
            ) : persistenceChanged && !creating && initial.persistence ? (
              <MutationAlert variant="warning">
                Changing session persistence can send existing sessions to a
                different backend.
              </MutationAlert>
            ) : null}
          </div>
          <div className="flex items-center gap-2">
            <Checkbox
              id="pool-admin-state"
              checked={adminStateUp}
              onCheckedChange={(value) => setAdminStateUp(value === true)}
              disabled={pending}
            />
            <Label htmlFor="pool-admin-state">Administratively enabled</Label>
          </div>
          {creating ? (
            <QuotaImpactPreview
              impacts={quota.impacts}
              loading={quota.loading}
              unavailableMessage={quota.unavailableMessage}
            />
          ) : null}
          {creating && quota.issues.length > 0 ? (
            <MutationAlert>{quota.issues.join(" ")}</MutationAlert>
          ) : null}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={pending}
              onClick={close}
            >
              Cancel
            </Button>
            <Button type="submit" loading={pending} disabled={disabled}>
              {creating ? <Plus /> : <Save />}
              {creating ? "Create pool" : "Save changes"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
