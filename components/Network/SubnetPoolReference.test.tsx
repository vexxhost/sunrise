import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { NEUTRON_IPV6_PD_POOL_ID } from "@/lib/openstack/neutron-subnet-pool-model";
import { SubnetPoolReference } from "./SubnetPoolReference";

const pool = { id: "e3dbac25-f2d4-40f3-aaee-f648dbfe7d2c", name: "Routable IPv4" };

describe("subnet pool reference", () => {
  it("uses the verified pool name and exact detail link", () => {
    const html = renderToStaticMarkup(<SubnetPoolReference poolId={pool.id.toUpperCase()} pool={pool} loading={false} />);
    expect(html).toContain(`href="/networking/subnet-pools/${pool.id}"`);
    expect(html).toContain(">Routable IPv4</a>");
  });

  it("uses the ID as the link label for an unnamed verified pool", () => {
    const html = renderToStaticMarkup(<SubnetPoolReference poolId={pool.id} pool={{ ...pool, name: "" }} loading={false} />);
    expect(html).toContain(`>${pool.id}</a>`);
  });

  it("does not link or reveal a name for an unverified or mismatched pool", () => {
    for (const candidate of [undefined, { ...pool, id: "52ecd461-4713-40ae-aab3-b7238453c065" }]) {
      const html = renderToStaticMarkup(<SubnetPoolReference poolId={pool.id} pool={candidate} loading={false} />);
      expect(html).toContain(`>${pool.id}</code>`);
      expect(html).not.toContain("href=");
      expect(html).not.toContain(pool.name);
    }
  });

  it.each([
    [null, "No subnet pool"],
    [undefined, "Subnet pool not reported"],
    [NEUTRON_IPV6_PD_POOL_ID, "IPv6 prefix delegation"],
  ] as const)("distinguishes the native %s reference without creating a pool link", (poolId, label) => {
    const html = renderToStaticMarkup(<SubnetPoolReference poolId={poolId} loading={false} />);
    expect(html).toContain(label);
    expect(html).not.toContain("href=");
  });
});
