import { describe, expect, it, vi } from "vitest";
import { waitForInterfaceDetach } from "./nova-interface-detach";

describe("Nova interface detach readback", () => {
  it("waits for all requested interfaces and ignores unrelated ports", async () => {
    const read = vi
      .fn()
      .mockResolvedValueOnce([{ port_id: "a" }, { port_id: "b" }])
      .mockRejectedValueOnce(new Error("Temporary read failure"))
      .mockResolvedValueOnce([{ port_id: "b" }])
      .mockResolvedValueOnce([{ port_id: "unrelated" }]);
    const wait = vi.fn().mockResolvedValue(undefined);
    await expect(waitForInterfaceDetach(["a", "b"], read, wait)).resolves.toBe(
      true,
    );
    expect(read).toHaveBeenCalledTimes(4);
    expect(wait).toHaveBeenCalledTimes(3);
  });

  it("does not claim removal when Nova keeps returning the port", async () => {
    const read = vi.fn().mockResolvedValue([{ port_id: "a" }]);
    await expect(
      waitForInterfaceDetach(["a"], read, async () => {}),
    ).resolves.toBe(false);
    expect(read).toHaveBeenCalledTimes(12);
  });

  it("does not poll when no detach was accepted", async () => {
    const read = vi.fn();
    await expect(waitForInterfaceDetach([], read)).resolves.toBe(true);
    expect(read).not.toHaveBeenCalled();
  });
});
