import { ResourceViewNav } from "@/components/resources/ResourceViewNav";

const imageViews = [
  { view: "images", label: "Images", href: "/compute/images" },
  {
    view: "incoming-shares",
    label: "Incoming shares",
    href: "/compute/images/incoming-shares",
  },
] as const;

export function ImageViewNav({
  current,
}: {
  current: (typeof imageViews)[number]["view"];
}) {
  return (
    <ResourceViewNav
      label="Image views"
      current={current}
      views={imageViews}
      prefetch={false}
    />
  );
}
