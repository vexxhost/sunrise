import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { createOperationMessage } from "@/lib/operation-messages";
import { OperationToast } from "./OperationToast";

const launch = createOperationMessage({
  kind: "instance-launch",
  resourceId: "test-instance",
  name: "test launch",
  scope: { projectId: "project-a", regionId: "RegionOne" },
}, 0, 1);
const dismiss = () => {};

describe("OperationToast", () => {
  it.each([
    ["succeeded", "success", "bg-status-success-soft", "Instance ready", "View instance"],
    ["failed", "danger", "bg-status-danger-soft", "Instance launch failed", "View activity"],
    ["unverified", "default", "bg-popover", "Instance launch not verified", "View instance"],
  ] as const)("applies the Sunrise theme and action for %s", (state, tone, fill, title, action) => {
    const markup = renderToStaticMarkup(
      <OperationToast message={{ ...launch, state }} onDismiss={dismiss} />,
    );
    expect(markup).toContain(`data-operation-toast="${tone}"`);
    expect(markup).toContain(fill);
    expect(markup).toContain(title);
    expect(markup).toContain(action);
    expect(markup).toContain('aria-label="Dismiss notification"');
  });

  it("uses the Activity link and an optional reason for a confirmed failure", () => {
    const markup = renderToStaticMarkup(
      <OperationToast
        message={{
          ...launch,
          state: "failed",
          failure: { state: "failed", reason: "nova-no-valid-host" },
        }}
        onDismiss={dismiss}
      />,
    );
    expect(markup).toContain("No suitable compute host was available.");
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
  });
});
