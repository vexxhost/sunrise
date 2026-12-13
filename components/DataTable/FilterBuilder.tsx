"use client";

import { useEffect, useMemo, useRef, useState, type Ref } from "react";
import { Filter as FilterIcon } from "lucide-react";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { Button } from "@/components/ui/button";
import {
  createTableFilter,
  MAX_TABLE_FILTERS,
  MAX_TABLE_FILTER_VALUE_LENGTH,
  tableFilterOptions,
  type TableFilter,
  type TableFilterField,
} from "@/lib/data-table-filters";

type BuilderStep =
  | { kind: "field" }
  | { kind: "operator"; field: TableFilterField }
  | { kind: "value"; field: TableFilterField; operator: string };

export function FilterBuilder({
  fields,
  filters,
  getValues,
  onFiltersChange,
  triggerRef,
  label = "Filter",
}: {
  fields: TableFilterField[];
  filters: TableFilter[];
  getValues: (field: TableFilterField) => string[];
  onFiltersChange: (filters: TableFilter[]) => void;
  triggerRef: Ref<HTMLButtonElement>;
  label?: string;
}) {
  const [open, setOpen] = useState(false);
  const [step, setStep] = useState<BuilderStep>({ kind: "field" });
  const [input, setInput] = useState("");
  const commandInput = useRef<HTMLInputElement>(null);
  const activeField = open && step.kind === "value" ? step.field : undefined;
  const columnValues = useMemo(
    () => (activeField ? getValues(activeField) : []),
    [activeField, getValues],
  );

  function close() {
    setOpen(false);
    setStep({ kind: "field" });
    setInput("");
  }

  function addFilter(value: string) {
    if (step.kind !== "value" || filters.length >= MAX_TABLE_FILTERS) return;
    const filter = createTableFilter(step.field, step.operator, value);
    if (!filter) return;
    if (!filters.some(({ id }) => id === filter.id))
      onFiltersChange([...filters, filter]);
    close();
  }

  useEffect(() => {
    if (open) commandInput.current?.focus();
  }, [open, step.kind]);

  const search = input.trim().toLowerCase();
  const values =
    step.kind === "value"
      ? columnValues
          .filter(
            (value) =>
              value.toLowerCase().includes(search) &&
              createTableFilter(step.field, step.operator, value),
          )
          .slice(0, 10)
      : [];
  const allowCustom =
    step.kind === "value" &&
    createTableFilter(step.field, step.operator, input) &&
    !values.some((value) => value.toLowerCase() === search);

  return (
    <Popover
      open={open}
      onOpenChange={(next) => (next ? setOpen(true) : close())}
    >
      <PopoverTrigger asChild>
        <Button
          ref={triggerRef}
          variant="outline"
          role="combobox"
          aria-label={label}
          aria-expanded={open}
          size="lg"
        >
          <FilterIcon />
          {label}
        </Button>
      </PopoverTrigger>
      <PopoverContent
        className="w-[min(400px,var(--radix-popover-content-available-width))] p-0"
        align="start"
      >
        <Command key={step.kind} shouldFilter={step.kind !== "value"}>
          {step.kind === "field" && (
            <>
              <CommandInput ref={commandInput} placeholder="Search fields..." />
              <CommandList>
                <CommandEmpty>No fields found.</CommandEmpty>
                <CommandGroup heading="Filter loaded rows">
                  {fields.map((field) => (
                    <CommandItem
                      key={field.id}
                      onSelect={() => setStep({ kind: "operator", field })}
                    >
                      {field.label}
                    </CommandItem>
                  ))}
                </CommandGroup>
              </CommandList>
            </>
          )}
          {step.kind === "operator" && (
            <>
              <CommandInput
                ref={commandInput}
                placeholder="Select operator..."
              />
              <CommandList>
                <CommandEmpty>No operators found.</CommandEmpty>
                <CommandGroup heading={step.field.label}>
                  {Object.entries(tableFilterOptions(step.field.type)).map(
                    ([operator, label]) => (
                      <CommandItem
                        key={operator}
                        onSelect={() =>
                          setStep({
                            kind: "value",
                            field: step.field,
                            operator,
                          })
                        }
                      >
                        {label}
                      </CommandItem>
                    ),
                  )}
                </CommandGroup>
              </CommandList>
            </>
          )}
          {step.kind === "value" && (
            <>
              <CommandInput
                ref={commandInput}
                placeholder="Type value..."
                maxLength={MAX_TABLE_FILTER_VALUE_LENGTH}
                value={input}
                onValueChange={setInput}
              />
              <CommandList>
                <CommandGroup
                  heading={`${step.field.label} ${tableFilterOptions(step.field.type)[step.operator]}`}
                >
                  {filters.length >= MAX_TABLE_FILTERS ? (
                    <p className="px-2 py-2 text-sm text-muted-foreground">
                      Up to {MAX_TABLE_FILTERS} filters can be applied.
                    </p>
                  ) : (
                    <>
                      {allowCustom && (
                        <CommandItem
                          value={`custom:${input}`}
                          onSelect={() => addFilter(input)}
                          className="text-primary wrap-anywhere"
                        >
                          Use &quot;{input.trim()}&quot;
                        </CommandItem>
                      )}
                      {values.map((value) => (
                        <CommandItem
                          key={value}
                          value={`suggested:${value}`}
                          onSelect={() => addFilter(value)}
                          className="wrap-anywhere"
                        >
                          {value}
                        </CommandItem>
                      ))}
                      {!values.length && !allowCustom && (
                        <p className="px-2 py-2 text-sm text-muted-foreground">
                          {search
                            ? "No matching or valid value."
                            : "Type a value."}
                        </p>
                      )}
                    </>
                  )}
                </CommandGroup>
              </CommandList>
            </>
          )}
        </Command>
      </PopoverContent>
    </Popover>
  );
}
