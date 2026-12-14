"use client";

import { useEffect, useRef, useState } from "react";
import { Check, Plus, RefreshCw, Settings2, Trash2 } from "lucide-react";
import { JsonEditor } from "@/components/JsonEditor";
import { MutationAlert } from "@/components/mutations/MutationAlert";
import { MutationConfirmationDialog } from "@/components/mutations/MutationConfirmationDialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  validateBucketLifecycleJson,
  validateBucketPolicyJson,
} from "@/lib/json-document";
import {
  getBucketSetting,
  getBucketSettings,
  removeBucketCors,
  removeBucketLifecycle,
  removeBucketPolicy,
  saveBucketCors,
  saveBucketLifecycle,
  saveBucketPolicy,
  updateBucketVersioning,
  type BucketCorsRule,
  type BucketSetting,
  type BucketSettingsSection,
  type BucketSettingsResult,
  type BucketVersioningState,
} from "@/lib/s3/bucket-actions";
import {
  couldBeUnconfirmedWrite,
  type MutationResult,
  type MutationScope,
} from "@/lib/mutations";
import { useDialogFocusReturn } from "@/hooks/useDialogFocusReturn";
import { startObjectStorageCredentialRefresh } from "@/lib/s3/auth-navigation";

const CORS_METHODS = ["GET", "PUT", "POST", "DELETE", "HEAD"] as const;

type EditableCorsRule = {
  id: string;
  allowedHeaders: string;
  allowedMethods: string[];
  allowedOrigins: string;
  exposeHeaders: string;
  maxAgeSeconds: string;
};

type SettingsSnapshot = Extract<BucketSettingsResult, { ok: true }>;
type RemovalSection = Exclude<BucketSettingsSection, "versioning">;
type Recovery = Partial<Record<BucketSettingsSection, "unconfirmed" | "stale">>;

const sectionLabels = {
  policy: "policy",
  cors: "CORS configuration",
  lifecycle: "lifecycle configuration",
  versioning: "versioning state",
};

const removalDetails = {
  policy: {
    title: "Remove bucket policy?",
    description:
      "Requests will fall back to IAM permissions and any remaining bucket ACLs.",
    label: "Remove policy",
    pending: "Removing policy",
  },
  cors: {
    title: "Remove CORS configuration?",
    description:
      "Browser requests from other origins will no longer be authorized by this bucket configuration.",
    label: "Remove CORS",
    pending: "Removing CORS",
  },
  lifecycle: {
    title: "Remove lifecycle configuration?",
    description:
      "Automatic expiration, transition, and incomplete-upload cleanup rules will stop running for this bucket.",
    label: "Remove lifecycle",
    pending: "Removing lifecycle",
  },
};

function isReadable(setting: BucketSetting<unknown>) {
  return setting.status === "loaded" || setting.status === "not-configured";
}

function policyTemplate(bucketArn: string) {
  return JSON.stringify(
    {
      Version: "2012-10-17",
      Statement: [
        {
          Sid: "BucketAccess",
          Effect: "Allow",
          Principal: { AWS: ["arn:aws:iam::ACCOUNT_ID:root"] },
          Action: ["s3:GetObject"],
          Resource: [`${bucketArn}/*`],
        },
      ],
    },
    null,
    2,
  );
}

function lifecycleTemplate() {
  return JSON.stringify(
    {
      Rules: [
        {
          ID: "expire-temporary-objects",
          Status: "Enabled",
          Prefix: "tmp/",
          Expiration: { Days: 30 },
          AbortIncompleteMultipartUpload: { DaysAfterInitiation: 7 },
        },
      ],
    },
    null,
    2,
  );
}

function newCorsRule(index: number): EditableCorsRule {
  return {
    id: `rule-${index + 1}`,
    allowedHeaders: "*",
    allowedMethods: ["GET"],
    allowedOrigins: "",
    exposeHeaders: "ETag, x-amz-request-id",
    maxAgeSeconds: "3600",
  };
}

function editableCorsRule(rule: BucketCorsRule): EditableCorsRule {
  return {
    id: rule.id,
    allowedHeaders: rule.allowedHeaders.join(", "),
    allowedMethods: rule.allowedMethods,
    allowedOrigins: rule.allowedOrigins.join(", "),
    exposeHeaders: rule.exposeHeaders.join(", "),
    maxAgeSeconds:
      rule.maxAgeSeconds === null ? "" : String(rule.maxAgeSeconds),
  };
}

function splitValues(value: string) {
  return value
    .split(/[\n,]/)
    .map((item) => item.trim())
    .filter(Boolean);
}

function corsRuleValue(rule: EditableCorsRule): BucketCorsRule {
  const maxAge = rule.maxAgeSeconds.trim();
  return {
    id: rule.id,
    allowedHeaders: splitValues(rule.allowedHeaders),
    allowedMethods: rule.allowedMethods,
    allowedOrigins: splitValues(rule.allowedOrigins),
    exposeHeaders: splitValues(rule.exposeHeaders),
    maxAgeSeconds: maxAge === "" ? null : Number(maxAge),
  };
}

function settingMessage<T>({
  label,
  setting,
}: {
  label: string;
  setting: BucketSetting<T>;
}) {
  if (setting.status === "permission-denied") {
    return (
      <MutationAlert variant="warning" title={`${label} unavailable`}>
        {setting.message}
      </MutationAlert>
    );
  }
  if (setting.status === "error") {
    return (
      <MutationAlert title={`${label} could not be loaded`}>
        {setting.message}
        {setting.requestId ? (
          <span className="mt-1 block font-mono text-xs">
            Request {setting.requestId}
          </span>
        ) : null}
      </MutationAlert>
    );
  }
  return null;
}

export function BucketSettingsDialog({
  bucket,
  scope,
}: {
  bucket: string;
  scope: MutationScope;
}) {
  const [open, setOpen] = useState(false);
  const [settings, setSettings] = useState<SettingsSnapshot | null>(null);
  const [loading, setLoading] = useState(false);
  const [pending, setPending] = useState<
    BucketSettingsSection | "reload" | null
  >(null);
  const [tab, setTab] = useState<BucketSettingsSection>("versioning");
  const [recovery, setRecovery] = useState<Recovery>({});
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [policy, setPolicy] = useState("");
  const [lifecycle, setLifecycle] = useState("");
  const [corsRules, setCorsRules] = useState<EditableCorsRule[]>([]);
  const [versioning, setVersioning] =
    useState<BucketVersioningState>("Unversioned");
  const [removal, setRemoval] = useState<RemovalSection | null>(null);
  const inFlight = useRef(false);
  const loadGeneration = useRef(0);
  const tabRef = useRef<HTMLButtonElement>(null);
  const reloadRef = useRef<HTMLButtonElement>(null);
  const actionFocus = useRef<HTMLButtonElement | null>(null);
  const {
    triggerRef: removeTriggerRef,
    onCloseAutoFocus: onRemoveCloseAutoFocus,
  } = useDialogFocusReturn(() => reloadRef.current ?? tabRef.current);
  const busy = pending !== null;

  const applySettings = (
    result: SettingsSnapshot,
    section?: BucketSettingsSection,
  ) => {
    setSettings(result);
    // A readback of one section must not replace drafts in the other tabs.
    if (!section || section === "policy")
      setPolicy(
        result.policy.status === "loaded"
          ? result.policy.value
          : policyTemplate(result.bucketArn),
      );
    if (!section || section === "lifecycle")
      setLifecycle(
        result.lifecycle.status === "loaded"
          ? result.lifecycle.value
          : lifecycleTemplate(),
      );
    if (!section || section === "cors")
      setCorsRules(
        result.cors.status === "loaded" && result.cors.value.length > 0
          ? result.cors.value.map(editableCorsRule)
          : [newCorsRule(0)],
      );
    if (!section || section === "versioning")
      setVersioning(
        result.versioning.status === "loaded"
          ? result.versioning.value
          : "Unversioned",
      );
  };

  const loadSettings = async () => {
    const generation = ++loadGeneration.current;
    setLoading(true);
    setError(null);
    const result = await getBucketSettings(scope, bucket).catch(
      () => undefined,
    );
    if (generation !== loadGeneration.current) return;
    setLoading(false);
    if (!result) {
      setError("Could not load bucket settings. Try again.");
      return;
    }
    if (!result.ok) {
      if (result.needsAuth) {
        startObjectStorageCredentialRefresh();
        return;
      }
      setError(result.error);
      return;
    }
    applySettings(result);
    setRecovery((current) => {
      const next = { ...current };
      for (const section of Object.keys(
        sectionLabels,
      ) as BucketSettingsSection[]) {
        if (isReadable(result[section])) delete next[section];
      }
      return next;
    });
  };

  const handleOpenChange = (nextOpen: boolean) => {
    if (inFlight.current) return;
    setOpen(nextOpen);
    if (nextOpen) {
      setTab("versioning");
      setSettings(null);
      setMessage(null);
      setError(null);
      void loadSettings();
    } else {
      loadGeneration.current++;
    }
  };

  const refreshSection = async (section: BucketSettingsSection) => {
    const result = await getBucketSetting(scope, bucket, section).catch(
      () => undefined,
    );
    if (!result) {
      setError(`Could not reload the ${sectionLabels[section]}. Try again.`);
      return false;
    }
    if (!result.ok) {
      if (result.needsAuth) {
        startObjectStorageCredentialRefresh();
      } else {
        setError(result.error);
      }
      return false;
    }
    if (!isReadable(result.setting)) {
      setError(
        "message" in result.setting
          ? result.setting.message
          : "The current setting could not be verified.",
      );
      return false;
    }
    if (settings)
      applySettings({ ...settings, [section]: result.setting }, section);
    return true;
  };

  const runMutation = async (
    section: BucketSettingsSection,
    mutate: () => Promise<MutationResult<unknown>>,
    trigger?: HTMLButtonElement,
  ) => {
    if (inFlight.current || recovery[section]) return;
    inFlight.current = true;
    if (trigger) actionFocus.current = trigger;
    setPending(section);
    setMessage(null);
    setError(null);
    try {
      const result = await mutate().catch(() => undefined);
      if (!result || (!result.ok && couldBeUnconfirmedWrite(result.error))) {
        setRecovery((current) => ({ ...current, [section]: "unconfirmed" }));
        setRemoval(null);
        return;
      }
      if (!result.ok) {
        if (result.error.code === "authentication-required")
          startObjectStorageCredentialRefresh();
        else setError(result.error.message);
        return;
      }
      setMessage(result.message);
      if (!(await refreshSection(section))) {
        setRecovery((current) => ({ ...current, [section]: "stale" }));
      }
      setRemoval(null);
    } finally {
      inFlight.current = false;
      setPending(null);
    }
  };

  const reloadSection = async (
    section: BucketSettingsSection,
    trigger: HTMLButtonElement,
  ) => {
    if (inFlight.current) return;
    inFlight.current = true;
    actionFocus.current = trigger;
    setPending("reload");
    setError(null);
    try {
      if (await refreshSection(section)) {
        setRecovery((current) => ({ ...current, [section]: undefined }));
        setMessage(`Current ${sectionLabels[section]} loaded.`);
      }
    } finally {
      inFlight.current = false;
      setPending(null);
    }
  };

  useEffect(() => {
    if (pending || !actionFocus.current) return;
    const previous = actionFocus.current;
    actionFocus.current = null;
    if (document.activeElement !== document.body) return;
    for (const target of [previous, reloadRef.current, tabRef.current]) {
      if (target?.isConnected && !target.matches(":disabled")) {
        target.focus({ preventScroll: true });
        if (document.activeElement === target) break;
      }
    }
  }, [pending]);

  const openRemoval = (section: RemovalSection, trigger: HTMLButtonElement) => {
    removeTriggerRef.current = trigger;
    setMessage(null);
    setError(null);
    setRemoval(section);
  };
  const removeActions = {
    policy: removeBucketPolicy,
    cors: removeBucketCors,
    lifecycle: removeBucketLifecycle,
  };
  const confirmation = removal ? removalDetails[removal] : null;

  const loadedSettings = settings;
  const policyEditable =
    loadedSettings?.policy.status === "loaded" ||
    loadedSettings?.policy.status === "not-configured";
  const corsEditable =
    loadedSettings?.cors.status === "loaded" ||
    loadedSettings?.cors.status === "not-configured";
  const versioningEditable = loadedSettings?.versioning.status === "loaded";
  const lifecycleEditable =
    loadedSettings?.lifecycle.status === "loaded" ||
    loadedSettings?.lifecycle.status === "not-configured";
  const policyValidation = validateBucketPolicyJson(policy);
  const lifecycleValidation = validateBucketLifecycleJson(lifecycle);

  return (
    <>
      <Dialog open={open} onOpenChange={handleOpenChange}>
        <DialogTrigger asChild>
          <Button type="button" variant="outline" size="sm">
            <Settings2 className="size-4" />
            Bucket settings
          </Button>
        </DialogTrigger>
        <DialogContent
          className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-4xl"
          showCloseButton={!busy}
        >
          <DialogHeader>
            <DialogTitle>Bucket settings</DialogTitle>
            <DialogDescription className="font-mono break-all">
              {bucket}
            </DialogDescription>
          </DialogHeader>

          {loading && !loadedSettings ? (
            <div className="flex min-h-72 items-center justify-center gap-2 text-sm text-muted-foreground">
              <Spinner />
              Loading bucket settings
            </div>
          ) : null}

          {error && !removal ? <MutationAlert>{error}</MutationAlert> : null}
          {message ? (
            <MutationAlert variant="success">{message}</MutationAlert>
          ) : null}
          {loadedSettings && recovery[tab] ? (
            <MutationAlert variant="warning">
              <p>
                {recovery[tab] === "unconfirmed"
                  ? "Object Storage did not confirm the change."
                  : "The latest setting could not be loaded."}{" "}
                Reload the current setting before making another change.
              </p>
              <Button
                ref={reloadRef}
                type="button"
                size="sm"
                variant="outline"
                className="mt-2"
                disabled={busy && pending !== "reload"}
                loading={pending === "reload"}
                onClick={(event) =>
                  void reloadSection(tab, event.currentTarget)
                }
              >
                <RefreshCw /> Reload current setting
              </Button>
            </MutationAlert>
          ) : null}
          {!loadedSettings && !loading && error ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => void loadSettings()}
            >
              <RefreshCw /> Retry loading settings
            </Button>
          ) : null}

          {loadedSettings ? (
            <Tabs
              value={tab}
              onValueChange={(value) => setTab(value as BucketSettingsSection)}
              className="min-w-0"
            >
              <TabsList className="grid h-auto w-full grid-cols-4">
                {(
                  [
                    ["versioning", "Properties"],
                    ["policy", "Policy"],
                    ["cors", "CORS"],
                    ["lifecycle", "Lifecycle"],
                  ] as const
                ).map(([value, name]) => (
                  <TabsTrigger
                    key={value}
                    ref={value === tab ? tabRef : undefined}
                    value={value}
                    disabled={busy}
                    className="px-1 text-xs sm:text-sm"
                  >
                    {name}
                  </TabsTrigger>
                ))}
              </TabsList>

              <div className="min-w-0">
                <TabsContent value="versioning" className="space-y-4 pt-3">
                  <div className="grid gap-4 sm:grid-cols-2">
                    <div className="space-y-1 border-b pb-3">
                      <div className="text-xs font-medium text-muted-foreground">
                        Bucket ARN
                      </div>
                      <div className="break-all font-mono text-sm">
                        {loadedSettings.bucketArn}
                      </div>
                    </div>
                    <div className="space-y-1 border-b pb-3">
                      <div className="text-xs font-medium text-muted-foreground">
                        Location constraint
                      </div>
                      {loadedSettings.location.status === "loaded" ? (
                        <div className="text-sm">
                          {loadedSettings.location.value ?? "Default placement"}
                        </div>
                      ) : (
                        settingMessage({
                          label: "Location",
                          setting: loadedSettings.location,
                        })
                      )}
                    </div>
                  </div>

                  <section className="space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div>
                        <div className="font-medium">Object versioning</div>
                        <div className="text-sm text-muted-foreground">
                          Suspending versioning keeps existing object versions.
                        </div>
                      </div>
                      <Badge variant="secondary">{versioning}</Badge>
                    </div>
                    {versioningEditable ? (
                      <div className="flex gap-2">
                        <Button
                          type="button"
                          size="sm"
                          variant={
                            versioning === "Enabled" ? "default" : "outline"
                          }
                          disabled={
                            busy ||
                            !!recovery.versioning ||
                            versioning === "Enabled"
                          }
                          aria-pressed={versioning === "Enabled"}
                          onClick={(event) =>
                            void runMutation(
                              "versioning",
                              () =>
                                updateBucketVersioning(
                                  scope,
                                  bucket,
                                  "Enabled",
                                ),
                              event.currentTarget,
                            )
                          }
                        >
                          {versioning === "Enabled" ? (
                            <Check className="size-4" />
                          ) : null}
                          Enabled
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant={
                            versioning === "Suspended" ? "default" : "outline"
                          }
                          disabled={
                            busy ||
                            !!recovery.versioning ||
                            versioning === "Suspended"
                          }
                          aria-pressed={versioning === "Suspended"}
                          onClick={(event) =>
                            void runMutation(
                              "versioning",
                              () =>
                                updateBucketVersioning(
                                  scope,
                                  bucket,
                                  "Suspended",
                                ),
                              event.currentTarget,
                            )
                          }
                        >
                          {versioning === "Suspended" ? (
                            <Check className="size-4" />
                          ) : null}
                          Suspended
                        </Button>
                      </div>
                    ) : (
                      settingMessage({
                        label: "Versioning",
                        setting: loadedSettings.versioning,
                      })
                    )}
                  </section>
                </TabsContent>

                <TabsContent value="policy" className="space-y-3 pt-3">
                  {policyEditable ? (
                    <>
                      {loadedSettings.policy.status === "not-configured" ? (
                        <MutationAlert variant="warning">
                          No bucket policy is configured. The editor contains a
                          starter document that is not active until saved.
                        </MutationAlert>
                      ) : null}
                      <JsonEditor
                        label="Bucket policy JSON"
                        value={policy}
                        onChange={setPolicy}
                        readOnly={busy || !!recovery.policy}
                        errors={
                          policyValidation.ok ? [] : policyValidation.errors
                        }
                      />
                      <div className="flex flex-wrap justify-between gap-2">
                        <Button
                          type="button"
                          variant="destructive"
                          size="sm"
                          disabled={
                            busy ||
                            !!recovery.policy ||
                            loadedSettings.policy.status === "not-configured"
                          }
                          onClick={(event) =>
                            openRemoval("policy", event.currentTarget)
                          }
                        >
                          <Trash2 className="size-4" />
                          Remove policy
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          disabled={
                            busy || !!recovery.policy || !policyValidation.ok
                          }
                          onClick={(event) =>
                            void runMutation(
                              "policy",
                              () => saveBucketPolicy(scope, bucket, policy),
                              event.currentTarget,
                            )
                          }
                          loading={pending === "policy" && !removal}
                        >
                          Save policy
                        </Button>
                      </div>
                    </>
                  ) : (
                    settingMessage({
                      label: "Policy",
                      setting: loadedSettings.policy,
                    })
                  )}
                </TabsContent>

                <TabsContent value="cors" className="space-y-3 pt-3">
                  {corsEditable ? (
                    <fieldset
                      disabled={busy || !!recovery.cors}
                      className="min-w-0 space-y-3"
                    >
                      {loadedSettings.cors.status === "not-configured" ? (
                        <MutationAlert variant="warning">
                          No CORS configuration is active for this bucket.
                        </MutationAlert>
                      ) : null}
                      <div className="space-y-3">
                        {corsRules.map((rule, index) => (
                          <section
                            key={index}
                            className="space-y-3 rounded-md border p-3"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <div className="font-medium">
                                Rule {index + 1}
                              </div>
                              <Button
                                type="button"
                                variant="ghost"
                                size="icon-sm"
                                title="Remove CORS rule"
                                disabled={corsRules.length === 1}
                                onClick={() =>
                                  setCorsRules((current) =>
                                    current.filter(
                                      (_item, itemIndex) => itemIndex !== index,
                                    ),
                                  )
                                }
                              >
                                <Trash2 className="size-4" />
                                <span className="sr-only">Remove rule</span>
                              </Button>
                            </div>

                            <div className="grid gap-3 sm:grid-cols-2">
                              <div className="space-y-1.5">
                                <Label htmlFor={`cors-id-${index}`}>
                                  Rule ID
                                </Label>
                                <Input
                                  id={`cors-id-${index}`}
                                  value={rule.id}
                                  onChange={(event) =>
                                    setCorsRules((current) =>
                                      current.map((item, itemIndex) =>
                                        itemIndex === index
                                          ? { ...item, id: event.target.value }
                                          : item,
                                      ),
                                    )
                                  }
                                />
                              </div>
                              <div className="space-y-1.5">
                                <Label htmlFor={`cors-max-age-${index}`}>
                                  Max age seconds
                                </Label>
                                <Input
                                  id={`cors-max-age-${index}`}
                                  type="number"
                                  min="0"
                                  value={rule.maxAgeSeconds}
                                  onChange={(event) =>
                                    setCorsRules((current) =>
                                      current.map((item, itemIndex) =>
                                        itemIndex === index
                                          ? {
                                              ...item,
                                              maxAgeSeconds: event.target.value,
                                            }
                                          : item,
                                      ),
                                    )
                                  }
                                />
                              </div>
                            </div>

                            <div className="space-y-1.5">
                              <Label htmlFor={`cors-origins-${index}`}>
                                Allowed origins
                              </Label>
                              <Input
                                id={`cors-origins-${index}`}
                                placeholder="http://localhost:9990"
                                value={rule.allowedOrigins}
                                onChange={(event) =>
                                  setCorsRules((current) =>
                                    current.map((item, itemIndex) =>
                                      itemIndex === index
                                        ? {
                                            ...item,
                                            allowedOrigins: event.target.value,
                                          }
                                        : item,
                                    ),
                                  )
                                }
                              />
                            </div>

                            <fieldset className="space-y-1.5">
                              <legend className="text-sm font-medium">
                                Allowed methods
                              </legend>
                              <div className="flex flex-wrap gap-3">
                                {CORS_METHODS.map((method) => (
                                  <Label
                                    key={method}
                                    className="flex items-center gap-1.5 font-normal"
                                  >
                                    <Checkbox
                                      checked={rule.allowedMethods.includes(
                                        method,
                                      )}
                                      onCheckedChange={(checked) =>
                                        setCorsRules((current) =>
                                          current.map((item, itemIndex) => {
                                            if (itemIndex !== index)
                                              return item;
                                            return {
                                              ...item,
                                              allowedMethods: checked
                                                ? Array.from(
                                                    new Set([
                                                      ...item.allowedMethods,
                                                      method,
                                                    ]),
                                                  )
                                                : item.allowedMethods.filter(
                                                    (value) => value !== method,
                                                  ),
                                            };
                                          }),
                                        )
                                      }
                                    />
                                    {method}
                                  </Label>
                                ))}
                              </div>
                            </fieldset>

                            <div className="grid gap-3 sm:grid-cols-2">
                              <div className="space-y-1.5">
                                <Label htmlFor={`cors-headers-${index}`}>
                                  Allowed headers
                                </Label>
                                <Input
                                  id={`cors-headers-${index}`}
                                  placeholder="*"
                                  value={rule.allowedHeaders}
                                  onChange={(event) =>
                                    setCorsRules((current) =>
                                      current.map((item, itemIndex) =>
                                        itemIndex === index
                                          ? {
                                              ...item,
                                              allowedHeaders:
                                                event.target.value,
                                            }
                                          : item,
                                      ),
                                    )
                                  }
                                />
                              </div>
                              <div className="space-y-1.5">
                                <Label htmlFor={`cors-expose-${index}`}>
                                  Exposed headers
                                </Label>
                                <Input
                                  id={`cors-expose-${index}`}
                                  placeholder="ETag, x-amz-request-id"
                                  value={rule.exposeHeaders}
                                  onChange={(event) =>
                                    setCorsRules((current) =>
                                      current.map((item, itemIndex) =>
                                        itemIndex === index
                                          ? {
                                              ...item,
                                              exposeHeaders: event.target.value,
                                            }
                                          : item,
                                      ),
                                    )
                                  }
                                />
                              </div>
                            </div>
                          </section>
                        ))}
                      </div>

                      <div className="flex flex-wrap justify-between gap-2">
                        <div className="flex gap-2">
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            onClick={() =>
                              setCorsRules((current) => [
                                ...current,
                                newCorsRule(current.length),
                              ])
                            }
                          >
                            <Plus className="size-4" />
                            Add rule
                          </Button>
                          <Button
                            type="button"
                            variant="destructive"
                            size="sm"
                            disabled={
                              loadedSettings.cors.status === "not-configured"
                            }
                            onClick={(event) =>
                              openRemoval("cors", event.currentTarget)
                            }
                          >
                            <Trash2 className="size-4" />
                            Remove CORS
                          </Button>
                        </div>
                        <Button
                          type="button"
                          size="sm"
                          onClick={(event) =>
                            void runMutation(
                              "cors",
                              () =>
                                saveBucketCors(
                                  scope,
                                  bucket,
                                  corsRules.map(corsRuleValue),
                                ),
                              event.currentTarget,
                            )
                          }
                          loading={pending === "cors" && !removal}
                        >
                          Save CORS
                        </Button>
                      </div>
                    </fieldset>
                  ) : (
                    settingMessage({
                      label: "CORS",
                      setting: loadedSettings.cors,
                    })
                  )}
                </TabsContent>

                <TabsContent value="lifecycle" className="space-y-3 pt-3">
                  {lifecycleEditable ? (
                    <>
                      {loadedSettings.lifecycle.status === "not-configured" ? (
                        <MutationAlert variant="warning">
                          No lifecycle configuration is active. The editor
                          contains an expiration example that is not active
                          until saved.
                        </MutationAlert>
                      ) : null}
                      <div className="text-sm text-muted-foreground">
                        Rules can expire objects, transition them to configured
                        RGW storage classes, remove noncurrent versions, and
                        abort incomplete multipart uploads.
                      </div>
                      <JsonEditor
                        label="Bucket lifecycle configuration JSON"
                        value={lifecycle}
                        onChange={setLifecycle}
                        readOnly={busy || !!recovery.lifecycle}
                        errors={
                          lifecycleValidation.ok
                            ? []
                            : lifecycleValidation.errors
                        }
                      />
                      <div className="flex flex-wrap justify-between gap-2">
                        <Button
                          type="button"
                          variant="destructive"
                          size="sm"
                          disabled={
                            busy ||
                            !!recovery.lifecycle ||
                            loadedSettings.lifecycle.status === "not-configured"
                          }
                          onClick={(event) =>
                            openRemoval("lifecycle", event.currentTarget)
                          }
                        >
                          <Trash2 className="size-4" />
                          Remove lifecycle
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          disabled={
                            busy ||
                            !!recovery.lifecycle ||
                            !lifecycleValidation.ok
                          }
                          onClick={(event) =>
                            void runMutation(
                              "lifecycle",
                              () =>
                                saveBucketLifecycle(scope, bucket, lifecycle),
                              event.currentTarget,
                            )
                          }
                          loading={pending === "lifecycle" && !removal}
                        >
                          Save lifecycle
                        </Button>
                      </div>
                    </>
                  ) : (
                    settingMessage({
                      label: "Lifecycle configuration",
                      setting: loadedSettings.lifecycle,
                    })
                  )}
                </TabsContent>
              </div>
            </Tabs>
          ) : null}

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={() => handleOpenChange(false)}
            >
              Close
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {removal && confirmation ? (
        <MutationConfirmationDialog
          open
          onOpenChange={(nextOpen) => {
            if (!nextOpen && !inFlight.current) {
              setRemoval(null);
              setError(null);
            }
          }}
          onCloseAutoFocus={onRemoveCloseAutoFocus}
          onConfirm={() =>
            runMutation(removal, () => removeActions[removal](scope, bucket))
          }
          pending={busy}
          title={confirmation.title}
          description={confirmation.description}
          confirmLabel={confirmation.label}
          pendingLabel={confirmation.pending}
          error={error}
          variant="destructive"
        />
      ) : null}
    </>
  );
}
