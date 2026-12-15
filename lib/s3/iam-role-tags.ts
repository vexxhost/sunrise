import {
  ListRoleTagsCommand,
  UntagRoleCommand,
  type IAMClient,
  type ListRoleTagsCommandInput,
  type ListRoleTagsCommandOutput,
  type UntagRoleCommandInput,
  type UntagRoleCommandOutput,
} from "@aws-sdk/client-iam";
import { parseXML, XmlNode } from "@aws-sdk/xml-builder";
import { IncompleteIamListError } from "@/lib/s3/iam-pagination";

type XmlRecord = Record<string, unknown>;

type MiddlewareArguments<Input extends object> = {
  input: Input;
  request?: unknown;
};

type MiddlewareResult<Output extends object> = {
  output: Output;
  response: unknown;
};

type MiddlewareHandler<Input extends object, Output extends object> = (
  args: MiddlewareArguments<Input>,
) => Promise<MiddlewareResult<Output>>;

type RelativeMiddleware<Input extends object, Output extends object> = (
  next: MiddlewareHandler<Input, Output>,
) => MiddlewareHandler<Input, Output>;

function asRecord(value: unknown): XmlRecord | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as XmlRecord)
    : null;
}

function asArray(value: unknown): unknown[] {
  if (value === undefined) return [];
  return Array.isArray(value) ? value : [value];
}

function nestedString(value: unknown, key: string) {
  const record = asRecord(value);
  return record && typeof record[key] === "string" ? record[key] : null;
}

function childText(record: XmlRecord, key: string) {
  return typeof record[key] === "string" ? record[key] : null;
}

/**
 * Ceph 20.x emits role tags as parallel nested Key and Value elements instead
 * of the AWS Query member list. Normalize only that response shape so the AWS
 * SDK can continue to handle transport, metadata, and pagination.
 */
export function normalizeCephListRoleTagsResponse(xml: string) {
  let parsed: unknown;
  try {
    parsed = parseXML(xml);
  } catch {
    throw new IncompleteIamListError();
  }
  const response = asRecord(asRecord(parsed)?.ListRoleTagsResponse);
  const rawResult = response?.ListRoleTagsResult;
  if (rawResult === "") return xml;
  const result = asRecord(rawResult);
  if (!result) throw new IncompleteIamListError();
  const isTruncated = childText(result, "IsTruncated");
  const marker = childText(result, "Marker");
  if (
    ("IsTruncated" in result &&
      isTruncated !== "true" &&
      isTruncated !== "false") ||
    ("Marker" in result && marker === null)
  ) {
    throw new IncompleteIamListError();
  }
  if (result.Tags === "") return xml;
  const tags = asRecord(result.Tags);
  if (!tags) throw new IncompleteIamListError();

  if ("member" in tags) {
    if (
      Object.keys(tags).length !== 1 ||
      asArray(tags.member).some(
        (member) =>
          !nestedString(member, "Key") ||
          nestedString(member, "Value") === null,
      )
    ) {
      throw new IncompleteIamListError();
    }
    return xml;
  }

  const keys = asArray(tags.Key).map((value) => nestedString(value, "Key"));
  const values = asArray(tags.Value).map((value) =>
    nestedString(value, "Value"),
  );

  if (
    Object.keys(tags).length !== 2 ||
    keys.length === 0 ||
    keys.length !== values.length ||
    !keys.every((key): key is string => !!key) ||
    !values.every((value): value is string => value !== null)
  ) {
    throw new IncompleteIamListError();
  }

  const tagsNode = new XmlNode("Tags");
  keys.forEach((key, index) => {
    tagsNode.c(
      new XmlNode("member")
        .c(XmlNode.of("Key", key))
        .c(XmlNode.of("Value", values[index])),
    );
  });

  const resultNode = new XmlNode("ListRoleTagsResult").c(tagsNode);
  if (isTruncated !== null) {
    resultNode.c(XmlNode.of("IsTruncated", isTruncated));
  }
  if (marker !== null) resultNode.c(XmlNode.of("Marker", marker));

  return new XmlNode("ListRoleTagsResponse").c(resultNode).toString();
}

export function addCephUntagRoleParameter(body: string, tagKey: string) {
  const params = new URLSearchParams(body);
  params.set("TagKeys.member.", tagKey);
  return params.toString();
}

export async function listRoleTagsWithCephCompatibility(
  client: IAMClient,
  input: ListRoleTagsCommandInput,
): Promise<ListRoleTagsCommandOutput> {
  const command = new ListRoleTagsCommand(input);
  const compatibilityMiddleware: RelativeMiddleware<
    ListRoleTagsCommandInput,
    ListRoleTagsCommandOutput
  > = (next) => async (args) => {
    const middlewareResult = await next(args);
    const response = middlewareResult.response as {
      statusCode: number;
      body?: Parameters<typeof client.config.streamCollector>[0];
    };

    if (response.statusCode >= 200 && response.statusCode < 300) {
      if (response.body === undefined) throw new IncompleteIamListError();
      const bytes = await client.config.streamCollector(response.body);
      const xml = Buffer.from(bytes).toString("utf8");
      response.body = Buffer.from(normalizeCephListRoleTagsResponse(xml));
    }

    return middlewareResult;
  };

  command.middlewareStack.addRelativeTo(compatibilityMiddleware, {
    name: "cephListRoleTagsResponseMiddleware",
    relation: "after",
    toMiddleware: "deserializerMiddleware",
    override: true,
  });

  return client.send(command);
}

export async function untagRoleWithCephCompatibility(
  client: IAMClient,
  roleName: string,
  tagKeys: string[],
) {
  for (const tagKey of tagKeys) {
    const input: UntagRoleCommandInput = {
      RoleName: roleName,
      TagKeys: [tagKey],
    };
    const command = new UntagRoleCommand(input);
    const compatibilityMiddleware: RelativeMiddleware<
      UntagRoleCommandInput,
      UntagRoleCommandOutput
    > = (next) => async (args) => {
      const request = args.request as { body?: unknown };
      if (typeof request.body === "string") {
        request.body = addCephUntagRoleParameter(request.body, tagKey);
      }
      return next(args);
    };

    command.middlewareStack.addRelativeTo(compatibilityMiddleware, {
      name: "cephUntagRoleRequestMiddleware",
      relation: "after",
      toMiddleware: "serializerMiddleware",
      override: true,
    });
    await client.send(command);
  }
}
