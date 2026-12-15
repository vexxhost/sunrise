"use client";

import type { ReactNode } from "react";
import { useRef, useState } from "react";
import {
  Link2,
  LoaderCircle,
  Plus,
  RefreshCw,
  Save,
  ShieldCheck,
  Trash2,
  Unlink,
} from "lucide-react";
import { JsonEditor } from "@/components/JsonEditor";
import { MutationAlert } from "@/components/mutations/MutationAlert";
import { MutationConfirmationDialog } from "@/components/mutations/MutationConfirmationDialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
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
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  validateIamPermissionPolicyJson,
  validateIamTrustPolicyJson,
} from "@/lib/json-document";
import {
  couldBeUnconfirmedWrite,
  type MutationResult,
  type MutationScope,
} from "@/lib/mutations";
import { startObjectStorageCredentialRefresh } from "@/lib/s3/auth-navigation";
import {
  attachIamManagedRolePolicy,
  deleteIamInlineRolePolicy,
  detachIamManagedRolePolicy,
  getAccessRoleDetails,
  getRoleDetails,
  putIamInlineRolePolicy,
  updateIamRoleSessionDuration,
  updateIamRoleTags,
  updateIamRoleTrustPolicy,
  type AccessRoleDetailsResult,
  type IamRoleTag,
} from "@/lib/s3/role-actions";
import {
  roleEditorReadback,
  type RoleRefresh,
  type SavedRoleDraft,
} from "@/lib/s3/role-editor-readback";
import {
  defaultIamPermissionPolicy,
  RGW_MANAGED_POLICIES,
  validateIamPolicyName,
  validateIamRoleTags,
} from "@/lib/s3/role-policy";

function formatSessionDuration(seconds: number | null) {
  if (seconds === null) return "-";
  if (seconds % 3600 === 0) {
    const hours = seconds / 3600;
    return `${hours} ${hours === 1 ? "hour" : "hours"}`;
  }
  if (seconds % 60 === 0) return `${seconds / 60} minutes`;
  return `${seconds} seconds`;
}

function DetailRow({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="grid gap-1 border-b px-3 py-2 last:border-b-0 sm:grid-cols-[12rem_minmax(0,1fr)]">
      <div className="text-sm text-muted-foreground">{label}</div>
      <div className="min-w-0 break-words text-sm">{value}</div>
    </div>
  );
}

type LoadedRole = Extract<AccessRoleDetailsResult, { ok: true }>;
type RoleState =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "loaded"; details: LoadedRole }
  | { status: "error"; error: string };

type RoleDetailsDialogProps = {
  roleName?: string;
  roleArn?: string;
  scope?: MutationScope;
  trigger?: ReactNode;
  onChanged?: () => Promise<void> | void;
};

export function RoleDetailsDialog({
  roleName,
  roleArn,
  scope,
  trigger,
  onChanged,
}: RoleDetailsDialogProps) {
  const [open, setOpen] = useState(false);
  const [roleState, setRoleState] = useState<RoleState>({ status: "idle" });
  const [trustEdit, setTrustEdit] = useState<string>();
  const [durationEdit, setDurationEdit] = useState<string>();
  const [tagEdits, setTagEdits] = useState<IamRoleTag[]>();
  const [inlineDrafts, setInlineDrafts] = useState(
    () => new Map<string, string>(),
  );
  const [newPolicyName, setNewPolicyName] = useState("");
  const [newPolicyDocument, setNewPolicyDocument] = useState(() =>
    defaultIamPermissionPolicy(),
  );
  const [attachPolicyArn, setAttachPolicyArn] = useState("");
  const [deletePolicyName, setDeletePolicyName] = useState<string | null>(null);
  const [pendingAction, setPendingAction] = useState<string | null>(null);
  const [refreshNeeded, setRefreshNeeded] = useState<RoleRefresh | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [changed, setChanged] = useState(false);
  const inFlight = useRef(false);
  const openingRead = useRef(0);
  const isAccessRole = !roleName;
  const details = roleState.status === "loaded" ? roleState.details : null;

  const clearSavedDraft = (draft: SavedRoleDraft | undefined) => {
    if (draft === "duration") setDurationEdit(undefined);
    else if (draft === "tags") setTagEdits(undefined);
    else if (draft === "trust-policy") setTrustEdit(undefined);
    else if (draft) {
      setInlineDrafts((current) => {
        const next = new Map(current);
        next.delete(draft.policyName);
        return next;
      });
    }
  };

  const readRole = async (): Promise<
    Extract<RoleState, { status: "loaded" | "error" }>
  > => {
    try {
      const result = roleName
        ? await getRoleDetails(roleName, roleArn ?? "")
        : await getAccessRoleDetails();
      if (result.ok) return { status: "loaded", details: result };

      return {
        status: "error",
        error: result.needsAuth
          ? "Object storage credentials are missing or expired."
          : result.error,
      };
    } catch {
      return { status: "error", error: "Could not read IAM role details." };
    }
  };

  const refreshRole = async (previous: LoadedRole, refresh: RoleRefresh) => {
    const result = await readRole();
    if (result.status === "error") {
      setRefreshNeeded(refresh);
      return false;
    }

    const readback = roleEditorReadback(previous, result.details, refresh);
    if (readback === "replacement") {
      setRoleState({
        status: "error",
        error:
          "The role has changed. Close these details and reopen the role from the refreshed list.",
      });
      setRefreshNeeded(null);
      return false;
    }

    if (readback === "retry") {
      setRefreshNeeded(refresh);
      return false;
    }

    setRoleState(result);
    if (refresh.confirmed) clearSavedDraft(refresh.draft);
    setRefreshNeeded(null);
    return true;
  };

  const handleOpenChange = (nextOpen: boolean) => {
    if (inFlight.current) return;
    setOpen(nextOpen);
    const request = ++openingRead.current;
    if (nextOpen) {
      setChanged(false);
      setMessage(null);
      setError(null);
      setRefreshNeeded(null);
      setTrustEdit(undefined);
      setDurationEdit(undefined);
      setTagEdits(undefined);
      setInlineDrafts(new Map());
      setNewPolicyName("");
      setNewPolicyDocument(defaultIamPermissionPolicy());
      setAttachPolicyArn("");
      setRoleState({ status: "loading" });
      void readRole().then((result) => {
        if (request === openingRead.current) setRoleState(result);
      });
    } else if (changed) {
      setChanged(false);
      void onChanged?.();
    }
  };

  const runMutation = async <T,>(
    actionName: string,
    action: () => Promise<MutationResult<T>>,
    draft?: SavedRoleDraft,
  ) => {
    if (inFlight.current || refreshNeeded || !details || details.isActiveRole)
      return false;
    inFlight.current = true;
    setPendingAction(actionName);
    setMessage(null);
    setError(null);
    try {
      const result = await action();
      if (!result.ok) {
        if (result.error.code === "authentication-required") {
          startObjectStorageCredentialRefresh();
        } else {
          setError(result.error.message);
          if (couldBeUnconfirmedWrite(result.error)) {
            setRefreshNeeded({ draft, confirmed: false });
            setChanged(true);
          }
        }
        return false;
      }

      setMessage(result.message);
      setChanged(true);
      await refreshRole(details, { draft, confirmed: true });
      return true;
    } catch {
      setError("Sunrise could not confirm the IAM update.");
      setRefreshNeeded({ draft, confirmed: false });
      setChanged(true);
      return false;
    } finally {
      inFlight.current = false;
      setPendingAction(null);
    }
  };

  const retryRefresh = async () => {
    if (!details || !refreshNeeded || inFlight.current) return;
    inFlight.current = true;
    setPendingAction("refresh");
    try {
      if (await refreshRole(details, refreshNeeded)) setError(null);
    } finally {
      inFlight.current = false;
      setPendingAction(null);
    }
  };

  const editorLocked = pendingAction !== null || refreshNeeded !== null;
  const trustDraft = trustEdit ?? details?.assumeRolePolicy ?? "";
  const durationDraft =
    durationEdit ?? String(details?.maxSessionDuration ?? 3600);
  const savedTags = details?.tags;
  const tagDrafts = tagEdits ?? savedTags ?? [];
  const editTags = (edit: (current: IamRoleTag[]) => IamRoleTag[]) => {
    setTagEdits((current) => edit(current ?? savedTags ?? []));
  };
  const canMutate = Boolean(scope && details && !details.isActiveRole);
  const canEditTags = Boolean(canMutate && details?.tagsListingComplete);
  const trustValidation = validateIamTrustPolicyJson(trustDraft);
  const newPolicyValidation =
    validateIamPermissionPolicyJson(newPolicyDocument);
  const tagError = validateIamRoleTags(
    tagDrafts.map((tag) => ({
      key: tag.key.trim(),
      value: tag.value.trim(),
    })),
  );
  const availableManagedPolicies = RGW_MANAGED_POLICIES.filter(
    (policy) =>
      !details?.attachedPolicies.some(
        (attached) => attached.arn === policy.arn,
      ),
  );

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogTrigger asChild>
        {trigger ?? (
          <Button variant="outline">
            <ShieldCheck />
            Access role
          </Button>
        )}
      </DialogTrigger>

      <DialogContent
        className="flex max-h-[90vh] flex-col overflow-hidden sm:max-w-5xl"
        showCloseButton={pendingAction === null}
      >
        <DialogHeader>
          <DialogTitle>
            {isAccessRole ? "Access role" : "Role details"}
          </DialogTitle>
          <DialogDescription>
            {isAccessRole
              ? "IAM role used for the active OpenStack project"
              : roleName}
          </DialogDescription>
        </DialogHeader>

        {roleState.status === "loading" ? (
          <div className="flex min-h-40 items-center justify-center gap-2 text-sm text-muted-foreground">
            <LoaderCircle className="animate-spin" />
            Loading role
          </div>
        ) : null}

        {roleState.status === "error" ? (
          <MutationAlert title="Role check failed">
            {roleState.error}
          </MutationAlert>
        ) : null}

        {details ? (
          <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-3 overflow-hidden">
            {details.isActiveRole ? (
              <MutationAlert variant="warning" title="Current access role">
                This role supplies the active Object Storage session. It is
                read-only here so Sunrise cannot revoke its own access.
              </MutationAlert>
            ) : null}

            {details.warnings.length > 0 ? (
              <MutationAlert
                variant="warning"
                title="Some role details are unavailable"
              >
                <ul className="list-disc space-y-1 pl-5">
                  {details.warnings.map((warning) => (
                    <li key={warning} className="break-words">
                      {warning}
                    </li>
                  ))}
                </ul>
              </MutationAlert>
            ) : null}

            {message ? (
              <MutationAlert variant="success">{message}</MutationAlert>
            ) : null}
            {error && !deletePolicyName ? (
              <MutationAlert>{error}</MutationAlert>
            ) : null}
            {refreshNeeded ? (
              <MutationAlert variant="warning">
                <div className="flex flex-wrap items-center gap-2">
                  <p>Refresh role details before saving another change.</p>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    loading={pendingAction === "refresh"}
                    onClick={() => void retryRefresh()}
                  >
                    <RefreshCw />
                    Refresh details
                  </Button>
                </div>
              </MutationAlert>
            ) : null}

            <Tabs
              defaultValue="overview"
              className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
            >
              <TabsList className="grid h-auto w-full shrink-0 grid-cols-3 items-stretch wrap-anywhere [&>button]:px-1.5 [&>button]:whitespace-normal sm:[&>button]:px-3">
                <TabsTrigger value="overview">Overview</TabsTrigger>
                <TabsTrigger value="trust-policy">Trust policy</TabsTrigger>
                <TabsTrigger value="permissions">Permissions</TabsTrigger>
              </TabsList>

              <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain pr-2 [scrollbar-gutter:stable]">
                <TabsContent value="overview" className="space-y-4">
                  <div className="overflow-hidden rounded-md border">
                    <DetailRow label="Name" value={details.roleName} />
                    <DetailRow
                      label="ARN"
                      value={
                        <span className="break-all font-mono">
                          {details.roleArn}
                        </span>
                      }
                    />
                    <DetailRow
                      label="Role ID"
                      value={
                        <span className="font-mono">{details.id ?? "-"}</span>
                      }
                    />
                    <DetailRow label="Path" value={details.path ?? "-"} />
                    <DetailRow
                      label="Description"
                      value={details.description ?? "-"}
                    />
                    <DetailRow
                      label="Created"
                      value={details.createdAt ?? "-"}
                    />
                    <DetailRow
                      label="Maximum session duration"
                      value={formatSessionDuration(details.maxSessionDuration)}
                    />
                  </div>

                  <section className="space-y-3 rounded-md border p-3">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div>
                        <h3 className="text-sm font-medium">Role tags</h3>
                        <p className="text-xs text-muted-foreground">
                          Metadata used by RGW policy conditions and session tag
                          matching. Each key must be unique.
                        </p>
                      </div>
                      {canEditTags ? (
                        <Button
                          type="button"
                          variant="outline"
                          disabled={editorLocked || tagDrafts.length >= 50}
                          onClick={() =>
                            editTags((current) => [
                              ...current,
                              { key: "", value: "" },
                            ])
                          }
                        >
                          <Plus />
                          Add tag
                        </Button>
                      ) : null}
                    </div>

                    {canMutate && details.tagsAvailable && !canEditTags ? (
                      <p className="text-sm text-muted-foreground">
                        Tags are read-only because the full tag list could not be loaded.
                      </p>
                    ) : null}
                    {!details.tagsAvailable ? (
                      <div className="rounded-md border p-3 text-sm text-muted-foreground">
                        Role tags are unavailable.
                      </div>
                    ) : canEditTags && scope ? (
                      <>
                        {tagDrafts.length === 0 ? (
                          <div className="rounded-md border border-dashed p-4 text-center text-sm text-muted-foreground">
                            No role tags configured.
                          </div>
                        ) : (
                          <div className="overflow-hidden rounded-md border">
                            {tagDrafts.map((tag, index) => (
                              <div
                                key={index}
                                className="grid gap-2 border-b p-3 last:border-b-0 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto]"
                              >
                                <div className="space-y-1.5">
                                  <Label htmlFor={`role-tag-key-${index}`}>
                                    Key
                                  </Label>
                                  <Input
                                    id={`role-tag-key-${index}`}
                                    value={tag.key}
                                    autoComplete="off"
                                    disabled={editorLocked}
                                    onChange={(event) =>
                                      editTags((current) =>
                                        current.map((item, itemIndex) =>
                                          itemIndex === index
                                            ? {
                                                ...item,
                                                key: event.target.value,
                                              }
                                            : item,
                                        ),
                                      )
                                    }
                                  />
                                </div>
                                <div className="space-y-1.5">
                                  <Label htmlFor={`role-tag-value-${index}`}>
                                    Value
                                  </Label>
                                  <Input
                                    id={`role-tag-value-${index}`}
                                    value={tag.value}
                                    autoComplete="off"
                                    disabled={editorLocked}
                                    onChange={(event) =>
                                      editTags((current) =>
                                        current.map((item, itemIndex) =>
                                          itemIndex === index
                                            ? {
                                                ...item,
                                                value: event.target.value,
                                              }
                                            : item,
                                        ),
                                      )
                                    }
                                  />
                                </div>
                                <Button
                                  type="button"
                                  size="icon-sm"
                                  variant="ghost"
                                  className="self-end"
                                  title="Remove tag"
                                  disabled={editorLocked}
                                  onClick={() =>
                                    editTags((current) =>
                                      current.filter(
                                        (_, itemIndex) => itemIndex !== index,
                                      ),
                                    )
                                  }
                                  tone="danger"
                                >
                                  <Trash2 />
                                  <span className="sr-only">Remove tag</span>
                                </Button>
                              </div>
                            ))}
                          </div>
                        )}
                        {tagError ? (
                          <MutationAlert>{tagError}</MutationAlert>
                        ) : null}
                        <div className="flex justify-end">
                          <Button
                            type="button"
                            disabled={editorLocked || Boolean(tagError)}
                            onClick={() =>
                              void runMutation(
                                "tags",
                                () =>
                                  updateIamRoleTags(
                                    scope,
                                    details.roleName,
                                    tagDrafts,
                                  ),
                                "tags",
                              )
                            }
                            loading={pendingAction === "tags"}
                          >
                            <Save />
                            Save tags
                          </Button>
                        </div>
                      </>
                    ) : (
                      <>
                        {details.tags.length === 0 ? (
                          <div className="rounded-md border border-dashed p-4 text-center text-sm text-muted-foreground">
                            No role tags configured.
                          </div>
                        ) : (
                          <div className="overflow-hidden rounded-md border">
                            {details.tags.map((tag, index) => (
                              <DetailRow
                                key={`${tag.key}:${tag.value}:${index}`}
                                label={tag.key}
                                value={tag.value}
                              />
                            ))}
                          </div>
                        )}
                      </>
                    )}
                  </section>

                  {canMutate && scope ? (
                    <section className="space-y-2 rounded-md border p-3">
                      <div>
                        <h3 className="text-sm font-medium">
                          Maximum session duration
                        </h3>
                        <p className="text-xs text-muted-foreground">
                          Upper bound for credentials issued when this role is
                          assumed.
                        </p>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <Select
                          value={durationDraft}
                          onValueChange={setDurationEdit}
                          disabled={editorLocked}
                        >
                          <SelectTrigger
                            aria-label="Maximum session duration"
                            className="w-44"
                          >
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="3600">1 hour</SelectItem>
                            <SelectItem value="7200">2 hours</SelectItem>
                            <SelectItem value="14400">4 hours</SelectItem>
                            <SelectItem value="28800">8 hours</SelectItem>
                            <SelectItem value="43200">12 hours</SelectItem>
                          </SelectContent>
                        </Select>
                        <Button
                          type="button"
                          disabled={editorLocked}
                          onClick={() =>
                            void runMutation(
                              "duration",
                              () =>
                                updateIamRoleSessionDuration(
                                  scope,
                                  details.roleName,
                                  Number(durationDraft),
                                ),
                              "duration",
                            )
                          }
                          loading={pendingAction === "duration"}
                        >
                          <Save />
                          Save duration
                        </Button>
                      </div>
                    </section>
                  ) : null}
                </TabsContent>

                <TabsContent value="trust-policy" className="space-y-3">
                  {details.assumeRolePolicy ? (
                    <>
                      <JsonEditor
                        label="Assume role policy JSON"
                        value={trustDraft}
                        onChange={setTrustEdit}
                        errors={
                          trustValidation.ok ? [] : trustValidation.errors
                        }
                        readOnly={!canMutate || editorLocked}
                        height="400px"
                      />
                      {canMutate && scope ? (
                        <div className="flex justify-end">
                          <Button
                            type="button"
                            disabled={editorLocked || !trustValidation.ok}
                            onClick={() =>
                              void runMutation(
                                "trust-policy",
                                () =>
                                  updateIamRoleTrustPolicy(
                                    scope,
                                    details.roleName,
                                    trustDraft,
                                  ),
                                "trust-policy",
                              )
                            }
                            loading={pendingAction === "trust-policy"}
                          >
                            <Save />
                            Save trust policy
                          </Button>
                        </div>
                      ) : null}
                    </>
                  ) : (
                    <div className="rounded-md border p-3 text-sm text-muted-foreground">
                      Assume role policy is unavailable.
                    </div>
                  )}
                </TabsContent>

                <TabsContent value="permissions" className="space-y-5">
                  <section className="space-y-3">
                    <div>
                      <h3 className="text-sm font-medium">Inline policies</h3>
                      <p className="text-xs text-muted-foreground">
                        Permission documents stored directly on this role.
                      </p>
                    </div>

                    {!details.inlinePoliciesAvailable ? (
                      <div className="rounded-md border p-3 text-sm text-muted-foreground">
                        Inline role policy list is unavailable.
                      </div>
                    ) : details.inlinePolicies.length === 0 ? (
                      <div className="rounded-md border border-dashed p-4 text-center text-sm text-muted-foreground">
                        No inline role policies.
                      </div>
                    ) : (
                      details.inlinePolicies.map((policy) => {
                        const draft =
                          inlineDrafts.get(policy.name) ??
                          policy.document ??
                          "";
                        const validation =
                          validateIamPermissionPolicyJson(draft);
                        return (
                          <div
                            key={policy.name}
                            className="space-y-3 rounded-md border p-3"
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="break-all font-mono text-sm font-medium">
                                {policy.name}
                              </div>
                              {canMutate && scope ? (
                                <div className="flex items-center gap-2">
                                  <Button
                                    type="button"
                                    variant="outline"
                                    disabled={editorLocked || !validation.ok}
                                    onClick={() =>
                                      void runMutation(
                                        `inline:${policy.name}`,
                                        () =>
                                          putIamInlineRolePolicy(
                                            scope,
                                            details.roleName,
                                            policy.name,
                                            draft,
                                          ),
                                        { policyName: policy.name },
                                      )
                                    }
                                    loading={
                                      pendingAction === `inline:${policy.name}`
                                    }
                                  >
                                    <Save />
                                    Save
                                  </Button>
                                  <Button
                                    type="button"
                                    variant="ghost"
                                    disabled={editorLocked}
                                    onClick={() => {
                                      setError(null);
                                      setDeletePolicyName(policy.name);
                                    }}
                                    tone="danger"
                                  >
                                    <Trash2 />
                                    Delete
                                  </Button>
                                </div>
                              ) : null}
                            </div>
                            {policy.document ? (
                              <JsonEditor
                                label={`${policy.name} policy JSON`}
                                value={draft}
                                onChange={(value) =>
                                  setInlineDrafts((current) =>
                                    new Map(current).set(policy.name, value),
                                  )
                                }
                                errors={validation.ok ? [] : validation.errors}
                                readOnly={!canMutate || editorLocked}
                                height="260px"
                              />
                            ) : (
                              <MutationAlert>
                                {policy.error ??
                                  "Policy document is unavailable."}
                              </MutationAlert>
                            )}
                          </div>
                        );
                      })
                    )}

                    {canMutate && scope ? (
                      <div className="space-y-3 rounded-md border border-dashed p-3">
                        <div className="flex items-center gap-2">
                          <Plus className="size-4" />
                          <h4 className="text-sm font-medium">
                            Add inline policy
                          </h4>
                        </div>
                        <div className="space-y-1.5">
                          <Label htmlFor="new-inline-policy-name">
                            Policy name
                          </Label>
                          <Input
                            id="new-inline-policy-name"
                            value={newPolicyName}
                            onChange={(event) =>
                              setNewPolicyName(event.target.value)
                            }
                            placeholder="ListApplicationBuckets"
                            autoComplete="off"
                            disabled={editorLocked}
                          />
                        </div>
                        <JsonEditor
                          label="New inline policy JSON"
                          value={newPolicyDocument}
                          onChange={setNewPolicyDocument}
                          readOnly={editorLocked}
                          errors={
                            newPolicyValidation.ok
                              ? []
                              : newPolicyValidation.errors
                          }
                          height="280px"
                        />
                        <div className="flex justify-end">
                          <Button
                            type="button"
                            disabled={
                              editorLocked ||
                              !!validateIamPolicyName(newPolicyName.trim()) ||
                              !newPolicyValidation.ok
                            }
                            onClick={() =>
                              void runMutation("new-inline-policy", () =>
                                putIamInlineRolePolicy(
                                  scope,
                                  details.roleName,
                                  newPolicyName,
                                  newPolicyDocument,
                                ),
                              ).then((saved) => {
                                if (!saved) return;
                                setNewPolicyName("");
                                setNewPolicyDocument(
                                  defaultIamPermissionPolicy(),
                                );
                              })
                            }
                            loading={pendingAction === "new-inline-policy"}
                          >
                            <Plus />
                            Add inline policy
                          </Button>
                        </div>
                      </div>
                    ) : null}
                  </section>

                  <section className="space-y-3 border-t pt-5">
                    <div>
                      <h3 className="text-sm font-medium">Managed policies</h3>
                      <p className="text-xs text-muted-foreground">
                        Ceph RGW provides six built-in managed policies. AWS
                        customer-managed policy APIs are not available in RGW.
                      </p>
                    </div>

                    {!details.attachedPoliciesAvailable ? (
                      <div className="rounded-md border p-3 text-sm text-muted-foreground">
                        Attached role policy list is unavailable.
                      </div>
                    ) : details.attachedPolicies.length === 0 ? (
                      <div className="rounded-md border border-dashed p-4 text-center text-sm text-muted-foreground">
                        No managed policies attached.
                      </div>
                    ) : (
                      <div className="overflow-hidden rounded-md border">
                        {details.attachedPolicies.map((policy) => (
                          <div
                            key={policy.arn}
                            className="flex flex-wrap items-center justify-between gap-3 border-b p-3 last:border-b-0"
                          >
                            <div className="min-w-0">
                              <div className="break-all font-mono text-sm font-medium">
                                {policy.name}
                              </div>
                              <div className="break-all font-mono text-xs text-muted-foreground">
                                {policy.arn}
                              </div>
                            </div>
                            {canMutate && scope ? (
                              <Button
                                type="button"
                                variant="outline"
                                disabled={editorLocked}
                                onClick={() =>
                                  void runMutation(`detach:${policy.arn}`, () =>
                                    detachIamManagedRolePolicy(
                                      scope,
                                      details.roleName,
                                      policy.arn,
                                    ),
                                  )
                                }
                                loading={
                                  pendingAction === `detach:${policy.arn}`
                                }
                              >
                                <Unlink />
                                Detach
                              </Button>
                            ) : null}
                          </div>
                        ))}
                      </div>
                    )}

                    {canMutate && scope ? (
                      <div className="flex flex-wrap items-end gap-2 rounded-md border border-dashed p-3">
                        <div className="min-w-64 flex-1 space-y-1.5">
                          <Label>Attach a Ceph managed policy</Label>
                          <Select
                            value={attachPolicyArn}
                            onValueChange={setAttachPolicyArn}
                            disabled={
                              editorLocked ||
                              availableManagedPolicies.length === 0
                            }
                          >
                            <SelectTrigger>
                              <SelectValue
                                placeholder={
                                  availableManagedPolicies.length === 0
                                    ? "All supported policies are attached"
                                    : "Select policy"
                                }
                              />
                            </SelectTrigger>
                            <SelectContent>
                              {availableManagedPolicies.map((policy) => (
                                <SelectItem key={policy.arn} value={policy.arn}>
                                  {policy.name}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        </div>
                        <Button
                          type="button"
                          disabled={editorLocked || !attachPolicyArn}
                          onClick={() =>
                            void runMutation("attach-policy", () =>
                              attachIamManagedRolePolicy(
                                scope,
                                details.roleName,
                                attachPolicyArn,
                              ),
                            ).then((attached) => {
                              if (attached) setAttachPolicyArn("");
                            })
                          }
                          loading={pendingAction === "attach-policy"}
                        >
                          <Link2 />
                          Attach policy
                        </Button>
                      </div>
                    ) : null}
                  </section>
                </TabsContent>
              </div>
            </Tabs>
          </div>
        ) : null}
      </DialogContent>

      <MutationConfirmationDialog
        open={deletePolicyName !== null}
        onOpenChange={(nextOpen) => {
          if (!nextOpen && !inFlight.current) {
            setDeletePolicyName(null);
            setError(null);
          }
        }}
        onConfirm={async () => {
          if (!scope || !details || !deletePolicyName) return;
          const deleted = await runMutation(
            "delete-inline-policy",
            () =>
              deleteIamInlineRolePolicy(
                scope,
                details.roleName,
                deletePolicyName,
              ),
            { policyName: deletePolicyName, deleted: true },
          );
          if (deleted) setDeletePolicyName(null);
        }}
        pending={pendingAction === "delete-inline-policy"}
        confirmDisabled={refreshNeeded !== null}
        error={deletePolicyName ? error : null}
        title="Delete inline policy?"
        description={`Delete ${deletePolicyName ?? "this inline policy"} from ${details?.roleName ?? "this role"}? This cannot be undone.`}
        confirmLabel="Delete policy"
        pendingLabel="Deleting policy"
        variant="destructive"
      />
    </Dialog>
  );
}
