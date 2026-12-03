import type { ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/components/cloud/CloudContext", () => ({
  useCloudContext: () => ({
    projects: [
      { id: "853f2a7fbee9486e987ac2e9e8098120", name: "demo-project2" },
    ],
  }),
}));

import { DesignateRecordsetReadOnly } from "./DesignateRecordsetReadOnly";

const activeProjectId = "06a9fae96d834aa1b45215b1be07ecfc";
const ownerProjectId = "853F2A7F-BEE9-486E-987A-C2E9E8098120";

function renderRecord(
  fields: Partial<
    ComponentProps<typeof DesignateRecordsetReadOnly>["recordset"]
  > = {},
) {
  return renderToStaticMarkup(
    <DesignateRecordsetReadOnly
      activeProjectId={activeProjectId}
      zoneName="Example.test."
      recordset={{
        name: "api.example.test.",
        project_id: ownerProjectId,
        type: "A",
        ...fields,
      }}
    />,
  );
}

describe("read-only DNS recordsets", () => {
  it("shows a known record owner alongside the read-only label", () => {
    const markup = renderRecord();
    expect(markup).toContain("Read-only");
    expect(markup).toContain("Owned by demo-project2");
    expect(markup).not.toContain("Zone-managed");
  });

  it("shows another project when its name is not known to Sunrise", () => {
    expect(renderRecord({ project_id: "unlisted-project" })).toContain(
      "Owned by another project",
    );
  });

  it.each(["SOA", "NS"])(
    "identifies zone-managed %s rather than foreign ownership",
    (type) => {
      const markup = renderRecord({ name: "EXAMPLE.test", type });
      expect(markup).toContain("Read-only");
      expect(markup).toContain("Zone-managed");
      expect(markup).not.toContain("Owned by");
    },
  );

  it("does not mistake a delegated NS for a zone-managed record", () => {
    const markup = renderRecord({ name: "child.example.test.", type: "NS" });
    expect(markup).toContain("Owned by demo-project2");
    expect(markup).not.toContain("Zone-managed");
  });

  it.each([null, activeProjectId])(
    "does not infer foreign ownership without a distinct owner (%s)",
    (project_id) => {
      const markup = renderRecord({ project_id, managed: true });
      expect(markup).toContain("Managed recordset");
      expect(markup).not.toContain("Owned by");
    },
  );
});
