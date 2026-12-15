import { RefreshCw } from "lucide-react";
import { ObjectMetadataDetails } from "@/components/ObjectMetadataDetails";
import { MutationAlert } from "@/components/mutations/MutationAlert";
import { Button } from "@/components/ui/button";
import type { ObjectMetadataRead } from "@/lib/s3/object-metadata";

export function ObjectMetadataPanel({
  result,
  refreshing,
  onRefresh,
}: {
  result?: ObjectMetadataRead;
  refreshing: boolean;
  onRefresh: () => void;
}) {
  const status = result?.status;
  const canRefresh =
    status === "ready" || status === "denied" || status === "unavailable";
  return (
    <section aria-label="Object metadata" className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold">Metadata</h3>
        {canRefresh && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            loading={refreshing}
            onClick={() => onRefresh()}
          >
            <RefreshCw aria-hidden />
            {status === "ready" ? "Refresh metadata" : "Retry metadata"}
          </Button>
        )}
      </div>
      {result?.status === "ready" ? (
        <ObjectMetadataDetails data={result.data} />
      ) : status === "denied" ? (
        <MutationAlert title="Object metadata access denied" variant="warning">
          Your role cannot read metadata for this object.
        </MutationAlert>
      ) : status === "unavailable" ? (
        <MutationAlert title="Object metadata unavailable">
          Object Storage could not load metadata for this object.
        </MutationAlert>
      ) : (
        <p role="status" className="text-sm text-muted-foreground">
          {status === "missing"
            ? "Opening bucket"
            : status === "needs-auth"
              ? "Renewing Object Storage access"
              : "Loading metadata"}
        </p>
      )}
    </section>
  );
}
