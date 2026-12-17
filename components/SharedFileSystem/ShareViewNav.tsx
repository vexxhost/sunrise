import { ResourceViewNav } from "@/components/resources/ResourceViewNav";

const shareViews = [
  { view: "shares", label: "Shares", href: "/shared-file-systems/shares" },
  {
    view: "recycle-bin",
    label: "Recycle bin",
    href: "/shared-file-systems/shares/recycle-bin",
  },
] as const;

export function ShareViewNav({
  current,
}: {
  current: (typeof shareViews)[number]["view"];
}) {
  return (
    <ResourceViewNav label="Share views" current={current} views={shareViews} />
  );
}
