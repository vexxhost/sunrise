import Link from "next/link";

import { cn } from "@/lib/utils";

const views = [
  { view: "owned", label: "Networks", href: "/networking/networks" },
  { view: "shared", label: "Shared networks", href: "/networking/networks/shared" },
] as const;

export function NetworkViewNav({ current }: { current: (typeof views)[number]["view"] }) {
  return (
    <nav aria-label="Network views" className="mb-4 flex gap-4 border-b">
      {views.map(({ view, label, href }) => (
        <Link
          key={view}
          href={href}
          prefetch={false}
          aria-current={current === view ? "page" : undefined}
          className={cn(
            "-mb-px inline-flex min-h-10 items-center border-b-2 px-2 text-sm font-medium",
            current === view
              ? "border-foreground text-foreground"
              : "border-transparent text-muted-foreground hover:text-foreground",
          )}
        >
          {label}
        </Link>
      ))}
    </nav>
  );
}
