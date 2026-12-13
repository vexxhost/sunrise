import { Badge } from "@/components/ui/badge";

export function UserMessageLevelBadge({ level }: { level: string }) {
  return (
    <Badge
      variant={level.toUpperCase() === "ERROR" ? "destructive" : "secondary"}
      className="max-w-full whitespace-normal text-left wrap-anywhere"
    >
      {level || "Unknown"}
    </Badge>
  );
}
