"use client";

import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { RefreshCw } from "lucide-react";
import { MutationAlert } from "@/components/mutations/MutationAlert";
import { EditActionButton } from "@/components/resources/EditActionButton";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Spinner } from "@/components/ui/spinner";
import { useDialogFocusReturn } from "@/hooks/useDialogFocusReturn";
import {
  readCinderVolumeMetadata,
  replaceCinderVolumeMetadata,
} from "@/lib/openstack/cinder-volume-metadata-actions";
import {
  volumeMetadataSchema,
  type VolumeMetadataEntry,
} from "@/lib/openstack/cinder-volume-metadata";
import {
  focusVolumeMetadataIssue,
  VolumeMetadataFields,
  type VolumeMetadataIssue,
  type VolumeMetadataRow,
} from "./VolumeMetadataFields";

type MetadataScope = { regionId: string; projectId: string };
type EditorProps = {
  scope: MetadataScope;
  volumeId: string;
  disabled?: boolean;
};

function MetadataForm({
  entries,
  disabled,
  save,
  footer,
}: {
  entries: VolumeMetadataEntry[];
  disabled: boolean;
  save: (rows: VolumeMetadataEntry[]) => void;
  footer: React.ReactNode;
}) {
  const [rows, setRows] = useState<VolumeMetadataRow[]>(() =>
    entries.map((entry, id) => ({ ...entry, id })),
  );
  const [issue, setIssue] = useState<VolumeMetadataIssue | null>(null);

  return (
    <form
      className="min-w-0 space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (disabled) return;
        const parsed = volumeMetadataSchema.safeParse(rows);
        if (!parsed.success) {
          setIssue(
            focusVolumeMetadataIssue(
              event.currentTarget,
              parsed.error.issues[0],
            ),
          );
          return;
        }
        save(parsed.data);
      }}
    >
      <VolumeMetadataFields
        rows={rows}
        disabled={disabled}
        issue={issue}
        onChange={(next) => {
          setRows(next);
          setIssue(null);
        }}
      />
      {footer}
    </form>
  );
}

function VolumeMetadataDialog({
  scope,
  volumeId,
  onClose,
  onCloseAutoFocus,
}: EditorProps & {
  onClose: () => void;
  onCloseAutoFocus: (event: Event) => void;
}) {
  const queryClient = useQueryClient();
  const { projectId, regionId } = scope;
  const metadata = useQuery({
    queryKey: [regionId, projectId, "volume-metadata", volumeId],
    queryFn: () => readCinderVolumeMetadata(scope, volumeId),
    gcTime: 0,
    refetchOnMount: "always",
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    retry: false,
  });
  const save = useMutation({
    mutationFn: ({
      etag,
      entries,
    }: {
      etag: string;
      entries: VolumeMetadataEntry[];
    }) => replaceCinderVolumeMetadata(scope, { volumeId, etag, entries }),
    onSuccess: async (result) => {
      if (!result.ok) return;
      await queryClient.invalidateQueries({
        queryKey: [regionId, projectId, "volume", volumeId],
      });
      onClose();
    },
  });
  const latest = metadata.data?.ok ? metadata.data.data : null;
  const fetchError =
    metadata.data && !metadata.data.ok ? metadata.data.error : null;
  const saveError = save.data && !save.data.ok ? save.data.error : null;
  const stale = saveError?.status === 412;
  const pending = save.isPending;

  return (
    <Dialog open onOpenChange={(open) => !open && !pending && onClose()}>
      <DialogContent
        className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-2xl"
        onCloseAutoFocus={onCloseAutoFocus}
        showCloseButton={!pending}
      >
        <DialogHeader>
          <DialogTitle>Edit metadata</DialogTitle>
          <DialogDescription>Image metadata is unchanged.</DialogDescription>
        </DialogHeader>
        {metadata.isFetching ? (
          <p
            role="status"
            className="flex items-center gap-2 text-sm text-muted-foreground"
          >
            <Spinner aria-hidden /> Loading metadata
          </p>
        ) : metadata.isError || !latest ? (
          <>
            <MutationAlert title="Metadata unavailable">
              {fetchError?.message ?? "Could not load volume metadata."}
            </MutationAlert>
            <DialogFooter>
              <Button variant="outline" type="button" onClick={onClose}>
                Close
              </Button>
              {fetchError?.retryable !== false ? (
                <Button type="button" onClick={() => void metadata.refetch()}>
                  <RefreshCw aria-hidden /> Retry
                </Button>
              ) : null}
            </DialogFooter>
          </>
        ) : (
          <MetadataForm
            entries={latest.entries}
            disabled={pending || stale}
            save={(entries) => save.mutate({ etag: latest.etag, entries })}
            footer={
              <>
                {stale ? (
                  <MutationAlert title="Metadata changed">
                    Reload the current metadata before saving.
                  </MutationAlert>
                ) : saveError || save.isError ? (
                  <MutationAlert title="Metadata not saved">
                    {saveError?.message ?? "Could not save volume metadata."}
                  </MutationAlert>
                ) : null}
                <DialogFooter>
                  <Button
                    variant="outline"
                    type="button"
                    onClick={onClose}
                    disabled={pending}
                  >
                    Cancel
                  </Button>
                  {stale ? (
                    <Button
                      type="button"
                      onClick={() => {
                        save.reset();
                        void metadata.refetch();
                      }}
                    >
                      <RefreshCw aria-hidden /> Discard edits and reload
                    </Button>
                  ) : (
                    <Button type="submit" loading={pending}>
                      Save metadata
                    </Button>
                  )}
                </DialogFooter>
              </>
            }
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

export function VolumeMetadataEditor(props: EditorProps) {
  const [open, setOpen] = useState(false);
  const { triggerRef, onCloseAutoFocus } = useDialogFocusReturn();
  return (
    <>
      <EditActionButton
        compact
        label="Edit metadata"
        aria-haspopup="dialog"
        disabled={props.disabled}
        onClick={(event) => {
          triggerRef.current = event.currentTarget;
          setOpen(true);
        }}
      />
      {open ? (
        <VolumeMetadataDialog
          {...props}
          onClose={() => setOpen(false)}
          onCloseAutoFocus={onCloseAutoFocus}
        />
      ) : null}
    </>
  );
}
