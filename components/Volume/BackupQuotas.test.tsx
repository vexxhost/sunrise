import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { QuotaMetric } from "@/lib/openstack/quota";
import { BackupQuotas } from "./BackupQuotas";

const count: QuotaMetric = {
  id: "backups",
  label: "Volume backups",
  used: 2,
  reserved: 1,
  limit: 4,
  level: "normal",
  href: "/compute/backups",
};
const storage: QuotaMetric = {
  id: "backup_gigabytes",
  label: "Backup storage",
  used: 16,
  reserved: 8,
  limit: 30,
  level: "warning",
  unit: "GiB",
  href: "/compute/backups",
};

describe("backup quotas", () => {
  it("displays reported usage, reservations, and the effective quota for both metrics", () => {
    const markup = renderToStaticMarkup(
      <BackupQuotas metrics={[count, storage]} state="available" />,
    );
    expect(markup).toContain('href="/quotas"');
    expect(markup).toContain('aria-valuetext="3 of 4"');
    expect(markup).toContain('aria-valuetext="24 GiB of 30 GiB"');
    expect(markup).toContain("2 used");
    expect(markup).toContain("1 reserved");
    expect(markup).toContain("16 GiB used");
    expect(markup).toContain("8 GiB reserved");
  });

  it("keeps zero, unlimited, and unreported quotas distinct", () => {
    const state = renderToStaticMarkup(
      <BackupQuotas
        state="available"
        metrics={[
          { ...count, used: 0, reserved: 0, limit: 0 },
          { ...storage, limit: -1, level: "unlimited" },
        ]}
      />,
    );
    expect(state).toContain("Disabled");
    expect(state).toContain("Unlimited");
    expect(state).not.toContain('role="meter"');
    const partial = renderToStaticMarkup(
      <BackupQuotas metrics={[count]} state="available" />,
    );
    expect(partial).toContain("Not reported");
    expect(partial).not.toContain("0 GiB");
    expect(partial).toContain('aria-valuetext="3 of 4"');
  });

  it.each(["loading", "unavailable"] as const)(
    "does not show stale quotas when %s",
    (state) => {
      const markup = renderToStaticMarkup(
        <BackupQuotas metrics={[count, storage]} state={state} />,
      );
      expect(markup).toContain(state === "loading" ? "Loading" : "Unavailable");
      expect(markup).not.toContain('role="meter"');
      expect(markup).not.toContain("2 used");
    },
  );
});
