import { describe, expect, it } from "vitest";
import { mutationFailure, mutationSuccess, type MutationResult } from "@/lib/mutations";
import { glanceDeletedImageIds, summarizeGlanceImageDeletion } from "./glance-image-deletion";

const scope = { projectId: "46c46c4d397f48728e0affe7c1fe5c40", regionId: "RegionOne" };
const first = { id: "3735a710-d548-4138-8bda-8a0a6037f67d", name: "Image A" };
const second = { id: "1901c75e-44ee-4e88-9763-99116fec51e8", name: "Image B" };
const third = { id: "9b739e86-aa88-440f-8854-00a48d564129", name: "Image C" };
const fourth = { id: "a1bfe0fd-316f-45a9-ae21-534cfc2b3c58", name: "Image D" };
const fulfilled = (value: MutationResult<{ id: string }>) => ({ status: "fulfilled", value }) as const;
const confirmed = (id: string, activeScope = scope) =>
  fulfilled(mutationSuccess({ data: { id }, message: "Image deleted.", requestId: "req-deleted", scope: activeScope }));

describe("Glance image deletion notification receipts", () => {
  it("keeps the name and request ID on a single confirmed image", () => {
    expect(summarizeGlanceImageDeletion(scope, [{ ...first, id: first.id.toUpperCase() }], [
      confirmed(first.id, { ...scope, projectId: "46C46C4D-397F-4872-8E0A-FFE7C1FE5C40" }),
    ])).toEqual({
      failed: [],
      notification: {
        kind: "glance-image-delete", scope, resourceId: first.id, imageIds: [first.id], name: first.name, requestId: "req-deleted",
      },
    });
  });

  it("records one success for a partial bulk submit and retries only rejected targets", () => {
    const { failed, notification } = summarizeGlanceImageDeletion(scope, [first, second, third, fourth], [
      confirmed(first.id),
      fulfilled(mutationFailure({ code: "permission-denied", message: "Image is protected.", retryable: false }, scope)),
      confirmed(third.id),
      { status: "rejected", reason: "untrusted exception text" },
    ]);
    expect(failed).toEqual([
      { target: second, message: "Image is protected." },
      { target: fourth, message: "Could not confirm deletion. Check the image list before retrying." },
    ]);
    expect(notification).toEqual({
      kind: "glance-image-delete", scope, resourceId: first.id, imageIds: [first.id, third.id], name: "Bulk image deletion",
    });
  });

  it("does not count missing, partial, already invisible, mismatched or other-scope results", () => {
    for (const result of [
      [],
      [confirmed(second.id)],
      [confirmed(first.id, { ...scope, projectId: "another-project" })],
      [confirmed(first.id, { ...scope, regionId: "RegionTwo" })],
      [fulfilled(mutationFailure({ code: "not-found", message: "Not found.", retryable: false }, scope))],
      [fulfilled(mutationSuccess({ scope, data: { id: first.id }, message: "Partial.", issues: [{ message: "Unconfirmed." }] }))],
    ]) {
      expect(summarizeGlanceImageDeletion(scope, [first], result)).toMatchObject({
        failed: [{ target: first }], notification: undefined,
      });
    }
  });

  it("bounds and validates the stored image IDs without accepting case-insensitive duplicates", () => {
    expect(glanceDeletedImageIds.safeParse([]).success).toBe(false);
    expect(glanceDeletedImageIds.safeParse([first.id, first.id.toUpperCase()]).success).toBe(false);
    expect(glanceDeletedImageIds.safeParse([first.id, "not-an-id"]).success).toBe(false);
    expect(glanceDeletedImageIds.safeParse([first.id, second.id]).success).toBe(true);
  });
});
