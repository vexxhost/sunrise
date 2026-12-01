import { FileText } from "lucide-react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { DataTable } from "@/components/DataTable";

const rows = Array.from({ length: 11 }, (_, i) => ({
  name: `document-${i + 1}`,
}));
const columns = [{ accessorKey: "name", header: "Name" }];

describe("DataTable server pagination", () => {
  it("uses the supplied navigation and does not apply local controls", () => {
    const markup = renderToStaticMarkup(
      <DataTable
        columns={columns}
        data={rows}
        emptyIcon={FileText}
        resourceName="document"
        serverPageNavigation={<span>Server navigation</span>}
      />,
    );
    expect(markup).toContain("Server navigation");
    expect(markup).toContain(">document-11<");
    expect(markup).toContain(">Name</div>");
    expect(markup).not.toContain('aria-label="Go to next page"');
    expect(markup).not.toContain(">Filter");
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
});
