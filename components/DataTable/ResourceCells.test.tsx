import { Calendar } from "lucide-react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { DataTable } from "@/components/DataTable";
import { createTableFilter } from "@/lib/data-table-filters";
import { IDCell } from "./IDCell";
import { ResourceNameCell } from "./ResourceNameCell";

describe("resource table cells", () => {
  it("renders names as native links with their full text", () => {
    const href = "/kubernetes/clusters/example/overview";
    const html = renderToStaticMarkup(
      <ResourceNameCell href={href} value="Production cluster" />,
    );
    expect(html).toContain(`href="${href}"`);
    expect(html).toContain('title="Production cluster"');
    expect(html).not.toContain("text-primary");
    expect(html).toContain("hover:underline");
  });

  it("gives a name that opens a dialog the same link styling without a fake URL", () => {
    const html = renderToStaticMarkup(
      <ResourceNameCell
        renderTrigger={(trigger) => trigger}
        value="ReadOnly"
      />,
    );
    expect(html).toContain('<button type="button"');
    expect(html).toContain("hover:underline");
    expect(html).toContain("focus-visible:ring-2");
    expect(html).not.toContain("text-primary");
    expect(html).not.toContain("href=");
  });

  it("shows a read-only name without a link or an action", () => {
    const html = renderToStaticMarkup(
      <ResourceNameCell value="last-listed-bucket" />,
    );
    expect(html).toContain('title="last-listed-bucket"');
    expect(html).not.toContain("href=");
    expect(html).not.toContain("<button");
  });

  it("only links an ID when an explicit destination is present", () => {
    const value = "b93e8c2f-146d-4181-9977-57ea64d71b21";
    const href = `/compute/instances/${value}/overview`;
    expect(
      renderToStaticMarkup(<IDCell value={value} href={href} />),
    ).toContain(`href="${href}"`);
    const plain = renderToStaticMarkup(<IDCell value={value} />);
    expect(plain).not.toContain("href=");
    expect(plain).toContain(`title="${value}"`);
    expect(plain).toContain('aria-label="Copy ID"');
  });

  it("renders a truncated ARN trigger and a separate copy button", () => {
    const arn = "arn:aws:iam::123456789012:role/ReadOnly";
    const html = renderToStaticMarkup(
      <IDCell
        value={arn}
        copyLabel="Copy ARN"
        renderTrigger={(trigger) => trigger}
      />,
    );
    expect(html).toContain(`title="${arn}"`);
    expect(html).toContain(`<span class="block truncate">${arn}</span>`);
    expect(html).toMatch(/<\/button><button[^>]+aria-label="Copy ARN"/);
  });

  it("uses a custom date cell in both layouts without losing date filtering", () => {
    const markup = renderToStaticMarkup(
      <DataTable
        columns={[
          { accessorKey: "name", header: "Name" },
          {
            accessorKey: "expires",
            header: "Expires",
            meta: { fieldType: "date", dateDisplay: "custom" },
            cell: ({ row }) => (
              <time dateTime={row.original.expires}>Exact UTC expiry</time>
            ),
          },
        ]}
        compactLayout={{
          primary: { id: "name", label: "Name" },
          secondary: { id: "expires", label: "Expires" },
          getRowLabel: (row) => row.name,
        }}
        data={[
          { name: "matching", expires: "2020-04-02T03:04:05.000Z" },
          { name: "excluded", expires: "2030-04-02T03:04:05.000Z" },
        ]}
        emptyIcon={Calendar}
        resourceName="credential"
        filterState={{
          filters: [
            createTableFilter(
              { id: "expires", label: "Expires", type: "date" },
              "before",
              "2025-01-01",
            )!,
          ],
          onChange: () => {},
        }}
      />,
    );
    expect(markup.match(/Exact UTC expiry/g)).toHaveLength(2);
    expect(markup).toContain('dateTime="2020-04-02T03:04:05.000Z"');
    expect(markup).not.toContain("excluded");
  });

  it("keeps compact and full tables mutually exclusive at the wide breakpoint", () => {
    const markup = renderToStaticMarkup(
      <DataTable
        columns={[
          { accessorKey: "name", header: "Name" },
          { accessorKey: "status", header: "Status" },
        ]}
        compactLayout={{
          breakpoint: "wide",
          primary: { id: "name", label: "Name" },
          secondary: { id: "status", label: "Status" },
          getRowLabel: (row) => row.name,
        }}
        data={[{ name: "archive", status: "ACTIVE" }]}
        emptyIcon={Calendar}
        resourceName="key order"
      />,
    );
    expect(markup).toContain("@min-[64rem]/data-table:hidden");
    expect(markup).toContain("@max-[64rem]/data-table:hidden");
    expect(markup).not.toContain("[44rem]/data-table:hidden");
  });
});
