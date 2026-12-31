"use client";

import { useCallback, useEffect, useRef, useState, useTransition } from "react";
import type RFB from "@novnc/novnc";
import { ChevronUp, ExternalLink, Keyboard, LayoutDashboard, ListChecks, RefreshCw, ScrollText } from "lucide-react";
import { Button, buttonVariants } from "@/components/ui/button";
import { CopyButton } from "@/components/ui/copy-button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  getRemoteConsoleAction,
  type ConsoleConnection,
  type ConsoleProtocol,
} from "@/lib/openstack/console-actions";
import { toNoVncWebSocketUrl } from "@/lib/openstack/console-url";
import { instanceTabHref } from "@/lib/openstack/nova-instance-navigation";
import { ThemeToggle } from "@/components/navigation/ThemeToggle";
import { ConsoleUnavailable } from "./ConsoleUnavailable";

interface ConsoleWindowProps {
  serverId: string;
  projectId: string;
  serverName: string;
  regionId: string;
  ipv4?: string;
  protocol: ConsoleProtocol;
  initialConnection: ConsoleConnection;
}

export function ConsoleWindow({
  serverId,
  projectId,
  serverName,
  regionId,
  ipv4,
  protocol,
  initialConnection,
}: ConsoleWindowProps) {
  const [url, setUrl] = useState<string | null>(
    initialConnection.ok ? initialConnection.url : null,
  );
  const [error, setError] = useState<string | null>(
    initialConnection.ok ? null : initialConnection.error.message,
  );
  const [unavailable, setUnavailable] = useState<string | null>(null);
  const [connectedUrl, setConnectedUrl] = useState<string | null>(null);
  const [confirmCtrlAltDelOpen, setConfirmCtrlAltDelOpen] = useState(false);
  const [isPending, startTransition] = useTransition();
  const rfbRef = useRef<RFB | null>(null);
  const vncTargetRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    document.title = unavailable ? "Console unavailable" : `${serverName} – Console`;
  }, [serverName, unavailable]);

  useEffect(() => {
    if (protocol !== "vnc" || !url) return;

    const target = vncTargetRef.current;
    if (!target) return;

    let disposed = false;
    let client: RFB | null = null;

    setConnectedUrl(null);
    setError(null);
    target.replaceChildren();

    const onConnect = () => {
      if (disposed) return;
      setConnectedUrl(url);
      setError(null);
    };
    const onDisconnect = (event: CustomEvent<{ clean: boolean }>) => {
      if (disposed) return;
      setConnectedUrl(null);
      setError(
        event.detail.clean ? "Console disconnected" : "Console connection lost",
      );
    };
    const onCredentialsRequired = () => {
      if (!disposed) setError("Console credentials are required");
    };
    const onSecurityFailure = () => {
      if (disposed) return;
      setError("Console authentication failed");
    };

    const connect = async () => {
      try {
        const webSocketUrl = toNoVncWebSocketUrl(url);
        const { default: RFBClient } = await import("@novnc/novnc");
        if (disposed) return;

        client = new RFBClient(target, webSocketUrl);
        rfbRef.current = client;
        client.viewOnly = false;
        client.scaleViewport = true;
        // Nova/QEMU commonly rejects SetDesktopSize; fit the canvas locally.
        client.resizeSession = false;
        client.background = "#000";
        client.showDotCursor = true;
        client.addEventListener("connect", onConnect);
        client.addEventListener("disconnect", onDisconnect);
        client.addEventListener("credentialsrequired", onCredentialsRequired);
        client.addEventListener("securityfailure", onSecurityFailure);
      } catch {
        if (disposed) return;
        setError("Failed to initialize console");
      }
    };

    void connect();

    return () => {
      disposed = true;
      if (rfbRef.current === client) rfbRef.current = null;
      if (client) {
        client.removeEventListener("connect", onConnect);
        client.removeEventListener("disconnect", onDisconnect);
        client.removeEventListener(
          "credentialsrequired",
          onCredentialsRequired,
        );
        client.removeEventListener("securityfailure", onSecurityFailure);
        client.disconnect();
      }
      target.replaceChildren();
    };
  }, [protocol, url]);

  const confirmCtrlAltDel = useCallback(() => {
    rfbRef.current?.sendCtrlAltDel();
    rfbRef.current?.focus();
    setConfirmCtrlAltDelOpen(false);
  }, []);

  const reconnect = () => {
    setUrl(null);
    setConnectedUrl(null);
    setError(null);
    setConfirmCtrlAltDelOpen(false);
    startTransition(async () => {
      try {
        const result = await getRemoteConsoleAction(
          { projectId, regionId },
          serverId,
          protocol,
        );
        if (!result.ok) {
          if (!result.error.retryable || result.error.code === "authentication-required") {
            setUnavailable(result.error.message);
          } else {
            setError(result.error.message);
          }
        } else if (result.data.connection.ok) {
          setUrl(result.data.connection.url);
        } else {
          setError(result.data.connection.error.message);
        }
      } catch {
        setError("Failed to reload console");
      }
    });
  };

  if (unavailable) return <ConsoleUnavailable message={unavailable} />;

  const webUrl = url && /^https?:/i.test(url) ? url : null;
  const canSendKeys =
    connectedUrl === url && url !== null && protocol === "vnc";
  const instanceScope = { projectId, regionId };

  return (
    <div className="flex h-dvh w-full flex-col bg-background text-foreground">
      <div className="flex-1 min-h-0 relative bg-black">
        {url && protocol === "vnc" ? (
          <>
            <div
              ref={vncTargetRef}
              className="absolute inset-0 overflow-hidden bg-black"
              aria-label={`VNC console for ${serverName}`}
            />
            {connectedUrl !== url && (
              <div
                role="status"
                className="pointer-events-none absolute inset-0 flex items-center justify-center bg-black p-4 text-center text-sm text-white/70"
              >
                {error ?? "Connecting console…"}
              </div>
            )}
          </>
        ) : webUrl ? (
          <iframe
            key={webUrl}
            src={webUrl}
            title={`${protocol} console for ${serverName}`}
            className="absolute inset-0 w-full h-full border-0 bg-black"
            // Required for the user to paste into the guest from the host
            // clipboard. Browsers also need a user gesture inside the iframe.
            allow="clipboard-read; clipboard-write"
          />
        ) : (
          <div
            role="status"
            className="absolute inset-0 flex items-center justify-center p-4 text-center text-sm text-white/70"
          >
            {url ? "Serial console URL ready" : (error ?? "Loading console...")}
          </div>
        )}
      </div>
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t bg-background/95 px-3 py-2 text-xs">
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
          <span className="min-w-0 wrap-anywhere">
            <span className="text-muted-foreground">SERVER:</span>{" "}
            <span className="font-medium">{serverName}</span>
          </span>
          {ipv4 && (
            <span>
              <span className="text-muted-foreground">IPV4:</span>{" "}
              <span className="font-medium">{ipv4}</span>
            </span>
          )}
          <span>
            <span className="text-muted-foreground">REGION:</span>{" "}
            <span className="font-medium">{regionId}</span>
          </span>
          <span className="uppercase text-muted-foreground">{protocol}</span>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <ThemeToggle />
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button type="button" size="sm" variant="outline" aria-label="Instance diagnostics">
                Instance <ChevronUp />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent side="top" align="start">
              <DropdownMenuItem asChild>
                <a href={instanceTabHref(serverId, "overview", instanceScope)} target="_blank" rel="noreferrer noopener">
                  <LayoutDashboard /> Instance overview
                </a>
              </DropdownMenuItem>
              <DropdownMenuItem asChild>
                <a href={instanceTabHref(serverId, "log", instanceScope)} target="_blank" rel="noreferrer noopener">
                  <ScrollText /> System log
                </a>
              </DropdownMenuItem>
              <DropdownMenuItem asChild>
                <a href={instanceTabHref(serverId, "action-log", instanceScope)} target="_blank" rel="noreferrer noopener">
                  <ListChecks /> Activity
                </a>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          <Button
            size="sm"
            variant="secondary"
            onClick={() => setConfirmCtrlAltDelOpen(true)}
            disabled={!canSendKeys}
            title={
              canSendKeys
                ? "Send Ctrl+Alt+Del to guest"
                : "Available once the VNC console is connected"
            }
            className="gap-2"
          >
            <Keyboard className="h-3.5 w-3.5" />
            Ctrl+Alt+Del
          </Button>
          {webUrl ? (
            <a
              className={buttonVariants({
                variant: "secondary",
                size: "sm",
                className: "gap-2",
              })}
              href={webUrl}
              target="_blank"
              rel="noreferrer noopener"
            >
              <ExternalLink className="h-3.5 w-3.5" />
              Open raw
            </a>
          ) : url ? (
            <CopyButton value={url} label="Copy serial console URL" size="sm" showLabel />
          ) : null}
          <Button
            size="sm"
            variant="secondary"
            onClick={reconnect}
            className="gap-2"
            loading={isPending}
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Reconnect
          </Button>
        </div>
      </div>
      <Dialog
        open={confirmCtrlAltDelOpen}
        onOpenChange={setConfirmCtrlAltDelOpen}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Send Ctrl+Alt+Del?</DialogTitle>
            <DialogDescription>
              This sends Ctrl+Alt+Del to {serverName}. Depending on the guest
              operating system, it may reboot the instance or interrupt an
              active login session.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setConfirmCtrlAltDelOpen(false)}
            >
              Cancel
            </Button>
            <Button
              type="button"
              variant="destructive"
              onClick={confirmCtrlAltDel}
            >
              <Keyboard className="h-4 w-4" />
              Send Ctrl+Alt+Del
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
