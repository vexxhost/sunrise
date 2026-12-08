import Link from "next/link";

import { cn } from "@/lib/utils";

const shareViews = [
  { view: "shares", label: "Shares", href: "/shared-file-systems/shares" },
  {
    view: "recycle-bin",
    label: "Recycle bin",
    href: "/shared-file-systems/shares/recycle-bin",
  },
] as const;

export function ShareViewNav({
  current,
}: {
  current: (typeof shareViews)[number]["view"];
}) {
  return (
    <nav aria-label="Share views" className="mb-4 flex gap-4 border-b">
      {shareViews.map(({ view, label, href }) => (
        <Link
          key={view}
          href={href}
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
