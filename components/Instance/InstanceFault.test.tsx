import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { InstanceFault } from "./InstanceFault";

const server = {
  id: "instance-a",
  status: "ERROR",
  fault: {
    code: 500,
    created: "2026-12-10T10:12:34",
    message: "Nova could not schedule the instance.",
    details: "Internal diagnostic details",
  },
};

describe("InstanceFault", () => {
  it("shows Nova's fault context and links without rendering the technical details", () => {
    const markup = renderToStaticMarkup(<InstanceFault server={server} />);
    expect(markup).toContain("Nova could not schedule the instance.");
    expect(markup).toContain("Fault code");
    expect(markup).toContain(">500<");
    expect(markup).toContain("2026-12-10 10:12:34 UTC");
    expect(markup).toContain('href="/compute/instances/instance-a/action-log"');
    expect(markup).toContain('href="/compute/instances/instance-a/log"');
    expect(markup).not.toContain("Internal diagnostic details");
  });

  it("keeps the system log link without linking Activity to itself", () => {
    const markup = renderToStaticMarkup(<InstanceFault server={server} onActivity />);
    expect(markup).toContain("Instance error");
    expect(markup).not.toContain("View activity");
    expect(markup).toContain("View system log");
  });

  it("keeps troubleshooting available if Nova sends no fault or an invalid time", () => {
    const markup = renderToStaticMarkup(
      <InstanceFault server={{ ...server, fault: { created: "invalid" } }} />,
    );
    expect(markup).toContain("Nova reported an error without additional details.");
    expect(markup).not.toContain("Reported");
    expect(markup).not.toContain("Fault code");
    expect(markup).toContain("View activity");
    expect(renderToStaticMarkup(<InstanceFault server={{ ...server, fault: undefined }} />))
      .toContain("Nova reported an error without additional details.");
  });

  it("does not display historical fault data for an instance outside ERROR", () => {
    expect(renderToStaticMarkup(<InstanceFault server={{ ...server, status: "ACTIVE" }} />)).toBe("");
  });
});
