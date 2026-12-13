import { Badge } from "@/components/ui/badge";

export function IpamVersionCell({
  shared,
  version,
}: {
  shared: boolean;
  version: string;
}) {
  return (
    <div className="flex flex-col items-start gap-1">
      <div>{version}</div>
      {shared && (
        <Badge
          variant="outline"
          className="hidden in-data-[layout=compact]:inline-flex"
        >
          Shared
        </Badge>
      )}
    </div>
  );
}
