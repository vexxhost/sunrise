"use client";

import { useMemo, type Ref } from "react";
import type { ColumnDef } from "@tanstack/react-table";
import {
  ChevronLeft,
  ChevronRight,
  CircleAlert,
  Download,
  FileText,
  Folder,
  ShieldAlert,
  Trash2,
} from "lucide-react";
import bytes from "bytes";
import { DataTable, type DataTableRowAction } from "@/components/DataTable";
import type { CompactTableLayout } from "@/components/DataTable/CompactTable";
import { ResourceNameCell } from "@/components/DataTable/ResourceNameCell";
import { MutationAlert } from "@/components/mutations/MutationAlert";
import { Button, buttonVariants } from "@/components/ui/button";
import type { useS3ObjectPages } from "@/hooks/useS3ObjectPages";
import type { BrowserObjectRow } from "@/lib/s3/browser-objects";
import { directObjectPath } from "@/lib/s3/direct-route";
import type { S3ObjectPageCursor } from "@/lib/s3/object-pagination";
import { proxyObjectDownloadHref } from "@/lib/s3/proxy-download";

const COMPACT_OBJECT_LAYOUT: CompactTableLayout<BrowserObjectRow> = {
  primary: { id: "name", label: "Name", includeInDetails: true },
  secondary: { id: "size", label: "Size", widthClassName: "w-20" },
  getRowLabel: (row) => (row.kind === "folder" ? `${row.name}/` : row.name),
};

const unavailablePages = {
  loading: {
    title: "Loading objects",
    icon: Folder,
    details: { role: "status" },
  },
  denied: {
    title: "Object listing denied",
    icon: ShieldAlert,
    details: {
      description: "Your role cannot list objects at this location.",
      role: "status",
    },
  },
  unavailable: {
    title: "Object list unavailable",
    icon: CircleAlert,
    details: {
      description: "Object Storage could not load this page.",
      role: "alert",
    },
  },
} as const;

type Props = {
  bucket: string;
  rows: BrowserObjectRow[];
  isRefetching: boolean;
  listingStatus: "ready" | keyof typeof unavailablePages;
  pages: ReturnType<typeof useS3ObjectPages>;
  pageData?: S3ObjectPageCursor;
  refetch: () => void;
  rowActions: DataTableRowAction<BrowserObjectRow>[];
  onRemove: (rows: BrowserObjectRow[], trigger: HTMLButtonElement) => void;
  regionRef: Ref<HTMLElement>;
} & (
  | {
      mode: "direct";
      onDownload: (rows: BrowserObjectRow[]) => void;
      downloadBusy: boolean;
      downloadScopeStamp?: never;
    }
  | { mode: "proxy"; downloadScopeStamp: string; onDownload?: never; downloadBusy?: never }
);

export function ObjectBrowserTable({
  bucket,
  mode,
  rows,
  refetch,
  isRefetching,
  listingStatus,
  pages,
  pageData,
  rowActions,
  onRemove,
  regionRef,
  onDownload,
  downloadBusy,
  downloadScopeStamp,
}: Props) {
  const columns = useMemo<ColumnDef<BrowserObjectRow>[]>(() => {
    const root = `/object-storage/buckets/${encodeURIComponent(bucket)}`;
    return [
      {
        accessorKey: "name",
        header: "Name",
        enableHiding: false,
        cell: ({ row: { original: item } }) => {
          const folder = item.kind === "folder";
          const Icon = folder ? Folder : FileText;
          const href = folder
            ? `?${new URLSearchParams({ prefix: item.fullPath })}`
            : mode === "direct"
              ? directObjectPath(bucket, item.fullPath)
              : `${root}/object/${encodeURIComponent(item.fullPath)}`;
          return (
            <ResourceNameCell
              href={href}
              icon={<Icon aria-hidden className="mt-0.5 size-4 shrink-0" />}
              value={folder ? `${item.name}/` : item.name}
            />
          );
        },
        meta: { fieldType: "string", visible: true },
      },
      {
        accessorKey: "size",
        header: "Size",
        cell: ({ row: { original: item } }) =>
          item.kind === "object" && item.size !== null
            ? bytes(item.size, { unitSeparator: " " })
            : "-",
        meta: { fieldType: "number", visible: true },
      },
      {
        accessorKey: "lastModified",
        header: "Last Modified",
        cell: ({ row: { original: item } }) =>
          item.kind === "object" ? (item.lastModified ?? "-") : "-",
        meta: { fieldType: "date", visible: true },
      },
      {
        accessorKey: "storageClass",
        header: "Storage Class",
        cell: ({ row: { original: item } }) =>
          item.kind === "object" ? (item.storageClass ?? "-") : "-",
        meta: { fieldType: "string", visible: false },
      },
      {
        accessorKey: "etag",
        header: "ETag",
        cell: ({ row: { original: item } }) =>
          item.kind === "object" ? (item.etag ?? "-") : "-",
        meta: { fieldType: "string", visible: false, monospace: true },
      },
      {
        id: "objectActions",
        header: "Actions",
        enableSorting: false,
        enableHiding: false,
        cell: ({ row: { original: item } }) => (
          <div className="flex flex-wrap items-center gap-1">
            {item.kind === "object" &&
              (mode === "direct" ? (
                <Button
                  type="button"
                  size="icon-sm"
                  variant="ghost"
                  title="Download"
                  aria-label="Download"
                  disabled={downloadBusy}
                  onClick={() => onDownload([item])}
                >
                  <Download className="size-4" />
                </Button>
              ) : (
                <a
                  className={buttonVariants({
                    size: "icon-sm",
                    variant: "ghost",
                  })}
                  href={proxyObjectDownloadHref(bucket, item.fullPath, downloadScopeStamp)}
                  title="Download"
                  aria-label="Download"
                >
                  <Download className="size-4" />
                </a>
              ))}
            <Button
              type="button"
              size="icon-sm"
              variant="ghost"
              title="Remove"
              aria-label="Remove"
              data-dialog-focus-key={`s3-remove:${bucket}:${item.kind}:${item.fullPath}`}
              onClick={(event) => onRemove([item], event.currentTarget)}
              tone="danger"
            >
              <Trash2 className="size-4" />
            </Button>
          </div>
        ),
        meta: { fieldType: "string", visible: true },
      },
    ];
  }, [bucket, mode, downloadBusy, downloadScopeStamp, onDownload, onRemove]);

  const canList = listingStatus === "ready";
  const unavailable = canList ? undefined : unavailablePages[listingStatus];
  const next = canList ? pages.nextToken(pageData) : undefined;
  return (
    <section ref={regionRef} tabIndex={-1} aria-label="Objects" className="space-y-2">
      <DataTable
        compactLayout={COMPACT_OBJECT_LAYOUT}
        columns={columns}
        data={canList ? rows : []}
        refetch={refetch}
        isRefetching={isRefetching}
        resourceName="object"
        emptyIcon={unavailable?.icon ?? Folder}
        emptyMessage={unavailable?.title}
        emptyDetails={unavailable?.details}
        getRowId={(row) => `${row.kind}:${row.fullPath}`}
        rowActions={rowActions}
        selectionScope={
          canList ? pages.selectionScope : `${pages.selectionScope}:unavailable`
        }
        processServerPageLocally
        serverPageNavigation={
          <nav aria-label="Object pages" className="flex items-center gap-1">
            <Button
              type="button"
              variant="ghost"
              aria-label="Previous object page"
              disabled={pages.pageNumber === 1}
              onClick={pages.previous}
            >
              <ChevronLeft />
              <span className="hidden sm:inline">Previous</span>
            </Button>
            <span
              className="min-w-8 whitespace-nowrap text-center text-sm tabular-nums"
              aria-live="polite"
            >
              <span className="sr-only">Page </span>
              {pages.pageNumber}
            </span>
            <Button
              type="button"
              variant="ghost"
              aria-label="Next object page"
              disabled={!next}
              onClick={() => {
                if (next) pages.next(next);
              }}
            >
              <span className="hidden sm:inline">Next</span>
              <ChevronRight />
            </Button>
          </nav>
        }
      />
      {canList && pageData?.isTruncated && !next && (
        <MutationAlert variant="warning">
          Object Storage did not return a usable continuation token. The listing
          may be incomplete.
        </MutationAlert>
      )}
    </section>
  );
}
