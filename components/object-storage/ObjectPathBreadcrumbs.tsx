import Link from "next/link";
import { ChevronRight, Home } from "lucide-react";

type Props = {
  bucket: string;
  mode: "direct" | "proxy";
  prefix: string;
  objectName?: string;
};

export function ObjectPathBreadcrumbs({
  bucket,
  mode,
  prefix,
  objectName,
}: Props) {
  const root = `/object-storage/buckets/${encodeURIComponent(bucket)}${mode === "direct" ? "/direct" : ""}`;
  const crumbs = prefix
    ? prefix
        .replace(/\/$/, "")
        .split("/")
        .map((label, index, parts) => ({
          label: label || "/",
          path:
            index === parts.length - 1
              ? prefix
              : parts.slice(0, index + 1).join("/") + "/",
        }))
    : [];
  return (
    <nav
      aria-label="Bucket path"
      className="flex min-w-0 max-w-full flex-wrap items-center gap-1 text-sm text-muted-foreground"
    >
      <Link
        href={root}
        prefetch={false}
        aria-current={!prefix && objectName === undefined ? "page" : undefined}
        className="flex min-w-0 max-w-full items-start gap-1 hover:text-foreground"
      >
        <Home aria-hidden className="mt-0.5 size-3.5 shrink-0" />
        <span className="min-w-0 wrap-anywhere">{bucket}</span>
      </Link>
      {crumbs.map(({ label, path }) => (
        <span key={path} className="flex min-w-0 max-w-full items-start gap-1">
          <ChevronRight aria-hidden className="mt-0.5 size-3.5 shrink-0" />
          <Link
            href={`${root}?prefix=${encodeURIComponent(path)}`}
            prefetch={false}
            aria-current={
              path === prefix && objectName === undefined ? "page" : undefined
            }
            className="min-w-0 wrap-anywhere hover:text-foreground"
          >
            {label}
          </Link>
        </span>
      ))}
      {objectName !== undefined && (
        <span
          aria-current="page"
          className="flex min-w-0 max-w-full items-start gap-1"
        >
          <ChevronRight aria-hidden className="mt-0.5 size-3.5 shrink-0" />
          <span className="min-w-0 wrap-anywhere text-foreground">
            {objectName}
          </span>
        </span>
      )}
    </nav>
  );
}
