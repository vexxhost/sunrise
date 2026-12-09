import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import {
  formatImageSelectionSize,
  ImageSelectOption,
} from "@/components/Image/ImageSelectOption";
import { resourcePickerOwnerLabel } from "@/lib/resource-picker-identity";
import type { Image } from "@/types/openstack";

function image(size: number | null) {
  return {
    id: "69aab43e-dbfc-44d9-b6c5-f64b8d07bb82",
    name: "ubuntu-24.04",
    disk_format: "qcow2",
    size,
    visibility: "public",
  } as Image;
}

describe("image selection details", () => {
  it("formats the authoritative Glance image size", () => {
    expect(formatImageSelectionSize(1_610_612_736)).toBe("1.5 GB");

    const html = renderToStaticMarkup(
      <ImageSelectOption
        image={image(1_610_612_736)}
        ownerLabel="Owner: demo"
      />,
    );

    expect(html).toContain("1.5 GB");
    expect(html).toContain("QCOW2");
  });

  it("keeps images with missing or invalid size metadata selectable", () => {
    expect(formatImageSelectionSize(null)).toBe("Size unavailable");
    expect(formatImageSelectionSize(Number.NaN)).toBe("Size unavailable");

    const html = renderToStaticMarkup(
      <ImageSelectOption image={image(null)} ownerLabel="Owner unavailable" />,
    );
    expect(html).toContain("Size unavailable");
  });

  it("distinguishes a bootable Nova snapshot from a volume-backed template", () => {
    const disk = renderToStaticMarkup(
      <ImageSelectOption
        image={image(1_610_612_736)}
        ownerLabel="Owner: demo"
        source="disk-snapshot"
      />,
    );
    const volume = renderToStaticMarkup(
      <ImageSelectOption
        image={image(0)}
        ownerLabel="Owner: demo"
        source="volume-snapshot"
      />,
    );
    expect(disk).toContain("Instance snapshot");
    expect(disk).toContain("1.5 GB");
    expect(volume).toContain("Volume-backed snapshot");
    expect(volume).toContain("Restore from a Cinder volume snapshot instead.");
    expect(volume).not.toContain("0 B");
  });

  it("shows the image owner and full image ID, including an unknown project ID", () => {
    const owner = "57eaa7624238486ca5afbc960ab34254";
    const choice = { ...image(null), owner };
    const known = renderToStaticMarkup(
      <ImageSelectOption
        image={choice}
        ownerLabel={resourcePickerOwnerLabel(owner, [
          { id: owner, name: "Demo" },
        ])}
      />,
    );
    const unknown = renderToStaticMarkup(
      <ImageSelectOption
        image={choice}
        ownerLabel={resourcePickerOwnerLabel(owner, [])}
      />,
    );
    expect(known).toContain("Owner: Demo");
    expect(unknown).toContain(`Owner: ${owner}`);
    expect(known).toContain(choice.id);
    expect(unknown).toContain(choice.id);
  });
});
