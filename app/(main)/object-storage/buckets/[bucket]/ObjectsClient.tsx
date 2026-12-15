"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Calculator,
  Download,
  Folder,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import bytes from "bytes";
import { BucketSettingsDialog } from "@/components/object-storage/BucketSettingsDialog";
import { ObjectBrowserTable } from "@/components/object-storage/ObjectBrowserTable";
import { ObjectPathBreadcrumbs } from "@/components/object-storage/ObjectPathBreadcrumbs";
import { ObjectRemovalDialog, ObjectRemovalNotice } from "@/components/object-storage/ObjectRemovalDialog";
import { MutationAlert } from "@/components/mutations/MutationAlert";
import { ResumableUploadNotice } from "@/components/object-storage/ResumableUploadNotice";
import { useOperations } from "@/components/operations/OperationsProvider";
import { UploadQueueMenu } from "@/components/UploadQueueMenu";
import { UploadSpeedIndicator } from "@/components/UploadSpeedIndicator";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { objectsQueryKey, objectsQueryOptions } from "@/hooks/queries/useObjects";
import { useMutationRefresh } from "@/hooks/useMutationRefresh";
import { useS3ObjectPages } from "@/hooks/useS3ObjectPages";
import { useS3ObjectRemoval } from "@/hooks/useS3ObjectRemoval";
import { useProxyZipDownload } from "@/hooks/useProxyZipDownload";
import {
  calculateSelectionSize,
  createFolder,
  type ListObjectsResult,
  removeSelection,
  type CalculateSelectionSizeResult,
  type RemoveSelectionEntry,
  type SizeSelectionEntry,
} from "@/lib/s3/actions";
import {
  objectStorageAuthRefreshHref,
  startObjectStorageCredentialRefresh,
} from "@/lib/s3/auth-navigation";
import type { BrowserObjectRow } from "@/lib/s3/browser-objects";
import {
  discardProxyS3MultipartCheckpoint,
  findProxyUploadConflicts,
  ProxyS3AuthRequiredError,
  uploadProxyFiles,
} from "@/lib/s3/proxy-upload";
import {
  isS3MultipartCheckpointExpired,
  listS3MultipartCheckpoints,
  type S3MultipartCheckpoint,
  type S3MultipartCheckpointScope,
} from "@/lib/s3/multipart-checkpoints";
import { pauseS3Upload } from "@/lib/s3/resumable-multipart";
import { ZIP_DOWNLOAD_PROBLEMS } from "@/lib/s3/selection-zip-feedback";
import {
  ZIP_DOWNLOAD_ALTERNATIVE,
  ZIP_SELECTION_LIMIT,
} from "@/lib/s3/selection-zip-limits";
import type { S3UploadFile, S3UploadProgress } from "@/lib/s3/upload-batch";
import { s3UploadOperation } from "@/lib/s3/upload-operation-message";
import { buildS3UploadMetrics } from "@/lib/s3/upload-telemetry-client";
import { recordS3UploadMetrics } from "@/lib/s3/upload-telemetry";
import { s3WebUploadLimitError } from "@/lib/s3/web-upload-limits";

type Row = BrowserObjectRow;

type SizeState = Extract<CalculateSelectionSizeResult, { ok: true }> & {
  label: string;
};

function basenameOf(prefix: string, key: string) {
  const tail = key.startsWith(prefix) ? key.slice(prefix.length) : key;
  return tail.replace(/\/$/, "");
}

function filePath(file: File) {
  return (
    (file as File & { webkitRelativePath?: string }).webkitRelativePath ||
    file.name
  );
}

function selectionFor(rows: Row[]): SizeSelectionEntry[] {
  return rows.map((row) => {
    if (row.kind === "folder") {
      return { kind: "folder", fullPath: row.fullPath };
    }
    return { kind: "object", fullPath: row.fullPath, size: row.size };
  });
}

function objectTargets(rows: Row[]): RemoveSelectionEntry[] {
  return rows.map((row) => {
    if (row.kind === "folder") {
      return { kind: "folder", fullPath: row.fullPath };
    }
    return { kind: "object", fullPath: row.fullPath };
  });
}

interface ObjectsClientProps {
  activeProjectId: string;
  activeRegionId: string;
  browserStorageIdentityScope: string;
  bucket: string;
  initialPrefix: string;
  initialResult: Exclude<ListObjectsResult, { ok: false; needsAuth: true }>;
  initialReadId?: string;
}

export function ObjectsClient({
  activeProjectId,
  activeRegionId,
  browserStorageIdentityScope,
  bucket,
  initialPrefix,
  initialResult,
  initialReadId,
}: ObjectsClientProps) {
  const { registerOperation } = useOperations();
  const queryClient = useQueryClient();
  const searchParams = useSearchParams();
  const prefix = searchParams.get("prefix") ?? "";
  const fileInputRef = useRef<HTMLInputElement>(null);
  const folderInputRef = useRef<HTMLInputElement>(null);
  const uploadAbortRef = useRef<AbortController | null>(null);
  const checkpointScope = useMemo<S3MultipartCheckpointScope>(
    () => ({
      identityScope: browserStorageIdentityScope,
      projectId: activeProjectId,
      regionId: activeRegionId,
      mode: "proxy",
      bucket,
    }),
    [activeProjectId, activeRegionId, browserStorageIdentityScope, bucket],
  );
  const objectListKey = useMemo(
    () => objectsQueryKey(activeProjectId, activeRegionId, bucket, prefix),
    [activeProjectId, activeRegionId, bucket, prefix],
  );
  const pages = useS3ObjectPages(JSON.stringify(objectListKey));
  const zip = useProxyZipDownload(
    bucket,
    JSON.stringify([browserStorageIdentityScope, ...objectListKey]),
  );
  const initialPage =
    pages.pageNumber === 1 && prefix === initialPrefix ? initialResult : undefined;
  // Do not let a cached first page mask a newer failed server read.
  const readId = initialPage ? initialReadId : undefined;
  const deniedRead = !!(initialPage?.ok && initialPage.accessDenied && readId);
  useEffect(() => {
    if (deniedRead) {
      queryClient.removeQueries({
        queryKey: [...objectListKey, null],
        exact: true,
      });
    }
  }, [deniedRead, objectListKey, queryClient, readId]);
  const queryOptions = objectsQueryOptions(objectListKey, pages.continuationToken);
  const {
    data,
    error: listError,
    refetch,
    isFetching,
  } = useQuery({
    ...queryOptions,
    queryKey: readId ? [...queryOptions.queryKey, readId] : queryOptions.queryKey,
    initialData: initialPage?.ok ? initialPage : undefined,
    enabled: (query) => initialPage?.ok !== false || query.state.data !== undefined,
  });
  const listingStatus =
    listError || (initialPage?.ok === false && !data)
      ? "unavailable"
      : data?.accessDenied
        ? "denied"
        : data
          ? "ready"
          : "loading";
  const refreshObjectPages = useMutationRefresh(objectListKey);
  const refreshObjects = async () => {
    pages.reset();
    await refreshObjectPages();
  };
  const removal = useS3ObjectRemoval({
    remove: (targets) => removeSelection(activeProjectId, bucket, objectTargets(targets)),
    queryKey: objectListKey,
    resetPages: pages.reset,
  });

  const [uploadFiles, setUploadFiles] = useState<File[]>([]);
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<S3UploadProgress | null>(
    null,
  );
  const [uploadMessage, setUploadMessage] = useState<string | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [uploadCheckpoints, setUploadCheckpoints] = useState<
    S3MultipartCheckpoint[]
  >([]);
  const [checkpointBusy, setCheckpointBusy] = useState(false);
  const [overwriteOpen, setOverwriteOpen] = useState(false);
  const [overwriteKeys, setOverwriteKeys] = useState<string[]>([]);
  const [folderName, setFolderName] = useState("");
  const [folderBusy, setFolderBusy] = useState(false);
  const [folderMessage, setFolderMessage] = useState<string | null>(null);
  const [folderError, setFolderError] = useState<string | null>(null);
  const [sizeBusy, setSizeBusy] = useState(false);
  const [sizeResult, setSizeResult] = useState<SizeState | null>(null);
  const [sizeError, setSizeError] = useState<string | null>(null);

  const loadUploadCheckpoints = useCallback(async () => {
    let checkpoints = await listS3MultipartCheckpoints(checkpointScope);
    for (const checkpoint of checkpoints.filter((item) =>
      isS3MultipartCheckpointExpired(item),
    )) {
      await discardProxyS3MultipartCheckpoint(
        activeProjectId,
        bucket,
        checkpoint,
      ).catch(() => undefined);
    }
    return listS3MultipartCheckpoints(checkpointScope);
  }, [activeProjectId, bucket, checkpointScope]);

  useEffect(() => {
    let cancelled = false;
    void loadUploadCheckpoints().then((checkpoints) => {
      if (!cancelled) setUploadCheckpoints(checkpoints);
    });
    return () => {
      cancelled = true;
    };
  }, [loadUploadCheckpoints]);

  useEffect(
    () => () => {
      if (uploadAbortRef.current) pauseS3Upload(uploadAbortRef.current);
    },
    [checkpointScope],
  );

  const rows: Row[] = useMemo(
    () => [
      ...(data?.folders ?? []).map<Row>((f) => ({
        kind: "folder",
        name: basenameOf(prefix, f.prefix),
        fullPath: f.prefix,
      })),
      ...(data?.objects ?? []).map<Row>((o) => ({
        kind: "object",
        name: basenameOf(prefix, o.key),
        fullPath: o.key,
        size: o.size,
        lastModified: o.lastModified,
        storageClass: o.storageClass,
        etag: o.etag,
      })),
    ],
    [data, prefix],
  );

  const handleFilesSelected = (input: HTMLInputElement) => {
    const selectedFiles = input.files ? Array.from(input.files) : [];
    input.value = "";
    setUploadMessage(null);
    setUploadProgress(null);
    setOverwriteOpen(false);
    setOverwriteKeys([]);
    if (selectedFiles.length === 0) {
      setUploadError(null);
      return;
    }

    const nextFiles = [...uploadFiles, ...selectedFiles];
    const limitError = s3WebUploadLimitError(nextFiles);
    if (limitError) {
      setUploadError(limitError);
      return;
    }
    setUploadFiles(nextFiles);
    setUploadError(null);
  };

  const handleUpload = async (
    confirmOverwrite = false,
    selectedItems?: S3UploadFile[],
  ) => {
    const sourceFiles = selectedItems?.map((item) => item.file) ?? uploadFiles;
    if (sourceFiles.length === 0 || uploading) return;
    const limitError = s3WebUploadLimitError(sourceFiles);
    if (limitError) {
      setUploadMessage(null);
      setUploadError(limitError);
      return;
    }
    setUploading(true);
    setUploadProgress(null);
    setUploadMessage(null);
    setUploadError(null);
    if (confirmOverwrite) setOverwriteOpen(false);
    const controller = new AbortController();
    uploadAbortRef.current = controller;
    const progressSnapshot: { current: S3UploadProgress | null } = {
      current: null,
    };
    const files =
      selectedItems ??
      sourceFiles.map((file) => ({
        file,
        key: `${prefix}${filePath(file)}`,
      }));

    try {
      if (!confirmOverwrite) {
        const conflicts = await findProxyUploadConflicts(
          activeProjectId,
          bucket,
          files.map(({ key }) => key),
          controller.signal,
        );
        if (conflicts.length > 0) {
          setOverwriteKeys(conflicts);
          setOverwriteOpen(true);
          return;
        }
      }

      const result = await uploadProxyFiles(
        activeProjectId,
        bucket,
        checkpointScope,
        files,
        (progress) => {
          progressSnapshot.current = progress;
          setUploadProgress(progress);
        },
        controller.signal,
      );
      void recordS3UploadMetrics(
        buildS3UploadMetrics("proxy", files, progressSnapshot.current),
      ).catch(() => undefined);
      const operation = s3UploadOperation(
        checkpointScope,
        prefix,
        files,
        result,
      );
      if (operation) {
        registerOperation(operation);
      } else {
        setUploadMessage(
          result.cancelled
            ? "Upload cancelled. Completed objects were preserved."
            : `Uploaded ${result.uploaded} ${result.uploaded === 1 ? "object" : "objects"}.`,
        );
      }
      if (result.errors.length > 0) {
        setUploadError(
          `${result.errors.length} upload failed. ${result.errors[0].key}: ${result.errors[0].error}`,
        );
      }
      setUploadFiles(
        progressSnapshot.current
          ? progressSnapshot.current.files
              .filter((progress) => progress.state !== "complete")
              .map((progress) => sourceFiles[progress.index])
          : sourceFiles,
      );
      if (result.uploaded > 0) await refreshObjects();
    } catch (error) {
      if (error instanceof ProxyS3AuthRequiredError) {
        startObjectStorageCredentialRefresh();
      } else if (controller.signal.aborted) {
        setUploadMessage("Upload cancelled.");
      } else {
        setUploadError(error instanceof Error ? error.message : String(error));
      }
    } finally {
      if (uploadAbortRef.current === controller) uploadAbortRef.current = null;
      setUploading(false);
      setUploadProgress(null);
      setUploadCheckpoints(await loadUploadCheckpoints());
    }
  };

  const resumeUpload = (checkpoint: S3MultipartCheckpoint, file: File) => {
    setUploadFiles([file]);
    void handleUpload(true, [{ file, key: checkpoint.key }]);
  };

  const discardUpload = async (checkpoint: S3MultipartCheckpoint) => {
    if (checkpointBusy || uploading) return;
    setCheckpointBusy(true);
    setUploadError(null);
    try {
      await discardProxyS3MultipartCheckpoint(
        activeProjectId,
        bucket,
        checkpoint,
      );
      setUploadMessage(`Discarded interrupted upload ${checkpoint.key}.`);
      setUploadCheckpoints(await loadUploadCheckpoints());
    } catch (error) {
      setUploadError(error instanceof Error ? error.message : String(error));
    } finally {
      setCheckpointBusy(false);
    }
  };

  const handleCreateFolder = async () => {
    if (!folderName.trim() || folderBusy) return;
    setFolderBusy(true);
    setFolderMessage(null);
    setFolderError(null);

    const result = await createFolder(
      activeProjectId,
      bucket,
      prefix,
      folderName,
    );
    setFolderBusy(false);

    if (!result.ok) {
      if (result.needsAuth) {
        startObjectStorageCredentialRefresh();
        return;
      }
      setFolderError(result.error);
      return;
    }

    setFolderName("");
    setFolderMessage(`Created ${result.key}`);
    await refreshObjects();
  };

  const calculateRows = async (selectedRows: Row[]) => {
    if (selectedRows.length === 0 || sizeBusy) return;
    setSizeBusy(true);
    setSizeResult(null);
    setSizeError(null);

    const result = await calculateSelectionSize(
      bucket,
      selectionFor(selectedRows),
    );
    setSizeBusy(false);

    if (!result.ok) {
      if (result.needsAuth) {
        startObjectStorageCredentialRefresh();
        return;
      }
      setSizeError(result.error);
      return;
    }

    setSizeResult({
      ...result,
      label:
        selectedRows.length === 1
          ? selectedRows[0].name
          : `${selectedRows.length} selected items`,
    });
  };

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <ObjectPathBreadcrumbs bucket={bucket} mode="proxy" prefix={prefix} />
        <Link
          href={`/object-storage/buckets/${encodeURIComponent(bucket)}/direct${
            prefix ? `?prefix=${encodeURIComponent(prefix)}` : ""
          }`}
          className="text-xs underline text-muted-foreground hover:text-foreground"
        >
          Direct browser mode
        </Link>
      </div>

      <div className="flex flex-wrap items-center gap-2 rounded-md border p-3">
        <input
          ref={fileInputRef}
          type="file"
          multiple
          className="hidden"
          onChange={(event) => handleFilesSelected(event.currentTarget)}
        />
        <input
          ref={folderInputRef}
          type="file"
          multiple
          className="hidden"
          onChange={(event) => handleFilesSelected(event.currentTarget)}
          {...({ webkitdirectory: "", directory: "" } as Record<
            string,
            string
          >)}
        />
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => fileInputRef.current?.click()}
        >
          <Upload className="h-4 w-4" />
          Files
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => folderInputRef.current?.click()}
        >
          <Upload className="h-4 w-4" />
          Folder
        </Button>
        <UploadQueueMenu
          files={uploadFiles}
          disabled={uploading}
          progress={uploadProgress}
          onChange={setUploadFiles}
        />
        <Button
          type="button"
          size="sm"
          onClick={() => {
            void handleUpload();
          }}
          disabled={uploadFiles.length === 0}
          loading={uploading}
        >
          <Upload className="h-4 w-4" />
          {uploading
            ? `Uploading ${uploadProgress?.batchPercentage ?? 0}%`
            : "Upload"}
        </Button>
        {uploading ? <UploadSpeedIndicator progress={uploadProgress} /> : null}
        {uploading ? (
          <Button
            type="button"
            variant="outline"
            tone="danger"
            size="sm"
            onClick={() => uploadAbortRef.current?.abort()}
          >
            <X className="h-4 w-4" />
            Cancel upload
          </Button>
        ) : null}

        <div className="flex min-w-0 max-w-full items-center gap-2">
          <Input
            value={folderName}
            onChange={(event) => setFolderName(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                void handleCreateFolder();
              }
            }}
            placeholder="Folder name"
            aria-label="Folder name"
            className="w-48 min-w-0"
          />
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => {
              void handleCreateFolder();
            }}
            disabled={!folderName.trim() || folderBusy}
          >
            <Folder className="h-4 w-4" />
            Create
          </Button>
        </div>

        <BucketSettingsDialog
          key={JSON.stringify([activeProjectId, activeRegionId, bucket])}
          bucket={bucket}
          scope={{ projectId: activeProjectId, regionId: activeRegionId }}
        />
      </div>

      {(uploadMessage ||
        uploadError ||
        folderMessage ||
        folderError) && (
        <div className="space-y-1 text-sm">
          {uploadMessage && (
            <div className="text-muted-foreground">{uploadMessage}</div>
          )}
          {folderMessage && (
            <div className="text-muted-foreground">{folderMessage}</div>
          )}
          {uploadError && <div className="text-destructive">{uploadError}</div>}
          {folderError && <div className="text-destructive">{folderError}</div>}
        </div>
      )}
      <ObjectRemovalNotice removal={removal} />

      <ResumableUploadNotice
        checkpoints={uploadCheckpoints}
        busy={checkpointBusy || uploading}
        onResume={resumeUpload}
        onDiscard={(checkpoint) => {
          void discardUpload(checkpoint);
        }}
      />

      {(sizeResult || sizeError) && (
        <div className="rounded-md border p-3 text-sm">
          {sizeResult && (
            <div className="flex flex-wrap items-center gap-2">
              <span className="min-w-0 wrap-anywhere font-medium">
                {sizeResult.label}
              </span>
              <Badge variant="secondary">
                {bytes(sizeResult.totalBytes, { unitSeparator: " " })}
              </Badge>
              <span className="text-muted-foreground">
                {sizeResult.totalBytes} bytes across {sizeResult.objectCount}{" "}
                {sizeResult.objectCount === 1 ? "object" : "objects"}
                {sizeResult.folderCount > 0
                  ? ` in ${sizeResult.folderCount} ${
                      sizeResult.folderCount === 1 ? "folder" : "folders"
                    }`
                  : ""}
              </span>
            </div>
          )}
          {sizeError && <div className="text-destructive">{sizeError}</div>}
        </div>
      )}

      {zip.status === "preparing" ? (
        <p role="status" className="text-sm text-muted-foreground">
          Preparing ZIP...
        </p>
      ) : zip.status ? (
        <div className="flex items-start gap-2">
          <MutationAlert
            title={zip.status === "unconfirmed" ? "ZIP download not confirmed" : "ZIP download unavailable"}
            variant={zip.status === "unconfirmed" ? "warning" : "error"}
            className="min-w-0 flex-1"
          >
            {zip.status === "unconfirmed"
              ? "Check your browser downloads before trying again."
              : ZIP_DOWNLOAD_PROBLEMS[zip.status].message}
            {zip.status === "needs-auth" && (
              <button
                type="button"
                className="mt-1 block font-medium underline"
                onClick={startObjectStorageCredentialRefresh}
              >
                Renew access
              </button>
            )}
          </MutationAlert>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label="Dismiss ZIP message"
            onClick={zip.dismiss}
          >
            <X aria-hidden />
          </Button>
        </div>
      ) : null}
      <ObjectBrowserTable
        bucket={bucket}
        mode="proxy"
        rows={rows}
        refetch={refetch}
        listingStatus={listingStatus}
        isRefetching={isFetching}
        pages={pages}
        pageData={data}
        onRemove={removal.open}
        regionRef={removal.tableRegion}
        rowActions={[
          {
            label: "Download selected",
            description: `${ZIP_SELECTION_LIMIT} ${ZIP_DOWNLOAD_ALTERNATIVE}`,
            icon: Download,
            isDisabled: () => zip.status === "preparing",
            onClick: (selectedRows) => zip.start(objectTargets(selectedRows)),
          },
          {
            label: "Remove selected",
            variant: "destructive",
            icon: Trash2,
            onClick: removal.open,
          },
          {
            label: sizeBusy ? "Calculating size" : "Calculate size",
            icon: Calculator,
            onClick: (selectedRows) => {
              void calculateRows(selectedRows);
            },
          },
        ]}
      />

      <Dialog
        open={overwriteOpen}
        onOpenChange={(open) => {
          if (!uploading) setOverwriteOpen(open);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Overwrite existing objects?</DialogTitle>
            <DialogDescription>
              These upload targets already exist or repeat in the upload queue.
              Confirm before replacing them.
            </DialogDescription>
          </DialogHeader>
          <div className="max-h-64 overflow-auto rounded-md border p-3 text-sm">
            {overwriteKeys.slice(0, 10).map((key) => (
              <div key={key} className="font-mono text-xs break-all">
                {key}
              </div>
            ))}
            {overwriteKeys.length > 10 && (
              <div className="mt-2 text-muted-foreground">
                and {overwriteKeys.length - 10} more
              </div>
            )}
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={uploading}
              onClick={() => setOverwriteOpen(false)}
            >
              Cancel
            </Button>
            <Button
              type="button"
              disabled={uploading}
              onClick={() => {
                void handleUpload(true);
              }}
            >
              <Upload className="h-4 w-4" />
              {uploading
                ? `Uploading ${uploadProgress?.batchPercentage ?? 0}%`
                : "Overwrite"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ObjectRemovalDialog removal={removal} />
    </div>
  );
}
