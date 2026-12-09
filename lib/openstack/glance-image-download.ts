export function canDownloadImage(image: {
  status: string;
  size?: number | null;
}) {
  return image.status === "active" &&
    typeof image.size === "number" &&
    Number.isSafeInteger(image.size) &&
    image.size > 0;
}

export function glanceImageDownloadHref(id: string, projectId: string, regionId: string) {
  const query = new URLSearchParams({ project: projectId, region: regionId });
  return `/compute/images/${encodeURIComponent(id)}/download?${query}`;
}

export function imageDownloadDisposition(image: {
  id: string;
  name?: string | null;
  disk_format?: string | null;
}) {
  const format = image.disk_format?.toLowerCase();
  const extension = format && /^[a-z0-9]{1,12}$/.test(format) ? format : "img";
  const name = image.name
    ?.replace(/[/\\:*?"<>|\p{Cc}\p{Cf}]/gu, "_")
    .replace(/^[.\s]+|[.\s]+$/g, "")
    .slice(0, 120)
    .toWellFormed();
  const base = name || `image-${image.id}`;
  const filename = base.toLowerCase().endsWith(`.${extension}`)
    ? base
    : `${base}.${extension}`;
  const ascii = filename.replace(/[^\x20-\x7e]/g, "_").replace(/%/g, "_");
  const encoded = encodeURIComponent(filename).replace(/['()*]/g, (char) =>
    `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}
