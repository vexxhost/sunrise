import { describe, expect, it } from "vitest";
import type { NovaUsageReport, NovaUsageRow } from "./nova-project-usage";
import { novaUsageCsv } from "./nova-project-usage-csv";

const scope = { projectId: "project-a", regionId: "RegionOne" };
const instance: NovaUsageRow = {
  id: "00000000-0000-4000-8000-000000000001",
  name: "plain instance",
  flavor: "m1.small",
  ended: false,
  hours: 0.000123456789,
  vcpuHours: 0.000246913578,
  memoryGiBHours: 1.25,
  localDiskGiBHours: 0,
};

function report(rows: NovaUsageRow[]): NovaUsageReport {
  return {
    window: { start: "2026-12-01T00:00:00", end: "2026-12-10T07:15:00" },
    rows,
    totals: { hours: 0, vcpuHours: 0, memoryGiBHours: 0, localDiskGiBHours: 0 },
  };
}

describe("Compute usage CSV", () => {
  it("writes the exact window and scope and keeps every row and full numeric precision", () => {
    const csv = novaUsageCsv(report([instance, {
      ...instance,
      id: "00000000-0000-4000-8000-000000000002",
      name: null,
      ended: true,
    }]), scope);
    expect(csv).toBe([
      '\uFEFF"Project ID","Region","Window start (UTC)","Window end (UTC, exclusive)","Instance ID","Instance name","Flavor","Ended","Instance hours","vCPU hours","Memory GiB-hours","Local disk GiB-hours"',
      '"project-a","RegionOne","2026-12-01T00:00:00Z","2026-12-10T07:15:00Z","00000000-0000-4000-8000-000000000001","plain instance","m1.small","No",0.000123456789,0.000246913578,1.25,0',
      '"project-a","RegionOne","2026-12-01T00:00:00Z","2026-12-10T07:15:00Z","00000000-0000-4000-8000-000000000002",,"m1.small","Yes",0.000123456789,0.000246913578,1.25,0',
      "",
    ].join("\r\n"));
  });

  it("preserves commas, quotes, line breaks and non-ASCII text inside quoted fields", () => {
    const row = { ...instance, name: 'caf\u00e9, "test"\r\nsecond line' };
    expect(novaUsageCsv(report([row]), scope)).toContain('"caf\u00e9, ""test""\r\nsecond line"');
  });

  it.each(["=label", "+label", "-label", "@label", "  =label", "\ttext", "\r\ntext", "\uFF1Dlabel"])(
    "guards formula-like text in instance names and flavors",
    (value) => {
      const csv = novaUsageCsv(report([{ ...instance, name: value, flavor: value }]), scope);
      expect(csv).toContain(`,"'${value}","'${value}","No",`);
    },
  );
});
