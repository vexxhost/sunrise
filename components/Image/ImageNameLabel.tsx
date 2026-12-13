import { FadedText } from "@/components/FadedText";
import { OsIcon } from "@/components/icons/OsIcon";
import { cn } from "@/lib/utils";

export function ImageNameLabel({
  name,
  osLabel,
  osSlug,
  osText,
  className,
}: {
  name: string;
  osLabel: string;
  osSlug: string;
  osText?: string;
  className?: string;
}) {
  return (
    <div
      className={cn("flex min-w-0 max-w-full flex-col gap-0.5", className)}
      title={`${name}\n${osLabel}`}
    >
      <FadedText value={name} className="in-data-[layout=compact]:hidden" />
      <span className="hidden whitespace-normal wrap-anywhere in-data-[layout=compact]:block">
        <span className="in-data-[compact-preview=true]:line-clamp-3">
          {name}
        </span>
      </span>
      <span className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
        <OsIcon className="size-3.5 shrink-0" decorative slug={osSlug} />
        {osText ? (
          <span className="block min-w-0 truncate in-data-[layout=compact]:whitespace-normal in-data-[layout=compact]:wrap-anywhere">
            {osText}
          </span>
        ) : null}
      </span>
    </div>
  );
}
