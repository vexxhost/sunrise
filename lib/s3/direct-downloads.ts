export const MAX_DIRECT_DOWNLOADS_PER_CLICK = 20;
const DOWNLOAD_FRAME_TIMEOUT_MS = 60_000;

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
