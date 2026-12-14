import { Skeleton } from "@/components/ui/skeleton";

export function QuotaSkeleton() {
  return (
    <div className="space-y-8" aria-label="Loading project quotas">
      <section className="space-y-3">
        <Skeleton className="h-5 w-28" />
        <Skeleton className="h-24 md:h-14" />
        <Skeleton className="h-96" />
      </section>
      <section className="space-y-3">
        <Skeleton className="h-5 w-40" />
        <Skeleton className="h-48" />
      </section>
    </div>
  );
}
