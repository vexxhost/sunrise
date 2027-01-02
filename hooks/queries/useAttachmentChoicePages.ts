"use client";

import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type { MutationScope } from "@/lib/mutations";
import { listCinderVolumePage } from "@/lib/openstack/cinder-volume-inventory-actions";
import { listNovaAttachmentInstancePage } from "@/lib/openstack/nova-server-page-actions";

type ChoicePage<Row> = { rows: Row[]; nextCursor: string | null };
type ChoiceScope = { projectId: string; regionId: string };
type ChoiceDraft<Row> = {
  key: string;
  cursors: string[];
  selection?: { row: Row; cursor: string | null };
};
type Options<Row> = {
  scope: Partial<MutationScope>;
  enabled: boolean;
  isEligible: (row: Row) => boolean;
};

async function loadVolumes(scope: ChoiceScope, cursor: string | null) {
  const result = await listCinderVolumePage(scope, cursor);
  if (!result.ok) throw new Error(result.error.message);
  return { rows: result.data.volumes, nextCursor: result.data.nextCursor };
}

async function loadInstances(scope: ChoiceScope, cursor: string | null) {
  const page = await listNovaAttachmentInstancePage(
    scope.regionId,
    scope.projectId,
    cursor ?? undefined,
  );
  if (!page) throw new Error("Could not load instances.");
  return { rows: page.servers, nextCursor: page.nextCursor };
}

function useAttachmentChoicePages<Row extends { id: string }>({
  scope: { projectId, regionId },
  enabled,
  isEligible,
  inventory,
  loadPage,
}: Options<Row> & {
  inventory: "volumes" | "servers";
  loadPage: (
    scope: ChoiceScope,
    cursor: string | null,
  ) => Promise<ChoicePage<Row>>;
}) {
  const key = JSON.stringify([regionId, projectId, inventory]);
  const [saved, setSaved] = useState<ChoiceDraft<Row>>({ key, cursors: [] });
  const draft: ChoiceDraft<Row> =
    saved.key === key ? saved : { key, cursors: [] };
  const cursor = draft.cursors.at(-1) ?? null;
  const query = useQuery({
    queryKey: [regionId, projectId, inventory, "attachment-picker", cursor],
    queryFn: () =>
      loadPage({ projectId: projectId!, regionId: regionId! }, cursor),
    enabled: enabled && Boolean(regionId && projectId),
    retry: false,
    staleTime: 0,
  });
  const choices = query.isSuccess ? query.data.rows.filter(isEligible) : [];
  const next = query.isSuccess ? query.data.nextCursor : null;
  const hasNext = Boolean(next && !draft.cursors.includes(next));
  const canNext = hasNext && !query.isFetching;
  const { selection } = draft;
  const currentRow = query.data?.rows.find(
    ({ id }) => id === selection?.row.id,
  );
  // Keep the choice when paging, but use newer data whenever its page is read again.
  const reviewedRow =
    currentRow ?? (selection?.cursor !== cursor ? selection?.row : undefined);
  const selected =
    reviewedRow && isEligible(reviewedRow) ? reviewedRow : undefined;

  return {
    choices,
    selected,
    labelRow: selected ?? selection?.row,
    selectionUnavailable: Boolean(selection && !selected && query.isSuccess),
    ready: query.isSuccess && !query.isFetching,
    loading: query.isPending || query.isFetching,
    failed: query.isError,
    pageNumber: draft.cursors.length + 1,
    hasNext,
    canNext,
    retry: () => void query.refetch(),
    previous: () => setSaved({ ...draft, cursors: draft.cursors.slice(0, -1) }),
    next: () => {
      if (canNext && next)
        setSaved({ ...draft, cursors: [...draft.cursors, next] });
    },
    select: (id: string) => {
      const row = choices.find((choice) => choice.id === id);
      if (row) setSaved({ ...draft, selection: { row, cursor } });
    },
    clearSelection: () => setSaved({ ...draft, selection: undefined }),
    reset: () => setSaved({ key, cursors: [] }),
  };
}

type AttachmentVolumeChoice = Awaited<
  ReturnType<typeof loadVolumes>
>["rows"][number];
type AttachmentInstanceChoice = Awaited<
  ReturnType<typeof loadInstances>
>["rows"][number];
export type AttachmentChoicePages<Row extends { id: string }> = ReturnType<
  typeof useAttachmentChoicePages<Row>
>;

export function useAttachmentVolumeChoices(
  options: Options<AttachmentVolumeChoice>,
) {
  return useAttachmentChoicePages({
    ...options,
    inventory: "volumes",
    loadPage: loadVolumes,
  });
}

export function useAttachmentInstanceChoices(
  options: Options<AttachmentInstanceChoice>,
) {
  return useAttachmentChoicePages({
    ...options,
    inventory: "servers",
    loadPage: loadInstances,
  });
}
