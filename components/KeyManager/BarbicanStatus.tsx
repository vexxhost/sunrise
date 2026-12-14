import { Badge } from "@/components/ui/badge";

export function BarbicanStatus({ status }: { status: string }) {
  return (
    <Badge
      variant={
        status === "ACTIVE"
          ? "secondary"
          : status === "ERROR"
            ? "destructive"
            : "outline"
      }
      className="max-w-full whitespace-normal wrap-anywhere"
    >
      {status}
    </Badge>
  );
}
