"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { HeadObjectCommand, type S3Client } from "@aws-sdk/client-s3";
import { useQuery } from "@tanstack/react-query";
import {
  Calculator,
  Download,
  Folder,
  RefreshCw,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import bytes from "bytes";
import { BucketSettingsDialog } from "@/components/object-storage/BucketSettingsDialog";
import { ObjectBrowserTable } from "@/components/object-storage/ObjectBrowserTable";
import { ObjectMetadataPanel } from "@/components/object-storage/ObjectMetadataPanel";
import { ObjectPathBreadcrumbs } from "@/components/object-storage/ObjectPathBreadcrumbs";
import { MutationAlert } from "@/components/mutations/MutationAlert";
import { ObjectRemovalDialog, ObjectRemovalNotice } from "@/components/object-storage/ObjectRemovalDialog";
import { ResumableUploadNotice } from "@/components/object-storage/ResumableUploadNotice";
import { useOperations } from "@/components/operations/OperationsProvider";
import { UploadQueueMenu } from "@/components/UploadQueueMenu";
import { UploadSpeedIndicator } from "@/components/UploadSpeedIndicator";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { makeBrowserS3Client } from "@/lib/s3/browser-client";
import { getStsCredentialsForBrowser } from "@/lib/s3/browser-creds";
import { startObjectStorageCredentialRefresh } from "@/lib/s3/auth-navigation";
import { serverObjectBrowserPath } from "@/lib/s3/direct-route";
import {
  MAX_DIRECT_DOWNLOADS_PER_CLICK,
  requestDirectDownloadBatch,
} from "@/lib/s3/direct-downloads";
import {
  browserUploadKey,
  calculateBrowserSelectionSize,
  collectBrowserSelectionKeys,
  createBrowserFolder,
  describeBrowserS3Error,
  discardBrowserS3MultipartCheckpoint,
  findBrowserUploadConflicts,
  getBrowserDownloadUrl,
  isBrowserAccessDenied,
  isBrowserObjectNotFound,
  listBrowserObjects,
  removeBrowserSelection,
  uploadBrowserFiles,
  type BrowserObjectRow,
  type BrowserSizeResult,
} from "@/lib/s3/browser-objects";
import {
  isS3MultipartCheckpointExpired,
  listS3MultipartCheckpoints,
  type S3MultipartCheckpoint,
  type S3MultipartCheckpointScope,
} from "@/lib/s3/multipart-checkpoints";
import { pauseS3Upload } from "@/lib/s3/resumable-multipart";
import { objectMetadata, objectMetadataFailure, type ObjectMetadataRead } from "@/lib/s3/object-metadata";
import type { S3UploadFile, S3UploadProgress } from "@/lib/s3/upload-batch";
import { s3UploadOperation } from "@/lib/s3/upload-operation-message";
import { buildS3UploadMetrics } from "@/lib/s3/upload-telemetry-client";
import { recordS3UploadMetrics } from "@/lib/s3/upload-telemetry";
import { s3WebUploadLimitError } from "@/lib/s3/web-upload-limits";
import { useMutationRefresh } from "@/hooks/useMutationRefresh";
import { useS3ObjectPages } from "@/hooks/useS3ObjectPages";
import { useS3ObjectRemoval } from "@/hooks/useS3ObjectRemoval";
import { resourceRecoveryPath } from "@/lib/resource-recovery";

interface DirectClientProps {
  activeProjectId: string;
  activeRegionId: string;
  browserStorageIdentityScope: string;
  bucket: string;
  objectKey?: string;
  showServerBrowserMode: boolean;
}

type SizeState = BrowserSizeResult & { label: string };

interface DirectDownload {
  key: string;
  url: string;
}

interface DirectBrowserSession {
  client: S3Client;
  getDeletionClient: () => S3Client;
  endpoint: string;
}

type BrowserConnection = { scope: string; attempt: number } & (
  | { status: "ready"; session: DirectBrowserSession }
  | { status: "failed" }
);

function filePath(file: File) {
  return (
    (file as File & { webkitRelativePath?: string }).webkitRelativePath ||
    file.name
  );
}

function triggerNativeDownload(url: string) {
  const link = document.createElement("a");
  link.href = url;
  link.rel = "noopener";
  link.style.display = "none";
  document.body.appendChild(link);
  link.click();
  link.remove();
}

export function DirectClient({
  activeProjectId,
  activeRegionId,
  browserStorageIdentityScope,
  bucket,
  objectKey = "",
  showServerBrowserMode,
}: DirectClientProps) {
  const { registerOperation } = useOperations();
  const router = useRouter();
  const searchParams = useSearchParams();
  const prefix = searchParams.get("prefix") ?? "";
  const inspectKey = objectKey;
  const fileInputRef = useRef<HTMLInputElement>(null);
  const folderInputRef = useRef<HTMLInputElement>(null);
  const uploadAbortRef = useRef<AbortController | null>(null);
  const checkpointScope = useMemo<S3MultipartCheckpointScope>(
    () => ({
      identityScope: browserStorageIdentityScope,
      projectId: activeProjectId,
      regionId: activeRegionId,
      mode: "direct",
      bucket,
    }),
    [activeProjectId, activeRegionId, browserStorageIdentityScope, bucket],
  );

  const [connection, setConnection] = useState<BrowserConnection | null>(null);
  const [credentialAttempt, setCredentialAttempt] = useState(0);
  const pathRef = useRef<HTMLDivElement>(null);
  const retryRef = useRef<HTMLButtonElement>(null);
  const retryFocusScope = useRef<string | null>(null);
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
  const [downloadBusy, setDownloadBusy] = useState(false);
  const [downloadMessage, setDownloadMessage] = useState<string | null>(null);
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const [downloadOpen, setDownloadOpen] = useState(false);
  const [preparedDownloads, setPreparedDownloads] = useState<{
    scope: string;
    client: S3Client;
    links: DirectDownload[];
  } | null>(null);
  const [batchRequested, setBatchRequested] = useState(0);
  const closeDownloadsRef = useRef<HTMLButtonElement>(null);
  const [startedDownloads, setStartedDownloads] = useState<Set<string>>(
    () => new Set(),
  );
  const connectionScope = JSON.stringify([
    browserStorageIdentityScope,
    activeProjectId,
    activeRegionId,
  ]);
  const scopedConnection =
    connection?.scope === connectionScope ? connection : null;
  const settledConnection =
    scopedConnection?.attempt === credentialAttempt ? scopedConnection : null;
  const activeBrowserSession =
    settledConnection?.status === "ready" ? settledConnection.session : null;
  const s3 = activeBrowserSession?.client ?? null;
  const endpoint = activeBrowserSession?.endpoint ?? null;

  const loadUploadCheckpoints = useCallback(async () => {
    if (!s3) {
      return [];
    }
    let checkpoints = await listS3MultipartCheckpoints(checkpointScope);
    for (const checkpoint of checkpoints.filter((item) =>
      isS3MultipartCheckpointExpired(item),
    )) {
      await discardBrowserS3MultipartCheckpoint(s3, bucket, checkpoint).catch(
        () => undefined,
      );
    }
    return listS3MultipartCheckpoints(checkpointScope);
  }, [bucket, checkpointScope, s3]);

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
  const directObjectsKey = useMemo(
    () => ["s3-direct", activeProjectId, "objects", activeRegionId, bucket, prefix] as const,
    [activeProjectId, activeRegionId, bucket, prefix],
  );
  const pages = useS3ObjectPages(JSON.stringify(directObjectsKey));
  const downloadScope = pages.selectionScope;
  const scopedDownloads =
    preparedDownloads?.scope === downloadScope && preparedDownloads.client === s3
      ? preparedDownloads
      : null;
  const downloadQueue = scopedDownloads?.links ?? [];

  useEffect(() => {
    let cancelled = false;
    let client: S3Client | null = null;
    let deletionClient: S3Client | undefined;
    const requestCredentials = () =>
      getStsCredentialsForBrowser({
        projectId: activeProjectId,
        regionId: activeRegionId,
      });
    const attempted = { scope: connectionScope, attempt: credentialAttempt };
    const fail = () => {
      if (!cancelled) setConnection({ ...attempted, status: "failed" });
    };
    void (async () => {
      const result = await requestCredentials();
      if (cancelled) return;
      if (!result.ok) {
        if (result.needsAuth) {
          startObjectStorageCredentialRefresh();
          return;
        }
        fail();
        return;
      }
      const refreshCredentials = async () => {
        const refreshed = await requestCredentials();
        if (!refreshed.ok) {
          if (refreshed.needsAuth) startObjectStorageCredentialRefresh();
          throw new Error(
            refreshed.needsAuth
              ? "Object Storage credentials need to be renewed"
              : refreshed.error,
          );
        }
        const expectedProject = activeProjectId.replace(/-/g, "").toLowerCase();
        const credentialProject = refreshed.credentials.projectId
          .replace(/-/g, "")
          .toLowerCase();
        if (credentialProject !== expectedProject) {
          throw new Error(
            "The active project changed while this upload was running",
          );
        }
        return refreshed.credentials;
      };
      const makeClient = (maxAttempts?: number) => makeBrowserS3Client(
        result.credentials,
        result.endpoint,
        result.region,
        refreshCredentials,
        maxAttempts,
      );
      client = makeClient();
      setConnection({
        ...attempted,
        status: "ready",
        session: {
          client,
          getDeletionClient: () => (deletionClient ??= makeClient(1)),
          endpoint: result.endpoint,
        },
      });
    })().catch(fail);
    return () => {
      cancelled = true;
      client?.destroy();
      deletionClient?.destroy();
    };
  }, [activeProjectId, activeRegionId, connectionScope, credentialAttempt]);

  useEffect(() => {
    if (!settledConnection || retryFocusScope.current !== connectionScope) return;
    retryFocusScope.current = null;
    if (
      document.activeElement !== document.body &&
      document.activeElement !== retryRef.current
    ) return;
    const target = settledConnection.status === "ready" ? pathRef : retryRef;
    target.current?.focus({ preventScroll: true });
  }, [connectionScope, settledConnection]);

  const listQuery = useQuery({
    queryKey: [...directObjectsKey, pages.continuationToken ?? null],
    enabled: !!s3 && !inspectKey,
    retry: false,
    queryFn: ({ signal }) =>
      listBrowserObjects(s3!, bucket, prefix, pages.continuationToken, signal),
  });
  const listingStatus = isBrowserAccessDenied(listQuery.error)
    ? "denied"
    : isBrowserObjectNotFound(listQuery.error)
      ? "loading"
      : listQuery.error
        ? "unavailable"
        : listQuery.data
          ? "ready"
          : "loading";

  const headQuery = useQuery({
    queryKey: [
      "s3-direct",
      activeProjectId,
      "head",
      activeRegionId,
      browserStorageIdentityScope,
      bucket,
      inspectKey,
    ],
    enabled: !!s3 && !!inspectKey,
    gcTime: 0,
    retry: false,
    queryFn: async ({ signal }): Promise<ObjectMetadataRead> => {
      try {
        const headers = await s3!.send(
          new HeadObjectCommand({ Bucket: bucket, Key: inspectKey }),
          { abortSignal: signal },
        );
        return { status: "ready", data: objectMetadata(bucket, inspectKey, headers) };
      } catch (error) {
        if (signal.aborted) throw error;
        return { status: objectMetadataFailure(error) };
      }
    },
  });
  const headStatus = headQuery.data?.status;

  useEffect(() => {
    if (!s3) return;
    const missing = inspectKey
      ? headStatus === "missing"
      : isBrowserObjectNotFound(listQuery.error);
    if (!missing) return;

    router.replace(
      resourceRecoveryPath(
        inspectKey
          ? {
              kind: "object",
              id: inspectKey,
              parentId: bucket,
              mode: "direct",
            }
          : { kind: "bucket", id: bucket },
      ),
    );
  }, [bucket, headStatus, inspectKey, listQuery.error, router, s3]);
  const refreshObjectPages = useMutationRefresh(directObjectsKey);
  const refreshObjects = async () => {
    pages.reset();
    await refreshObjectPages();
  };
  const removal = useS3ObjectRemoval({
    remove: async (targets) => {
      if (!activeBrowserSession) return { ok: false, needsAuth: true };
      try {
        return {
          ok: true,
          ...(await removeBrowserSelection(
            activeBrowserSession.client,
            bucket,
            targets,
            activeBrowserSession.getDeletionClient(),
          )),
        };
      } catch (error) {
        // Listing a folder can fail before any removal was attempted.
        return { ok: false, needsAuth: false, error: describeBrowserS3Error(error) };
      }
    },
    queryKey: directObjectsKey,
    resetPages: pages.reset,
  });
  const { open: openRemoval, clearOutcome: clearRemovalOutcome } = removal;

  const rows = useMemo(
    () => listQuery.data?.rows ?? [],
    [listQuery.data?.rows],
  );
  const inspectSegments = useMemo(
    () => inspectKey.split("/").filter((segment) => segment.length > 0),
    [inspectKey],
  );
  const inspectedFileName =
    inspectSegments[inspectSegments.length - 1] ?? inspectKey;
  const clearMessages = useCallback(() => {
    setUploadMessage(null);
    setUploadError(null);
    setFolderMessage(null);
    setFolderError(null);
    clearRemovalOutcome();
    setDownloadMessage(null);
    setDownloadError(null);
  }, [clearRemovalOutcome]);

  const handleFilesSelected = (input: HTMLInputElement) => {
    const selectedFiles = input.files ? Array.from(input.files) : [];
    input.value = "";
    clearMessages();
    setUploadProgress(null);
    setOverwriteOpen(false);
    setOverwriteKeys([]);
    if (selectedFiles.length === 0) return;

    const nextFiles = [...uploadFiles, ...selectedFiles];
    const limitError = s3WebUploadLimitError(nextFiles);
    if (limitError) {
      setUploadError(limitError);
      return;
    }
    setUploadFiles(nextFiles);
  };

  const handleUpload = async (
    confirmOverwrite = false,
    selectedItems?: S3UploadFile[],
  ) => {
    const sourceFiles = selectedItems?.map((item) => item.file) ?? uploadFiles;
    if (!s3 || sourceFiles.length === 0 || uploading) return;
    clearMessages();
    const limitError = s3WebUploadLimitError(sourceFiles);
    if (limitError) {
      setUploadError(limitError);
      return;
    }
    setUploading(true);
    setUploadProgress(null);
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
        key: browserUploadKey(prefix, filePath(file)),
      }));

    try {
      if (!confirmOverwrite) {
        const conflicts = await findBrowserUploadConflicts(
          s3,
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

      const result = await uploadBrowserFiles(
        s3,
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
        buildS3UploadMetrics("direct", files, progressSnapshot.current),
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
            : `Uploaded ${result.uploaded} ${
                result.uploaded === 1 ? "object" : "objects"
              } directly to RGW.`,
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
      if (controller.signal.aborted) {
        setUploadMessage("Upload cancelled.");
      } else {
        setUploadError(describeBrowserS3Error(error));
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
    if (!s3 || checkpointBusy || uploading) return;
    setCheckpointBusy(true);
    setUploadError(null);
    try {
      await discardBrowserS3MultipartCheckpoint(s3, bucket, checkpoint);
      setUploadMessage(`Discarded interrupted upload ${checkpoint.key}.`);
      setUploadCheckpoints(await loadUploadCheckpoints());
    } catch (error) {
      setUploadError(describeBrowserS3Error(error));
    } finally {
      setCheckpointBusy(false);
    }
  };

  const handleCreateFolder = async () => {
    if (!s3 || !folderName.trim() || folderBusy) return;
    clearMessages();
    setFolderBusy(true);
    try {
      const key = await createBrowserFolder(s3, bucket, prefix, folderName);
      setFolderName("");
      setFolderMessage(`Created ${key} directly in RGW.`);
      await refreshObjects();
    } catch (error) {
      setFolderError(describeBrowserS3Error(error));
    } finally {
      setFolderBusy(false);
    }
  };

  const openRemoveDialog = useCallback(
    (targets: BrowserObjectRow[], trigger: HTMLButtonElement | null) => {
      clearMessages();
      openRemoval(targets, trigger);
    },
    [clearMessages, openRemoval],
  );

  const calculateRows = async (selectedRows: BrowserObjectRow[]) => {
    if (!s3 || selectedRows.length === 0 || sizeBusy) return;
    setSizeBusy(true);
    setSizeResult(null);
    setSizeError(null);
    try {
      const result = await calculateBrowserSelectionSize(
        s3,
        bucket,
        selectedRows,
      );
      setSizeResult({
        ...result,
        label:
          selectedRows.length === 1
            ? selectedRows[0].name
            : `${selectedRows.length} selected items`,
      });
    } catch (error) {
      setSizeError(describeBrowserS3Error(error));
    } finally {
      setSizeBusy(false);
    }
  };

  const downloadRows = useCallback(async (selectedRows: BrowserObjectRow[]) => {
    if (!s3 || selectedRows.length === 0 || downloadBusy) return;
    clearMessages();
    setDownloadOpen(false);
    setPreparedDownloads(null);
    setBatchRequested(0);
    setStartedDownloads(new Set());
    setDownloadBusy(true);
    try {
      const keys = Array.from(
        new Set(
          (await collectBrowserSelectionKeys(s3, bucket, selectedRows)).filter(
            (key) => !key.endsWith("/"),
          ),
        ),
      );

      if (keys.length === 0) {
        setDownloadError("No downloadable objects were found.");
        return;
      }

      const downloads: DirectDownload[] = [];
      for (const key of keys) {
        const url = await getBrowserDownloadUrl(s3, bucket, key);
        downloads.push({ key, url });
      }

      if (downloads.length === 1) {
        triggerNativeDownload(downloads[0].url);
        setDownloadMessage("Started 1 direct download.");
      } else {
        setPreparedDownloads({ scope: downloadScope, client: s3, links: downloads });
        setDownloadOpen(true);
      }
    } catch (error) {
      setDownloadError(describeBrowserS3Error(error));
    } finally {
      setDownloadBusy(false);
    }
  }, [bucket, clearMessages, downloadBusy, downloadScope, s3]);

  const nextBatchEnd = Math.min(
    batchRequested + MAX_DIRECT_DOWNLOADS_PER_CLICK,
    downloadQueue.length,
  );
  const nextBatchSize = nextBatchEnd - batchRequested;
  const requestNextBatch = () => {
    if (nextBatchSize <= 0) return;
    requestDirectDownloadBatch(
      downloadQueue.slice(batchRequested, nextBatchEnd).map(({ url }) => url),
    );
    setBatchRequested(nextBatchEnd);
    if (nextBatchEnd === downloadQueue.length) {
      closeDownloadsRef.current?.focus();
    }
  };

  const directNotice = s3 && (
    <div className="rounded-md border border-status-info-border bg-status-info-soft p-3 text-sm">
      <div className="font-medium">Direct browser mode</div>
      <div className="text-muted-foreground">
        S3 operations on this page go from your browser straight to{" "}
        <code className="wrap-anywhere">{endpoint || "the S3 endpoint"}</code>.
        RGW must allow this Sunrise origin through either its global CORS
        policy or a compatible CORS configuration on this bucket.
      </div>
    </div>
  );

  const currentPrefix = inspectKey
    ? inspectKey.slice(0, inspectKey.lastIndexOf("/") + 1)
    : prefix;
  const browsePath = (
    <div
      ref={pathRef}
      role="group"
      aria-label="Object location"
      tabIndex={-1}
      className="flex flex-wrap items-center justify-between gap-2"
    >
      <ObjectPathBreadcrumbs
        bucket={bucket}
        mode="direct"
        prefix={currentPrefix}
        objectName={inspectKey ? inspectedFileName : undefined}
      />
      {showServerBrowserMode && (
        <Link
          href={serverObjectBrowserPath(bucket, currentPrefix, inspectKey)}
          prefetch={false}
          className="text-xs text-muted-foreground underline hover:text-foreground"
        >
          Server browser mode
        </Link>
      )}
    </div>
  );
  const connectionPrompt =
    scopedConnection?.status === "failed" ? (
      <div className="space-y-2">
        {settledConnection ? (
          <MutationAlert title="Direct browser unavailable">
            Could not obtain temporary Object Storage credentials.
          </MutationAlert>
        ) : (
          <MutationAlert variant="info" title="Connecting to Object Storage">
            Requesting temporary credentials.
          </MutationAlert>
        )}
        <Button
          ref={retryRef}
          type="button"
          variant="outline"
          size="sm"
          loading={!settledConnection}
          onClick={() => {
            retryFocusScope.current = connectionScope;
            setCredentialAttempt((attempt) => attempt + 1);
          }}
        >
          <RefreshCw aria-hidden />
          Retry connection
        </Button>
      </div>
    ) : (
      <p role="status" className="text-sm text-muted-foreground">
        Connecting to Object Storage
      </p>
    );

  if (inspectKey) {
    return (
      <div className="space-y-4">
        {directNotice}
        {browsePath}
        <div>
          <h2 className="mb-1 break-all text-xl font-semibold">
            {inspectedFileName}
          </h2>
          <p className="break-all font-mono text-sm text-muted-foreground">
            {inspectKey}
          </p>
        </div>
        {!s3 && connectionPrompt}
        {s3 && (
          <ObjectMetadataPanel
            result={headQuery.isError ? { status: "unavailable" } : headQuery.data}
            refreshing={headQuery.isFetching}
            onRefresh={headQuery.refetch}
          />
        )}
      </div>
    );
  }

  if (!s3) {
    return (
      <div className="space-y-3">
        {directNotice}
        {browsePath}
        {connectionPrompt}
      </div>
    );
  }

  return (
    <div className="space-y-3">
      {directNotice}
      {browsePath}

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
          disabled={uploadFiles.length === 0}
          loading={uploading}
          onClick={() => void handleUpload()}
        >
          <Upload className="h-4 w-4" />
          {uploading
            ? uploadProgress === null
              ? "Uploading"
              : `Uploading ${uploadProgress.batchPercentage}%`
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
            disabled={!folderName.trim() || folderBusy}
            onClick={() => void handleCreateFolder()}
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
        folderError ||
        downloadMessage ||
        downloadError) && (
        <div className="space-y-1 text-sm">
          {uploadMessage && (
            <div className="text-muted-foreground">{uploadMessage}</div>
          )}
          {folderMessage && (
            <div className="text-muted-foreground">{folderMessage}</div>
          )}
          {downloadMessage && (
            <div className="text-muted-foreground">{downloadMessage}</div>
          )}
          {uploadError && <div className="text-destructive">{uploadError}</div>}
          {folderError && <div className="text-destructive">{folderError}</div>}
          {downloadError && (
            <div className="text-destructive">{downloadError}</div>
          )}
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

      <ObjectBrowserTable
        bucket={bucket}
        mode="direct"
        rows={rows}
        refetch={listQuery.refetch}
        listingStatus={listingStatus}
        isRefetching={listQuery.isFetching}
        pages={pages}
        pageData={listQuery.data}
        onRemove={openRemoveDialog}
        regionRef={removal.tableRegion}
        onDownload={downloadRows}
        downloadBusy={downloadBusy}
        rowActions={[
          {
            label: downloadBusy ? "Preparing downloads" : "Download selected",
            icon: Download,
            onClick: (selectedRows) => void downloadRows(selectedRows),
          },
          {
            label: "Remove selected",
            variant: "destructive",
            icon: Trash2,
            onClick: openRemoveDialog,
          },
          {
            label: sizeBusy ? "Calculating size" : "Calculate size",
            icon: Calculator,
            onClick: (selectedRows) => void calculateRows(selectedRows),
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
              These direct upload targets already exist or repeat in the upload
              queue. Confirm before replacing them.
            </DialogDescription>
          </DialogHeader>
          <div className="max-h-64 overflow-auto rounded-md border p-3 text-sm">
            {overwriteKeys.slice(0, 10).map((key) => (
              <div key={key} className="break-all font-mono text-xs">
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
              onClick={() => void handleUpload(true)}
            >
              <Upload className="h-4 w-4" />
              {uploading
                ? uploadProgress === null
                  ? "Uploading"
                  : `Uploading ${uploadProgress.batchPercentage}%`
                : "Overwrite"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ObjectRemovalDialog removal={removal} />

      <Dialog
        open={downloadOpen && !!scopedDownloads}
        onOpenChange={setDownloadOpen}
      >
        <DialogContent className="sm:max-w-2xl">
          <DialogHeader className="pr-6 text-left">
            <DialogTitle>Download selected objects</DialogTitle>
            <DialogDescription>
              Files download individually from Object Storage. Your browser may
              ask whether to allow multiple downloads.
            </DialogDescription>
          </DialogHeader>
          <div className="max-h-80 space-y-2 overflow-auto rounded-md border p-2">
            {downloadQueue.map((download) => {
              const started = startedDownloads.has(download.key);
              return (
                <div
                  key={download.key}
                  className="grid min-w-0 gap-2 rounded-sm px-2 py-1.5 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center"
                >
                  <span
                    className="min-w-0 wrap-anywhere font-mono text-xs"
                    title={download.key}
                  >
                    {download.key}
                  </span>
                  <a
                    className={buttonVariants({
                      variant: "outline",
                      size: "sm",
                      className: "justify-self-end",
                    })}
                    href={download.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    onClick={() =>
                      setStartedDownloads((current) => {
                        const next = new Set(current);
                        next.add(download.key);
                        return next;
                      })
                    }
                  >
                    <Download className="h-4 w-4" />
                    {started ? "Download again" : "Download"}
                  </a>
                </div>
              );
            })}
          </div>
          {batchRequested > 0 && (
            <p role="status" className="text-sm text-muted-foreground">
              Requested {batchRequested} of {downloadQueue.length} downloads.
              Check your browser&apos;s downloads and use the individual buttons
              for any missing files.
            </p>
          )}
          <DialogFooter>
            <Button
              ref={closeDownloadsRef}
              type="button"
              variant="outline"
              onClick={() => setDownloadOpen(false)}
            >
              Close
            </Button>
            <Button
              type="button"
              onClick={requestNextBatch}
              disabled={nextBatchSize <= 0}
            >
              <Download aria-hidden />
              {downloadQueue.length <= MAX_DIRECT_DOWNLOADS_PER_CLICK
                ? "Download all"
                : nextBatchSize > 0
                  ? `Download next ${nextBatchSize}`
                  : "All requested"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
