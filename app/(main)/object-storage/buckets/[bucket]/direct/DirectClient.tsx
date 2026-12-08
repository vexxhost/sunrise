"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { HeadObjectCommand, type S3Client } from "@aws-sdk/client-s3";
import { useQuery } from "@tanstack/react-query";
import type { ColumnDef } from "@tanstack/react-table";
import {
  AlertTriangle,
  Calculator,
  ChevronRight,
  Download,
  FileText,
  Folder,
  Home,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import bytes from "bytes";
import { DataTable } from "@/components/DataTable";
import { MutationConfirmationDialog } from "@/components/mutations/MutationConfirmationDialog";
import { BucketSettingsDialog } from "@/components/object-storage/BucketSettingsDialog";
import { ResumableUploadNotice } from "@/components/object-storage/ResumableUploadNotice";
import { useOperations } from "@/components/operations/OperationsProvider";
import { ResourceLink } from "@/components/resources/ResourceLink";
import {
  ObjectMetadataDetails,
  type ObjectMetadataDetailsData,
} from "@/components/ObjectMetadataDetails";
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
import { directObjectPath } from "@/lib/s3/direct-route";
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
import { normalizeStorageClass } from "@/lib/s3/storage-class";
import type { S3UploadFile, S3UploadProgress } from "@/lib/s3/upload-batch";
import { s3UploadOperation } from "@/lib/s3/upload-operation-message";
import { buildS3UploadMetrics } from "@/lib/s3/upload-telemetry-client";
import { recordS3UploadMetrics } from "@/lib/s3/upload-telemetry";
import { s3WebUploadLimitError } from "@/lib/s3/web-upload-limits";
import { useMutationRefresh } from "@/hooks/useMutationRefresh";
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
  endpoint: string;
  projectId: string;
}

interface DirectBrowserCredentialsError {
  message: string;
  projectId: string;
}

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

  const [browserSession, setBrowserSession] =
    useState<DirectBrowserSession | null>(null);
  const [credentialsError, setCredentialsError] =
    useState<DirectBrowserCredentialsError | null>(null);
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
  const [removeOpen, setRemoveOpen] = useState(false);
  const [removeTargets, setRemoveTargets] = useState<BrowserObjectRow[]>([]);
  const [removing, setRemoving] = useState(false);
  const [removeMessage, setRemoveMessage] = useState<string | null>(null);
  const [removeError, setRemoveError] = useState<string | null>(null);
  const [sizeBusy, setSizeBusy] = useState(false);
  const [sizeResult, setSizeResult] = useState<SizeState | null>(null);
  const [sizeError, setSizeError] = useState<string | null>(null);
  const [downloadBusy, setDownloadBusy] = useState(false);
  const [downloadMessage, setDownloadMessage] = useState<string | null>(null);
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const [downloadOpen, setDownloadOpen] = useState(false);
  const [downloadQueue, setDownloadQueue] = useState<DirectDownload[]>([]);
  const [startedDownloads, setStartedDownloads] = useState<Set<string>>(
    () => new Set(),
  );
  const activeBrowserSession =
    browserSession?.projectId === activeProjectId ? browserSession : null;
  const credsError =
    credentialsError?.projectId === activeProjectId
      ? credentialsError.message
      : null;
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
    () => ["s3-direct", activeProjectId, "objects", bucket, prefix] as const,
    [activeProjectId, bucket, prefix],
  );

  useEffect(() => {
    let cancelled = false;
    let client: S3Client | null = null;
    void (async () => {
      const result = await getStsCredentialsForBrowser();
      if (cancelled) return;
      setCredentialsError(null);
      if (!result.ok) {
        if (result.needsAuth) {
          startObjectStorageCredentialRefresh();
          return;
        }
        setCredentialsError({
          message: result.error,
          projectId: activeProjectId,
        });
        return;
      }
      const refreshCredentials = async () => {
        const refreshed = await getStsCredentialsForBrowser();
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
      client = makeBrowserS3Client(
        result.credentials,
        result.endpoint,
        result.region,
        refreshCredentials,
      );
      setBrowserSession({
        client,
        endpoint: result.endpoint,
        projectId: activeProjectId,
      });
    })();
    return () => {
      cancelled = true;
      client?.destroy();
    };
  }, [activeProjectId]);

  const listQuery = useQuery({
    queryKey: directObjectsKey,
    enabled: !!s3 && !inspectKey,
    retry: false,
    queryFn: () => listBrowserObjects(s3!, bucket, prefix),
  });

  const headQuery = useQuery({
    queryKey: ["s3-direct", activeProjectId, "head", bucket, inspectKey],
    enabled: !!s3 && !!inspectKey,
    retry: false,
    queryFn: () =>
      s3!.send(new HeadObjectCommand({ Bucket: bucket, Key: inspectKey })),
  });

  useEffect(() => {
    const error = inspectKey ? headQuery.error : listQuery.error;
    if (!error || !isBrowserObjectNotFound(error)) return;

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
  }, [bucket, headQuery.error, inspectKey, listQuery.error, router]);
  const refreshObjects = useMutationRefresh(directObjectsKey);

  const rows = useMemo(
    () => listQuery.data?.rows ?? [],
    [listQuery.data?.rows],
  );
  const segments = useMemo(
    () =>
      prefix
        .replace(/\/$/, "")
        .split("/")
        .filter((segment) => segment.length > 0),
    [prefix],
  );
  const inspectSegments = useMemo(
    () => inspectKey.split("/").filter((segment) => segment.length > 0),
    [inspectKey],
  );
  const inspectedFileName =
    inspectSegments[inspectSegments.length - 1] ?? inspectKey;
  const inspectedMetadata = useMemo<ObjectMetadataDetailsData | null>(() => {
    if (!headQuery.data || !inspectKey) return null;
    return {
      bucket,
      key: inspectKey,
      size:
        typeof headQuery.data.ContentLength === "number"
          ? headQuery.data.ContentLength
          : null,
      lastModified: headQuery.data.LastModified
        ? headQuery.data.LastModified.toISOString()
        : null,
      etag: headQuery.data.ETag ?? null,
      contentType: headQuery.data.ContentType ?? null,
      contentEncoding: headQuery.data.ContentEncoding ?? null,
      contentDisposition: headQuery.data.ContentDisposition ?? null,
      contentLanguage: headQuery.data.ContentLanguage ?? null,
      cacheControl: headQuery.data.CacheControl ?? null,
      storageClass: normalizeStorageClass(headQuery.data.StorageClass),
      versionId: headQuery.data.VersionId ?? null,
      serverSideEncryption: headQuery.data.ServerSideEncryption ?? null,
      sseKmsKeyId: headQuery.data.SSEKMSKeyId ?? null,
      metadata: headQuery.data.Metadata ?? {},
    };
  }, [bucket, headQuery.data, inspectKey]);

  const clearMessages = () => {
    setUploadMessage(null);
    setUploadError(null);
    setFolderMessage(null);
    setFolderError(null);
    setRemoveMessage(null);
    setRemoveError(null);
    setDownloadMessage(null);
    setDownloadError(null);
  };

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

  const openRemoveDialog = (targets: BrowserObjectRow[]) => {
    if (targets.length === 0) return;
    clearMessages();
    setRemoveTargets(targets);
    setRemoveOpen(true);
  };

  const confirmRemove = async () => {
    if (!s3 || removeTargets.length === 0 || removing) return;
    setRemoving(true);
    setRemoveError(null);
    try {
      const result = await removeBrowserSelection(s3, bucket, removeTargets);
      setRemoveOpen(false);
      setRemoveTargets([]);
      setRemoveMessage(
        `Removed ${result.deleted} ${
          result.deleted === 1 ? "object" : "objects"
        } directly from RGW.`,
      );
      if (result.errors.length > 0) {
        setRemoveError(
          `${result.errors.length} delete failed. ${result.errors[0].key}: ${result.errors[0].error}`,
        );
      }
      await refreshObjects();
    } catch (error) {
      setRemoveError(describeBrowserS3Error(error));
    } finally {
      setRemoving(false);
    }
  };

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

  const downloadRows = async (selectedRows: BrowserObjectRow[]) => {
    if (!s3 || selectedRows.length === 0 || downloadBusy) return;
    clearMessages();
    setDownloadOpen(false);
    setDownloadQueue([]);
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
        setDownloadQueue(downloads);
        setDownloadOpen(true);
      }
    } catch (error) {
      setDownloadError(describeBrowserS3Error(error));
    } finally {
      setDownloadBusy(false);
    }
  };

  const columns: ColumnDef<BrowserObjectRow>[] = [
    {
      accessorKey: "name",
      header: "Name",
      enableHiding: false,
      cell: ({ row }) => {
        const item = row.original;
        if (item.kind === "folder") {
          const params = new URLSearchParams();
          params.set("prefix", item.fullPath);
          return (
            <ResourceLink
              href={`?${params.toString()}`}
              className="flex items-center gap-2"
            >
              <Folder className="h-4 w-4" />
              <span>{item.name}/</span>
            </ResourceLink>
          );
        }
        return (
          <ResourceLink
            href={directObjectPath(bucket, item.fullPath)}
            className="flex items-center gap-2"
          >
            <FileText className="h-4 w-4" />
            <span>{item.name}</span>
          </ResourceLink>
        );
      },
      meta: { fieldType: "string", visible: true },
    },
    {
      accessorKey: "size",
      header: "Size",
      cell: ({ row }) => {
        const item = row.original;
        return item.kind === "object" && item.size !== null
          ? bytes(item.size, { unitSeparator: " " })
          : "-";
      },
      meta: { fieldType: "number", visible: true },
    },
    {
      accessorKey: "lastModified",
      header: "Last Modified",
      cell: ({ row }) =>
        row.original.kind === "object"
          ? (row.original.lastModified ?? "-")
          : "-",
      meta: { fieldType: "date", visible: true },
    },
    {
      accessorKey: "storageClass",
      header: "Storage Class",
      cell: ({ row }) =>
        row.original.kind === "object"
          ? (row.original.storageClass ?? "-")
          : "-",
      meta: { fieldType: "string", visible: false },
    },
    {
      accessorKey: "etag",
      header: "ETag",
      cell: ({ row }) =>
        row.original.kind === "object" ? (row.original.etag ?? "-") : "-",
      meta: { fieldType: "string", visible: false, monospace: true },
    },
    {
      id: "objectActions",
      header: "Actions",
      enableSorting: false,
      enableHiding: false,
      cell: ({ row }) => {
        const item = row.original;
        return (
          <div className="flex items-center gap-1">
            {item.kind === "object" && (
              <Button
                type="button"
                size="icon-sm"
                variant="ghost"
                title="Download"
                disabled={downloadBusy}
                onClick={() => void downloadRows([item])}
              >
                <Download className="h-4 w-4" />
                <span className="sr-only">Download</span>
              </Button>
            )}
            <Button
              type="button"
              size="icon-sm"
              variant="ghost"
              title="Remove"
              onClick={() => openRemoveDialog([item])}
              tone="danger"
            >
              <Trash2 className="h-4 w-4" />
              <span className="sr-only">Remove</span>
            </Button>
          </div>
        );
      },
      meta: { fieldType: "string", visible: true },
    },
  ];

  if (credsError) {
    return (
      <div className="rounded-md border border-status-danger-border bg-status-danger-soft p-3 text-sm">
        Failed to obtain STS credentials: {credsError}
      </div>
    );
  }

  if (!s3) {
    return (
      <div className="text-sm text-muted-foreground">Acquiring credentials</div>
    );
  }

  const directNotice = (
    <div className="rounded-md border border-status-info-border bg-status-info-soft p-3 text-sm">
      <div className="font-medium">Direct browser mode</div>
      <div className="text-muted-foreground">
        S3 operations on this page go from your browser straight to{" "}
        <code>{endpoint || "the S3 endpoint"}</code>. RGW must allow this
        Sunrise origin through either its global CORS policy or a compatible
        CORS configuration on this bucket.
      </div>
    </div>
  );

  if (inspectKey) {
    const parentSegments = inspectSegments.slice(0, -1);
    return (
      <div className="space-y-4">
        {directNotice}
        <div className="flex flex-wrap items-center gap-1 text-sm text-muted-foreground">
          <Link
            href={`/object-storage/buckets/${encodeURIComponent(bucket)}/direct`}
            className="flex items-center gap-1 hover:text-foreground"
          >
            <Home className="h-3.5 w-3.5" />
            <span>{bucket}</span>
          </Link>
          {parentSegments.map((segment, index) => {
            const upToHere = `${parentSegments.slice(0, index + 1).join("/")}/`;
            return (
              <span key={upToHere} className="flex items-center gap-1">
                <ChevronRight className="h-3.5 w-3.5" />
                <Link
                  href={`/object-storage/buckets/${encodeURIComponent(
                    bucket,
                  )}/direct?prefix=${encodeURIComponent(upToHere)}`}
                  className="hover:text-foreground"
                >
                  {segment}
                </Link>
              </span>
            );
          })}
          <ChevronRight className="h-3.5 w-3.5" />
          <span className="text-foreground">{inspectedFileName}</span>
        </div>
        <div>
          <h2 className="mb-1 break-all text-xl font-semibold">
            {inspectedFileName}
          </h2>
          <p className="break-all font-mono text-sm text-muted-foreground">
            {inspectKey}
          </p>
        </div>
        {headQuery.isLoading && (
          <div className="text-sm text-muted-foreground">Loading metadata</div>
        )}
        {headQuery.error && !isBrowserObjectNotFound(headQuery.error) && (
          <div className="rounded-md border border-status-danger-border bg-status-danger-soft p-3 text-sm text-destructive">
            {describeBrowserS3Error(headQuery.error)}
          </div>
        )}
        {inspectedMetadata && (
          <ObjectMetadataDetails data={inspectedMetadata} />
        )}
      </div>
    );
  }

  const removeDialogTarget = removeTargets[0];
  const removeDialogTitle =
    removeTargets.length === 1
      ? `Remove ${removeDialogTarget?.kind === "folder" ? "folder" : "item"}?`
      : "Remove selected?";
  const removeDialogDescription =
    removeTargets.length === 1
      ? removeDialogTarget?.kind === "folder"
        ? "This will remove this folder and all items inside it."
        : "This will remove this item."
      : "This will remove the selected items. Selected folders include all items inside them.";

  return (
    <div className="space-y-3">
      {directNotice}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1 text-sm text-muted-foreground">
          <Link
            href={`/object-storage/buckets/${encodeURIComponent(bucket)}/direct`}
            className="flex items-center gap-1 hover:text-foreground"
          >
            <Home className="h-3.5 w-3.5" />
            <span>{bucket}</span>
          </Link>
          {segments.map((segment, index) => {
            const upToHere = `${segments.slice(0, index + 1).join("/")}/`;
            return (
              <span key={upToHere} className="flex items-center gap-1">
                <ChevronRight className="h-3.5 w-3.5" />
                <Link
                  href={`/object-storage/buckets/${encodeURIComponent(
                    bucket,
                  )}/direct?prefix=${encodeURIComponent(upToHere)}`}
                  className="hover:text-foreground"
                >
                  {segment}
                </Link>
              </span>
            );
          })}
        </div>
        {showServerBrowserMode && (
          <Link
            href={`/object-storage/buckets/${encodeURIComponent(bucket)}${
              prefix ? `?prefix=${encodeURIComponent(prefix)}` : ""
            }`}
            className="text-xs text-muted-foreground underline hover:text-foreground"
          >
            Server browser mode
          </Link>
        )}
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

        <div className="h-6 w-px bg-border" />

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
          className="w-48"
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

        <div className="h-6 w-px bg-border" />

        <BucketSettingsDialog
          bucket={bucket}
          scope={{ projectId: activeProjectId, regionId: activeRegionId }}
        />
      </div>

      {(uploadMessage ||
        uploadError ||
        folderMessage ||
        folderError ||
        removeMessage ||
        removeError ||
        downloadMessage ||
        downloadError) && (
        <div className="space-y-1 text-sm">
          {uploadMessage && (
            <div className="text-muted-foreground">{uploadMessage}</div>
          )}
          {folderMessage && (
            <div className="text-muted-foreground">{folderMessage}</div>
          )}
          {removeMessage && (
            <div className="text-muted-foreground">{removeMessage}</div>
          )}
          {downloadMessage && (
            <div className="text-muted-foreground">{downloadMessage}</div>
          )}
          {uploadError && <div className="text-destructive">{uploadError}</div>}
          {folderError && <div className="text-destructive">{folderError}</div>}
          {removeError && <div className="text-destructive">{removeError}</div>}
          {downloadError && (
            <div className="text-destructive">{downloadError}</div>
          )}
        </div>
      )}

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
              <span className="font-medium">{sizeResult.label}</span>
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

      {listQuery.isLoading && (
        <div className="text-sm text-muted-foreground">Loading objects</div>
      )}
      <DataTable
        columns={columns}
        data={rows}
        refetch={listQuery.refetch}
        isRefetching={listQuery.isRefetching}
        resourceName="object"
        emptyIcon={Folder}
        getRowId={(row) => `${row.kind}:${row.fullPath}`}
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

      {listQuery.error && !isBrowserObjectNotFound(listQuery.error) && (
        <div
          className={`rounded-md border p-3 text-sm flex gap-2 ${
            isBrowserAccessDenied(listQuery.error)
              ? "border-status-warning-border bg-status-warning-soft"
              : "border-status-danger-border bg-status-danger-soft"
          }`}
        >
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <div>
            <div className="font-medium">
              {isBrowserAccessDenied(listQuery.error)
                ? "Access denied"
                : "Unable to list objects"}
            </div>
            <div className="text-muted-foreground">
              {describeBrowserS3Error(listQuery.error)}
            </div>
            {!isBrowserAccessDenied(listQuery.error) && (
              <div className="mt-1 text-muted-foreground">
                If the browser reports a CORS or network failure, verify that
                RGW allows the Sunrise origin through global CORS or a
                compatible CORS configuration on this bucket, then inspect the
                request in browser DevTools.
              </div>
            )}
          </div>
        </div>
      )}

      {listQuery.data?.isTruncated && (
        <p className="text-sm text-muted-foreground">
          Listing truncated at 1000 entries. Pagination not yet implemented.
        </p>
      )}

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

      <MutationConfirmationDialog
        open={removeOpen}
        onOpenChange={setRemoveOpen}
        onConfirm={confirmRemove}
        pending={removing}
        title={removeDialogTitle}
        description={removeDialogDescription}
        confirmLabel="Remove"
        pendingLabel="Removing"
        error={removeError}
        variant="destructive"
      >
        <div className="max-h-64 overflow-auto rounded-md border p-3 text-sm">
          {removeTargets.slice(0, 10).map((target) => (
            <div key={target.fullPath} className="flex gap-2 text-xs">
              <span className="shrink-0 text-muted-foreground">
                {target.kind === "folder" ? "Folder" : "Item"}
              </span>
              <span className="break-all font-mono">{target.fullPath}</span>
            </div>
          ))}
          {removeTargets.length > 10 && (
            <div className="mt-2 text-muted-foreground">
              and {removeTargets.length - 10} more
            </div>
          )}
        </div>
      </MutationConfirmationDialog>

      <Dialog open={downloadOpen} onOpenChange={setDownloadOpen}>
        <DialogContent className="sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>Download selected objects</DialogTitle>
            <DialogDescription>
              Browsers may block pages that start several downloads at once.
              Start each direct RGW download explicitly below.
            </DialogDescription>
          </DialogHeader>
          <div className="max-h-80 space-y-2 overflow-auto rounded-md border p-2">
            {downloadQueue.map((download) => {
              const started = startedDownloads.has(download.key);
              return (
                <div
                  key={download.key}
                  className="flex min-w-0 items-center justify-between gap-3 rounded-sm px-2 py-1.5"
                >
                  <span
                    className="min-w-0 truncate font-mono text-xs"
                    title={download.key}
                  >
                    {download.key}
                  </span>
                  <a
                    className={buttonVariants({
                      variant: "outline",
                      size: "sm",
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
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setDownloadOpen(false)}
            >
              Close
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
