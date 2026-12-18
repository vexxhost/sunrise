import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { CinderDeletionBatch } from "@/lib/openstack/cinder-operation-diagnostics";
import { CinderDeletionTargets } from "./CinderDeletionTargets";

const requestId = "req-21fda59b-7770-4b9d-9e44-34ddbd2003a3";
const failed = "2de94315-4fb9-4c3b-ba79-a397035fe142";
const noRequest = "52ccd0f1-f752-4e74-aace-82373aef26a9";
const uncertain = "3735a710-d548-4138-8bda-8a0a6037f67d";
const deleted = "232c19ab-219a-4271-9532-6b59ad5097bc";
const waiting = "cb30f2d5-a938-4fa9-aa11-8538b6c0a601";
const batch = {
  key: "test-batch",
  kind: "volume-delete-batch",
  scope: { projectId: "project-a", regionId: "RegionOne" },
  resourceId: "cb30f2d5-a938-4fa9-aa11-8538b6c0a602",
  name: "Bulk volume deletion",
  acceptedAt: 1_000,
  state: "pending",
  unread: false,
  targets: [
    { id: deleted, outcome: "succeeded", requestId },
    { id: uncertain, outcome: "unverified" },
    { id: waiting },
    { id: failed, outcome: "failed", requestId },
    { id: noRequest, outcome: "failed" },
  ],
} satisfies CinderDeletionBatch;

describe("Cinder deletion target details", () => {
  it.each([
    ["pending", false],
    ["succeeded", false],
    ["failed", true],
    ["unverified", true],
  ] as const)("starts %s batches with the appropriate disclosure state", (state, open) => {
    const markup = renderToStaticMarkup(
      <CinderDeletionTargets message={{ ...batch, state }} />,
    );
    expect(/<details\b[^>]*\bopen=/.test(markup)).toBe(open);
  });

  it("lists tracked targets by outcome, with failures before other groups", () => {
    const markup = renderToStaticMarkup(
      <CinderDeletionTargets message={batch} />,
    );
    expect(markup).toContain("Tracked deletions (5)");
    expect(markup).toContain(">Failed");
    expect(markup).toContain(">Not verified");
    expect(markup).toContain(">In progress");
    expect(markup).toContain(">Deleted");
    expect(markup.indexOf(failed)).toBeLessThan(markup.indexOf(deleted));
    expect(markup).toContain('aria-label="Copy volume ID"');
    expect(markup).toContain('aria-label="Copy request ID"');
  });

  it("links only confirmed failures, using the request or the exact resource", () => {
    const markup = renderToStaticMarkup(
      <CinderDeletionTargets message={batch} />,
    );
    expect(markup.match(/\bhref="[^"]+"/g)).toEqual([
      `href="/compute/volumes/messages?q=${requestId}"`,
      `href="/compute/volumes/messages?q=${noRequest}"`,
    ]);
  });

  it("uses the snapshot ID, never its source volume", () => {
    const markup = renderToStaticMarkup(
      <CinderDeletionTargets
        message={{
          ...batch,
          kind: "volume-snapshot-delete-batch",
          targets: [{ id: noRequest, sourceId: deleted, outcome: "failed" }],
        }}
      />,
    );
    expect(markup).toContain('aria-label="Copy snapshot ID"');
    expect(markup).toContain(`href="/compute/volumes/messages?q=${noRequest}"`);
    expect(markup).not.toContain(deleted);
  });
});
