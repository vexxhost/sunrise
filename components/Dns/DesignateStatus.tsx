import { ProgressStatusBadge } from "@/components/resources/ProgressStatusBadge";
import { Badge } from "@/components/ui/badge";

export function DesignateStatus({ status }: { status: string }) {
  const state = status.toUpperCase();
  const label = status
    .toLowerCase()
    .replace(/^./, (letter) => letter.toUpperCase())
    .replaceAll("_", " ");
  return state === "PENDING" ? (
    <ProgressStatusBadge className="text-sm" label={label} />
  ) : (
    <Badge
      variant={state === "ERROR" ? "destructive" : "outline"}
      className="text-sm"
    >
      {label}
    </Badge>
  );
}
