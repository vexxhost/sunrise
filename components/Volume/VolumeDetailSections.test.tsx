import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  VolumeDiagnostics,
  VolumeRelatedResources,
  VolumeSummary,
} from "@/components/Volume/VolumeDetailSections";
import type { Volume } from "@/types/openstack";

const volume = (fields: Partial<Volume> = {}): Volume => ({
  id: "volume-id",
  name: "Application data",
  size: 40,
  status: "available",
  attachments: [],
  links: [],
  encrypted: false,
  multiattach: false,
  bootable: "false",
  metadata: {},
  volume_type: "premium",
  availability_zone: "nova",
  description: "",
  user_id: "user-id",
  consistencygroup_id: "",
  replication_status: "",
  created_at: "2026-12-09T08:13:05",
  updated_at: "",
  volumes: [],
  ...fields,
});

describe("volume detail presentation", () => {
  it("summarizes readiness and capacity without surfacing backend identifiers", () => {
    const data = volume({
      status: "extending",
      "os-vol-host-attr:host": "backend#pool",
    });
    const html = renderToStaticMarkup(<VolumeSummary volume={data} />);
    expect(html).toContain("Extending");
    expect(html).toContain('role="status"');
    expect(html).toContain("40 GiB");
    expect(html).toContain("premium");
    expect(html).toContain("Encrypted");
    expect(html).not.toContain("backend#pool");
    expect(html).not.toContain("user-id");
  });

  it("links attached instances and all reported sources without backend details", () => {
    const data = volume({
      attachments: [
        {
          id: "attachment-id",
          attachment_id: "attachment-id",
          volume_id: "volume-id",
          server_id: "server-id",
          device: "/dev/sdb",
          host_name: "internal-host",
          attached_at: "2026-12-09T09:00:00",
        },
      ],
      snapshot_id: "snapshot-id",
      source_volid: "source-id",
      volume_image_metadata: {
        image_id: "image-id",
        image_name: "Base image",
      } as Volume["volume_image_metadata"],
    });
    const html = renderToStaticMarkup(<VolumeRelatedResources volume={data} />);
    expect(html).toContain('href="/compute/instances/server-id/overview"');
    expect(html).toContain('href="/compute/snapshots/snapshot-id"');
    expect(html).toContain('href="/compute/volumes/source-id"');
    expect(html).toContain('href="/compute/images/image-id"');
    expect(html).toContain("/dev/sdb");
    expect(html).toContain("2026-12-09 09:00:00 UTC");
    expect(html).not.toContain("internal-host");
    expect(html).not.toContain("attachment-id");
  });

  it("does not imply an attachment or source when nothing is reported", () => {
    const html = renderToStaticMarkup(
      <VolumeRelatedResources volume={volume()} />,
    );
    expect(html).toContain("Not attached");
    expect(html).toContain("No source reported");
    expect(html).not.toContain("href=");
  });

  it("keeps raw values in a collapsed disclosure and leaves absent IDs out", () => {
    const html = renderToStaticMarkup(
      <VolumeDiagnostics
        volume={volume({
          "os-vol-host-attr:host": "backend#pool",
          volume_type_id: "type-id",
          encryption_key_id: null,
          consumes_quota: false,
          metadata: { lifecycle: { keep: true }, numeric: 0 },
        })}
      />,
    );
    expect(html).toMatch(/^<details class="[^"]+">/);
    expect(html).toContain('aria-label="Copy type ID"');
    expect(html).toContain("backend#pool");
    expect(html).toContain("Consumes quota");
    expect(html).toContain(">No<");
    expect(html).toContain("lifecycle");
    expect(html).toContain(">0<");
    expect(html).not.toContain("Encryption key ID");
  });
});
