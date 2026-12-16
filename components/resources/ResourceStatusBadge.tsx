import type { ComponentProps } from "react";
import { Badge } from "@/components/ui/badge";
import { ProgressStatusBadge } from "./ProgressStatusBadge";

// Let auto-layout tables size for whole words. Break long words only when
// a fixed-width cell or detail field leaves no room for them.
const layout = "max-w-full whitespace-normal text-left wrap-break-word";

export function ResourceStatusBadge({
  label,
  variant,
  inProgress = false,
}: {
  label: string;
  variant?: ComponentProps<typeof Badge>["variant"];
  inProgress?: boolean;
}) {
  return inProgress ? (
    <ProgressStatusBadge label={label} className={layout} />
  ) : (
    <Badge variant={variant} className={layout}>
      <span className="min-w-0">{label}</span>
    </Badge>
  );
}
