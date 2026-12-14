"use client";

import { Plus, Trash2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { ExtraDhcpOptionInput } from "@/lib/openstack/neutron-extra-dhcp-options";
import { usePortFieldRows } from "./usePortFieldRows";

interface ExtraDhcpOptionsFieldsProps {
  disabled: boolean;
  idPrefix: string;
  onValueChange: (value: ExtraDhcpOptionInput[]) => void;
  value: ExtraDhcpOptionInput[];
}

export function ExtraDhcpOptionsFields({
  disabled,
  idPrefix,
  onValueChange,
  value,
}: ExtraDhcpOptionsFieldsProps) {
  const { sectionRef, addButtonRef, addRow, removeRow } = usePortFieldRows(
    value,
    onValueChange,
  );
  const headingId = `${idPrefix}-extra-dhcp-options`;
  const updateOption = <Field extends keyof ExtraDhcpOptionInput>(
    index: number,
    field: Field,
    nextValue: ExtraDhcpOptionInput[Field],
  ) => {
    onValueChange(
      value.map((option, optionIndex) =>
        optionIndex === index ? { ...option, [field]: nextValue } : option,
      ),
    );
  };

  return (
    <section
      ref={sectionRef}
      aria-labelledby={headingId}
      className="@container/dhcp-options min-w-0 space-y-3 sm:col-span-2"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 id={headingId} className="text-sm font-medium">
            Extra DHCP options
          </h3>
          <p className="mt-0.5 text-xs text-muted-foreground">
            Supply DHCP options to clients using this port. Option names and
            accepted values depend on the cloud DHCP implementation.
          </p>
        </div>
        <Button
          ref={addButtonRef}
          className="scroll-my-3"
          type="button"
          size="sm"
          variant="outline"
          disabled={disabled}
          onClick={() => addRow({ ipVersion: 4, optName: "", optValue: "" })}
        >
          <Plus className="size-4" />
          Add option
        </Button>
      </div>

      {value.length ? (
        <div className="space-y-3">
          {value.map((option, index) => (
            <fieldset
              key={`${idPrefix}-dhcp-option-${index}`}
              aria-label={`DHCP option ${index + 1}`}
              className="grid min-w-0 items-start gap-2 border-b pb-3 last:border-b-0 last:pb-0 @min-[32rem]/dhcp-options:grid-cols-[6rem_minmax(0,1fr)_minmax(0,1.5fr)_auto] @min-[32rem]/dhcp-options:gap-x-3"
            >
              <div className="min-w-0 space-y-1.5">
                <Label
                  className="leading-5"
                  htmlFor={`${idPrefix}-dhcp-version-${index}`}
                >
                  IP version
                </Label>
                <Select
                  value={String(option.ipVersion)}
                  disabled={disabled}
                  onValueChange={(nextValue) =>
                    updateOption(index, "ipVersion", nextValue === "6" ? 6 : 4)
                  }
                >
                  <SelectTrigger
                    className="w-full"
                    id={`${idPrefix}-dhcp-version-${index}`}
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="4">IPv4</SelectItem>
                    <SelectItem value="6">IPv6</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="min-w-0 space-y-1.5">
                <Label
                  className="leading-5"
                  htmlFor={`${idPrefix}-dhcp-name-${index}`}
                >
                  Option name
                </Label>
                <Input
                  className="scroll-my-3"
                  data-port-row-focus=""
                  id={`${idPrefix}-dhcp-name-${index}`}
                  required
                  maxLength={64}
                  placeholder="bootfile-name"
                  value={option.optName}
                  disabled={disabled}
                  onChange={(event) =>
                    updateOption(index, "optName", event.target.value)
                  }
                />
              </div>
              <div className="min-w-0 space-y-1.5">
                <Label
                  className="leading-5"
                  htmlFor={`${idPrefix}-dhcp-value-${index}`}
                >
                  Option value
                </Label>
                <Input
                  id={`${idPrefix}-dhcp-value-${index}`}
                  required={
                    option.optName.trim() !== "router" &&
                    option.optName.trim() !== "classless-static-route"
                  }
                  maxLength={255}
                  placeholder="pxelinux.0"
                  value={option.optValue}
                  disabled={disabled}
                  onChange={(event) =>
                    updateOption(index, "optValue", event.target.value)
                  }
                />
              </div>
              <Button
                type="button"
                size="icon"
                variant="ghost"
                className="justify-self-end @min-[32rem]/dhcp-options:mt-6.5"
                aria-label={`Remove DHCP option ${index + 1}`}
                disabled={disabled}
                onClick={() => removeRow(index)}
                tone="danger"
              >
                <Trash2 className="size-4" />
              </Button>
            </fieldset>
          ))}
          <p className="text-xs text-muted-foreground">
            An empty value is valid only for the router and
            classless-static-route options.
          </p>
        </div>
      ) : null}
    </section>
  );
}
