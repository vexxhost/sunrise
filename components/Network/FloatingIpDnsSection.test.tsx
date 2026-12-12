import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { resolveRecordsetName } from "@/lib/openstack/designate-recordset-input";

vi.mock("@/lib/openstack/designate-actions", () => ({
  listDesignateZonesAction: vi.fn(),
}));
vi.mock("@/lib/openstack/floating-ip-dns-actions", () => ({
  createFloatingIpDnsRecordAction: vi.fn(),
  listFloatingIpDnsRecordsAction: vi.fn(),
}));
vi.mock("@/components/Dns/DesignateRecordsetActions", () => ({
  DesignateRecordsetActions: () => <span>Recordset edit and delete</span>,
}));
vi.mock("@/components/Dns/useRecordsetOperation", () => ({
  useRecordsetOperation: () => vi.fn(),
}));

import { FloatingIpDnsSection, useFloatingIpDns } from "./FloatingIpDnsSection";

const scope = { projectId: "project-a", regionId: "RegionOne" };
const address = "192.0.2.15";

function renderRecord(recordName: string) {
  const client = new QueryClient();
  client.setQueryData(
    [scope.regionId, scope.projectId, "floating-ip-dns", "recordsets", address],
    {
      recordsets: [
        {
          id: "record-id",
          zone_id: "zone-id",
          zoneName: "EXAMPLE.test.",
          zoneReady: true,
          name: recordName,
          project_id: scope.projectId,
          status: "ACTIVE",
          action: "NONE",
          type: "A",
          records: [address],
        },
      ],
    },
  );
  function Fixture() {
    const { query } = useFloatingIpDns(scope, address, true);
    return (
      <FloatingIpDnsSection
        scope={scope}
        address={address}
        floatingIpId="floating-ip-id"
        allocationRecordName={resolveRecordsetName("Api", "EXAMPLE.test.", "A")}
        lookup={query}
      />
    );
  }
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <Fixture />
    </QueryClientProvider>,
  );
}

describe("floating IP allocation DNS", () => {
  it("keeps the allocation record read-only regardless of DNS name casing", () => {
    const markup = renderRecord("API.example.test.");
    expect(markup).toContain("From allocation");
    expect(markup).not.toContain("Recordset edit and delete");
  });

  it("still offers edit and delete for another matching DNS name", () => {
    const markup = renderRecord("manual.example.test.");
    expect(markup).not.toContain("From allocation");
    expect(markup).toContain("Recordset edit and delete");
  });
});
