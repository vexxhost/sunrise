import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AttachedNetworkAddressScopes } from "./AttachedNetworkAddressScopes";

const ipv6 = { id: "9b0f815f-52ab-4bdb-a710-60d313bb27a6", name: "Shared IPv6 scope", ip_version: 6 as const };
const network = { id: "08f18629-4ab8-4394-90f0-dcf66123bd01", ipv4_address_scope: null, ipv6_address_scope: ipv6.id };
const props = {
  network,
  supported: true,
  loadingNetwork: false,
  networkUnavailable: false,
  scopes: [ipv6],
  loadingScopes: false,
};

describe("attached network address scopes", () => {
  it("shows only the family present on an attachment", () => {
    const html = renderToStaticMarkup(<AttachedNetworkAddressScopes {...props} families={[6]} />);
    expect(html).toContain(`href="/networking/address-scopes/${ipv6.id}"`);
    expect(html).toContain("IPv6 address scope");
    expect(html).not.toContain("IPv4 address scope");
  });

  it("distinguishes unscoped, unreported, and failed reads", () => {
    expect(renderToStaticMarkup(<AttachedNetworkAddressScopes {...props} families={[4]} />)).toContain("Unscoped");
    expect(renderToStaticMarkup(<AttachedNetworkAddressScopes {...props} families={[4]} network={undefined} />)).toContain("Not reported");
    expect(renderToStaticMarkup(<AttachedNetworkAddressScopes {...props} families={[4]} networkUnavailable />)).toContain("Network address scopes unavailable");
  });

  it("omits scope context for unaddressed attachments or unsupported deployments", () => {
    expect(renderToStaticMarkup(<AttachedNetworkAddressScopes {...props} families={[]} />)).toBe("");
    expect(renderToStaticMarkup(<AttachedNetworkAddressScopes {...props} families={[6]} supported={false} />)).toBe("");
  });
});
