import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";

export function ConsoleUnavailable({ message }: { message: string }) {
  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col items-start justify-center gap-3 p-6">
      <h1 className="text-lg font-semibold">Console unavailable</h1>
      <p className="text-sm text-muted-foreground wrap-anywhere">{message}</p>
      <Link href="/compute/instances" className={buttonVariants({ variant: "outline" })}>
        <ArrowLeft /> Back to instances
      </Link>
    </main>
  );
}
