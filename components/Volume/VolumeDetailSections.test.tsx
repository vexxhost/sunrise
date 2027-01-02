import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  VolumeDiagnostics,
  VolumeRelatedResources,
  VolumeSummary,
} from "@/components/Volume/VolumeDetailSections";
import type { Volume } from "@/types/openstack";
import { VolumeAttachmentsCell } from "./VolumeAttachmentsCell";

const scope = { regionId: "RegionOne", projectId: "project-a" };
const attachedVolumeId = "cb30f2d5-a938-4fa9-aa11-8538b6c0a801";
const attachmentHref = `/compute/instances/server-id/overview?volume=${attachedVolumeId}&amp;project=project-a&amp;region=RegionOne#instance-storage`;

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
  it("brings the linked attachment ahead of other reported attachments", () => {
    const makeAttachment = (server_id: string) => ({
      id: server_id,
      attachment_id: server_id,
      server_id,
      volume_id: attachedVolumeId,
      device: "/dev/vdb",
      host_name: "",
      attached_at: "",
    });
    const data = volume({
      id: attachedVolumeId,
      attachments: [makeAttachment("another-instance"), makeAttachment("selected-instance")],
    });
    const markup = renderToStaticMarkup(
      <VolumeRelatedResources volume={data} scope={scope} selectedInstanceId="selected-instance" />,
    );
    expect(markup).toContain("Selected instance");
    expect(markup.indexOf("/instances/selected-instance/")).toBeLessThan(
      markup.indexOf("/instances/another-instance/"),
    );
  });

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

  it("uses the same destructive error presentation in the detail summary", () => {
    const html = renderToStaticMarkup(
      <VolumeSummary volume={volume({ status: "error_extending" })} />,
    );
    expect(html).toContain("Extension Error");
    expect(html).toContain("bg-destructive");
    expect(html).not.toContain('role="status"');
  });

  it("offers a scoped message link only when enabled for the volume", () => {
    const id = "2de94315-4fb9-4c3b-ba79-a397035fe142";
    const data = volume({ id, status: "error_extending" });
    const href = `href="/compute/volumes/messages?q=${id}"`;
    expect(renderToStaticMarkup(<VolumeSummary volume={data} showMessages />))
      .toContain(href);
    expect(renderToStaticMarkup(<VolumeSummary volume={data} />))
      .not.toContain(href);
  });

  it("links attached instances and all reported sources without backend details", () => {
    const data = volume({
      id: attachedVolumeId,
      attachments: [
        {
          id: "attachment-id",
          attachment_id: "attachment-id",
          volume_id: attachedVolumeId,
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
    const html = renderToStaticMarkup(<VolumeRelatedResources volume={data} scope={scope} />);
    expect(html).toContain(`href="${attachmentHref}"`);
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

describe("volume attachments cell", () => {
  it("links only the instances reported by Cinder, with a fallback for incomplete entries", () => {
    const reported = {
      id: "attachment-id",
      attachment_id: "attachment-id",
      volume_id: attachedVolumeId,
      server_id: "server-id",
      device: "/dev/sdb",
      host_name: "internal-host",
      attached_at: "",
    };
    const partial = {
      ...reported,
      id: "partial-id",
      attachment_id: "",
      server_id: "",
      device: "",
    };
    const html = renderToStaticMarkup(
      <VolumeAttachmentsCell
        volume={volume({ id: attachedVolumeId, attachments: [reported, partial] })}
        scope={scope}
      />,
    );
    expect(html).toContain(
      `href="/compute/volumes/${attachedVolumeId}?project=project-a&amp;region=RegionOne#volume-attachments-heading"`,
    );
    expect(html).toContain("reported attachments");
    expect(html).toContain(`href="${attachmentHref}"`);
    expect(html).toContain("/dev/sdb");
    expect(html).toContain("Instance not reported");
    expect(html).not.toContain("internal-host");
  });

  it("does not render a link if no attachments are reported", () => {
    const html = renderToStaticMarkup(
      <VolumeAttachmentsCell volume={volume()} />,
    );
    expect(html).toContain("None reported");
    expect(html).not.toContain("href=");
  });
});
