export const MAX_DIRECT_DOWNLOADS_PER_CLICK = 20;
export const DIRECT_DOWNLOAD_URL_TTL_SECONDS = 300;
export const DIRECT_DOWNLOAD_LINK_MARGIN_MS = 5_000;
const DOWNLOAD_FRAME_TIMEOUT_MS = 60_000;

export type DirectDownloadLink = {
  key: string;
  url: string;
  expiresAt: number;
};

export function isDirectDownloadLinkFresh(
  link: DirectDownloadLink | undefined,
  now: number,
): link is DirectDownloadLink {
  return !!link && link.expiresAt - DIRECT_DOWNLOAD_LINK_MARGIN_MS > now;
}

export function requestDirectDownloadBatch(urls: readonly string[]) {
  const targets = document.createDocumentFragment();
  const frames = urls.map((url) => {
    // Separate native navigations avoid canceling each other or opening tabs.
    const frame = document.createElement("iframe");
    frame.hidden = true;
    frame.title = "Object Storage download";
    frame.referrerPolicy = "no-referrer";
    frame.sandbox.add("allow-downloads");
    frame.src = url;
    targets.appendChild(frame);
    return frame;
  });
  document.body.appendChild(targets);
  window.setTimeout(() => {
    for (const frame of frames) frame.remove();
  }, DOWNLOAD_FRAME_TIMEOUT_MS);
}
