import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { createOperationMessage } from "@/lib/operation-messages";
import { OperationToast, operationToastDuration } from "./OperationToast";

const launch = createOperationMessage({
  kind: "instance-launch",
  resourceId: "test-instance",
  name: "test launch",
  scope: { projectId: "project-a", regionId: "RegionOne" },
}, 0, 1);
const dismiss = () => {};

describe("OperationToast", () => {
  it.each([
    ["succeeded", 6_000],
    ["unverified", 6_000],
    ["failed", 12_000],
    ["review-required", 12_000],
  ] as const)("keeps %s visible for %i milliseconds", (state, duration) => {
    expect(operationToastDuration(state)).toBe(duration);
  });

  it.each([
    ["succeeded", "success", "bg-status-success-soft", "text-status-success", "Instance ready", "View instance"],
    ["failed", "danger", "bg-status-danger-soft", "text-status-danger", "Instance launch failed", "View activity"],
    ["unverified", "default", "bg-popover", "text-muted-foreground", "Instance launch not verified", "View instance"],
  ] as const)("applies the Sunrise theme and action for %s", (state, tone, fill, accent, title, action) => {
    const markup = renderToStaticMarkup(
      <OperationToast message={{ ...launch, state }} onDismiss={dismiss} />,
    );
    expect(markup).toContain(`data-operation-toast="${tone}"`);
    expect(markup).toContain(fill);
    expect(markup).toContain(title);
    expect(markup).toContain(action);
    expect(markup).toContain('aria-label="Dismiss notification"');
    const link = markup.match(/<a\b[^>]*>/)?.[0];
    expect(link).toContain(accent);
    expect(link).toContain("text-xs");
    expect(link).toContain("min-h-6");
    expect(link).toContain("focus-visible:outline-current");
    expect(link).not.toContain("bg-surface");
    expect(link).not.toMatch(/\bborder\b/);
  });

  it("uses the Activity link and an optional reason for a confirmed failure", () => {
    const name = "LongInstanceName".repeat(15);
    const markup = renderToStaticMarkup(
      <OperationToast
        message={{
          ...launch,
          name,
          state: "failed",
          failure: { state: "failed", reason: "nova-no-valid-host" },
        }}
        onDismiss={dismiss}
      />,
    );
    expect(markup).toContain(`<p class="line-clamp-2">${name}</p>`);
    expect(markup).toContain("<p>No suitable compute host was available.</p>");
    expect(markup).toContain('href="/compute/instances/test-instance/action-log?project=project-a&amp;region=RegionOne"');
  });

  it("gives a Cinder failure one compact action that opens the correlated messages", () => {
    const requestId = "req-21fda59b-7770-4b9d-9e44-34ddbd2003a3";
    const volume = createOperationMessage({
      kind: "volume-create",
      resourceId: "2de94315-4fb9-4c3b-ba79-a397035fe142",
      requestId,
      name: "QA disk",
      scope: launch.scope,
    }, 0, 1);
    const markup = renderToStaticMarkup(
      <OperationToast message={{ ...volume, state: "failed" }} onDismiss={dismiss} />,
    );
    expect(markup).toContain('data-operation-toast="danger"');
    expect(markup).toContain(`href="/compute/volumes/messages?q=${requestId}"`);
    expect(markup).toContain("View service messages");
    expect(markup.match(/<a\b/g)).toHaveLength(1);
  });

  it("points a partially failed Cinder batch toast to its tracked deletions", () => {
    const batch = createOperationMessage({
      kind: "volume-delete-batch",
      resourceId: "test-batch",
      name: "Bulk volume deletion",
      scope: launch.scope,
      targets: [{ id: "removed", outcome: "succeeded" }, { id: "remaining", outcome: "failed" }],
    }, 0, 1);
    const markup = renderToStaticMarkup(
      <OperationToast message={{ ...batch, state: "failed" }} onDismiss={dismiss} />,
    );
    const href = markup.match(/<a\b[^>]*href="([^"]+)"/)?.[1];
    expect(href).toMatch(/^\/notifications\?entry=/);
    expect(new URL(href!, "https://sunrise.test").searchParams.get("entry")).toBe(batch.key);
    expect(markup).toContain("View deletion details");
    expect(markup.match(/<a\b/g)).toHaveLength(1);
  });

  it("uses an informational toast for a resize still awaiting review", () => {
    const resize = createOperationMessage({
      kind: "instance-resize", resourceId: "test-instance", flavorId: "target-flavor",
      name: "test instance", scope: launch.scope,
    }, 0, 1);
    const markup = renderToStaticMarkup(
      <OperationToast message={{ ...resize, state: "review-required" }} onDismiss={dismiss} />,
    );
    expect(markup).toContain('data-operation-toast="info"');
    expect(markup).toContain("Instance resize ready to review");
    expect(markup).toContain('href="/compute/instances/test-instance/overview?project=project-a&amp;region=RegionOne"');
    expect(markup.match(/<a\b[^>]*>/)?.[0]).toContain("text-primary");
  });
});
