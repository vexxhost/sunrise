"use client";

import { ItemIndicator, RadioItem } from "@radix-ui/react-dropdown-menu";
import { Check } from "lucide-react";
import type { ComponentProps } from "react";
import { Button } from "@/components/ui/button";
import { DropdownMenuContent, DropdownMenuLabel } from "@/components/ui/dropdown-menu";
import { PopoverContent } from "@/components/ui/popover";
import { cn } from "@/lib/utils";

export const headerMenuTitleClass = "text-sm font-semibold [overflow-wrap:anywhere]";
export const headerMenuRowClass = "flex min-h-9 w-full items-center gap-2.5 rounded-sm px-2.5 py-1.5 text-left text-sm outline-none focus-visible:bg-accent focus-visible:text-accent-foreground hover:bg-accent hover:text-accent-foreground";

const surface = "z-[60] max-w-[calc(100vw-1.5rem)] overflow-x-hidden overscroll-contain shadow-md data-[state=open]:animate-none! data-[state=closed]:animate-none!";

export function HeaderControl({ className, ...props }: ComponentProps<typeof Button>) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      className={cn("relative transition-colors motion-reduce:transition-none data-[state=open]:bg-accent data-[state=open]:text-accent-foreground", className)}
      {...props}
    />
  );
}

export function HeaderDropdown({ className, ...props }: ComponentProps<typeof DropdownMenuContent> & { "aria-label": string }) {
  return (
    <DropdownMenuContent
      align="end"
      sideOffset={6}
      collisionPadding={12}
      aria-labelledby={undefined}
      className={cn(surface, "w-56", className)}
      {...props}
    />
  );
}

export function HeaderPopover({ className, ...props }: ComponentProps<typeof PopoverContent>) {
  return (
    <PopoverContent
      align="end"
      sideOffset={6}
      collisionPadding={12}
      className={cn(surface, "max-h-(--radix-popover-content-available-height) overflow-y-auto p-0", className)}
      {...props}
    />
  );
}

export function HeaderDropdownLabel({ children }: { children: string }) {
  return <DropdownMenuLabel className={cn(headerMenuTitleClass, "border-b px-2.5 py-2")}>{children}</DropdownMenuLabel>;
}

export function HeaderMenuOption({ children, className, ...props }: ComponentProps<typeof RadioItem>) {
  return (
    <RadioItem
      className={cn(headerMenuRowClass, "cursor-default select-none focus:bg-accent focus:text-accent-foreground data-[state=checked]:bg-accent/65 data-[state=checked]:font-medium data-[state=checked]:focus:bg-accent", className)}
      {...props}
    >
      {children}
      <span className="ml-auto flex size-4 shrink-0 items-center justify-center" aria-hidden="true">
        <ItemIndicator><Check className="size-4" /></ItemIndicator>
      </span>
    </RadioItem>
  );
}
