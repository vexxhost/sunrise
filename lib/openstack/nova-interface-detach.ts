import type { InterfaceAttachment } from "@/types/openstack";

export async function waitForInterfaceDetach(
  portIds: readonly string[],
  read: () => Promise<Pick<InterfaceAttachment, "port_id">[]>,
  wait = () => new Promise<void>((resolve) => setTimeout(resolve, 1500)),
) {
  const expected = new Set(portIds);
  if (expected.size === 0) return true;

  for (let attempt = 0; attempt < 12; attempt++) {
    if (attempt > 0) await wait();
    try {
      const interfaces = await read();
      if (!interfaces.some(({ port_id }) => expected.has(port_id))) return true;
    } catch {
      // A failed read cannot confirm that any interface was removed.
    }
  }
  return false;
}
