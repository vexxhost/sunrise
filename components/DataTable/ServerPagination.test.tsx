import { FileText } from "lucide-react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { DataTable } from "@/components/DataTable";
import { createTableFilter } from "@/lib/data-table-filters";

const rows = Array.from({ length: 11 }, (_, i) => ({
  name: `document-${i + 1}`,
}));
const columns = [
  {
    accessorKey: "name",
    header: "Name",
    meta: { fieldType: "string" as const },
  },
];

describe("DataTable server pagination", () => {
  it("uses the supplied navigation and does not apply local controls", () => {
    const markup = renderToStaticMarkup(
      <DataTable
        columns={columns}
        data={rows}
        emptyIcon={FileText}
        resourceName="document"
        serverPageNavigation={<span>Server navigation</span>}
        filterState={{
          filters: [
            createTableFilter(
              { id: "name", label: "Name", type: "string" },
              "equals",
              "document-1",
            )!,
          ],
          onChange: () => {},
        }}
      />,
    );
    expect(markup).toContain("Server navigation");
    expect(markup).toContain(">document-11<");
    expect(markup).toContain(">Name</div>");
    expect(markup).not.toContain('aria-label="Go to next page"');
    expect(markup).not.toContain(">Filter");
    expect(markup).not.toContain("Clear filters");
  });

  it("retains normal controls and client pagination for local tables", () => {
    const markup = renderToStaticMarkup(
      <DataTable
        columns={columns}
        data={rows}
        emptyIcon={FileText}
        resourceName="document"
      />,
    );
    expect(markup).toContain(">document-10<");
    expect(markup).not.toContain(">document-11<");
    expect(markup).toContain('aria-label="Go to next page"');
  });

  it("filters and sorts only the supplied server page when explicitly enabled", () => {
    const markup = renderToStaticMarkup(
      <DataTable
        columns={columns}
        data={rows}
        emptyIcon={FileText}
        resourceName="document"
        serverPageNavigation={<span>Server navigation</span>}
        processServerPageLocally
        filterState={{
          filters: [
            createTableFilter(
              { id: "name", label: "Name", type: "string" },
              "equals",
              "document-11",
            )!,
          ],
          onChange: () => {},
        }}
      />,
    );
    expect(markup).toContain('aria-label="Filter page"');
    expect(markup).toContain("Server navigation");
    expect(markup).toContain("Clear filters");
    expect(markup).toContain(">document-11<");
    expect(markup).not.toContain(">document-1<");
  });

  it("matches the accessor and column filter value rather than the raw object", () => {
    const data = [
      { label: "enabled item", state: "true" },
      { label: "disabled item", state: "false" },
    ];
    const state = { id: "enabled", label: "Enabled", type: "boolean" as const };
    const names = { id: "label", label: "Label", type: "string" as const };
    const markup = renderToStaticMarkup(
      <DataTable
        data={data}
        columns={[
          {
            id: "enabled",
            accessorFn: (row) => row.state,
            header: "Enabled",
            meta: { fieldType: "boolean" },
          },
          {
            accessorKey: "label",
            header: "Label",
            meta: {
              fieldType: "string",
              filterValue: (row) => row.label.split(" "),
            },
          },
        ]}
        emptyIcon={FileText}
        resourceName="document"
        filterState={{
          filters: [
            createTableFilter(state, "equals", "No")!,
            createTableFilter(names, "equals", "item")!,
          ],
          onChange: () => {},
        }}
      />,
    );
    expect(markup).toContain(">disabled item<");
    expect(markup).not.toContain(">enabled item<");
    expect(markup).toContain("Filters on loaded rows");
  });
});
