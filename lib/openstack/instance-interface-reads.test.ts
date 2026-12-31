import { describe, expect, it } from "vitest";
import type { Port } from "@/types/openstack";
import { collectInstanceInterfaceReads } from "./instance-interface-reads";

function port(id: string, overrides: Partial<Port> = {}): Port {
  return {
    id,
    network_id: "8f9dde46-a73c-4448-86f8-1a810d47b6e2",
    device_id: "server-a",
    device_owner: "compute:nova",
    tenant_id: "project-a",
    fixed_ips: [],
    security_groups: [],
    ...overrides,
  } as Port;
}

describe("collectInstanceInterfaceReads", () => {
  it("preserves verified ports and reports missing details, including failed reads with cached data", () => {
    const healthy = port("ok");
    const result = collectInstanceInterfaceReads(
      "server-a",
      "project-a",
      ["ok", "pending", "gone"],
      [
        { status: "success", data: healthy },
        { status: "pending" },
        { status: "error", data: port("gone") },
      ],
    );
    expect(result).toEqual({
      ports: [healthy],
      unavailableIds: ["gone"],
      loading: true,
    });
  });

  it.each<Partial<Port>>([
    { id: "another-port" },
    { network_id: "invalid-network" },
    { device_id: "another-server" },
    { device_owner: "network:router_interface" },
    { project_id: "another-project" },
    { security_groups: undefined },
  ])("excludes a successful but unusable port response (%j)", (overrides) => {
    expect(
      collectInstanceInterfaceReads(
        "server-a",
        "project-a",
        ["port-a"],
        [{ status: "success", data: port("port-a", overrides) }],
      ),
    ).toEqual({ ports: [], unavailableIds: ["port-a"], loading: false });
  });
});
