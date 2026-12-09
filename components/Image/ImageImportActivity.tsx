"use client";

import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { RefreshCw } from "lucide-react";

import { ProgressStatusBadge } from "@/components/resources/ProgressStatusBadge";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { CopyButton } from "@/components/ui/copy-button";
import { listGlanceImportActivity } from "@/lib/openstack/glance-import-activity-actions";
import { formatUtcTimestamp } from "@/lib/openstack/time";

export function ImageImportActivity({
  imageId,
  importing,
  projectId,
  regionId,
}: {
  imageId: string;
  importing: boolean;
  projectId: string;
  regionId: string;
}) {
  const [open, setOpen] = useState(importing);
  const activity = useQuery({
    queryKey: [regionId, projectId, "image-import-activity", imageId],
    queryFn: () => listGlanceImportActivity({ projectId, regionId }, imageId),
    enabled: open,
    retry: false,
    refetchInterval: ({ state }) => {
      if (!open || state.status !== "success" || !state.data) return false;
      const active = state.data.length
        ? state.data.some(
            ({ status }) => status === "pending" || status === "processing",
          )
        : importing;
      return active ? 5_000 : false;
    },
  });

  return (
    <details
      className="rounded-md border"
      open={open}
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary className="cursor-pointer px-3 py-2 text-sm font-semibold">
        Import activity
      </summary>
      {open ? (
        <div className="border-t">
          {activity.isError ? (
            <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm">
              Could not load import activity.
              <Button
                size="sm"
                variant="outline"
                loading={activity.isFetching}
                onClick={() => void activity.refetch()}
              >
                <RefreshCw />
                Retry
              </Button>
            </div>
          ) : !activity.data?.length ? (
            <p className="px-3 py-2 text-sm text-muted-foreground" role="status">
              {activity.isPending
                ? "Loading import activity."
                : activity.data === null
                  ? "Import activity is unavailable."
                  : "No import tasks were reported for this image."}
            </p>
          ) : (
            <ul className="divide-y">
              {activity.data.map((task) => (
                <li key={task.id} className="space-y-2 px-3 py-2 text-sm">
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    {task.status === "pending" || task.status === "processing" ? (
                      <ProgressStatusBadge
                        label={task.status === "pending" ? "Pending" : "Processing"}
                      />
                    ) : (
                      <Badge
                        variant={task.status === "success" ? "default" : "destructive"}
                      >
                        {task.status === "success" ? "Completed" : "Failed"}
                      </Badge>
                    )}
                    <span className="text-xs text-muted-foreground">
                      {formatUtcTimestamp(task.updatedAt ?? task.createdAt)}
                    </span>
                  </div>
                  <div>
                    <span className="text-xs text-muted-foreground">
                      {task.requestId ? "Request ID" : "Task ID"}
                    </span>
                    <div className="flex items-center gap-2">
                      <code className="min-w-0 break-words text-xs [overflow-wrap:anywhere]">
                        {task.requestId ?? task.id}
                      </code>
                      <CopyButton
                        className="shrink-0"
                        value={task.requestId ?? task.id}
                        label={task.requestId ? "Copy request ID" : "Copy task ID"}
                      />
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : null}
    </details>
  );
}
