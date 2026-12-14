import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { QuotaRow } from "@/lib/openstack/quota-view";
import { QuotaTable } from "./QuotaTable";

const row: QuotaRow = {
  id: "ram",
  label: "RAM",
  href: "/compute/instances",
  serviceId: "compute",
  serviceLabel: "Compute",
  level: "critical",
  unit: "GiB",
  used: 4,
  reserved: 2,
  limit: 5,
};

describe("QuotaTable", () => {
  it("displays reservations as part of effective usage without clipping the spoken amount", () => {
    const markup = renderToStaticMarkup(<QuotaTable rows={[row]} />);
    expect(markup).toContain('data-layout="compact"');
    expect(markup).toContain('aria-valuenow="100"');
    expect(markup).toContain('aria-valuetext="6 GiB of 5 GiB"');
  });

  it("does not render a percentage meter when the limit is zero or unlimited", () => {
    const markup = renderToStaticMarkup(
      <QuotaTable
        rows={[
          {
            ...row,
            id: "disabled",
            used: 0,
            reserved: 0,
            limit: 0,
            level: "normal",
          },
          { ...row, id: "unlimited", limit: -1, level: "unlimited" },
        ]}
      />,
    );
    expect(markup).toContain("Disabled");
    expect(markup).toContain("Unlimited");
    expect(markup).not.toContain('role="meter"');
  });
});
