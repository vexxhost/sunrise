import { useId } from "react";
import Link from "next/link";
import { CircleAlert, ListChecks, ScrollText } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";
import { instanceTabHref, type InstanceLinkScope } from "@/lib/openstack/nova-instance-navigation";
import {
  formatUtcTimestamp,
  normalizeOpenStackTimestamp,
} from "@/lib/openstack/time";
import type { Server } from "@/types/openstack";

export function InstanceFault({
  server,
  onActivity = false,
  linkScope,
}: {
  server: Pick<Server, "id" | "status" | "fault">;
  onActivity?: boolean;
  linkScope?: InstanceLinkScope;
}) {
  const headingId = useId();
  if (server.status.toUpperCase() !== "ERROR") return null;

  const fault = server.fault;
  const message = typeof fault?.message === "string" ? fault.message.trim() : "";
  const code = typeof fault?.code === "number" && Number.isInteger(fault.code)
    ? fault.code
    : undefined;
  const occurredAt = typeof fault?.created === "string" &&
    Number.isFinite(Date.parse(normalizeOpenStackTimestamp(fault.created)))
    ? formatUtcTimestamp(fault.created)
    : undefined;
  const linkStyle = buttonVariants({ variant: "outline", size: "sm" });

  return (
    <section
      className="border-y border-destructive/40 bg-destructive/5 px-4 py-3"
      aria-labelledby={headingId}
    >
      <div className="flex items-start gap-3">
        <CircleAlert aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-destructive" />
        <div className="min-w-0 space-y-2">
          <h2 id={headingId} className="text-sm font-semibold text-destructive">
            Instance error
          </h2>
          <p className="whitespace-pre-line text-sm [overflow-wrap:anywhere]">
            {message || "Nova reported an error without additional details."}
          </p>
          {code !== undefined || occurredAt ? (
            <dl className="flex flex-wrap gap-x-4 gap-y-1 text-xs">
              {code !== undefined ? (
                <div className="flex gap-1">
                  <dt className="text-muted-foreground">Fault code</dt>
                  <dd className="font-mono">{code}</dd>
                </div>
              ) : null}
              {occurredAt ? (
                <div className="flex flex-wrap gap-1">
                  <dt className="text-muted-foreground">Reported</dt>
                  <dd>{occurredAt}</dd>
                </div>
              ) : null}
            </dl>
          ) : null}
          <div className="flex flex-wrap gap-2">
            {!onActivity ? (
              <Link className={linkStyle} href={instanceTabHref(server.id, "action-log", linkScope)} prefetch={false}>
                <ListChecks />
                View activity
              </Link>
            ) : null}
            <Link className={linkStyle} href={instanceTabHref(server.id, "log", linkScope)} prefetch={false}>
              <ScrollText />
              View system log
            </Link>
          </div>
        </div>
      </div>
    </section>
  );
}
