import { describe, expect, it } from "vitest";
import {
  createOperationMessage,
  operationMessageDetails,
  type OperationRequest,
} from "@/lib/operation-messages";

const resourceId = "2de94315-4fb9-4c3b-ba79-a397035fe142";
const requestId = "req-21fda59b-7770-4b9d-9e44-34ddbd2003a3";
const base = {
  resourceId,
  requestId,
  scope: { projectId: "project-a", regionId: "RegionOne" },
  name: "QA disk",
};
const kinds = [
  { kind: "volume-create" },
  { kind: "volume-delete" },
  { kind: "volume-extend", previousSize: 1, size: 2 },
  {
    kind: "volume-retype",
    previousTypeId: "standard",
    targetTypeId: "premium",
  },
  { kind: "volume-snapshot-create", sourceId: resourceId },
  { kind: "volume-snapshot-delete", sourceId: resourceId },
] as const;
const diagnostic = (q: string) => ({
  href: `/compute/volumes/messages?q=${q}`,
  actionLabel: "View service messages",
});

describe("Cinder failures in operation history", () => {
  it.each(kinds)(
    "correlates a failed $kind to its request, retaining the existing resource link",
    (kind) => {
      const message = createOperationMessage({ ...base, ...kind }, 1_000, 1);
      const details = operationMessageDetails({ ...message, state: "failed" });
      expect(details.diagnostic).toEqual(diagnostic(requestId));
      expect(details.href).toContain(resourceId);
    },
  );

  it.each([undefined, "req-unknown", resourceId])(
    "uses the exact resource ID when the request ID is unavailable (%j)",
    (value) => {
      const message = createOperationMessage(
        { ...base, kind: "volume-create", requestId: value },
        1_000,
        1,
      );
      const details = operationMessageDetails({ ...message, state: "failed" });
      expect(details.diagnostic).toEqual(diagnostic(resourceId));
    },
  );

  it("does not turn a malformed resource ID into a project-wide search", () => {
    const message = createOperationMessage(
      {
        ...base,
        kind: "volume-create",
        requestId: "req-unknown",
        resourceId: "malformed-id",
      },
      1_000,
      1,
    );
    expect(
      operationMessageDetails({ ...message, state: "failed" }),
    ).not.toHaveProperty("diagnostic");
  });

  it.each(["pending", "succeeded", "unverified", "review-required"] as const)(
    "does not change navigation for a %s outcome",
    (state) => {
      const message = createOperationMessage(
        { ...base, kind: "volume-create" },
        1_000,
        1,
      );
      expect(operationMessageDetails({ ...message, state })).not.toHaveProperty(
        "diagnostic",
      );
    },
  );

  it.each([
    { ...base, kind: "instance-launch" },
    {
      ...base,
      kind: "volume-attachment-change",
      action: "attach",
      serverId: resourceId,
    },
    { ...base, kind: "share-snapshot-create", sourceId: resourceId },
    {
      ...base,
      kind: "volume-delete-batch",
      targets: [{ id: resourceId, requestId }],
    },
  ] as const satisfies readonly OperationRequest[])(
    "keeps existing links for $kind instead of inferring a single Cinder failure",
    (request) => {
      const message = createOperationMessage(request, 1_000, 1);
      expect(
        operationMessageDetails({ ...message, state: "failed" }),
      ).not.toHaveProperty("diagnostic");
    },
  );
});
