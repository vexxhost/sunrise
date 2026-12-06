import { describe, expect, it } from "vitest";
import { getInterfaceDnsRows } from "./nova-interface-dns";

const projectId = "11111111222243338444555555555555";
const serverId = "3ca4924b-8e46-4c12-ab44-043720b05374";
const port = {
  id: "port-1",
  name: "Backend",
  network_name: "Private",
  tenant_id: projectId,
  device_id: serverId,
  device_owner: "compute:nova",
  fixed_ips: [
    { ip_address: "192.0.2.1", subnet_id: "subnet-v4" },
    { ip_address: "2001:db8::1", subnet_id: "subnet-v6" },
  ],
  dns_assignment: [
    {
      fqdn: "Backend.Example.Test",
      hostname: "backend",
      ip_address: "192.0.2.1",
    },
    {
      fqdn: "backend.example.test.",
      hostname: "backend",
      ip_address: "192.0.2.1",
    },
    {
      fqdn: "v6.example.test.",
      hostname: "v6",
      ip_address: "2001:0DB8:0:0:0:0:0:1",
    },
    { fqdn: "stale.example.test.", hostname: "stale", ip_address: "192.0.2.2" },
  ],
};

describe("instance interface DNS rows", () => {
  it("joins current fixed IPs only, normalizes IPv6, and deduplicates assignments", () => {
    const rows = getInterfaceDnsRows([port, port], serverId, projectId);
    expect(rows.map(({ address, names }) => ({ address, names }))).toEqual([
      {
        address: "192.0.2.1",
        names: [
          {
            label: "backend.example.test.",
            lookup: { name: "backend.example.test.", address: "192.0.2.1" },
          },
        ],
      },
      {
        address: "2001:db8::1",
        names: [
          {
            label: "v6.example.test.",
            lookup: { name: "v6.example.test.", address: "2001:db8::1" },
          },
        ],
      },
    ]);
  });

  it("keeps missing assignments and unqualified names without making a lookup", () => {
    const rows = getInterfaceDnsRows(
      [
        {
          ...port,
          dns_assignment: [
            { fqdn: "", hostname: "local-host", ip_address: "192.0.2.1" },
          ],
        },
      ],
      serverId,
      projectId,
    );
    expect(rows[0]?.names).toEqual([
      { label: "local-host", lookup: undefined },
    ]);
    expect(rows[1]).toMatchObject({ assignmentAvailable: true, names: [] });
    expect(
      getInterfaceDnsRows(
        [{ ...port, dns_assignment: undefined }],
        serverId,
        projectId,
      )[0],
    ).toMatchObject({ assignmentAvailable: false, names: [] });
  });

  it("does not show DNS metadata for a detached port or one not owned by the active project and instance", () => {
    expect(
      getInterfaceDnsRows(
        [
          { ...port, id: "detached", device_id: "" },
          {
            ...port,
            id: "not-compute",
            device_owner: "network:router_interface",
          },
          { ...port, id: "other-instance", device_id: "other-instance" },
          { ...port, id: "other-project", project_id: "other-project" },
          {
            ...port,
            id: "valid",
            project_id: "11111111-2222-4333-8444-555555555555",
            tenant_id: "",
          },
        ],
        serverId,
        projectId,
      ).map(({ portId }) => portId),
    ).toEqual(["valid", "valid"]);
  });
});
