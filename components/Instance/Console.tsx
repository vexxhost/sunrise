"use client";

import { useState } from "react";
import { ExternalLink, Monitor } from "lucide-react";
import { Button, buttonVariants } from "@/components/ui/button";
import type { ConsoleProtocol } from "@/lib/openstack/console-actions";

interface ConsoleProps {
  serverId: string;
  projectId?: string;
  regionId?: string;
}

const PROTOCOLS: ConsoleProtocol[] = ["vnc", "serial"];

export function Console({ serverId, projectId, regionId }: ConsoleProps) {
  const [protocol, setProtocol] = useState<ConsoleProtocol>("vnc");
  const [popupBlocked, setPopupBlocked] = useState(false);

  if (!projectId || !regionId) {
    return (
      <p className="text-sm text-muted-foreground">No active project or region.</p>
    );
  }
  const query = new URLSearchParams({ protocol, region: regionId });
  const consoleHref = `/console/${encodeURIComponent(projectId)}/${encodeURIComponent(serverId)}?${query}`;

  const openPopup = () => {
    const features =
      "popup=yes,width=960,height=600,menubar=no,toolbar=no,location=no,status=no";
    const name = ["console", regionId, projectId, serverId, protocol]
      .map(encodeURIComponent)
      .join(":");
    setPopupBlocked(!window.open(consoleHref, name, features));
  };

  return (
    <div className="space-y-6">
      <div>
        <h3 className="text-sm font-medium mb-2">Protocol</h3>
        <div role="group" aria-label="Console protocol" className="flex flex-wrap gap-1">
          {PROTOCOLS.map((p) => (
            <Button
              key={p}
              size="sm"
              aria-pressed={protocol === p}
              variant={protocol === p ? "default" : "outline"}
              onClick={() => {
                setPopupBlocked(false);
                setProtocol(p);
              }}
            >
              {p.toUpperCase()}
            </Button>
          ))}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Button onClick={openPopup}>
          <Monitor className="h-4 w-4" />
          Launch console
        </Button>
        <a
          className={buttonVariants({ variant: "outline" })}
          href={consoleHref}
          target="_blank"
          rel="noreferrer noopener"
        >
          <ExternalLink className="h-4 w-4" />
          Open in new tab
        </a>
      </div>

      {popupBlocked ? (
        <p role="status" className="text-sm text-muted-foreground">
          Console popup was blocked.
        </p>
      ) : null}
    </div>
  );
}
