"use client";

import { useRef, useState } from "react";
import bytes from "bytes";
import { RefreshCw, RotateCcw, Trash2, X } from "lucide-react";
import { MutationConfirmationDialog } from "@/components/mutations/MutationConfirmationDialog";
import { Button } from "@/components/ui/button";
import { isUnboundProxyCheckpoint, type S3MultipartCheckpoint } from "@/lib/s3/multipart-checkpoints";
import { forgetMultipartCheckpoint } from "@/lib/s3/resumable-multipart";

interface ResumableUploadNoticeProps {
  checkpoints: S3MultipartCheckpoint[];
  activeProxyRoleArn?: string;
  busy?: boolean;
  onResume: (checkpoint: S3MultipartCheckpoint, file: File) => void;
  onDiscard: (checkpoint: S3MultipartCheckpoint) => void;
  onCheck: (checkpoint: S3MultipartCheckpoint) => Promise<boolean>;
  onRecovery: (confirmed: boolean) => Promise<void>;
}

function uploadedBytes(checkpoint: S3MultipartCheckpoint) {
  return checkpoint.completedParts.reduce(
    (total, part) => total + part.size,
    0,
  );
}

export function ResumableUploadNotice({
  checkpoints,
  activeProxyRoleArn,
  busy = false,
  onResume,
  onDiscard,
  onCheck,
  onRecovery,
}: ResumableUploadNoticeProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const selectedCheckpointRef = useRef<S3MultipartCheckpoint | null>(null);
  const [forget, setForget] = useState<S3MultipartCheckpoint | null>(null);
  const [checking, setChecking] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const pending = useRef(false);

  async function recover(checkpoint: S3MultipartCheckpoint, verify: boolean) {
    if (busy || pending.current) return;
    pending.current = true;
    setChecking(checkpoint.id);
    setMessage(null);
    try {
      if (verify && !await onCheck(checkpoint)) {
        setMessage("Completion is still unconfirmed. No upload was restarted.");
        return;
      }
      await forgetMultipartCheckpoint(checkpoint);
      setForget(null);
      const result = verify ? "Upload completion confirmed." : "Local checkpoint forgotten. No remote data was changed.";
      setMessage(result);
      await onRecovery(verify).catch(() => setMessage(`${result} The object list could not be refreshed.`));
    } catch (error) {
      setMessage(verify ? "Could not confirm upload completion. The checkpoint was kept."
        : error instanceof Error ? error.message : "Could not forget the upload checkpoint.");
    } finally {
      pending.current = false;
      setChecking(null);
    }
  }

  if (checkpoints.length === 0)
    return message ? <p role="status" className="text-sm text-muted-foreground">{message}</p> : null;

  return (
    <div className="border-y border-status-warning-border bg-status-warning-soft px-3 py-2 text-sm">
      <input
        ref={inputRef}
        type="file"
        className="hidden"
        onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = "";
          const checkpoint = selectedCheckpointRef.current;
          selectedCheckpointRef.current = null;
          if (file && checkpoint) onResume(checkpoint, file);
        }}
      />
      <div className="font-medium">Interrupted uploads</div>
      {message && <p role="status" className="mt-1 text-muted-foreground">{message}</p>}
      <div className="mt-2 divide-y divide-status-warning-border">
        {checkpoints.map((checkpoint) => {
          const uploaded = uploadedBytes(checkpoint);
          const unbound = isUnboundProxyCheckpoint(checkpoint);
          return (
            <div
              key={checkpoint.id}
              className="flex min-w-0 flex-wrap items-center gap-2 py-2 first:pt-0 last:pb-0"
            >
              <div className="min-w-48 flex-1">
                <div
                  className="truncate font-mono text-xs"
                  title={checkpoint.key}
                >
                  {checkpoint.key}
                </div>
                <div className="text-xs text-muted-foreground">
                  {checkpoint.completionAttempted ? "Completion unconfirmed" : unbound ? "Original role unknown" : (
                    <>{bytes(uploaded, { unitSeparator: " " })} of{" "}
                      {bytes(checkpoint.fileSize, { unitSeparator: " " })} uploaded</>
                  )}
                </div>
                {activeProxyRoleArn && checkpoint.roleArn && checkpoint.roleArn !== activeProxyRoleArn && (
                  <div className="text-xs text-muted-foreground">Started with another role</div>
                )}
              </div>
              {checkpoint.completionAttempted || unbound ? <>
                {checkpoint.completionAttempted && (!unbound || checkpoint.completionToken) && (
                  <Button type="button" variant="outline" size="sm"
                    disabled={busy || checking !== null}
                    loading={checking === checkpoint.id && !forget}
                    onClick={() => void recover(checkpoint, true)}
                  >
                    <RefreshCw aria-hidden />
                    Check status
                  </Button>
                )}
                <Button type="button" variant="ghost" size="sm"
                  disabled={busy || checking !== null}
                  onClick={() => { setMessage(null); setForget(checkpoint); }}
                >
                  <X aria-hidden />
                  Forget
                </Button>
              </> : <><Button
                type="button"
                variant="outline"
                size="sm"
                disabled={busy || checking !== null}
                onClick={() => {
                  selectedCheckpointRef.current = checkpoint;
                  inputRef.current?.click();
                }}
              >
                <RotateCcw className="h-4 w-4" />
                Resume
              </Button>
              <Button
                type="button"
                variant="ghost"
                tone="danger"
                size="sm"
                disabled={busy || checking !== null}
                onClick={() => onDiscard(checkpoint)}
              >
                <Trash2 className="h-4 w-4" />
                Discard
              </Button></>}
            </div>
          );
        })}
      </div>
      <MutationConfirmationDialog
        open={forget !== null}
        onOpenChange={(open) => { if (!open) setForget(null); }}
        onConfirm={() => { if (forget) void recover(forget, false); }}
        pending={checking !== null}
        title="Forget this upload checkpoint?"
        description={forget?.completionAttempted
          ? "This removes the local record without changing the remote upload. Its completion is still unconfirmed."
          : "This removes the local record without changing the remote upload. Sunrise cannot resume it without knowing its original role."}
        confirmLabel="Forget checkpoint"
        error={forget ? message : null}
      />
    </div>
  );
}
