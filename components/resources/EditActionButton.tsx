"use client";

import * as React from "react";
import { Pencil } from "lucide-react";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";

type EditActionButtonProps = Omit<
  React.ComponentProps<typeof Button>,
  "children" | "size" | "variant"
> & {
  compact?: boolean;
  iconOnlyOnMobile?: boolean;
  label?: string;
  showTooltip?: boolean;
};

export function EditActionButton({
  compact = false,
  iconOnlyOnMobile = false,
  label = "Edit",
  showTooltip = true,
  className,
  ...props
}: EditActionButtonProps) {
  const button = (
    <Button
      {...props}
      aria-label={props["aria-label"] ?? label}
      className={cn(
        iconOnlyOnMobile && !compact && "sm:w-auto sm:px-4",
        className,
      )}
      title={props.title ?? (iconOnlyOnMobile ? label : undefined)}
      size={compact ? "icon-sm" : iconOnlyOnMobile ? "icon-lg" : "default"}
      variant={compact ? "ghost" : "outline"}
    >
      <Pencil className="size-4" aria-hidden="true" />
      {compact ? (
        <span className="sr-only">{label}</span>
      ) : iconOnlyOnMobile ? (
        <span className="hidden sm:inline">Edit</span>
      ) : (
        "Edit"
      )}
    </Button>
  );

  if (!compact) return button;

  return (
    <Tooltip>
      <TooltipTrigger asChild>{button}</TooltipTrigger>
      {showTooltip ? <TooltipContent>{label}</TooltipContent> : null}
    </Tooltip>
  );
}
