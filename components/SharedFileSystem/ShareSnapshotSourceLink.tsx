import { ResourceLink } from "@/components/resources/ResourceLink";
import { resourceDetailHref } from "@/lib/resource-detail-paths";
import { cn } from "@/lib/utils";

export function ShareSnapshotSourceLink({
  shareId,
  shareName,
}: {
  shareId?: string | null;
  shareName?: string | null;
}) {
  if (!shareId) {
    return (
      <span className="text-muted-foreground">
        {shareName || "Not reported"}
      </span>
    );
  }

  return (
    <ResourceLink
      href={resourceDetailHref("share", shareId)}
      prefetch={false}
      className={cn(
        "whitespace-normal wrap-anywhere",
        !shareName && "font-mono text-xs",
      )}
    >
      {shareName || shareId}
    </ResourceLink>
  );
}
