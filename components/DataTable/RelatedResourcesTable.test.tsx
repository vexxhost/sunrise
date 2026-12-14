import { GitBranch } from "lucide-react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { RelatedResourcesTable } from "./RelatedResourcesTable";

describe("related resource selection", () => {
  it("marks only the selected row in each layout and opens its compact details", () => {
    const markup = renderToStaticMarkup(
      <RelatedResourcesTable
        layout={{
          primary: { id: "name", label: "Name" },
          secondary: { id: "cidr", label: "CIDR" },
          getRowLabel: (row) => row.name,
          defaultExpandedRowId: "current",
        }}
        currentRowId="current"
        columns={[
          { accessorKey: "name", header: "Name" },
          { accessorKey: "cidr", header: "CIDR" },
          { accessorKey: "pool", header: "Subnet pool" },
        ]}
        data={[
          {
            id: "other",
            name: "Other subnet",
            cidr: "192.0.2.0/25",
            pool: "Default",
          },
          {
            id: "current",
            name: "Current subnet",
            cidr: "2001:db8::/64",
            pool: "Routable IPv6",
          },
        ]}
        resourceName="subnet"
        emptyIcon={GitBranch}
        emptyMessage="No address space has been defined for this network."
      />,
    );
    expect(markup.match(/aria-current="true" tabindex="-1"/g)).toHaveLength(2);
    expect(markup.match(/aria-expanded="true"/g)).toHaveLength(1);
    expect(markup.match(/Routable IPv6/g)).toHaveLength(2);
  });
});
