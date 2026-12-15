"use client";

import type { S3Client } from "@aws-sdk/client-s3";
import { Download, RefreshCw } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { MutationAlert } from "@/components/mutations/MutationAlert";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { prepareBrowserDownloadLinks } from "@/lib/s3/browser-objects";
import {
  DIRECT_DOWNLOAD_LINK_MARGIN_MS,
  isDirectDownloadLinkFresh,
  MAX_DIRECT_DOWNLOADS_PER_CLICK,
  requestDirectDownloadBatch,
  type DirectDownloadLink,
} from "@/lib/s3/direct-downloads";

export function DirectDownloadDialog({
  client,
  bucket,
  keys,
  initialLinks,
  onClose,
}: {
  client: S3Client;
  bucket: string;
  keys: readonly string[];
  initialLinks: readonly DirectDownloadLink[];
  onClose: () => void;
}) {
  const [links, setLinks] = useState(
    () => new Map(initialLinks.map((link) => [link.key, link])),
  );
  const [now, setNow] = useState(() => Date.now());
  const [batchRequested, setBatchRequested] = useState(0);
  const [started, setStarted] = useState<Set<string>>(() => new Set());
  const [preparing, setPreparing] = useState<readonly string[]>([]);
  const [failed, setFailed] = useState(false);
  const pending = useRef(false);
  const mounted = useRef(false);
  const closeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  let nextExpiry = Infinity;
  for (const { expiresAt } of links.values()) {
    const deadline = expiresAt - DIRECT_DOWNLOAD_LINK_MARGIN_MS;
    if (deadline > now && deadline < nextExpiry) nextExpiry = deadline;
  }
  useEffect(() => {
    if (!Number.isFinite(nextExpiry)) return;
    const timer = window.setTimeout(
      () => setNow(Date.now()),
      Math.max(0, nextExpiry - Date.now()),
    );
    return () => window.clearTimeout(timer);
  }, [nextExpiry]);

  const nextKeys = keys.slice(
    batchRequested,
    batchRequested + MAX_DIRECT_DOWNLOADS_PER_CLICK,
  );
  const nextLinks = nextKeys.map((key) => links.get(key));
  const ready = nextLinks.every((link) => isDirectDownloadLinkFresh(link, now));
  const batchNeedsRefresh = nextLinks.some(
    (link) => link && !isDirectDownloadLinkFresh(link, now),
  );
  const preparingBatch = nextKeys.some((key) => preparing.includes(key));

  const prepare = async (selection: readonly string[], currentTime: number) => {
    if (pending.current) return;
    const missing = selection.filter(
      (key) => !isDirectDownloadLinkFresh(links.get(key), currentTime),
    );
    setNow(currentTime);
    if (!missing.length) return;
    pending.current = true;
    setPreparing(missing);
    setFailed(false);
    try {
      const signed = await prepareBrowserDownloadLinks(client, bucket, missing);
      if (!mounted.current) return;
      setLinks((current) => {
        const next = new Map(current);
        for (const link of signed) next.set(link.key, link);
        return next;
      });
    } catch {
      if (mounted.current) setFailed(true);
    } finally {
      pending.current = false;
      if (mounted.current) setPreparing([]);
    }
  };

  const requestBatch = (clickTime: number) => {
    if (!nextKeys.length || pending.current) return;
    if (
      !nextLinks.every((link) => isDirectDownloadLinkFresh(link, clickTime))
    ) {
      void prepare(nextKeys, clickTime);
      return;
    }
    requestDirectDownloadBatch(nextLinks.map((link) => link.url));
    const end = batchRequested + nextKeys.length;
    setBatchRequested(end);
    if (end === keys.length) closeRef.current?.focus();
    // Prepare the next group without dispatching it; downloads need a fresh click.
    else
      void prepare(
        keys.slice(end, end + MAX_DIRECT_DOWNLOADS_PER_CLICK),
        clickTime,
      );
  };

  const batchLabel =
    nextKeys.length === 0
      ? "All requested"
      : batchNeedsRefresh
        ? "Refresh links"
        : !ready
          ? "Prepare next links"
          : keys.length === 1
            ? "Download file"
            : keys.length <= MAX_DIRECT_DOWNLOADS_PER_CLICK
              ? "Download all"
              : `Download next ${nextKeys.length}`;

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader className="pr-6 text-left">
          <DialogTitle>Download selected objects</DialogTitle>
          <DialogDescription>
            Files download individually from Object Storage. Your browser may
            ask whether to allow multiple downloads.
          </DialogDescription>
        </DialogHeader>
        {failed && (
          <MutationAlert title="Could not prepare download links">
            Try preparing the links again. No downloads were repeated.
          </MutationAlert>
        )}
        {batchNeedsRefresh && !preparingBatch && !failed && (
          <MutationAlert variant="warning" title="Download links expired">
            Refresh the links before requesting this group.
          </MutationAlert>
        )}
        <div className="max-h-80 space-y-2 overflow-auto rounded-md border p-2">
          {keys.map((key) => {
            const link = links.get(key);
            return (
              <div
                key={key}
                className="grid min-w-0 gap-2 rounded-sm px-2 py-1.5 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center"
              >
                <span className="min-w-0 wrap-anywhere font-mono text-xs">
                  {key}
                </span>
                {isDirectDownloadLinkFresh(link, now) ? (
                  <a
                    className={buttonVariants({
                      variant: "outline",
                      size: "sm",
                      className: "justify-self-end",
                    })}
                    href={link.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    onClick={(event) => {
                      const clickTime = Date.now();
                      if (!isDirectDownloadLinkFresh(link, clickTime)) {
                        event.preventDefault();
                        void prepare([key], clickTime);
                        return;
                      }
                      setStarted((current) => new Set(current).add(key));
                    }}
                  >
                    <Download aria-hidden />
                    {started.has(key) ? "Download again" : "Download"}
                  </a>
                ) : (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="justify-self-end"
                    loading={preparing.includes(key)}
                    disabled={preparing.length > 0}
                    onClick={() => void prepare([key], Date.now())}
                  >
                    <RefreshCw aria-hidden />
                    {link ? "Refresh link" : "Prepare link"}
                  </Button>
                )}
              </div>
            );
          })}
        </div>
        {batchRequested > 0 && (
          <p role="status" className="text-sm text-muted-foreground">
            Requested {batchRequested} of {keys.length} downloads. Check your
            browser&apos;s downloads and use the individual buttons for any
            missing files.
          </p>
        )}
        <DialogFooter>
          <Button
            ref={closeRef}
            type="button"
            variant="outline"
            onClick={onClose}
          >
            Close
          </Button>
          <Button
            type="button"
            onClick={() => requestBatch(Date.now())}
            loading={preparingBatch}
            disabled={!nextKeys.length || preparing.length > 0}
          >
            {ready ? <Download aria-hidden /> : <RefreshCw aria-hidden />}
            {preparingBatch ? "Preparing links" : batchLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
