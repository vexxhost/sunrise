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
import { BucketSettingsDialog } from "@/components/object-storage/BucketSettingsDialog";
import { ObjectBrowserTable } from "@/components/object-storage/ObjectBrowserTable";
import { ObjectPathBreadcrumbs } from "@/components/object-storage/ObjectPathBreadcrumbs";
import { ObjectRemovalDialog, ObjectRemovalNotice } from "@/components/object-storage/ObjectRemovalDialog";
import { MutationAlert } from "@/components/mutations/MutationAlert";
import { ResumableUploadNotice } from "@/components/object-storage/ResumableUploadNotice";
import { SelectionSizeNotice } from "@/components/object-storage/SelectionSizeNotice";
import { UploadOverwriteDialog, type UploadOverwritePlan } from "@/components/object-storage/UploadOverwriteDialog";
import { useOperations } from "@/components/operations/OperationsProvider";
import { UploadQueueMenu } from "@/components/UploadQueueMenu";
import { UploadSpeedIndicator } from "@/components/UploadSpeedIndicator";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { objectsQueryKey, objectsQueryOptions, refreshFirstObjectPage } from "@/hooks/queries/useObjects";
import { useMutationRefresh } from "@/hooks/useMutationRefresh";
import { useS3ObjectPages } from "@/hooks/useS3ObjectPages";
import { useS3ObjectRemoval } from "@/hooks/useS3ObjectRemoval";
import { useS3SelectionSize } from "@/hooks/useS3SelectionSize";
import { useProxyZipDownload } from "@/hooks/useProxyZipDownload";
import {
  calculateSelectionSize,
  createFolder,
  type ListObjectsResult,
  removeSelection,
} from "@/lib/s3/actions";
import type { RemoveSelectionEntry } from "@/lib/s3/object-removal";
import type { SizeSelectionEntry } from "@/lib/s3/selection-size";
import {
  objectStorageAuthRefreshHref,
  startObjectStorageCredentialRefresh,
} from "@/lib/s3/auth-navigation";
import type { BrowserObjectRow } from "@/lib/s3/browser-objects";
import { S3InventoryScopeError } from "@/lib/s3/inventory-scope";
import { S3_FOLDER_MARKER_UNCONFIRMED } from "@/lib/s3/folder-marker";
import {
  discardProxyS3MultipartCheckpoint,
  findProxyUploadConflicts,
  ProxyS3AuthRequiredError,
  uploadProxyFiles,
  verifyProxyMultipartCompletion,
  type S3ProxyCheckpointScope,
} from "@/lib/s3/proxy-upload";
import {
  isS3MultipartCheckpointExpired,
  isS3MultipartCheckpointVisibleInScope,
  isUnboundProxyCheckpoint,
  listS3MultipartCheckpoints,
  s3MultipartCheckpointScopeKey,
  type S3MultipartCheckpoint,
} from "@/lib/s3/multipart-checkpoints";
import { pauseS3Upload } from "@/lib/s3/resumable-multipart";
import { ZIP_DOWNLOAD_PROBLEMS } from "@/lib/s3/selection-zip-feedback";
import {
  ZIP_DOWNLOAD_ALTERNATIVE,
  ZIP_SELECTION_LIMIT,
} from "@/lib/s3/selection-zip-limits";
import type { S3UploadFile, S3UploadProgress } from "@/lib/s3/upload-batch";
import { s3UploadFilesFor } from "@/lib/s3/upload-destination";
import { s3UploadOperation } from "@/lib/s3/upload-operation-message";
import { buildS3UploadMetrics } from "@/lib/s3/upload-telemetry-client";
import { recordS3UploadMetrics } from "@/lib/s3/upload-telemetry";
import { s3WebUploadLimitError } from "@/lib/s3/web-upload-limits";

type Row = BrowserObjectRow;

function basenameOf(prefix: string, key: string) {
  const tail = key.startsWith(prefix) ? key.slice(prefix.length) : key;
  return tail.replace(/\/$/, "");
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
  activeRoleArn: string;
  proxyScopeStamp: string;
  browserStorageIdentityScope: string;
  bucket: string;
  initialPrefix: string;
  initialResult: Exclude<ListObjectsResult, { ok: false; needsAuth: true }>;
  initialReadId?: string;
}

export function ObjectsClient({
  activeProjectId,
  activeRegionId,
  activeRoleArn,
  proxyScopeStamp,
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
  const folderCreateInFlight = useRef(false);
  const uploadAbortRef = useRef<AbortController | null>(null);
  const checkpointScope = useMemo<S3ProxyCheckpointScope>(
    () => ({
      identityScope: browserStorageIdentityScope,
      projectId: activeProjectId,
      regionId: activeRegionId,
      roleArn: activeRoleArn,
      mode: "proxy",
      bucket,
    }),
    [activeProjectId, activeRegionId, activeRoleArn, browserStorageIdentityScope, bucket],
  );
  const objectListKey = useMemo(
    () => objectsQueryKey(checkpointScope, bucket, prefix, browserStorageIdentityScope),
    [checkpointScope, bucket, prefix, browserStorageIdentityScope],
  );
  const pages = useS3ObjectPages(JSON.stringify(objectListKey));
  const zip = useProxyZipDownload(
    bucket,
    proxyScopeStamp,
    JSON.stringify(objectListKey),
  );
  const initialPage =
    pages.pageNumber === 1 && prefix === initialPrefix ? initialResult : undefined;
  // Do not let a cached first page mask a newer failed server read.
  const firstPageReadId = prefix === initialPrefix ? initialReadId : undefined;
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
  const queryOptions = objectsQueryOptions(objectListKey, pages.continuationToken, readId);
  const {
    data,
    error: listError,
    refetch,
    isFetching,
  } = useQuery({
    ...queryOptions,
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
  const selectionSize = useS3SelectionSize(
    listingStatus === "ready"
      ? JSON.stringify([browserStorageIdentityScope, pages.selectionScope, activeRoleArn])
      : null,
    (selected) => calculateSelectionSize(bucket, selectionFor(selected), {
      projectId: activeProjectId,
      regionId: activeRegionId,
      roleArn: activeRoleArn,
    }),
  );
  const refreshObjectPages = useMutationRefresh(objectListKey);
  const refreshObjects = async () => {
    pages.reset();
    await refreshObjectPages();
  };
  const removal = useS3ObjectRemoval({
    remove: (targets) => removeSelection({
      projectId: activeProjectId,
      regionId: activeRegionId,
      roleArn: activeRoleArn,
    }, bucket, objectTargets(targets)),
    scope: JSON.stringify([browserStorageIdentityScope, activeRoleArn, pages.selectionScope]),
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
  const [overwritePlan, setOverwritePlan] = useState<UploadOverwritePlan | null>(null);
  const uploadScope = JSON.stringify([browserStorageIdentityScope, activeRoleArn, pages.selectionScope]);
  const folderLocation = JSON.stringify([proxyScopeStamp, bucket, prefix]);
  const [folderDraft, setFolderDraft] = useState<{ location: string; name: string } | null>(null);
  const [folderBusy, setFolderBusy] = useState(false);
  const [folderFeedback, setFolderFeedback] = useState<{
    location: string;
    kind: "success" | "error";
    message: string;
  } | null>(null);
  const folderName = folderDraft?.location === folderLocation ? folderDraft.name : "";
  const folderStatus = folderFeedback?.location === folderLocation ? folderFeedback : null;

  const loadUploadCheckpoints = useCallback(async () => {
    const checkpoints = await listS3MultipartCheckpoints(checkpointScope);
    for (const checkpoint of checkpoints.filter((item) =>
      !isUnboundProxyCheckpoint(item) && isS3MultipartCheckpointExpired(item),
    )) {
      await discardProxyS3MultipartCheckpoint(checkpoint).catch(() => undefined);
    }
    return listS3MultipartCheckpoints(checkpointScope);
  }, [checkpointScope]);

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
    setOverwritePlan(null);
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
    setOverwritePlan(null);
    const controller = new AbortController();
    uploadAbortRef.current = controller;
    const progressSnapshot: { current: S3UploadProgress | null } = {
      current: null,
    };
    try {
      const files = selectedItems ?? s3UploadFilesFor(prefix, sourceFiles);
      if (!confirmOverwrite) {
        const conflicts = await findProxyUploadConflicts(
          checkpointScope,
          files.map(({ key }) => key),
          controller.signal,
        );
        if (conflicts.length > 0) {
          setOverwritePlan({ scope: uploadScope, conflicts, files });
          return;
        }
      }

      const result = await uploadProxyFiles(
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
      } else if (error instanceof S3InventoryScopeError) {
        setUploadError(error.message);
        const files = progressSnapshot.current?.files;
        if (files) {
          setUploadFiles(
            files.filter((progress) => progress.state !== "complete").map((progress) => sourceFiles[progress.index]),
          );
        }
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
      await discardProxyS3MultipartCheckpoint(checkpoint);
      setUploadMessage(`Discarded interrupted upload ${checkpoint.key}.`);
      setUploadCheckpoints(await loadUploadCheckpoints());
    } catch (error) {
      setUploadError(error instanceof Error ? error.message : String(error));
    } finally {
      setCheckpointBusy(false);
    }
  };

  const handleCreateFolder = async () => {
    const draft = folderDraft;
    if (draft?.location !== folderLocation || !draft.name.trim() || folderCreateInFlight.current) return;
    folderCreateInFlight.current = true;
    setFolderBusy(true);
    setFolderFeedback(null);
    const feedback = (kind: "success" | "error", message: string) =>
      setFolderFeedback({ location: draft.location, kind, message });

    try {
      const result = await createFolder(proxyScopeStamp, bucket, prefix, draft.name);
      if (!result.ok) {
        if (result.needsAuth) startObjectStorageCredentialRefresh();
        else feedback("error", result.error);
        return;
      }
      setFolderDraft((current) => current === draft ? null : current);
      feedback("success", `Created ${result.key}`);
      pages.reset();
      await refreshFirstObjectPage(queryClient, objectListKey, firstPageReadId).catch(() => {
        feedback("success", `Created ${result.key}. Refresh the list to see it.`);
      });
    } catch {
      feedback("error", S3_FOLDER_MARKER_UNCONFIRMED);
    } finally {
      folderCreateInFlight.current = false;
      setFolderBusy(false);
    }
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

        <form
          className="flex min-w-0 max-w-full items-center gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            void handleCreateFolder();
          }}
        >
          <Input
            value={folderName}
            readOnly={folderBusy}
            onChange={(event) => {
              setFolderDraft({ location: folderLocation, name: event.target.value });
              setFolderFeedback(null);
            }}
            placeholder="Folder name"
            aria-label="Folder name"
            className="w-48 min-w-0"
          />
          <Button
            type="submit"
            variant="outline"
            size="sm"
            disabled={!folderName.trim()}
            loading={folderBusy}
          >
            <Folder className="h-4 w-4" />
            Create
          </Button>
        </form>

        <BucketSettingsDialog
          key={JSON.stringify([activeProjectId, activeRegionId, bucket])}
          bucket={bucket}
          scope={{ projectId: activeProjectId, regionId: activeRegionId }}
        />
      </div>

      {(uploadMessage ||
        uploadError ||
        folderStatus) && (
        <div className="space-y-1 text-sm">
          {uploadMessage && (
            <div className="text-muted-foreground">{uploadMessage}</div>
          )}
          {uploadError && <div className="text-destructive">{uploadError}</div>}
          {folderStatus && (
            <div
              role={folderStatus.kind === "error" ? "alert" : "status"}
              className={folderStatus.kind === "error" ? "text-destructive" : "text-muted-foreground"}
            >
              {folderStatus.message}
            </div>
          )}
        </div>
      )}
      <ObjectRemovalNotice removal={removal} />

      <ResumableUploadNotice
        key={s3MultipartCheckpointScopeKey(checkpointScope)}
        checkpoints={uploadCheckpoints.filter((checkpoint) => isS3MultipartCheckpointVisibleInScope(checkpoint, checkpointScope))}
        activeProxyRoleArn={activeRoleArn}
        busy={checkpointBusy || uploading}
        onResume={resumeUpload}
        onCheck={(checkpoint) => verifyProxyMultipartCompletion(checkpointScope, checkpoint)}
        onRecovery={async (confirmed) => {
          setUploadError(null);
          setUploadCheckpoints(await loadUploadCheckpoints());
          if (confirmed) await refreshObjects();
        }}
        onDiscard={(checkpoint) => {
          void discardUpload(checkpoint);
        }}
      />

      <SelectionSizeNotice state={selectionSize.state} onRetry={selectionSize.retry} />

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
            {(zip.status === "scope-changed" || zip.status === "scope-required") && (
              <button
                type="button"
                className="mt-1 block font-medium underline"
                onClick={() => window.location.reload()}
              >
                Reload objects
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
        downloadScopeStamp={proxyScopeStamp}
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
            label: selectionSize.busy ? "Calculating size" : "Calculate size",
            icon: Calculator,
            isDisabled: () => selectionSize.busy,
            onClick: (selectedRows) => void selectionSize.calculate(selectedRows),
          },
        ]}
      />

      <UploadOverwriteDialog
        plan={overwritePlan?.scope === uploadScope ? overwritePlan : null}
        onCancel={() => setOverwritePlan(null)}
        onConfirm={(files) => void handleUpload(true, files)}
      />

      <ObjectRemovalDialog removal={removal} />
    </div>
  );
}
