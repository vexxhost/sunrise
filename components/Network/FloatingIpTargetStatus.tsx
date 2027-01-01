"use client";

import { RefreshCw } from "lucide-react";
import { MutationAlert } from "@/components/mutations/MutationAlert";
import { Button } from "@/components/ui/button";
import type { useFloatingIpTargets } from "@/hooks/queries/useFloatingIpTargets";

export function FloatingIpTargetStatus({
  targets,
}: {
  targets: ReturnType<typeof useFloatingIpTargets>;
}) {
  if (targets.failed) {
    return (
      <div className="space-y-2">
        <MutationAlert>Could not load eligible internal targets.</MutationAlert>
        <Button
          type="button"
          size="sm"
          variant="outline"
          loading={targets.loading}
          onClick={targets.retry}
        >
          <RefreshCw /> Retry targets
        </Button>
      </div>
    );
  }
  if (targets.loading) {
    return (
      <p role="status" className="text-sm text-muted-foreground">
        Loading internal targets...
      </p>
    );
  }
  return null;
}
