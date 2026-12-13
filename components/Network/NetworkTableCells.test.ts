import { describe, expect, it } from "vitest";
import { portTableName } from "./NetworkTableCells";

describe("port display name", () => {
  const port = {
    id: "port-id",
    name: "",
    fixed_ips: [{ subnet_id: "subnet-id", ip_address: "2001:db8::1" }],
    mac_address: "fa:16:3e:00:00:01",
  };

  it("uses the name when present", () => {
    expect(portTableName({ ...port, name: "  Archive interface  " })).toBe(
      "Archive interface",
    );
  });

  it("falls back to the first fixed IP, MAC, then ID", () => {
    expect(portTableName({ ...port, name: " " })).toBe("2001:db8::1");
    expect(portTableName({ ...port, fixed_ips: [] })).toBe(port.mac_address);
    expect(portTableName({ ...port, fixed_ips: [], mac_address: "" })).toBe(
      port.id,
    );
  });
});
