"use client";

import { useEffect, useRef, useState } from "react";
import { S3_PROXY_DOWNLOAD_SCOPE_PARAM } from "@/lib/s3/proxy-download";
import {
  parseZipDownloadReceipt,
  ZIP_DOWNLOAD_COOKIE_PATH,
  ZIP_DOWNLOAD_RECEIPT_PARAM,
  ZIP_PREPARATION_TIMEOUT_MS,
  zipDownloadReceiptName,
  type ZipDownloadProblem,
} from "@/lib/s3/selection-zip-feedback";

type DownloadEntry = { kind: "folder" | "object"; fullPath: string };
type DownloadStatus = ZipDownloadProblem | "preparing" | "unconfirmed" | null;
const RECEIPT_WAIT_MS = ZIP_PREPARATION_TIMEOUT_MS + 15_000;

function readReceipt(name: string) {
  const prefix = name + "=";
  const cookie = document.cookie
    .split("; ")
    .find((value) => value.startsWith(prefix));
  if (!cookie) return;
  document.cookie = `${prefix}; Path=${ZIP_DOWNLOAD_COOKIE_PATH}; Max-Age=0; SameSite=Strict`;
  return parseZipDownloadReceipt(cookie.slice(prefix.length));
}

export function useProxyZipDownload(bucket: string, downloadScopeStamp: string, scope: string) {
  const frame = useRef<HTMLIFrameElement | null>(null);
  const watch = useRef<number | null>(null);
  const [stored, setStored] = useState<{
    scope: string;
    status: DownloadStatus;
  }>({
    scope,
    status: null,
  });
  if (stored.scope !== scope) setStored({ scope, status: null });
  const status = stored.scope === scope ? stored.status : null;

  useEffect(
    () => () => {
      if (watch.current !== null) window.clearInterval(watch.current);
      watch.current = null;
      frame.current?.remove();
      frame.current = null;
    },
    [scope],
  );

  function start(entries: DownloadEntry[]) {
    if (!entries.length || watch.current !== null) return;
    const id = crypto.randomUUID();
    const receiptName = zipDownloadReceiptName(id)!;
    const url = new URL(
      `/object-storage/buckets/${encodeURIComponent(bucket)}/download-selected`,
      window.location.origin,
    );
    url.searchParams.set(ZIP_DOWNLOAD_RECEIPT_PARAM, id);
    url.searchParams.set(S3_PROXY_DOWNLOAD_SCOPE_PARAM, downloadScopeStamp);

    // Keep the response in the native download flow, not a JS fetch or Blob.
    if (!frame.current) {
      const target = document.createElement("iframe");
      target.name = `sunrise-zip-target-${id}`;
      target.title = "ZIP download";
      target.hidden = true;
      target.sandbox.add("allow-same-origin", "allow-downloads");
      document.body.appendChild(target);
      frame.current = target;
    }

    const form = document.createElement("form");
    form.method = "POST";
    form.action = url.href;
    form.target = frame.current.name;
    form.hidden = true;
    const input = document.createElement("input");
    input.type = "hidden";
    input.name = "entries";
    input.value = JSON.stringify(entries);
    form.appendChild(input);

    function finish(next: DownloadStatus) {
      if (watch.current !== null) window.clearInterval(watch.current);
      watch.current = null;
      setStored((current) =>
        current.scope === scope ? { scope, status: next } : current,
      );
    }

    setStored({ scope, status: "preparing" });
    const deadline = Date.now() + RECEIPT_WAIT_MS;
    watch.current = window.setInterval(() => {
      const receipt = readReceipt(receiptName);
      if (receipt) finish(receipt === "ready" ? null : receipt);
      else if (Date.now() >= deadline) finish("unconfirmed");
    }, 250);
    document.body.appendChild(form);
    try {
      form.submit();
    } catch {
      finish("unconfirmed");
    } finally {
      form.remove();
    }
  }

  return { status, start, dismiss: () => setStored({ scope, status: null }) };
}
