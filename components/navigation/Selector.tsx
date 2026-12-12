"use client";

import { useTransition } from "react";
import type { LucideIcon } from "lucide-react";
import { DropdownMenu, DropdownMenuRadioGroup, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { HeaderControl, HeaderDropdown, HeaderDropdownLabel, HeaderMenuOption } from "./HeaderMenu";

interface SelectorProps<T> {
  items: T[];
  selectedItem: T;
  label: string;
  icon: LucideIcon;
  itemLabel: (item: T) => string;
  onSelect: (itemId: string) => Promise<void>;
  className?: string;
}

export function Selector<T extends { id: string }>({
  items, selectedItem, label, icon: Icon, itemLabel, onSelect, className,
}: SelectorProps<T>) {
  const [isPending, startTransition] = useTransition();
  const triggerLabel = `${label}: ${itemLabel(selectedItem)}`;

  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <HeaderControl loading={isPending} aria-label={triggerLabel} title={triggerLabel}>
          <Icon className="size-4" aria-hidden="true" />
        </HeaderControl>
      </DropdownMenuTrigger>
      <HeaderDropdown aria-label={label} className={className}>
        <HeaderDropdownLabel>{label}</HeaderDropdownLabel>
        <DropdownMenuRadioGroup
          className="pt-1"
          value={selectedItem.id}
          onValueChange={(id) => {
            if (id !== selectedItem.id) startTransition(() => onSelect(id));
          }}
        >
          {items.map((item) => (
            <HeaderMenuOption key={item.id} value={item.id} textValue={itemLabel(item)}>
              <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{itemLabel(item)}</span>
            </HeaderMenuOption>
          ))}
        </DropdownMenuRadioGroup>
      </HeaderDropdown>
    </DropdownMenu>
  );
}
