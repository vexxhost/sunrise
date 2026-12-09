import { Badge } from "@/components/ui/badge";
import type { MemberStatus } from "@/types/openstack";

const labels: Record<MemberStatus, string> = {
  pending: "Pending",
  accepted: "Accepted",
  rejected: "Declined",
};

export function ImageSharingStatusBadge({ status }: { status: MemberStatus }) {
  return (
    <Badge variant={status === "accepted" ? "default" : "outline"}>
      {labels[status]}
    </Badge>
  );
}
