import type { ReactNode } from "react";

export function HeaderLayout({ leading, search, controls, loading }: {
  leading: ReactNode;
  search: ReactNode;
  controls: ReactNode;
  loading?: boolean;
}) {
  return (
    <header aria-label={loading ? "Loading cloud navigation" : undefined} className="sticky top-0 z-50 w-full border-b bg-surface/95 backdrop-blur supports-[backdrop-filter]:bg-surface/85">
      <div className="grid h-14 w-full grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-2 px-3 sm:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] sm:px-4 lg:px-6 xl:grid-cols-[minmax(0,1fr)_minmax(18rem,20rem)_minmax(0,1fr)] 2xl:grid-cols-[minmax(0,1fr)_minmax(20rem,27rem)_minmax(0,1fr)]">
        <div className="flex min-w-0 items-center gap-1 justify-self-start sm:gap-3">{leading}</div>
        <div className="flex min-w-0 justify-center px-1 xl:w-full xl:px-2">{search}</div>
        <div className="flex min-w-0 items-center gap-1 justify-self-end">{controls}</div>
      </div>
    </header>
  );
}
