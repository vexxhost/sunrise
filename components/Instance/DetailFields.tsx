import type { ReactNode, Ref } from "react";
import { FadedText } from "@/components/FadedText";
import { cn } from "@/lib/utils";

interface DetailSectionProps {
  id?: string;
  title: string;
  headingRef?: Ref<HTMLHeadingElement>;
  children: ReactNode;
  actions?: ReactNode;
}

interface DetailFieldProps {
  label: string;
  children?: ReactNode;
  className?: string;
  wrapLabel?: boolean;
}

export function DetailSection({
  id,
  title,
  headingRef,
  children,
  actions,
}: DetailSectionProps) {
  const heading = (
    <h2
      ref={headingRef}
      tabIndex={headingRef ? -1 : undefined}
      className="text-sm font-semibold"
    >
      {title}
    </h2>
  );

  return (
    <section id={id} className={cn("space-y-3", id && "scroll-mt-24")}>
      {actions ? (
        <div className="flex flex-wrap items-center justify-between gap-2">
          {heading}
          {actions}
        </div>
      ) : (
        heading
      )}
      <div className="overflow-visible rounded-md border">{children}</div>
    </section>
  );
}

export function DetailField({
  label,
  children,
  className,
  wrapLabel,
}: DetailFieldProps) {
  return (
    <div className="grid gap-1 border-b px-3 py-2 text-sm last:border-b-0 sm:grid-cols-[12rem_1fr] sm:gap-4">
      <div className="min-w-0 text-muted-foreground">
        {wrapLabel ? (
          <span className="wrap-anywhere">{label}</span>
        ) : (
          <FadedText value={label} />
        )}
      </div>
      <div
        className={cn(
          "min-w-0 break-words [overflow-wrap:anywhere]",
          className,
        )}
      >
        {children ?? "-"}
      </div>
    </div>
  );
}
