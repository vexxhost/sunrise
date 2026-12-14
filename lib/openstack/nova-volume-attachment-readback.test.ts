import { describe, expect, it, vi } from "vitest";

import type { Server } from "@/types/openstack";
import { waitForNovaVolumeAttachmentChange } from "./nova-volume-attachment-readback";

type Attachment = Server["os-extended-volumes:volumes_attached"][number];
const server = (attachments?: Attachment[]) =>
  ({
    "os-extended-volumes:volumes_attached": attachments,
  }) as Server;
const volumeId = "data-volume";
const wait = async () => {};

describe("Nova volume attachment readback", () => {
  it("waits for Nova to report the new policy without mistaking a missing flag for false", async () => {
    const read = vi
      .fn()
      .mockResolvedValueOnce(
        server([{ id: volumeId, delete_on_termination: true }]),
      )
      .mockResolvedValueOnce(server([{ id: volumeId }]))
      .mockResolvedValueOnce(
        server([{ id: volumeId, delete_on_termination: false }]),
      );
    await expect(
      waitForNovaVolumeAttachmentChange(
        { kind: "policy", volumeId, deleteOnTermination: false },
        read,
        wait,
      ),
    ).resolves.toBe("confirmed");
    expect(read).toHaveBeenCalledTimes(3);
  });

  it("does not mistake an incomplete response for a completed detachment", async () => {
    const read = vi
      .fn()
      .mockRejectedValueOnce(new Error("Nova unavailable"))
      .mockResolvedValueOnce(server())
      .mockResolvedValueOnce(server([{ id: volumeId }]))
      .mockResolvedValueOnce(server([{ id: "another-volume" }]));
    await expect(
      waitForNovaVolumeAttachmentChange(
        { kind: "detach", volumeId },
        read,
        wait,
      ),
    ).resolves.toBe("detached");
    expect(read).toHaveBeenCalledTimes(4);
  });

  it("does not confirm a policy after the volume disappears", async () => {
    await expect(
      waitForNovaVolumeAttachmentChange(
        { kind: "policy", volumeId, deleteOnTermination: true },
        async () => server([]),
        wait,
      ),
    ).resolves.toBe("detached");
  });

  it("bounds status checks when the reported value never changes", async () => {
    const read = vi
      .fn()
      .mockResolvedValue(
        server([{ id: volumeId, delete_on_termination: false }]),
      );
    await expect(
      waitForNovaVolumeAttachmentChange(
        { kind: "policy", volumeId, deleteOnTermination: true },
        read,
        wait,
      ),
    ).resolves.toBe("unconfirmed");
    expect(read).toHaveBeenCalledTimes(5);
  });
});
