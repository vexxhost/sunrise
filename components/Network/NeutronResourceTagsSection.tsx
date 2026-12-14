"use client";

import {
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useTransition,
} from "react";
import { useRouter } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { Plus, Tags, Trash2 } from "lucide-react";

import { MutationAlert } from "@/components/mutations/MutationAlert";
import {
  NeutronResourceTag,
  type NeutronTaggableResourceType,
} from "@/components/Network/NeutronResourceTag";
import { EditActionButton } from "@/components/resources/EditActionButton";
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
import { Textarea } from "@/components/ui/textarea";
import { useDialogFocusReturn } from "@/hooks/useDialogFocusReturn";
import type { OpenStackFeatureSupport } from "@/lib/openstack/capabilities";
import { updateNeutronResourceTagsAction } from "@/lib/openstack/neutron-tag-actions";
import {
  decodeNeutronTagFromEditor,
  encodeNeutronTagForEditor,
  sameNeutronTags,
  validateNeutronTags,
} from "@/lib/openstack/neutron-tags";

const RESOURCE_LABELS: Record<
  NeutronTaggableResourceType,
  { label: string; title: string }
> = {
  network: {
    label: "network",
    title: "Network",
  },
  router: {
    label: "router",
    title: "Router",
  },
  "floating-ip": {
    label: "floating IP",
    title: "Floating IP",
  },
  "security-group": {
    label: "security group",
    title: "Security group",
  },
  port: {
    label: "port",
    title: "Port",
  },
};

type TaggableResource = {
  id: string;
  revision_number?: number;
  tags?: string[];
};

type TagDraft = {
  id: number;
  value: string;
};

type TagDraftSource = {
  revisionNumber?: number;
  tags: string[];
};

export function NeutronResourceTagsSection({
  owned,
  projectId,
  regionId,
  resource,
  resourceType,
  support,
}: {
  owned: boolean;
  projectId: string;
  regionId: string;
  resource: TaggableResource;
  resourceType: NeutronTaggableResourceType;
  support: OpenStackFeatureSupport;
}) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const heading = useRef<HTMLHeadingElement>(null);
  const { triggerRef, onCloseAutoFocus } = useDialogFocusReturn(
    () => heading.current,
  );
  const tags = resource.tags ?? [];
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<TagDraft[]>([]);
  const [draftSource, setDraftSource] = useState<TagDraftSource>({ tags: [] });
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const nextDraftId = useRef(0);
  const draftFields = useRef(new Map<number, HTMLTextAreaElement>());
  const addTagButton = useRef<HTMLButtonElement>(null);
  const draftFocus = useRef<number | "add" | null>(null);
  const submissionInFlight = useRef(false);
  const draftTags = useMemo(
    () => draft.map((tag) => decodeNeutronTagFromEditor(tag.value)),
    [draft],
  );
  const parsed = useMemo(() => validateNeutronTags(draftTags), [draftTags]);
  const changed = parsed.ok && !sameNeutronTags(parsed.tags, draftSource.tags);
  const canEdit = owned && support.status !== "unsupported";
  const resourceLabel = RESOURCE_LABELS[resourceType];

  useLayoutEffect(() => {
    const target = draftFocus.current;
    if (target === null) return;
    draftFocus.current = null;
    (target === "add"
      ? addTagButton.current
      : draftFields.current.get(target)
    )?.focus();
  }, [draft]);

  if (support.status === "unsupported" && tags.length === 0) return null;

  const newDraft = (value: string): TagDraft => ({
    id: nextDraftId.current++,
    value,
  });
  const openEditor = () => {
    setDraft(tags.map((tag) => newDraft(encodeNeutronTagForEditor(tag))));
    setDraftSource({
      ...(resource.revision_number !== undefined
        ? { revisionNumber: resource.revision_number }
        : {}),
      tags: [...tags],
    });
    setError(null);
    setOpen(true);
  };
  const addTag = () => {
    if (submissionInFlight.current) return;
    const tag = newDraft("");
    draftFocus.current = tag.id;
    setError(null);
    setDraft((current) => [...current, tag]);
  };
  const removeTag = (index: number) => {
    if (submissionInFlight.current) return;
    const { id } = draft[index];
    draftFocus.current = draft[index + 1]?.id ?? draft[index - 1]?.id ?? "add";
    setError(null);
    setDraft((current) => current.filter((entry) => entry.id !== id));
  };
  const submit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!parsed.ok || !changed || submissionInFlight.current) return;

    submissionInFlight.current = true;
    setError(null);
    startTransition(async () => {
      try {
        const result = await updateNeutronResourceTagsAction(
          { projectId, regionId },
          resourceType,
          resource.id,
          {
            ...(draftSource.revisionNumber !== undefined
              ? { expectedRevisionNumber: draftSource.revisionNumber }
              : {}),
            expectedTags: draftSource.tags,
            tags: parsed.tags,
          },
        );
        if (!result.ok) {
          setError(result.error.message);
          return;
        }
        setOpen(false);
        await queryClient.invalidateQueries({
          queryKey: [regionId, projectId],
        });
        router.refresh();
      } catch {
        setError(
          `The ${resourceLabel.label} tags could not be saved. Try again.`,
        );
      } finally {
        submissionInFlight.current = false;
      }
    });
  };

  return (
    <section className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <Tags className="size-4 text-muted-foreground" aria-hidden="true" />
        <h3 ref={heading} tabIndex={-1} className="text-sm font-semibold">
          Tags
        </h3>
        <Badge variant="outline">{tags.length}</Badge>
        {canEdit ? (
          <EditActionButton
            ref={triggerRef}
            compact
            className="ml-auto"
            label={`Edit ${resourceLabel.label} tags`}
            showTooltip={!open}
            onClick={openEditor}
          />
        ) : null}
      </div>

      {tags.length ? (
        <div className="flex flex-wrap gap-2 rounded-md border px-3 py-2.5">
          {tags.map((tag) => (
            <NeutronResourceTag
              key={tag}
              resourceType={resourceType}
              support={support}
              tag={tag}
            />
          ))}
        </div>
      ) : (
        <div className="rounded-md border border-dashed px-4 py-6 text-sm text-muted-foreground">
          No tags are configured.
        </div>
      )}

      <Dialog
        open={open}
        onOpenChange={(next) => {
          if (!pending && !submissionInFlight.current) setOpen(next);
        }}
      >
        <DialogContent
          className="max-h-[calc(100vh-2rem)] sm:max-w-2xl"
          onCloseAutoFocus={onCloseAutoFocus}
          showCloseButton={!pending}
        >
          <DialogHeader>
            <DialogTitle>Edit {resourceLabel.title} tags</DialogTitle>
            <DialogDescription>
              Replace the tags associated with this {resourceLabel.label}.
            </DialogDescription>
          </DialogHeader>
          <form className="min-h-0 space-y-4 overflow-hidden" onSubmit={submit}>
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-3">
                <span className="text-sm font-medium">Tags</span>
                <span className="text-xs text-muted-foreground">
                  {draft.length} configured
                </span>
              </div>
              <p className="text-xs text-muted-foreground">
                Carriage returns are shown as <code>\r</code>; literal
                backslashes are shown as <code>\\</code>. The Networking service
                applies any cloud-specific tag count limit.
              </p>
              <div className="max-h-[50vh] space-y-2 overflow-y-auto pr-1">
                {draft.map((tag, index) => (
                  <div
                    className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-2"
                    key={tag.id}
                  >
                    <Textarea
                      ref={(element) => {
                        if (!element) return;
                        const fields = draftFields.current;
                        fields.set(tag.id, element);
                        return () => {
                          fields.delete(tag.id);
                        };
                      }}
                      aria-label={`Tag ${index + 1}`}
                      value={tag.value}
                      disabled={pending}
                      onChange={(event) => {
                        if (submissionInFlight.current) return;
                        setError(null);
                        setDraft((current) =>
                          current.map((entry) =>
                            entry.id === tag.id
                              ? { ...entry, value: event.target.value }
                              : entry,
                          ),
                        );
                      }}
                      placeholder="environment:production"
                      rows={2}
                      className="font-mono"
                      autoFocus={index === 0}
                    />
                    <Button
                      type="button"
                      size="icon-sm"
                      variant="ghost"
                      tone="danger"
                      aria-label={`Remove tag ${index + 1}`}
                      disabled={pending}
                      onClick={() => removeTag(index)}
                    >
                      <Trash2 className="size-4" />
                    </Button>
                  </div>
                ))}
                {draft.length === 0 ? (
                  <div className="rounded-md border border-dashed px-4 py-6 text-sm text-muted-foreground">
                    No tags are configured.
                  </div>
                ) : null}
              </div>
              <Button
                ref={addTagButton}
                type="button"
                variant="outline"
                size="sm"
                disabled={pending}
                onClick={addTag}
              >
                <Plus className="size-4" />
                Add tag
              </Button>
            </div>
            {!parsed.ok ? <MutationAlert>{parsed.error}</MutationAlert> : null}
            {error ? <MutationAlert>{error}</MutationAlert> : null}
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                disabled={pending}
                onClick={() => {
                  if (!submissionInFlight.current) setOpen(false);
                }}
              >
                Cancel
              </Button>
              <Button type="submit" loading={pending} disabled={!changed}>
                Save tags
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </section>
  );
}
