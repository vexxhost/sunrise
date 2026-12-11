import { CircleAlert, CircleCheck, Clock3, Info, TriangleAlert } from "lucide-react";
import type { OperationMessage } from "@/lib/operation-messages";
import { cn } from "@/lib/utils";

const icons = {
  pending: { icon: Clock3, color: "text-muted-foreground" },
  succeeded: { icon: CircleCheck, color: "text-status-success" },
  "review-required": { icon: Info, color: "text-primary" },
  failed: { icon: CircleAlert, color: "text-status-danger" },
  unverified: { icon: TriangleAlert, color: "text-muted-foreground" },
};

export function NotificationStateIcon({
  state,
  className,
}: {
  state: OperationMessage["state"];
  className?: string;
}) {
  const { icon: Icon, color } = icons[state];
  return <Icon aria-hidden="true" className={cn("size-4 shrink-0", color, className)} />;
}
