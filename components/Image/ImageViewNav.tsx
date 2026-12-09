import Link from "next/link";

import { cn } from "@/lib/utils";

const imageViews = [
  { view: "images", label: "Images", href: "/compute/images" },
  {
    view: "incoming-shares",
    label: "Incoming shares",
    href: "/compute/images/incoming-shares",
  },
] as const;

export function ImageViewNav({
  current,
}: {
  current: (typeof imageViews)[number]["view"];
}) {
  return (
    <nav aria-label="Image views" className="mb-4 flex gap-4 border-b">
      {imageViews.map(({ view, label, href }) => (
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
