"use server";

import {
  AttachRolePolicyCommand,
  CreateRoleCommand,
  DeleteRoleCommand,
  DeleteRolePolicyCommand,
  DetachRolePolicyCommand,
  GetRoleCommand,
  GetRolePolicyCommand,
  ListAttachedRolePoliciesCommand,
  ListRolesCommand,
  ListRolePoliciesCommand,
  PutRolePolicyCommand,
  TagRoleCommand,
  UpdateAssumeRolePolicyCommand,
  UpdateRoleCommand,
  type IAMClient,
} from "@aws-sdk/client-iam";
import {
  validateIamPermissionPolicyJson,
  validateIamTrustPolicyJson,
} from "@/lib/json-document";
import { createLogger } from "@/lib/logging";
import { guardMutationContext } from "@/lib/mutation-context";
import {
  mutationErrorForStatus,
  mutationFailure,
  mutationSuccess,
  type MutationError,
  type MutationFailure,
  type MutationResult,
  type MutationScope,
} from "@/lib/mutations";
import { S3AuthRequiredError } from "@/lib/s3/client";
import { roleNameFromArn } from "@/lib/s3/arn";
import { getActiveRoleIamContext } from "@/lib/s3/iam";
import { iamListPageCursor, IncompleteIamListError } from "@/lib/s3/iam-pagination";
import { s3FailureLogFields } from "@/lib/s3/logging";
import {
  listRoleTagsWithCephCompatibility,
  untagRoleWithCephCompatibility,
} from "@/lib/s3/iam-role-tags";
import {
  isSupportedRgwManagedPolicy,
  validateIamPolicyName,
  validateIamRoleDescription,
  validateIamRoleName,
  validateIamRolePath,
  validateIamRoleTags,
  validateIamSessionDuration,
} from "@/lib/s3/role-policy";

const logger = createLogger("s3.iam");
const INLINE_POLICY_READ_CONCURRENCY = 2;

export type IamRoleSummary = {
  name: string;
  arn: string;
  path: string;
  id: string | null;
  description: string | null;
  createdAt: string | null;
  maxSessionDuration: number | null;
  isActive: boolean;
};

export type ListRolesResult =
  | {
      ok: true;
      roles: IamRoleSummary[];
      activeRoleArn: string;
      accessDenied: boolean;
      denialRequestId?: string;
    }
  | { ok: false; needsAuth: true }
  | { ok: false; needsAuth: false; error: string };

export type InlineRolePolicy = {
  name: string;
  document: string | null;
  error?: string;
};

export type AttachedRolePolicy = {
  name: string;
  arn: string;
};

export type IamRoleTag = {
  key: string;
  value: string;
};

export type AccessRoleDetailsResult =
  | {
      ok: true;
      roleName: string;
      roleArn: string;
      path: string | null;
      id: string | null;
      description: string | null;
      createdAt: string | null;
      maxSessionDuration: number | null;
      tagsAvailable: boolean;
      tagsListingComplete: boolean;
      tags: IamRoleTag[];
      assumeRolePolicy: string | null;
      inlinePoliciesAvailable: boolean;
      inlinePolicies: InlineRolePolicy[];
      attachedPoliciesAvailable: boolean;
      attachedPolicies: AttachedRolePolicy[];
      warnings: string[];
      isActiveRole: boolean;
    }
  | { ok: false; needsAuth: true }
  | { ok: false; needsAuth: false; error: string };

type AwsServiceError = Error & {
  Code?: string;
  code?: string;
  $metadata?: {
    httpStatusCode?: number;
    requestId?: string;
    extendedRequestId?: string;
  };
  $response?: {
    headers?: Record<string, string | string[] | undefined>;
  };
};

export type CreateIamRoleInput = {
  name: string;
  path: string;
  description: string;
  maxSessionDuration: number;
  assumeRolePolicy: string;
  tags: IamRoleTag[];
};

export type IamRoleReadback =
  | { status: "present"; roleId: string }
  | { status: "absent" };

type PreparedIamMutation =
  | {
      ok: true;
      client: IAMClient;
      scope: MutationScope;
      activeRoleName: string;
    }
  | { ok: false; result: MutationFailure };

function asAwsServiceError(error: unknown): AwsServiceError | null {
  return error instanceof Error ? (error as AwsServiceError) : null;
}

function getAwsRequestId(error: unknown): string | undefined {
  const awsError = asAwsServiceError(error);
  if (!awsError) return undefined;

  const headerRequestId = awsError.$response?.headers?.["x-amz-request-id"];
  return (
    awsError.$metadata?.requestId ??
    awsError.$metadata?.extendedRequestId ??
    (Array.isArray(headerRequestId) ? headerRequestId[0] : headerRequestId)
  );
}

function getAwsServer(error: unknown): string | undefined {
  const server = asAwsServiceError(error)?.$response?.headers?.server;
  return Array.isArray(server) ? server[0] : server;
}

function describeAwsError(error: unknown): string {
  if (!(error instanceof Error)) return String(error);

  const awsError = error as AwsServiceError;
  const code = awsError.Code ?? awsError.$metadata?.httpStatusCode;
  const requestId = getAwsRequestId(error);
  const server = getAwsServer(error);
  return `${awsError.name || "Error"}${code ? ` (${code})` : ""}: ${awsError.message}${requestId ? ` [request ${requestId}]` : ""}${server ? ` [server ${server}]` : ""}`;
}

function isAccessDeniedError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;

  const awsError = error as AwsServiceError;
  return (
    awsError.name === "AccessDenied" ||
    awsError.name === "AccessDeniedException" ||
    awsError.Code === "AccessDenied" ||
    awsError.Code === "AccessDeniedException" ||
    awsError.code === "AccessDenied" ||
    awsError.code === "AccessDeniedException" ||
    awsError.$metadata?.httpStatusCode === 403
  );
}

function describeRoleDetailError(
  error: unknown,
  accessDeniedMessage: string,
): string {
  return isAccessDeniedError(error)
    ? accessDeniedMessage
    : describeAwsError(error);
}

async function roleDetailWarning(
  operation: string,
  accessDeniedMessage: string,
  error: unknown,
): Promise<string> {
  logger.warn("role-detail-unavailable", {
    operation,
    ...(await s3FailureLogFields(error)),
  });
  if (error instanceof IncompleteIamListError) {
    return `${operation}: ${error.message}`;
  }
  return isAccessDeniedError(error)
    ? accessDeniedMessage
    : `${operation}: ${describeAwsError(error)}`;
}

function formatPolicyDocument(document?: string): string | null {
  if (!document) return null;

  const candidates = [document];
  try {
    const decoded = decodeURIComponent(document.replace(/\+/g, " "));
    if (decoded !== document) candidates.push(decoded);
  } catch {
    // Keep the original response if it was not URL encoded.
  }

  for (const candidate of candidates) {
    try {
      return JSON.stringify(JSON.parse(candidate), null, 2);
    } catch {
      // Try the next representation.
    }
  }

  return candidates.at(-1) ?? document;
}

async function listIamRoleTags(client: IAMClient, roleName: string) {
  const tags: IamRoleTag[] = [];
  const nextMarker = iamListPageCursor({ allowUnpaginated: true });
  let marker: string | undefined;

  do {
    const response = await listRoleTagsWithCephCompatibility(client, {
      RoleName: roleName,
      Marker: marker,
    });
    for (const tag of response.Tags ?? []) {
      if (!tag.Key || tag.Value === undefined) throw new IncompleteIamListError();
      tags.push({ key: tag.Key, value: tag.Value });
    }
    marker = nextMarker(response);
  } while (marker);

  return tags;
}

async function listRolesWithCredentialRefresh(
  allowCredentialRefresh: boolean,
): Promise<ListRolesResult> {
  try {
    const { client, roleArn: activeRoleArn } = await getActiveRoleIamContext({
      allowCredentialRefresh,
    });
    const roles: IamRoleSummary[] = [];
    const nextMarker = iamListPageCursor();

    try {
      let marker: string | undefined;
      do {
        const response = await client.send(
          new ListRolesCommand({ Marker: marker, MaxItems: 1000 }),
        );
        for (const role of response.Roles ?? []) {
          if (!role.RoleName || !role.Arn) continue;
          roles.push({
            name: role.RoleName,
            arn: role.Arn,
            path: role.Path ?? "/",
            id: role.RoleId ?? null,
            description: role.Description ?? null,
            createdAt: role.CreateDate?.toISOString() ?? null,
            maxSessionDuration: role.MaxSessionDuration ?? null,
            isActive: role.Arn === activeRoleArn,
          });
        }
        marker = nextMarker(response);
      } while (marker);

      return {
        ok: true,
        roles,
        activeRoleArn,
        accessDenied: false,
      };
    } catch (error) {
      if (isAccessDeniedError(error)) {
        logger.warn("access-denied", {
          operation: "list-roles",
          ...(await s3FailureLogFields(error)),
        });
        return {
          ok: true,
          roles: [],
          activeRoleArn,
          accessDenied: true,
          denialRequestId: getAwsRequestId(error),
        };
      }
      throw error;
    } finally {
      client.destroy();
    }
  } catch (error) {
    if (error instanceof S3AuthRequiredError) {
      return { ok: false, needsAuth: true };
    }

    logger.error("request-failed", {
      operation: "list-roles",
      ...(await s3FailureLogFields(error)),
    });
    return {
      ok: false,
      needsAuth: false,
      error: error instanceof IncompleteIamListError
        ? error.message
        : "Object Storage IAM could not list roles.",
    };
  }
}

export async function listRoles(): Promise<ListRolesResult> {
  return listRolesWithCredentialRefresh(true);
}

export async function listRolesForRender(): Promise<ListRolesResult> {
  return listRolesWithCredentialRefresh(false);
}

async function readRoleMetadata(client: IAMClient, roleName: string) {
  const { Role: role } = await client.send(
    new GetRoleCommand({ RoleName: roleName }),
  );
  return {
    arn: role?.Arn,
    path: role?.Path ?? null,
    id: role?.RoleId ?? null,
    description: role?.Description ?? null,
    createdAt: role?.CreateDate?.toISOString() ?? null,
    maxSessionDuration: role?.MaxSessionDuration ?? null,
    tags: normalizeRoleTags(
      (role?.Tags ?? []).flatMap((tag) =>
        tag.Key !== undefined && tag.Value !== undefined
          ? [{ key: tag.Key, value: tag.Value }]
          : [],
      ),
    ),
    assumeRolePolicy: formatPolicyDocument(role?.AssumeRolePolicyDocument),
  };
}

async function readInlineRolePolicy(
  client: IAMClient,
  roleName: string,
  policyName: string,
): Promise<InlineRolePolicy> {
  try {
    const response = await client.send(
      new GetRolePolicyCommand({ RoleName: roleName, PolicyName: policyName }),
    );
    return {
      name: policyName,
      document: formatPolicyDocument(response.PolicyDocument),
    };
  } catch (error) {
    logger.warn("role-detail-unavailable", {
      operation: "read-inline-policy",
      ...(await s3FailureLogFields(error)),
    });
    return {
      name: policyName,
      document: null,
      error: describeRoleDetailError(
        error,
        "You do not have permission to view this policy document.",
      ),
    };
  }
}

async function readInlineRolePolicies(client: IAMClient, roleName: string) {
  const policyNames: string[] = [];
  const nextMarker = iamListPageCursor({ allowUnpaginated: true });
  let marker: string | undefined;
  do {
    const response = await client.send(
      new ListRolePoliciesCommand({ RoleName: roleName, Marker: marker }),
    );
    policyNames.push(...(response.PolicyNames ?? []));
    marker = nextMarker(response);
  } while (marker);

  const policies = new Array<InlineRolePolicy>(policyNames.length);
  let nextIndex = 0;
  const workers = Array.from(
    { length: Math.min(INLINE_POLICY_READ_CONCURRENCY, policyNames.length) },
    async () => {
      while (nextIndex < policyNames.length) {
        const index = nextIndex++;
        policies[index] = await readInlineRolePolicy(
          client,
          roleName,
          policyNames[index],
        );
      }
    },
  );
  const results = await Promise.allSettled(workers);
  const failure = results.find((result) => result.status === "rejected");
  if (failure) throw failure.reason;
  return policies;
}

async function readAttachedRolePolicies(client: IAMClient, roleName: string) {
  const policies: AttachedRolePolicy[] = [];
  const nextMarker = iamListPageCursor({ allowUnpaginated: true });
  try {
    let marker: string | undefined;
    do {
      const response = await client.send(
        new ListAttachedRolePoliciesCommand({
          RoleName: roleName,
          Marker: marker,
        }),
      );
      for (const policy of response.AttachedPolicies ?? []) {
        if (policy.PolicyName && policy.PolicyArn) {
          policies.push({ name: policy.PolicyName, arn: policy.PolicyArn });
        }
      }
      marker = nextMarker(response);
    } while (marker);
    return { policies, complete: true as const };
  } catch (error) {
    return { policies, complete: false as const, error };
  }
}

async function readRoleDetails(
  requestedRoleName?: string,
  knownRoleArn?: string,
): Promise<AccessRoleDetailsResult> {
  try {
    const context = await getActiveRoleIamContext({
      allowCredentialRefresh: true,
    });
    const { client } = context;
    try {
      const roleName = requestedRoleName?.trim() || context.roleName;
      // Three independent reads can overlap the two inline document workers.
      const [metadata, tagList, inline, attached] = await Promise.allSettled([
        readRoleMetadata(client, roleName),
        listIamRoleTags(client, roleName).then(normalizeRoleTags),
        readInlineRolePolicies(client, roleName),
        readAttachedRolePolicies(client, roleName),
      ]);

      const role = metadata.status === "fulfilled" ? metadata.value : null;
      const warnings: string[] = [];
      if (metadata.status === "rejected") {
        warnings.push(
          await roleDetailWarning(
            "Unable to read assume role policy",
            "You do not have permission to view the assume role policy.",
            metadata.reason,
          ),
        );
      }
      if (tagList.status === "rejected" && (
        !role?.tags.length || tagList.reason instanceof IncompleteIamListError
      )) {
        warnings.push(
          await roleDetailWarning(
            "Unable to list role tags",
            "You do not have permission to view role tags.",
            tagList.reason,
          ),
        );
      }
      if (inline.status === "rejected") {
        warnings.push(
          await roleDetailWarning(
            "Unable to list inline role policies",
            "You do not have permission to view inline role policies.",
            inline.reason,
          ),
        );
      }
      if (attached.status === "rejected" || !attached.value.complete) {
        warnings.push(
          await roleDetailWarning(
            "Unable to list attached role policies",
            "You do not have permission to view attached role policies.",
            attached.status === "rejected"
              ? attached.reason
              : attached.value.error,
          ),
        );
      }

      const fallbackArn =
        knownRoleArn && roleNameFromArn(knownRoleArn) === roleName
          ? knownRoleArn
          : roleName === context.roleName
            ? context.roleArn
            : "";
      const roleArn = role?.arn ?? fallbackArn;
      if (!roleArn) {
        throw new Error(`Unable to resolve ARN for IAM role ${roleName}`);
      }

      return {
        ok: true,
        roleName,
        roleArn,
        path: role?.path ?? null,
        id: role?.id ?? null,
        description: role?.description ?? null,
        createdAt: role?.createdAt ?? null,
        maxSessionDuration: role?.maxSessionDuration ?? null,
        tagsAvailable: tagList.status === "fulfilled" || !!role?.tags.length,
        tagsListingComplete: tagList.status === "fulfilled",
        tags: tagList.status === "fulfilled" ? tagList.value : (role?.tags ?? []),
        assumeRolePolicy: role?.assumeRolePolicy ?? null,
        inlinePoliciesAvailable: inline.status === "fulfilled",
        inlinePolicies: inline.status === "fulfilled" ? inline.value : [],
        attachedPoliciesAvailable:
          attached.status === "fulfilled" && attached.value.complete,
        attachedPolicies:
          attached.status === "fulfilled" ? attached.value.policies : [],
        warnings,
        isActiveRole:
          roleName === context.roleName || roleArn === context.roleArn,
      };
    } finally {
      client.destroy();
    }
  } catch (error) {
    if (error instanceof S3AuthRequiredError) {
      return { ok: false, needsAuth: true };
    }

    const detail = describeAwsError(error);
    logger.error("request-failed", {
      operation: "get-role-details",
      ...(await s3FailureLogFields(error)),
    });
    return { ok: false, needsAuth: false, error: detail };
  }
}

export async function getAccessRoleDetails(): Promise<AccessRoleDetailsResult> {
  return readRoleDetails();
}

export async function getRoleDetails(
  roleName: string,
  roleArn: string,
): Promise<AccessRoleDetailsResult> {
  return readRoleDetails(roleName, roleArn);
}

function iamErrorName(error: unknown) {
  const awsError = asAwsServiceError(error);
  const name = awsError?.Code || awsError?.name || awsError?.code || "UnknownError";
  return name.replace(/Exception$/, "");
}

function iamErrorStatus(error: unknown) {
  return asAwsServiceError(error)?.$metadata?.httpStatusCode;
}

function iamMutationError(
  error: unknown,
  actionLabel: string,
  conflictMessage?: string,
): MutationError {
  const name = iamErrorName(error);
  const status = iamErrorStatus(error);
  const requestId = getAwsRequestId(error);

  if (name === "EntityAlreadyExists") {
    return {
      code: "conflict",
      message:
        conflictMessage ?? "An IAM resource with this name already exists.",
      requestId,
      retryable: false,
      status: status ?? 409,
    };
  }
  if (name === "DeleteConflict") {
    return {
      code: "conflict",
      message:
        conflictMessage ??
        "Remove inline policies and detach managed policies before deleting this role.",
      requestId,
      retryable: false,
      status: status ?? 409,
    };
  }
  if (name === "ConcurrentModification") {
    return {
      code: "conflict",
      message: "The role changed during this operation. Refresh and try again.",
      requestId,
      retryable: true,
      status: status ?? 409,
    };
  }
  if (name === "NoSuchEntity") {
    return {
      code: "not-found",
      message: "The IAM role or policy no longer exists in this RGW account.",
      requestId,
      retryable: false,
      status: status ?? 404,
    };
  }
  if (name === "MalformedPolicyDocument" || name === "ValidationError" || name === "InvalidInput") {
    return {
      code: "validation-failed",
      message: `RGW rejected the request to ${actionLabel}. Review the role and policy values.`,
      requestId,
      retryable: false,
      status: status ?? 400,
    };
  }
  if (status && status !== 408) return mutationErrorForStatus(status, actionLabel, requestId);

  return {
    code: "network-error",
    message: "Object Storage IAM could not be reached. Try again shortly.",
    requestId,
    retryable: true,
  };
}

async function prepareIamMutation(
  expectedScope: MutationScope,
  singleAttempt = false,
): Promise<PreparedIamMutation> {
  const guarded = await guardMutationContext(expectedScope, {
    requireProjectToken: false,
  });
  if (!guarded.ok) return { ok: false, result: guarded.result };

  try {
    const context = await getActiveRoleIamContext({
      allowCredentialRefresh: true,
      ...(singleAttempt ? { maxAttempts: 1 } : {}),
    });
    return {
      ok: true,
      client: context.client,
      scope: guarded.context.scope,
      activeRoleName: context.roleName,
    };
  } catch (error) {
    return {
      ok: false,
      result: mutationFailure(
        error instanceof S3AuthRequiredError
          ? {
              code: "authentication-required",
              message:
                "Your Object Storage session expired. Sign in and try again.",
              retryable: true,
            }
          : {
              code: "network-error",
              message:
                "Object Storage IAM could not be reached. Try again shortly.",
              retryable: true,
              requestAttempted: false,
            },
        guarded.context.scope,
      ),
    };
  }
}

function roleValidationFailure(scope: MutationScope, message: string) {
  return mutationFailure(
    {
      code: "validation-failed",
      message,
      retryable: false,
    },
    scope,
  );
}

function mutableRoleError(roleName: string, activeRoleName: string) {
  const normalizedRoleName = roleName.trim();
  return (
    validateIamRoleName(normalizedRoleName) ??
    (normalizedRoleName === activeRoleName
      ? "The current access role cannot be changed from its own Sunrise session."
      : null)
  );
}

function compactTrustPolicy(document: string) {
  const result = validateIamTrustPolicyJson(document);
  return result.ok
    ? { ok: true as const, value: JSON.stringify(result.value) }
    : { ok: false as const, message: result.errors.join(" ") };
}

function compactPermissionPolicy(document: string) {
  const result = validateIamPermissionPolicyJson(document);
  return result.ok
    ? { ok: true as const, value: JSON.stringify(result.value) }
    : { ok: false as const, message: result.errors.join(" ") };
}

function roleTagMap(tags: IamRoleTag[]) {
  return new Map(tags.map((tag) => [tag.key, tag.value]));
}

function normalizeRoleTags(tags: IamRoleTag[]) {
  return [...roleTagMap(tags)].map(([key, value]) => ({ key, value }));
}

function haveEqualRoleTags(left: IamRoleTag[], right: IamRoleTag[]) {
  const leftMap = roleTagMap(left);
  const rightMap = roleTagMap(right);
  if (
    leftMap.size !== left.length ||
    rightMap.size !== right.length ||
    leftMap.size !== rightMap.size
  ) {
    return false;
  }
  return [...leftMap].every(([key, value]) => rightMap.get(key) === value);
}

export async function createIamRole(
  expectedScope: MutationScope,
  input: CreateIamRoleInput,
): Promise<MutationResult<{ roleName: string; roleArn: string | null }>> {
  const prepared = await prepareIamMutation(expectedScope, true);
  if (!prepared.ok) return prepared.result;

  const name = input.name.trim();
  const path = input.path.trim();
  const description = input.description.trim();
  const tags = input.tags.map((tag) => ({
    key: tag.key.trim(),
    value: tag.value.trim(),
  }));
  const validationError =
    validateIamRoleName(name) ??
    validateIamRolePath(path) ??
    validateIamRoleDescription(description) ??
    validateIamSessionDuration(input.maxSessionDuration) ??
    validateIamRoleTags(tags);
  const trustPolicy = compactTrustPolicy(input.assumeRolePolicy);
  const errorMessage =
    validationError ?? (trustPolicy.ok ? null : trustPolicy.message);
  if (errorMessage) {
    prepared.client.destroy();
    return roleValidationFailure(prepared.scope, errorMessage);
  }

  try {
    const response = await prepared.client.send(
      new CreateRoleCommand({
        RoleName: name,
        Path: path,
        Description: description || undefined,
        MaxSessionDuration: input.maxSessionDuration,
        AssumeRolePolicyDocument: trustPolicy.value,
        Tags:
          tags.length > 0
            ? tags.map((tag) => ({ Key: tag.key, Value: tag.value }))
            : undefined,
      }),
    );
    return mutationSuccess({
      data: { roleName: name, roleArn: response.Role?.Arn ?? null },
      message: `Role ${name} was created.`,
      scope: prepared.scope,
    });
  } catch (error) {
    return mutationFailure(
      iamMutationError(
        error,
        "create this role",
        "A role with this name already exists in the active RGW account.",
      ),
      prepared.scope,
    );
  } finally {
    prepared.client.destroy();
  }
}

export async function updateIamRoleSessionDuration(
  expectedScope: MutationScope,
  roleName: string,
  maxSessionDuration: number,
): Promise<MutationResult<{ roleName: string }>> {
  const prepared = await prepareIamMutation(expectedScope);
  if (!prepared.ok) return prepared.result;
  const validationError =
    mutableRoleError(roleName, prepared.activeRoleName) ??
    validateIamSessionDuration(maxSessionDuration);
  if (validationError) {
    prepared.client.destroy();
    return roleValidationFailure(prepared.scope, validationError);
  }

  try {
    await prepared.client.send(
      new UpdateRoleCommand({
        RoleName: roleName.trim(),
        MaxSessionDuration: maxSessionDuration,
      }),
    );
    return mutationSuccess({
      data: { roleName: roleName.trim() },
      message: "Maximum session duration saved.",
      scope: prepared.scope,
    });
  } catch (error) {
    return mutationFailure(
      iamMutationError(error, "update this role"),
      prepared.scope,
    );
  } finally {
    prepared.client.destroy();
  }
}

export async function updateIamRoleTags(
  expectedScope: MutationScope,
  roleName: string,
  tags: IamRoleTag[],
): Promise<MutationResult<{ roleName: string }>> {
  const prepared = await prepareIamMutation(expectedScope);
  if (!prepared.ok) return prepared.result;
  const normalizedRoleName = roleName.trim();
  const normalizedTags = tags.map((tag) => ({
    key: tag.key.trim(),
    value: tag.value.trim(),
  }));
  const validationError =
    mutableRoleError(normalizedRoleName, prepared.activeRoleName) ??
    validateIamRoleTags(normalizedTags);
  if (validationError) {
    prepared.client.destroy();
    return roleValidationFailure(prepared.scope, validationError);
  }

  let writeAttempted = false;
  let verifyingSavedTags = false;
  try {
    const currentTags = await listIamRoleTags(
      prepared.client,
      normalizedRoleName,
    );
    const currentByKey = roleTagMap(currentTags);
    const desiredByKey = roleTagMap(normalizedTags);
    const currentKeyCounts = currentTags.reduce((counts, tag) => {
      counts.set(tag.key, (counts.get(tag.key) ?? 0) + 1);
      return counts;
    }, new Map<string, number>());
    const changedKeys = new Set(
      [...currentByKey.keys(), ...desiredByKey.keys()].filter(
        (key) =>
          currentKeyCounts.get(key) !== 1 ||
          currentByKey.get(key) !== desiredByKey.get(key),
      ),
    );
    const keysToRemove = [...changedKeys].filter((key) =>
      currentByKey.has(key),
    );
    const tagsToAdd = normalizedTags.filter((tag) => changedKeys.has(tag.key));

    writeAttempted = changedKeys.size > 0;
    if (keysToRemove.length > 0) {
      await untagRoleWithCephCompatibility(
        prepared.client,
        normalizedRoleName,
        keysToRemove,
      );
    }
    if (tagsToAdd.length > 0) {
      await prepared.client.send(
        new TagRoleCommand({
          RoleName: normalizedRoleName,
          Tags: tagsToAdd.map((tag) => ({ Key: tag.key, Value: tag.value })),
        }),
      );
    }

    if (writeAttempted) {
      verifyingSavedTags = true;
      const persistedTags = await listIamRoleTags(
        prepared.client,
        normalizedRoleName,
      );
      if (!haveEqualRoleTags(persistedTags, normalizedTags)) {
        return mutationFailure(
          {
            code: "invalid-response",
            message:
              "RGW accepted the tag update, but the saved role tags do not match. Refresh and try again. If this continues, check RGW IAM role-tag support.",
            retryable: true,
          },
          prepared.scope,
        );
      }
    }

    return mutationSuccess({
      data: { roleName: normalizedRoleName },
      message: "Role tags saved.",
      scope: prepared.scope,
    });
  } catch (error) {
    if (verifyingSavedTags || error instanceof IncompleteIamListError) {
      return mutationFailure(
        {
          code: "invalid-response",
          message: verifyingSavedTags
            ? "RGW accepted the tag update, but Sunrise could not verify the saved tags."
            : "RGW did not return a complete role tag list. No tag changes were sent.",
          retryable: true,
          requestId: getAwsRequestId(error),
          ...(writeAttempted ? {} : { requestAttempted: false }),
        },
        prepared.scope,
      );
    }
    return mutationFailure(
      {
        ...iamMutationError(error, "save these role tags"),
        ...(writeAttempted ? {} : { requestAttempted: false }),
      },
      prepared.scope,
    );
  } finally {
    prepared.client.destroy();
  }
}

export async function updateIamRoleTrustPolicy(
  expectedScope: MutationScope,
  roleName: string,
  policyDocument: string,
): Promise<MutationResult<{ roleName: string }>> {
  const prepared = await prepareIamMutation(expectedScope);
  if (!prepared.ok) return prepared.result;
  const validationError = mutableRoleError(roleName, prepared.activeRoleName);
  const policy = compactTrustPolicy(policyDocument);
  const errorMessage = validationError ?? (policy.ok ? null : policy.message);
  if (errorMessage) {
    prepared.client.destroy();
    return roleValidationFailure(prepared.scope, errorMessage);
  }

  try {
    await prepared.client.send(
      new UpdateAssumeRolePolicyCommand({
        RoleName: roleName.trim(),
        PolicyDocument: policy.value,
      }),
    );
    return mutationSuccess({
      data: { roleName: roleName.trim() },
      message: "Trust policy saved.",
      scope: prepared.scope,
    });
  } catch (error) {
    return mutationFailure(
      iamMutationError(error, "update this trust policy"),
      prepared.scope,
    );
  } finally {
    prepared.client.destroy();
  }
}

export async function putIamInlineRolePolicy(
  expectedScope: MutationScope,
  roleName: string,
  policyName: string,
  policyDocument: string,
): Promise<MutationResult<{ roleName: string; policyName: string }>> {
  const prepared = await prepareIamMutation(expectedScope);
  if (!prepared.ok) return prepared.result;
  const normalizedPolicyName = policyName.trim();
  const validationError =
    mutableRoleError(roleName, prepared.activeRoleName) ??
    validateIamPolicyName(normalizedPolicyName);
  const policy = compactPermissionPolicy(policyDocument);
  const errorMessage = validationError ?? (policy.ok ? null : policy.message);
  if (errorMessage) {
    prepared.client.destroy();
    return roleValidationFailure(prepared.scope, errorMessage);
  }

  try {
    await prepared.client.send(
      new PutRolePolicyCommand({
        RoleName: roleName.trim(),
        PolicyName: normalizedPolicyName,
        PolicyDocument: policy.value,
      }),
    );
    return mutationSuccess({
      data: { roleName: roleName.trim(), policyName: normalizedPolicyName },
      message: `Inline policy ${normalizedPolicyName} was saved.`,
      scope: prepared.scope,
    });
  } catch (error) {
    return mutationFailure(
      iamMutationError(error, "save this inline policy"),
      prepared.scope,
    );
  } finally {
    prepared.client.destroy();
  }
}

export async function deleteIamInlineRolePolicy(
  expectedScope: MutationScope,
  roleName: string,
  policyName: string,
): Promise<MutationResult<{ roleName: string; policyName: string }>> {
  const prepared = await prepareIamMutation(expectedScope);
  if (!prepared.ok) return prepared.result;
  const normalizedPolicyName = policyName.trim();
  const validationError =
    mutableRoleError(roleName, prepared.activeRoleName) ??
    validateIamPolicyName(normalizedPolicyName);
  if (validationError) {
    prepared.client.destroy();
    return roleValidationFailure(prepared.scope, validationError);
  }

  try {
    await prepared.client.send(
      new DeleteRolePolicyCommand({
        RoleName: roleName.trim(),
        PolicyName: normalizedPolicyName,
      }),
    );
    return mutationSuccess({
      data: { roleName: roleName.trim(), policyName: normalizedPolicyName },
      message: `Inline policy ${normalizedPolicyName} was deleted.`,
      scope: prepared.scope,
    });
  } catch (error) {
    return mutationFailure(
      iamMutationError(error, "delete this inline policy"),
      prepared.scope,
    );
  } finally {
    prepared.client.destroy();
  }
}

export async function attachIamManagedRolePolicy(
  expectedScope: MutationScope,
  roleName: string,
  policyArn: string,
): Promise<MutationResult<{ roleName: string; policyArn: string }>> {
  const prepared = await prepareIamMutation(expectedScope);
  if (!prepared.ok) return prepared.result;
  const validationError =
    mutableRoleError(roleName, prepared.activeRoleName) ??
    (!isSupportedRgwManagedPolicy(policyArn)
      ? "Select a managed policy supported by Ceph RGW."
      : null);
  if (validationError) {
    prepared.client.destroy();
    return roleValidationFailure(prepared.scope, validationError);
  }

  try {
    await prepared.client.send(
      new AttachRolePolicyCommand({
        RoleName: roleName.trim(),
        PolicyArn: policyArn,
      }),
    );
    return mutationSuccess({
      data: { roleName: roleName.trim(), policyArn },
      message: "Managed policy attached.",
      scope: prepared.scope,
    });
  } catch (error) {
    return mutationFailure(
      iamMutationError(error, "attach this managed policy"),
      prepared.scope,
    );
  } finally {
    prepared.client.destroy();
  }
}

export async function detachIamManagedRolePolicy(
  expectedScope: MutationScope,
  roleName: string,
  policyArn: string,
): Promise<MutationResult<{ roleName: string; policyArn: string }>> {
  const prepared = await prepareIamMutation(expectedScope);
  if (!prepared.ok) return prepared.result;
  const normalizedPolicyArn = policyArn.trim();
  const validationError =
    mutableRoleError(roleName, prepared.activeRoleName) ??
    (!normalizedPolicyArn ? "Select an attached managed policy." : null);
  if (validationError) {
    prepared.client.destroy();
    return roleValidationFailure(prepared.scope, validationError);
  }

  try {
    await prepared.client.send(
      new DetachRolePolicyCommand({
        RoleName: roleName.trim(),
        PolicyArn: normalizedPolicyArn,
      }),
    );
    return mutationSuccess({
      data: { roleName: roleName.trim(), policyArn: normalizedPolicyArn },
      message: "Managed policy detached.",
      scope: prepared.scope,
    });
  } catch (error) {
    return mutationFailure(
      iamMutationError(error, "detach this managed policy"),
      prepared.scope,
    );
  } finally {
    prepared.client.destroy();
  }
}

// ListRoles is already needed to select a role. Do not require GetRole or
// read its policy to verify the identity or absence of that selection.
async function findListedIamRole(
  client: IAMClient,
  name: string,
): Promise<IamRoleReadback | null> {
  let marker: string | undefined;
  const seen = new Set<string>();
  for (let page = 0; page < 20; page++) {
    const result = await client.send(new ListRolesCommand({ Marker: marker }));
    const roles = result.Roles ?? [];
    if (roles.some(({ RoleName }) => !RoleName?.trim())) return null;
    const matches = roles.filter(
      ({ RoleName }) => RoleName?.toLowerCase() === name.toLowerCase(),
    );
    if (matches.length > 1) return null;
    if (matches.length) {
      const { RoleId } = matches[0];
      return RoleId?.trim() ? { status: "present", roleId: RoleId } : null;
    }
    if (result.IsTruncated === false && !result.Marker) return { status: "absent" };
    if (result.IsTruncated !== true || !result.Marker || seen.has(result.Marker)) return null;
    marker = result.Marker;
    seen.add(marker);
  }
  return null;
}

function roleReadbackFailure(scope: MutationScope) {
  return mutationFailure({
    code: "invalid-response",
    message: "Object Storage IAM did not return a complete, verifiable role listing.",
    retryable: true,
    requestAttempted: false,
  }, scope);
}

export async function checkIamRole(
  expectedScope: MutationScope,
  roleName: string,
): Promise<MutationResult<IamRoleReadback>> {
  const name = roleName.trim();
  const validation = validateIamRoleName(name);
  if (validation) return roleValidationFailure(expectedScope, validation);
  const prepared = await prepareIamMutation(expectedScope);
  if (!prepared.ok) return prepared.result;
  try {
    const data = await findListedIamRole(prepared.client, name);
    if (!data) return roleReadbackFailure(prepared.scope);
    return mutationSuccess({ data, scope: prepared.scope, message: "Role listing checked." });
  } catch (error) {
    return mutationFailure(iamMutationError(error, "list roles to verify this request"), prepared.scope);
  } finally {
    prepared.client.destroy();
  }
}

export async function deleteIamRole(
  expectedScope: MutationScope,
  roleName: string,
  expectedRoleId: string,
): Promise<MutationResult<{ roleName: string }>> {
  const prepared = await prepareIamMutation(expectedScope, true);
  if (!prepared.ok) return prepared.result;
  const name = roleName.trim();
  const validationError = mutableRoleError(name, prepared.activeRoleName) ??
    (name.toLowerCase() === prepared.activeRoleName.toLowerCase()
      ? "The current access role cannot be changed from its own Sunrise session."
      : null) ??
    (typeof expectedRoleId !== "string" || !expectedRoleId.trim()
      ? "A current role ID is required before deleting an IAM role."
      : null);
  if (validationError) {
    prepared.client.destroy();
    return roleValidationFailure(prepared.scope, validationError);
  }

  try {
    let existing: IamRoleReadback | null;
    try {
      existing = await findListedIamRole(prepared.client, name);
    } catch (error) {
      return mutationFailure({
        ...iamMutationError(error, "verify this role before deletion"),
        requestAttempted: false,
      }, prepared.scope);
    }
    if (!existing) return roleReadbackFailure(prepared.scope);
    if (existing.status === "absent" || existing.roleId !== expectedRoleId) {
      return mutationFailure({
        code: "conflict",
        message: "The selected role is no longer listed with that ID. Review the refreshed roles before deleting anything.",
        retryable: false,
        requestAttempted: false,
      }, prepared.scope);
    }
    await prepared.client.send(
      new DeleteRoleCommand({ RoleName: name }),
    );
    return mutationSuccess({
      data: { roleName: name },
      message: `Role ${name} was deleted.`,
      scope: prepared.scope,
    });
  } catch (error) {
    return mutationFailure(
      iamMutationError(
        error,
        "delete this role",
        "Remove inline policies and detach managed policies before deleting this role.",
      ),
      prepared.scope,
    );
  } finally {
    prepared.client.destroy();
  }
}
