import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { networkAddressScopeRows } from "./NetworkAddressScopeRows";

const ipv4 = { id: "e10a4489-9af7-45f2-882f-a47f7ffc8c2c", name: "Routable IPv4", ip_version: 4 as const };
const ipv6 = { id: "9b0f815f-52ab-4bdb-a710-60d313bb27a6", name: "Shared IPv6", ip_version: 6 as const };
const options = { supported: true, scopes: [ipv4, ipv6], loading: false };

describe("network address scope rows", () => {
  it("links verified scopes by name and corresponding IP version", () => {
    const rows = networkAddressScopeRows({
      ...options, network: { ipv4_address_scope: ipv4.id.toUpperCase(), ipv6_address_scope: ipv6.id },
    });
    expect(rows.map(([label]) => label)).toEqual(["IPv4 address scope", "IPv6 address scope"]);
    for (const [index, scope] of [ipv4, ipv6].entries()) {
      const html = renderToStaticMarkup(rows[index][1]);
      expect(html).toContain(`href="/networking/address-scopes/${scope.id}"`);
      expect(html).toContain(`>${scope.name}</a>`);
    }
  });

  it("distinguishes unscoped from unreported and hides empty fields when unsupported", () => {
    const network = { ipv4_address_scope: null };
    expect(networkAddressScopeRows({ ...options, network })).toEqual([
      ["IPv4 address scope", "Unscoped"],
      ["IPv6 address scope", "Not reported"],
    ]);
    expect(networkAddressScopeRows({ ...options, network, supported: false })).toEqual([]);
  });

  it.each([
    { scopes: undefined, supported: true },
    { scopes: [ipv4], supported: false },
    { scopes: [{ ...ipv4, ip_version: 6 as const }], supported: true },
  ])("keeps a reported scope as a plain ID when no matching scope is verified", ({ scopes, supported }) => {
    const rows = networkAddressScopeRows({
      network: { ipv4_address_scope: ipv4.id }, supported, scopes, loading: false,
    });
    const html = renderToStaticMarkup(rows[0][1]);
    expect(html).toContain(`>${ipv4.id}</code>`);
    expect(html).not.toContain("href=");
    expect(html).not.toContain(ipv4.name);
  });
});
