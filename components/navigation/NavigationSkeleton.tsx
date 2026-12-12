import { LayoutGrid, Search } from "lucide-react";
import { SunriseBrand } from "@/components/Brand/SunriseBrand";
import { Skeleton } from "@/components/ui/skeleton";
import { HeaderLayout } from "./HeaderLayout";

export function NavigationSkeleton() {
  return (
    <HeaderLayout
      loading
      leading={(
        <>
          <div className="flex max-[383px]:hidden"><SunriseBrand compact /></div>
          <div className="hidden h-6 w-px bg-border sm:block" />
          <span className="flex size-9 items-center justify-center text-muted-foreground">
            <LayoutGrid className="size-4" aria-hidden="true" />
          </span>
        </>
      )}
      search={(
        <>
          <span className="flex size-9 items-center justify-center text-muted-foreground xl:hidden">
            <Search className="size-4" aria-hidden="true" />
          </span>
          <div className="hidden h-9 w-full items-center gap-2 rounded-md border px-3 text-muted-foreground xl:flex">
            <Search className="size-4" aria-hidden="true" />
            <Skeleton className="h-3 w-44" />
          </div>
        </>
      )}
      controls={(
        <>
          <Skeleton className="size-9" />
          <Skeleton className="size-9" />
          <span aria-hidden="true" className="mx-1 hidden h-5 w-px shrink-0 bg-border sm:block" />
          <Skeleton className="size-9" />
          <Skeleton className="size-9" />
          <Skeleton className="size-9" />
        </>
      )}
    />
  );
}
