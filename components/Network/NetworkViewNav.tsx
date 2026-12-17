import { ResourceViewNav } from "@/components/resources/ResourceViewNav";

const views = [
  { view: "owned", label: "Networks", href: "/networking/networks" },
  {
    view: "shared",
    label: "Shared networks",
    href: "/networking/networks/shared",
  },
] as const;

export function NetworkViewNav({
  current,
}: {
  current: (typeof views)[number]["view"];
}) {
  return (
    <ResourceViewNav
      label="Network views"
      current={current}
      views={views}
      prefetch={false}
    />
  );
}
