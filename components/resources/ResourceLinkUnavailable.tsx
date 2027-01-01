import { ArrowLeft } from "lucide-react";
import Link from "next/link";

import { buttonVariants } from "@/components/ui/button";

export function ResourceLinkUnavailable({
  title,
  message,
  backHref,
  backLabel,
}: {
  title: string;
  message: string;
  backHref: string;
  backLabel: string;
}) {
  return (
    <section className="space-y-3">
      <h1 className="text-2xl font-semibold">{title}</h1>
      <p className="text-sm text-muted-foreground">{message}</p>
      <Link
        href={backHref}
        prefetch={false}
        className={buttonVariants({ variant: "outline" })}
      >
        <ArrowLeft /> {backLabel}
      </Link>
    </section>
  );
}
