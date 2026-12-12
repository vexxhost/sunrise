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
    expect(markup).toContain('href="/compute/instances/test-instance/action-log"');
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
    expect(markup).toContain('href="/compute/instances/test-instance/overview"');
    expect(markup.match(/<a\b[^>]*>/)?.[0]).toContain("text-primary");
  });
});
