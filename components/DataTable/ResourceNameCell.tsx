import type { ReactElement, ReactNode } from "react";
import {
  ResourceLink,
  ResourceLinkButton,
} from "@/components/resources/ResourceLink";

type ResourceNameCellProps = { value: string; icon?: ReactNode } & (
  | { href?: string; renderTrigger?: never }
  | { href?: never; renderTrigger: (trigger: ReactElement) => ReactNode }
);

export function ResourceNameCell({
  href,
  icon,
  renderTrigger,
  value,
}: ResourceNameCellProps) {
  const className = icon
    ? "flex w-fit min-w-0 max-w-80 items-start gap-2 in-data-[layout=compact]:max-w-full"
    : "block w-fit min-w-0 max-w-64";
  const name = (
    <span
      className="block min-w-0 truncate in-data-[layout=compact]:whitespace-normal in-data-[layout=compact]:wrap-anywhere in-data-[compact-preview=true]:line-clamp-3"
      title={value}
    >
      {value}
    </span>
  );
  if (renderTrigger) {
    return renderTrigger(
      <ResourceLinkButton className={className}>
        {icon}
        {name}
      </ResourceLinkButton>,
    );
  }
  if (!href) {
    return (
      <span className={className}>
        {icon}
        {name}
      </span>
    );
  }
  return (
    <ResourceLink href={href} prefetch={false} className={className}>
      {icon}
      {name}
    </ResourceLink>
  );
}
