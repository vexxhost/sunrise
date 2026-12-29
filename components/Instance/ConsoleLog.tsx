"use client";

import { type FormEvent, useId, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Download, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { CopyButton } from "@/components/ui/copy-button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  ConsoleOutputError,
  serverConsoleOutputQueryOptions,
} from "@/hooks/queries/useServers";
import {
  DEFAULT_NOVA_CONSOLE_LINES,
  MAX_NOVA_CONSOLE_LINES,
} from "@/lib/openstack/nova-console-output";

interface ConsoleLogProps {
  serverId: string;
  regionId?: string;
  projectId?: string;
}

function downloadLog(serverId: string, output: string) {
  const url = URL.createObjectURL(
    new Blob([output], { type: "text/plain;charset=utf-8" }),
  );
  const link = document.createElement("a");
  link.href = url;
  link.download = `system-log-${serverId}.txt`;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1_000);
}

export function ConsoleLog({ serverId, regionId, projectId }: ConsoleLogProps) {
  const lengthId = useId();
  const [lengthInput, setLengthInput] = useState(String(DEFAULT_NOVA_CONSOLE_LINES));
  const [logLength, setLogLength] = useState<number | null>(DEFAULT_NOVA_CONSOLE_LINES);
  const query = useQuery(
    serverConsoleOutputQueryOptions(regionId, projectId, serverId, logLength),
  );
  const hasScope = Boolean(projectId && regionId);
  const issue =
    query.error instanceof ConsoleOutputError ? query.error.issue : undefined;
  const allowPrevious =
    issue?.code === "network-error" ||
    issue?.code === "rate-limited" ||
    issue?.code === "service-error" ||
    issue?.code === "invalid-response";
  const output = !query.isError || allowPrevious ? query.data : undefined;

  const requestLength = (length: number | null) => {
    if (length === logLength) void query.refetch();
    else setLogLength(length);
  };

  const applyLength = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const length = Number(lengthInput);
    if (Number.isInteger(length) && length >= 1 && length <= MAX_NOVA_CONSOLE_LINES) {
      requestLength(length);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-semibold">Console output</h2>
        <div className="flex items-center gap-1">
          {output ? (
            <>
              <CopyButton size="icon-sm" value={output} label="Copy system log" />
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label="Download system log"
                title="Download system log"
                onClick={() => downloadLog(serverId, output)}
              >
                <Download />
              </Button>
            </>
          ) : null}
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label="Refresh system log"
            title="Refresh system log"
            loading={query.isFetching}
            disabled={!hasScope}
            onClick={() => void query.refetch()}
          >
            <RefreshCw />
          </Button>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <form className="flex flex-wrap items-center gap-2" onSubmit={applyLength}>
          <Label htmlFor={lengthId}>Recent lines</Label>
          <Input
            id={lengthId}
            type="number"
            min={1}
            max={MAX_NOVA_CONSOLE_LINES}
            step={1}
            required
            value={lengthInput}
            onChange={(event) => setLengthInput(event.target.value)}
            className="h-8 w-24"
          />
          <Button
            type="submit"
            size="sm"
            variant="outline"
            disabled={query.isFetching || !hasScope}
          >
            Apply
          </Button>
        </form>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={query.isFetching || !hasScope}
          onClick={() => requestLength(null)}
        >
          View full log
        </Button>
      </div>

      {query.isError ? (
        <p role="status" className="text-sm text-destructive wrap-anywhere">
          {output
            ? "Could not refresh the log. Showing the last loaded output."
            : (issue?.message ?? "Could not load the system log.")}
        </p>
      ) : !hasScope ? (
        <p className="text-sm text-muted-foreground">System log unavailable.</p>
      ) : output === undefined ? (
        <p role="status" className="text-sm text-muted-foreground">Loading system log...</p>
      ) : null}
      {output ? (
        <pre
          tabIndex={0}
          role="region"
          aria-label="System log output"
          className="max-h-[65vh] min-w-0 overflow-auto rounded-md border bg-muted/30 p-3 font-mono text-xs leading-relaxed whitespace-pre-wrap wrap-anywhere"
        >
          {output}
        </pre>
      ) : output === "" ? (
        <p className="text-sm text-muted-foreground">
          No console output returned.
        </p>
      ) : null}
    </div>
  );
}
