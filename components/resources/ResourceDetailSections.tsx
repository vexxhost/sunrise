import { ChevronDown } from "lucide-react";
import { useId, type ReactNode } from "react";
import { CopyButton } from "@/components/ui/copy-button";

export function ResourceDetailId({ id, label }: { id: string; label: string }) {
  return (
    <div className="flex min-w-0 items-center gap-1">
      <span className="min-w-0 font-mono text-xs text-muted-foreground wrap-anywhere">
        {id}
      </span>
      <CopyButton
        size="icon-xs"
        value={id}
        label={label}
        className="shrink-0"
      />
    </div>
  );
}

export function ResourceDetailSummary({ children }: { children: ReactNode }) {
  const heading = useId();
  return (
    <section aria-labelledby={heading} className="space-y-3">
      <h2 id={heading} className="text-sm font-semibold">
        Summary
      </h2>
      <div className="space-y-4 border-y px-1 py-4">{children}</div>
    </section>
  );
}

export function ResourceDetailFact({
  label,
  children,
  detail,
}: {
  label: string;
  children?: ReactNode;
  detail?: ReactNode;
}) {
  return (
    <div className="min-w-0">
      <dt className="text-xs font-medium text-muted-foreground">{label}</dt>
      <dd className="mt-1 text-sm wrap-anywhere">
        {children === "" ? "-" : (children ?? "-")}
        {detail != null ? (
          <div className="mt-1 text-xs text-muted-foreground">{detail}</div>
        ) : null}
      </dd>
    </div>
  );
}

export function ResourceDiagnostics({
  children,
  initiallyOpen,
  label = "Diagnostics",
  onOpenChange,
}: {
  children: ReactNode;
  initiallyOpen?: boolean;
  label?: string;
  onOpenChange?: (open: boolean) => void;
}) {
  return (
    <details
      open={initiallyOpen}
      className="group border-y"
      onToggle={
        onOpenChange
          ? (event) => onOpenChange(event.currentTarget.open)
          : undefined
      }
    >
      <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 px-1 py-2 text-sm font-semibold hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
        <ChevronDown
          aria-hidden="true"
          className="size-4 shrink-0 group-open:rotate-180"
        />
        {label}
      </summary>
      <div className="min-w-0 space-y-5 border-t py-4">{children}</div>
    </details>
  );
}

export function ResourceDiagnosticSection({
  title,
  fields,
  showEmptyValues = false,
  action,
  emptyMessage,
}: {
  title: string;
  fields: { label: string; value: unknown; copy?: boolean }[];
  showEmptyValues?: boolean;
  action?: ReactNode;
  emptyMessage?: string;
}) {
  const visible = fields.filter(
    ({ value }) => value != null && (showEmptyValues || value !== ""),
  );
  if (!visible.length && !emptyMessage) return null;

  return (
    <section className="min-w-0 space-y-2">
      {action ? (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-semibold">{title}</h3>
          {action}
        </div>
      ) : (
        <h3 className="text-sm font-semibold">{title}</h3>
      )}
      {visible.length ? (
        <dl className="divide-y border-y">
          {visible.map(({ label, value, copy }) => (
            <div
              className="grid gap-1 px-2 py-2 text-sm sm:grid-cols-[minmax(0,12rem)_minmax(0,1fr)] sm:gap-4"
              key={label}
            >
              <dt className="text-muted-foreground wrap-anywhere">{label}</dt>
              <dd className="min-w-0 wrap-anywhere">
                {value === "" ? (
                  <span className="text-muted-foreground">Empty value</span>
                ) : typeof value === "object" ? (
                  <pre className="whitespace-pre-wrap wrap-anywhere text-xs">
                    {JSON.stringify(value, null, 2)}
                  </pre>
                ) : copy && typeof value === "string" ? (
                  <ResourceDetailId
                    id={value}
                    label={`Copy ${label[0].toLowerCase()}${label.slice(1)}`}
                  />
                ) : typeof value === "boolean" ? (
                  value ? (
                    "Yes"
                  ) : (
                    "No"
                  )
                ) : (
                  String(value)
                )}
              </dd>
            </div>
          ))}
        </dl>
      ) : (
        <p className="text-sm text-muted-foreground">{emptyMessage}</p>
      )}
    </section>
  );
}
