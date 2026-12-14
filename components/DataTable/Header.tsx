import pluralize from "pluralize";
import type { ReactNode, Ref } from "react";
import { titleCase } from "title-case";

interface DataTableHeaderProps {
  resourceName: string;
  actions: ReactNode;
  headingRef?: Ref<HTMLHeadingElement>;
}

export function DataTableHeader({
  resourceName,
  actions,
  headingRef,
}: DataTableHeaderProps) {
  return (
    <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
      <h1
        ref={headingRef}
        tabIndex={headingRef ? -1 : undefined}
        className="text-2xl font-semibold"
      >
        {titleCase(pluralize(resourceName))}
      </h1>
      {actions}
    </div>
  );
}
