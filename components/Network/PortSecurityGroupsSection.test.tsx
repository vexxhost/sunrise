import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { PortSecurityGroupsSection } from "./PortSecurityGroupsSection";

const groupId = "f4d45dcc-a77b-4ada-8c48-6d3d9d3e2f11";

describe("Port security group references", () => {
  it("only links verified group IDs and preserves the exact reported spelling", () => {
    const markup = renderToStaticMarkup(
      <PortSecurityGroupsSection
        groupIds={[groupId.toUpperCase(), "unresolved-id"]}
        catalog={[
          { id: groupId, name: "shared ingress", project_id: "other-project" },
        ]}
        status="ready"
        projectId="current-project"
      />,
    );
    expect(markup).toContain(`href="/networking/security-groups/${groupId}"`);
    expect(markup).toContain(groupId.toUpperCase());
    expect(markup).toContain(">Shared<");
    expect(markup).toContain("Not in current catalog");
    expect(markup).not.toContain(
      'href="/networking/security-groups/unresolved-id"',
    );
    expect(markup.match(/aria-label="Copy security group ID"/g)).toHaveLength(
      2,
    );
  });

  it.each([
    ["loading", "Looking up group..."],
    ["failed", "Name unavailable"],
    ["unsupported", "Lookup unavailable"],
  ] as const)(
    "keeps IDs visible without inventing links when %s",
    (status, label) => {
      const markup = renderToStaticMarkup(
        <PortSecurityGroupsSection
          groupIds={[groupId]}
          status={status}
          projectId="current-project"
          onRetry={() => {}}
        />,
      );
      expect(markup).toContain(groupId);
      expect(markup).toContain(label);
      expect(markup).not.toContain("href=");
      if (status === "failed") expect(markup).toContain("Retry");
    },
  );

  it("distinguishes empty, unreported, and unsupported attachments", () => {
    const view = (
      groupIds?: string[],
      status: "ready" | "unsupported" = "ready",
    ) =>
      renderToStaticMarkup(
        <PortSecurityGroupsSection
          groupIds={groupIds}
          status={status}
          projectId="current-project"
        />,
      );
    expect(view([])).toContain("No security groups applied.");
    expect(view()).toContain("Security group attachments were not reported.");
    expect(view([], "unsupported")).toBe("");
  });
});
