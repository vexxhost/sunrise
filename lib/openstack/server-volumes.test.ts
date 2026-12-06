import { describe, expect, it } from "vitest";
import type { VolumeAttachment, Volume } from "@/types/openstack";
import { identifyServerVolumes, type ServerStorage } from "./server-volumes";

function server(overrides: Partial<ServerStorage> = {}): ServerStorage {
  return {
    id: "server-a",
    image: "",
    "OS-EXT-SRV-ATTR:root_device_name": "/dev/vda",
    "os-extended-volumes:volumes_attached": [{ id: "data" }, { id: "root" }],
    ...overrides,
  };
}

function attachment(
  volume_id: string,
  device: string,
  server_id = "server-a",
): VolumeAttachment {
  return { volume_id, device, server_id } as VolumeAttachment;
}

function volume(id: string, ...attachments: VolumeAttachment[]) {
  return [id, { id, attachments }] as const satisfies readonly [
    string,
    Pick<Volume, "id" | "attachments">,
  ];
}

describe("identifyServerVolumes", () => {
  it("finds the root independently of order and selects this instance's multiattach device", () => {
    const root = attachment("root", "vda");
    const data = attachment("data", "/dev/vdb");
    const result = identifyServerVolumes(
      server(),
      new Map([
        volume("data", attachment("data", "/dev/vda", "server-b"), data),
        volume("root", root),
      ]),
    );

    expect(result.rootVolumeId).toBe("root");
    expect(result.attachmentsById).toEqual(
      new Map([
        ["data", data],
        ["root", root],
      ]),
    );
    expect(result.rolesById).toEqual(
      new Map([
        ["data", "data"],
        ["root", "root"],
      ]),
    );
  });

  it("does not substitute the first or only volume when Nova withholds the root device", () => {
    const result = identifyServerVolumes(
      server({
        "OS-EXT-SRV-ATTR:root_device_name": undefined,
        "os-extended-volumes:volumes_attached": [{ id: "data" }],
      }),
      new Map([volume("data", attachment("data", "/dev/vda"))]),
    );

    expect(result.rootVolumeId).toBeUndefined();
    expect(result.rolesById.get("data")).toBe("unknown");
  });

  it("does not trust a Cinder attachment with another server or volume ID", () => {
    const result = identifyServerVolumes(
      server(),
      new Map([
        volume("data", attachment("other", "/dev/vdb")),
        volume("root", attachment("root", "/dev/vda", "server-b")),
      ]),
    );

    expect(result.rootVolumeId).toBeUndefined();
    expect(result.attachmentsById.size).toBe(0);
    expect(result.rolesById.size).toBe(0);
  });

  it("matches SCSI targets by full name, never by order or the final letter", () => {
    const scsiServer = server({
      "OS-EXT-SRV-ATTR:root_device_name": "/dev/sda",
    });
    const result = identifyServerVolumes(
      scsiServer,
      new Map([
        volume("data", attachment("data", "/dev/vda")),
        volume("root", attachment("root", "sda")),
      ]),
    );
    expect(result.rootVolumeId).toBe("root");
    expect(result.rolesById.get("data")).toBe("data");
    expect(
      identifyServerVolumes(
        scsiServer,
        new Map([volume("root", attachment("root", "/dev/vda"))]),
      ).rootVolumeId,
    ).toBeUndefined();
  });

  it("returns no verified roles when two volumes report the root device", () => {
    const result = identifyServerVolumes(
      server(),
      new Map([
        volume("data", attachment("data", "/dev/vda")),
        volume("root", attachment("root", "vda")),
      ]),
    );

    expect(result.rootVolumeId).toBeUndefined();
    expect([...result.rolesById.values()]).toEqual(["unknown", "unknown"]);
  });

  it("does not confirm a root holder from multiple attachments to the same instance and volume", () => {
    const result = identifyServerVolumes(
      server(),
      new Map([
        volume("data", attachment("data", "/dev/vdb")),
        volume(
          "root",
          attachment("root", "/dev/vda"),
          attachment("root", "/dev/vdc"),
        ),
      ]),
    );

    expect(result.rootVolumeId).toBeUndefined();
    expect(result.attachmentsById.has("root")).toBe(false);
    expect(result.rolesById.get("data")).toBe("unknown");
  });

  it("keeps a volume with an unset device unclassified", () => {
    const result = identifyServerVolumes(
      server(),
      new Map([
        volume("data", attachment("data", "None")),
        volume("root", attachment("root", "/dev/vda")),
      ]),
    );

    expect(result.rootVolumeId).toBe("root");
    expect(result.rolesById.get("data")).toBe("unknown");
  });

  it("classifies a different device for a direct image but not an unverified volume boot", () => {
    const volumes = new Map([volume("data", attachment("data", "/dev/vdb"))]);
    expect(identifyServerVolumes(server(), volumes).rolesById.get("data")).toBe(
      "unknown",
    );
    expect(
      identifyServerVolumes(
        server({ image: { id: "nova-image" } }),
        volumes,
      ).rolesById.get("data"),
    ).toBe("data");
  });
});
