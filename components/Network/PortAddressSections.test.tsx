import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import {
  PortAllowedAddressPairs,
  PortFixedAddresses,
} from "./PortAddressSections";

const port = {
  network_id: "network-a",
  fixed_ips: [
    { ip_address: "192.0.2.100", subnet_id: "subnet-in-network" },
    { ip_address: "2001:db8::1", subnet_id: "unresolved-subnet" },
  ],
};

describe("Port address sections", () => {
  it("only links fixed address subnets listed on the port network", () => {
    const markup = renderToStaticMarkup(
      <PortFixedAddresses
        port={port}
        network={{ id: "network-a", subnets: ["subnet-in-network"] }}
      />,
    );
    expect(markup).toContain(
      'href="/networking/networks/network-a?subnet=subnet-in-network"',
    );
    expect(markup).not.toContain("subnet=unresolved-subnet");
    expect(markup).toContain('title="unresolved-subnet"');
    expect(markup).toContain('aria-label="Copy subnet ID"');
    expect(markup).toContain('aria-label="Copy fixed IP address"');
    expect(markup).not.toContain('data-layout="compact"');
  });

  it("does not link addresses using a different network's subnet list", () => {
    const markup = renderToStaticMarkup(
      <PortFixedAddresses
        port={port}
        network={{ id: "network-b", subnets: ["subnet-in-network"] }}
      />,
    );
    expect(markup).not.toContain("href=");
    expect(markup).toContain('title="subnet-in-network"');
  });

  it("shows a port MAC fallback only when a pair does not specify a MAC", () => {
    const markup = renderToStaticMarkup(
      <PortAllowedAddressPairs
        port={{
          mac_address: "fa:16:3e:00:00:12",
          allowed_address_pairs: [
            { ip_address: "192.0.2.100", mac_address: "" },
            { ip_address: "198.51.100.0/25", mac_address: "fa:16:3e:00:00:13" },
          ],
        }}
      />,
    );
    expect(markup.match(/>Port MAC</g)).toHaveLength(1);
    expect(markup.match(/aria-label="Copy MAC address"/g)).toHaveLength(2);
  });

  it("distinguishes an empty address list from an unreported one", () => {
    const network = { id: "network-a" };
    expect(
      renderToStaticMarkup(
        <PortFixedAddresses
          port={{ ...port, fixed_ips: [] }}
          network={network}
        />,
      ),
    ).toContain("No fixed addresses assigned.");
    expect(
      renderToStaticMarkup(
        <PortFixedAddresses
          port={{ network_id: network.id }}
          network={network}
        />,
      ),
    ).toContain("Fixed addresses were not reported.");
    expect(
      renderToStaticMarkup(
        <PortAllowedAddressPairs port={{ allowed_address_pairs: [] }} />,
      ),
    ).toContain("No additional address pairs allowed.");
    expect(
      renderToStaticMarkup(<PortAllowedAddressPairs port={{}} />),
    ).toContain("Allowed address pairs were not reported.");
  });
});
