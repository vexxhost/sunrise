import type { MutationScope } from "@/lib/mutations";
import type { NovaUsageReport } from "./nova-project-usage";

const columns = [
  "Project ID",
  "Region",
  "Window start (UTC)",
  "Window end (UTC, exclusive)",
  "Instance ID",
  "Instance name",
  "Flavor",
  "Ended",
  "Instance hours",
  "vCPU hours",
  "Memory GiB-hours",
  "Local disk GiB-hours",
] as const;

function csvCell(value: string | number | null) {
  if (typeof value === "number") return String(value);
  if (value === null) return "";
  // Spreadsheet clients can interpret even quoted text cells as formulas.
  const formulaLike = /^[\t\r\n]|^[\s\p{Cc}\p{Cf}]*[=+@-]/u.test(value.normalize("NFKC"));
  const text = formulaLike ? `'${value}` : value;
  return `"${text.replaceAll('"', '""')}"`;
}

export function novaUsageCsv(report: NovaUsageReport, scope: MutationScope) {
  const context = [
    scope.projectId,
    scope.regionId ?? "",
    `${report.window.start}Z`,
    `${report.window.end}Z`,
  ];
  const rows = report.rows.map((row) =>
    [
      ...context,
      row.id,
      row.name,
      row.flavor,
      row.ended ? "Yes" : "No",
      row.hours,
      row.vcpuHours,
      row.memoryGiBHours,
      row.localDiskGiBHours,
    ].map(csvCell).join(","),
  );
  // A UTF-8 BOM preserves non-ASCII names in spreadsheet imports.
  return `\uFEFF${[columns.map(csvCell).join(","), ...rows].join("\r\n")}\r\n`;
}
