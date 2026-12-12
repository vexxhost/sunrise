"use client";

import Link from "next/link";
import { useState } from "react";
import {
  ArrowUpRight,
  ChevronRight,
  FolderKanban,
  IdCard,
  KeyRound,
  LogOut,
  MessageSquare,
  ShieldCheck,
  User,
} from "lucide-react";
import { useCloudContext } from "@/components/cloud/CloudContext";
import { useOperations } from "@/components/operations/OperationsProvider";
import { Popover, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import { HeaderControl, HeaderPopover, headerMenuRowClass, headerMenuTitleClass } from "./HeaderMenu";

export function UserMenu() {
  const { user, project, role, objectStorage, services } = useCloudContext();
  const { clearHistory } = useOperations();
  const [open, setOpen] = useState(false);
  const userName = user.name;
  if (!userName) {
    return null;
  }
  const openStackRoleNames = user.roles
    .map(({ name }) => name)
    .sort((left, right) => left.localeCompare(right));
  const openStackRoleCountLabel = `${openStackRoleNames.length} effective ${
    openStackRoleNames.length === 1 ? "role" : "roles"
  }`;

  const roleStatus =
    role.status === "active"
      ? "Active"
      : role.status === "authentication-required"
        ? "Sign-in required"
        : "Not available";
  const identityEnabled = services.some(({ id }) => id === "identity");

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <HeaderControl aria-label={`Account: ${userName}`} title={`Account: ${userName}`}>
          <User className="size-4" aria-hidden="true" />
        </HeaderControl>
      </PopoverTrigger>
      <HeaderPopover aria-label="Account" className="w-80">
        <div className="p-1">
          <div className="border-b px-2.5 py-2">
            <h2 className={headerMenuTitleClass}>Account</h2>
            <p className="text-xs text-muted-foreground [overflow-wrap:anywhere]">
              {userName}
            </p>
            <div className="mt-3 space-y-3 text-xs">
              <div className="flex items-start gap-2">
                <FolderKanban
                  className="mt-0.5 size-3.5 shrink-0 text-muted-foreground"
                  aria-hidden="true"
                />
                <div className="min-w-0">
                  <p className="text-muted-foreground">Project</p>
                  <p className="truncate" title={project.name}>
                    {project.name}
                  </p>
                </div>
              </div>
              <div className="flex items-start gap-2">
                <ShieldCheck
                  className="mt-0.5 size-3.5 shrink-0 text-muted-foreground"
                  aria-hidden="true"
                />
                <div className="min-w-0 flex-1">
                  <p className="text-muted-foreground">OpenStack access</p>
                  <p>Project scoped</p>
                  {openStackRoleNames.length > 0 ? (
                    <details className="group mt-1">
                      <summary className="flex cursor-pointer list-none items-center gap-1 text-muted-foreground transition-colors hover:text-foreground [&::-webkit-details-marker]:hidden">
                        <ChevronRight
                          className="size-3 shrink-0 transition-transform group-open:rotate-90"
                          aria-hidden="true"
                        />
                        <span>{openStackRoleCountLabel}</span>
                      </summary>
                      <ul className="mt-1.5 max-h-28 space-y-1 overflow-y-auto overscroll-contain border-l pl-3 pr-1 text-foreground">
                        {openStackRoleNames.map((roleName) => (
                          <li
                            key={roleName}
                            className="truncate"
                            title={roleName}
                          >
                            {roleName}
                          </li>
                        ))}
                      </ul>
                    </details>
                  ) : (
                    <p className="mt-1 text-muted-foreground">
                      No effective roles reported
                    </p>
                  )}
                </div>
              </div>
              {objectStorage.backend === "s3" ? (
                <div
                  className="flex items-start gap-2"
                  title={role.arn ?? role.message}
                >
                  <KeyRound
                    className="mt-0.5 size-3.5 shrink-0 text-muted-foreground"
                    aria-hidden="true"
                  />
                  <div className="min-w-0 flex-1">
                    <p className="text-muted-foreground">RGW IAM role</p>
                    <p className="block truncate">
                      {role.name ?? "Not mapped"}
                    </p>
                    <p className="mt-0.5 flex items-center gap-1.5 text-muted-foreground">
                      <span
                        className={cn(
                          "size-1.5 rounded-full",
                          role.status === "active"
                            ? "bg-status-success"
                            : role.status === "authentication-required"
                              ? "bg-status-warning"
                              : "bg-muted-foreground/50",
                        )}
                        aria-hidden="true"
                      />
                      {roleStatus}
                    </p>
                  </div>
                </div>
              ) : null}
            </div>
          </div>
          <ul className="pt-1">
            {identityEnabled ? (
              <li>
                <Link
                  href="/identity"
                  className={headerMenuRowClass}
                  onNavigate={() => setOpen(false)}
                >
                  <IdCard className="size-4 text-muted-foreground" aria-hidden="true" />
                  Identity
                </Link>
              </li>
            ) : null}
            <li>
              <a
                href="https://github.com/vexxhost/sunrise/issues/new"
                target="_blank"
                rel="noopener noreferrer"
                className={headerMenuRowClass}
                onClick={() => setOpen(false)}
                aria-label="Feedback (opens in a new tab)"
              >
                <MessageSquare className="size-4 text-muted-foreground" aria-hidden="true" />
                Feedback
                <ArrowUpRight className="ml-auto size-4 text-muted-foreground" aria-hidden="true" />
              </a>
            </li>
            <li className="mt-1 border-t pt-1">
              {/*
              Use a plain <a> (not next/link) so logout performs a full page
              navigation. Otherwise the App Router serves the cached RSC for
              "/" rendered before logout, and the user appears still signed in.
            */}
              <a
                href="/auth/logout"
                onClick={clearHistory}
                className={headerMenuRowClass}
              >
                <LogOut className="size-4 text-muted-foreground" aria-hidden="true" />
                Sign out
              </a>
            </li>
          </ul>
        </div>
      </HeaderPopover>
    </Popover>
  );
}
