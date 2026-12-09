"use client";

import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  Check,
  ChevronLeft,
  ChevronRight,
  ChevronsUpDown,
  RefreshCw,
} from "lucide-react";
import { useCloudContext } from "@/components/cloud/CloudContext";
import { ImageSelectOption } from "@/components/Image/ImageSelectOption";
import { ResourceLink } from "@/components/resources/ResourceLink";
import { Button } from "@/components/ui/button";
import {
  Command,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { listGlanceImageChoices } from "@/lib/openstack/glance-image-picker-actions";
import {
  GLANCE_IMAGE_SEARCH_LIMIT,
  type GlanceImageChoice,
} from "@/lib/openstack/glance-image-picker";
import { novaDiskImageBlocker } from "@/lib/openstack/nova-image-source";
import { resourceDetailHref } from "@/lib/resource-detail-paths";
import { resourcePickerOwnerLabel } from "@/lib/resource-picker-identity";

export function GlanceImagePicker({
  id,
  projectId,
  regionId,
  value,
  onSelect,
  disabled,
  placeholder = "Choose an image",
}: {
  id: string;
  projectId?: string;
  regionId?: string;
  value: GlanceImageChoice | null;
  onSelect: (image: GlanceImageChoice) => void;
  disabled?: boolean;
  placeholder?: string;
}) {
  const { projects } = useCloudContext();
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [term, setTerm] = useState("");
  const [markers, setMarkers] = useState<string[]>([]);
  const normalizedSearch = search.trim();
  const settling = normalizedSearch !== term;
  useEffect(() => {
    if (!settling) return;
    const timer = setTimeout(() => {
      setMarkers([]);
      setTerm(normalizedSearch);
    }, 250);
    return () => clearTimeout(timer);
  }, [normalizedSearch, settling]);

  const marker = markers.at(-1) ?? null;
  const isScoped = Boolean(projectId && regionId);
  const catalog = useQuery({
    queryKey: [regionId, projectId, "glance-image-choices", term, marker],
    queryFn: () =>
      listGlanceImageChoices(
        { projectId: projectId!, regionId: regionId! },
        term,
        marker,
      ),
    enabled: open && isScoped && !disabled && !settling,
    retry: false,
  });
  const pending = settling || catalog.isPending;
  const page = !pending && !catalog.isError ? catalog.data : undefined;
  const next = page?.nextMarker;
  const repeatedMarker = Boolean(next && markers.includes(next));
  const matchedSnapshot =
    page?.images.length === 1 && page.images[0].source === "volume-snapshot"
      ? page.images[0]
      : null;

  const changeOpen = (nextOpen: boolean) => {
    setOpen(nextOpen);
    if (!nextOpen) {
      setSearch("");
      setTerm("");
      setMarkers([]);
    }
  };

  return (
    <Popover open={open} onOpenChange={changeOpen}>
      <PopoverTrigger asChild>
        <Button
          aria-expanded={open}
          className="h-auto min-h-14 w-full justify-between gap-2 px-3 py-2 text-left font-normal"
          disabled={disabled || !isScoped}
          id={id}
          role="combobox"
          type="button"
          variant="outline"
        >
          {value ? (
            <ImageSelectOption
              image={value}
              ownerLabel={resourcePickerOwnerLabel(value.owner, projects)}
              source={value.source}
            />
          ) : (
            <span className="text-muted-foreground">{placeholder}</span>
          )}
          <ChevronsUpDown className="size-4 shrink-0 text-muted-foreground" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        className="w-[var(--radix-popover-trigger-width)] max-w-[calc(100vw-2rem)] p-0"
      >
        <Command shouldFilter={false}>
          <CommandInput
            aria-label="Search images"
            maxLength={GLANCE_IMAGE_SEARCH_LIMIT}
            onValueChange={setSearch}
            placeholder="Search image names or UUIDs..."
            value={search}
          />
          <CommandList className="overscroll-contain">
            {page?.images.map((image) => (
              <CommandItem
                className="items-start gap-3 py-2 data-[disabled=true]:opacity-100"
                disabled={Boolean(novaDiskImageBlocker(image.source))}
                key={image.id}
                value={image.id}
                onSelect={() => {
                  onSelect(image);
                  changeOpen(false);
                }}
              >
                <ImageSelectOption
                  image={image}
                  ownerLabel={resourcePickerOwnerLabel(image.owner, projects)}
                  source={image.source}
                />
                {value?.id === image.id ? (
                  <Check
                    className="mt-2 size-4 shrink-0"
                    aria-label="Selected image"
                  />
                ) : null}
              </CommandItem>
            ))}
          </CommandList>
        </Command>
        {matchedSnapshot ? (
          <div className="border-t px-3 py-2 text-sm">
            <ResourceLink
              href={resourceDetailHref("image", matchedSnapshot.id)}
              className="underline underline-offset-4"
            >
              View snapshot image
            </ResourceLink>
          </div>
        ) : null}
        {pending ||
        catalog.isError ||
        repeatedMarker ||
        page?.images.length === 0 ? (
          <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-3 text-sm text-muted-foreground">
            <p role="status">
              {pending
                ? "Loading images..."
                : catalog.isError
                  ? "Unable to load images."
                  : repeatedMarker
                    ? "More images are unavailable."
                    : next || markers.length
                      ? "No images match on this page."
                      : "No images found."}
            </p>
            {catalog.isError && !settling ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                loading={catalog.isFetching}
                onClick={() => void catalog.refetch()}
              >
                <RefreshCw className="size-4" />
                Retry
              </Button>
            ) : null}
          </div>
        ) : null}
        {markers.length || next ? (
          <div className="flex items-center justify-between gap-2 border-t px-3 py-2">
            <Button
              type="button"
              size="icon-sm"
              variant="outline"
              aria-label="Previous image page"
              title="Previous image page"
              disabled={!markers.length || settling}
              onClick={() => setMarkers((current) => current.slice(0, -1))}
            >
              <ChevronLeft />
            </Button>
            <span className="text-sm text-muted-foreground">
              Page {markers.length + 1}
            </span>
            <Button
              type="button"
              size="icon-sm"
              variant="outline"
              aria-label="Next image page"
              title="Next image page"
              disabled={!next || repeatedMarker}
              onClick={() =>
                next && setMarkers((current) => [...current, next])
              }
            >
              <ChevronRight />
            </Button>
          </div>
        ) : null}
      </PopoverContent>
    </Popover>
  );
}
