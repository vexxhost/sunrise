"use client";

import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type { MutationScope } from "@/lib/mutations";
import { parseAttachmentPickerSearch } from "@/lib/openstack/attachment-picker-search";
import { getCinderVolumeAttachmentChoice, listCinderVolumePage } from "@/lib/openstack/cinder-volume-inventory-actions";
import { listNovaAttachmentInstancePage } from "@/lib/openstack/nova-server-page-actions";

type ChoicePage<Row> = { rows: Row[]; nextCursor: string | null };
type ChoiceScope = { projectId: string; regionId: string };
type ChoiceDraft<Row> = {
  key: string;
  cursors: string[];
  input: string;
  search: string;
  selection?: { row: Row; cursor: string | null; search: string };
};
type Options<Row> = {
  scope: Partial<MutationScope>;
  enabled: boolean;
  isEligible: (row: Row) => boolean;
};

async function loadVolumes(scope: ChoiceScope, cursor: string | null, search: string) {
  const lookup = parseAttachmentPickerSearch(search);
  if (!lookup) throw new Error("Invalid volume lookup.");
  const result = lookup.kind === "id"
    ? await getCinderVolumeAttachmentChoice(scope, lookup.value)
    : await listCinderVolumePage(scope, cursor, lookup.kind === "name" ? { name: lookup.value } : {});
  if (!result.ok) throw new Error(result.error.message);
  return { rows: result.data.volumes, nextCursor: result.data.nextCursor };
}

async function loadInstances(scope: ChoiceScope, cursor: string | null, search: string) {
  const page = await listNovaAttachmentInstancePage(
    scope.regionId,
    scope.projectId,
    cursor ?? undefined,
    search,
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
    search: string,
  ) => Promise<ChoicePage<Row>>;
}) {
  const key = JSON.stringify([regionId, projectId, inventory]);
  const initialDraft: ChoiceDraft<Row> = { key, cursors: [], input: "", search: "" };
  const [saved, setSaved] = useState<ChoiceDraft<Row>>(initialDraft);
  const draft = saved.key === key ? saved : initialDraft;
  const { input, search, selection } = draft;
  const lookup = parseAttachmentPickerSearch(input);
  const cursor = draft.cursors.at(-1) ?? null;
  const query = useQuery({
    queryKey: [regionId, projectId, inventory, "attachment-picker", search, cursor],
    queryFn: () =>
      loadPage({ projectId: projectId!, regionId: regionId! }, cursor, search),
    enabled: enabled && Boolean(regionId && projectId),
    retry: false,
    staleTime: 0,
  });
  const choices = query.isSuccess ? query.data.rows.filter(isEligible) : [];
  const next = query.isSuccess ? query.data.nextCursor : null;
  const hasNext = Boolean(next && !draft.cursors.includes(next));
  const canNext = hasNext && !query.isFetching;
  const currentRow = query.data?.rows.find(
    ({ id }) => id === selection?.row.id,
  );
  const reviewingSelection = selection && (
    (selection.cursor === cursor && selection.search === search) ||
    selection.row.id.toLowerCase() === search
  );
  // An exact ID read can confirm absence; an unrelated results page cannot.
  const reviewedRow =
    currentRow ?? (reviewingSelection ? undefined : selection?.row);
  const selected =
    reviewedRow && isEligible(reviewedRow) ? reviewedRow : undefined;
  const selectionUnavailable = Boolean(selection && !selected && query.isSuccess);
  const retainedSelection = selectionUnavailable ? undefined : selection;

  return {
    choices,
    input,
    search,
    canSearch: Boolean(lookup?.value && (lookup.value !== search || cursor)),
    changeSearch: (input: string) => setSaved({ ...draft, input }),
    applySearch: () => {
      if (lookup?.value)
        setSaved({ ...draft, search: lookup.value, cursors: [], selection: retainedSelection });
    },
    clearSearch: () => setSaved({ ...draft, input: "", search: "", cursors: [], selection: retainedSelection }),
    selected,
    labelRow: selected ?? selection?.row,
    selectionUnavailable,
    ready: query.isSuccess && !query.isFetching,
    loading: query.isPending || query.isFetching,
    failed: query.isError,
    pageNumber: draft.cursors.length + 1,
    hasNext,
    canNext,
    retry: () => void query.refetch(),
    previous: () => setSaved({ ...draft, cursors: draft.cursors.slice(0, -1), selection: retainedSelection }),
    next: () => {
      if (canNext && next)
        setSaved({ ...draft, cursors: [...draft.cursors, next], selection: retainedSelection });
    },
    select: (id: string) => {
      const row = choices.find((choice) => choice.id === id);
      if (row) setSaved({ ...draft, selection: { row, cursor, search } });
    },
    clearSelection: () => setSaved({ ...draft, selection: undefined }),
    reset: () => setSaved(initialDraft),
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
