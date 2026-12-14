import type { ColumnDef } from "@tanstack/react-table";
import { ListFilter } from "lucide-react";
import type { CompactTableLayout } from "@/components/DataTable/CompactTable";
import { RelatedResourcesTable } from "@/components/DataTable/RelatedResourcesTable";
import type { ApplicationCredentialAccessRule } from "@/types/openstack";

type RuleRow = {
  id: string;
  number: number;
  rule: ApplicationCredentialAccessRule;
};

const ruleLayout: CompactTableLayout<RuleRow> = {
  primary: { id: "service", label: "Service type", includeInDetails: true },
  secondary: { id: "method", label: "Method", widthClassName: "w-24" },
  getRowLabel: ({ number, rule }) =>
    `access rule ${number}${rule.service ? ` on ${rule.service}` : ""}`,
  fullWidthDetails: ["path", "rule_id"],
};

const ruleColumns: ColumnDef<RuleRow>[] = [
  {
    id: "service",
    header: "Service type",
    cell: ({ row }) => (
      <span className="block in-data-[compact-preview=true]:line-clamp-3">
        {row.original.rule.service ?? "-"}
      </span>
    ),
  },
  {
    id: "method",
    header: "Method",
    cell: ({ row }) => (
      <span className="font-mono text-xs">
        {row.original.rule.method ?? "-"}
      </span>
    ),
  },
  {
    id: "path",
    header: "Path",
    cell: ({ row }) => (
      <span className="font-mono text-xs">{row.original.rule.path ?? "-"}</span>
    ),
  },
  {
    id: "rule_id",
    header: "Rule ID",
    cell: ({ row }) => (
      <span className="font-mono text-xs">{row.original.rule.id ?? "-"}</span>
    ),
  },
];

export function ApplicationCredentialAccessRulesTable({
  rules,
}: {
  rules: ApplicationCredentialAccessRule[];
}) {
  return (
    <RelatedResourcesTable
      columns={ruleColumns}
      data={rules.map((rule, index) => ({
        id: rule.id ?? `rule-${index}`,
        number: index + 1,
        rule,
      }))}
      emptyIcon={ListFilter}
      emptyMessage="No API access rules restrict this credential."
      layout={ruleLayout}
      resourceName="access rule"
    />
  );
}
