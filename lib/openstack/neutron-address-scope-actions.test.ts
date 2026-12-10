import { beforeEach, describe, expect, it, vi } from "vitest";
import { defaultServicePolicy } from "@/lib/service-policy";

const mocks = vi.hoisted(() => ({
  getSession: vi.fn(), getServicePolicy: vi.fn(), discoverNetworkCapabilities: vi.fn(),
  executeOpenStackMutation: vi.fn(), openstackRequest: vi.fn(),
  listAddressScopeChoices: vi.fn(),
}));
vi.mock("@/lib/session", () => ({ getSession: mocks.getSession }));
vi.mock("@/lib/deployment-config", () => ({ getServicePolicy: mocks.getServicePolicy }));
vi.mock("./capabilities-server", () => ({
  discoverNetworkCapabilities: mocks.discoverNetworkCapabilities, NEUTRON_ADDRESS_SCOPE_EXTENSION: "address-scope",
}));
vi.mock("./mutations", () => ({ executeOpenStackMutation: mocks.executeOpenStackMutation }));
vi.mock("./neutron-policy-resource-choices", () => ({ listAddressScopeChoices: mocks.listAddressScopeChoices }));
vi.mock("./request-server", () => ({ openstackRequest: mocks.openstackRequest }));

import { createAddressScope, deleteAddressScope, listNetworkAddressScopeReferences, listProjectAddressScopeNetworks, renameAddressScope } from "./neutron-address-scope-actions";

const scope = { projectId: "11111111222243338444555555555555", regionId: "RegionOne" };
const foreign = "22222222333344448555666666666666";
const resource = { id: "09f8cb85-4fc7-4199-ac2f-d5ec3197738a", name: "Private scope", project_id: scope.projectId, ip_version: 6, shared: false };
const endpoint = `/v2.0/address-scopes/${resource.id}`;

function session(role = "member") {
  mocks.getSession.mockResolvedValue({ ...scope, keystoneProjectToken: "scoped-token", keystoneProjectRoles: [{ id: "role", name: role }] });
}

describe("Network address scope references", () => {
  const first = "08f18629-4ab8-4394-90f0-dcf66123bd01";
  const second = "52ecd461-4713-40ae-aab3-b7238453c065";

  beforeEach(() => {
    vi.resetAllMocks();
    session();
    mocks.getServicePolicy.mockReturnValue(defaultServicePolicy);
    mocks.discoverNetworkCapabilities.mockResolvedValue({ discoveryStatus: "available", extensions: ["address-scope"] });
  });

  it("requests only exact network IDs and returns only the reported scope fields", async () => {
    mocks.openstackRequest.mockResolvedValue({ networks: [
      { id: first, ipv4_address_scope: null, ipv6_address_scope: resource.id, name: "Do not return the name" },
      { id: second, ipv6_address_scope: resource.id },
    ] });

    await expect(listNetworkAddressScopeReferences(scope, [first, first.toUpperCase()])).resolves.toEqual([
      { id: first, ipv4_address_scope: null, ipv6_address_scope: resource.id },
    ]);
    expect(mocks.openstackRequest).toHaveBeenCalledOnce();
    const url = new URL(mocks.openstackRequest.mock.calls[0][0].path, "https://neutron.invalid");
    expect(url.pathname).toBe("/v2.0/networks");
    expect(url.searchParams.getAll("id")).toEqual([first]);
    expect(url.searchParams.getAll("fields")).toEqual(["id", "ipv4_address_scope", "ipv6_address_scope"]);
  });

  it("does not turn a missing network or missing scope field into an unscoped network", async () => {
    mocks.openstackRequest.mockResolvedValue({ networks: [{ id: first, ipv4_address_scope: null }] });
    await expect(listNetworkAddressScopeReferences(scope, [first, second])).resolves.toEqual([
      { id: first, ipv4_address_scope: null, ipv6_address_scope: undefined },
    ]);
  });

  it("does not read networks for a changed scope, invalid ID, or unsupported deployment", async () => {
    await expect(listNetworkAddressScopeReferences({ ...scope, projectId: foreign }, [first])).rejects.toThrow();
    await expect(listNetworkAddressScopeReferences(scope, ["invalid"])).rejects.toThrow();
    mocks.discoverNetworkCapabilities.mockResolvedValueOnce({ discoveryStatus: "available", extensions: [] });
    await expect(listNetworkAddressScopeReferences(scope, [first])).resolves.toEqual([]);
    expect(mocks.openstackRequest).not.toHaveBeenCalled();
  });
});

describe("Address scope network inventory", () => {
  const first = { id: "08f18629-4ab8-4394-90f0-dcf66123bd01", name: "First network", project_id: scope.projectId };
  const second = { id: "52ecd461-4713-40ae-aab3-b7238453c065", name: "Second network", tenant_id: scope.projectId };

  beforeEach(() => {
    vi.resetAllMocks();
    session("admin");
    mocks.getServicePolicy.mockReturnValue(defaultServicePolicy);
    mocks.listAddressScopeChoices.mockResolvedValue([{ ...resource, project_id: foreign }]);
  });

  it("uses the verified scope's IP family and returns only current-project networks across pages", async () => {
    mocks.openstackRequest.mockResolvedValueOnce({
      networks: [{ ...first, ipv6_address_scope: resource.id.toUpperCase() }],
      networks_links: [{ rel: "next", href: `/v2.0/networks?marker=${first.id}&project_id=${foreign}` }],
    }).mockResolvedValueOnce({
      networks: [
        { ...second, ipv6_address_scope: resource.id },
        { ...first, name: "Foreign network", project_id: foreign, ipv6_address_scope: resource.id },
        { ...first, name: "Conflicting owner", tenant_id: foreign, ipv6_address_scope: resource.id },
        { ...first, ipv4_address_scope: resource.id, ipv6_address_scope: null },
      ],
    });

    await expect(listProjectAddressScopeNetworks(scope, resource.id)).resolves.toEqual({
      networks: [{ id: first.id, name: first.name }, { id: second.id, name: second.name }],
      incomplete: false,
    });
    expect(mocks.listAddressScopeChoices).toHaveBeenCalledExactlyOnceWith(scope, resource.id);
    const requests = mocks.openstackRequest.mock.calls.map(([{ path }]) => new URL(path, "https://neutron.invalid"));
    expect(requests[0].searchParams.get("project_id")).toBe(scope.projectId);
    expect(requests[1].searchParams.get("project_id")).toBe(scope.projectId);
    expect(requests[1].searchParams.get("marker")).toBe(first.id);
    expect(requests[1].searchParams.getAll("fields")).toEqual(["id", "name", "project_id", "tenant_id", "ipv6_address_scope"]);
    expect(requests[1].searchParams.has("ipv6_address_scope")).toBe(false);
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
  });

  it("distinguishes hidden network metadata from a confirmed unscoped network", async () => {
    mocks.listAddressScopeChoices.mockResolvedValue([{ ...resource, ip_version: 4 }]);
    mocks.openstackRequest.mockResolvedValueOnce({ networks: [{ ...first, ipv4_address_scope: null }] })
      .mockResolvedValueOnce({ networks: [first, { ...second, ipv4_address_scope: resource.id }] });

    await expect(listProjectAddressScopeNetworks(scope, resource.id)).resolves.toEqual({ networks: [], incomplete: false });
    await expect(listProjectAddressScopeNetworks(scope, resource.id)).resolves.toEqual({
      networks: [{ id: second.id, name: second.name }], incomplete: true,
    });
  });

  it("does not list networks for a changed project, missing scope grant, or invalid scope ID", async () => {
    await expect(listProjectAddressScopeNetworks({ ...scope, projectId: foreign }, resource.id)).rejects.toThrow();
    await expect(listProjectAddressScopeNetworks(scope, "invalid")).rejects.toMatchObject({ status: 404 });
    expect(mocks.listAddressScopeChoices).not.toHaveBeenCalled();
    mocks.listAddressScopeChoices.mockResolvedValueOnce([]);
    await expect(listProjectAddressScopeNetworks(scope, resource.id)).rejects.toMatchObject({ status: 404 });
    expect(mocks.openstackRequest).not.toHaveBeenCalled();
  });

  it("does not turn a failed or malformed Neutron response into an empty inventory", async () => {
    mocks.openstackRequest.mockRejectedValueOnce(new Error("network request failed"))
      .mockResolvedValueOnce({ networks: null });
    await expect(listProjectAddressScopeNetworks(scope, resource.id)).rejects.toThrow("network request failed");
    await expect(listProjectAddressScopeNetworks(scope, resource.id)).rejects.toThrow();
  });
});

describe("Address scope mutations", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    session();
    mocks.getServicePolicy.mockReturnValue(defaultServicePolicy);
    mocks.discoverNetworkCapabilities.mockResolvedValue({ discoveryStatus: "available", extensions: ["address-scope"] });
    mocks.executeOpenStackMutation.mockResolvedValue({ ok: true });
    mocks.openstackRequest.mockResolvedValue({ address_scope: resource });
  });

  it("creates a private scope in the current project with the selected IP family", async () => {
    await expect(createAddressScope(scope, { name: ` ${resource.name} `, ipVersion: 6 })).resolves.toMatchObject({ ok: true });
    expect(mocks.executeOpenStackMutation).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      scope, method: "POST", path: "/v2.0/address-scopes", body: { address_scope: { name: resource.name, ip_version: 6 } },
    }));
    const { transform } = mocks.executeOpenStackMutation.mock.calls[0][0];
    expect(transform({ address_scope: resource })).toMatchObject(resource);
    for (const unsafe of [{ shared: true }, { project_id: foreign }, { ip_version: 4 }]) {
      expect(() => transform({ address_scope: { ...resource, ...unsafe } })).toThrow();
    }
  });

  it("rejects scope changes, readers, unsupported extensions, and privileged input fields", async () => {
    const create = { name: resource.name, ipVersion: 6 } as const;
    await expect(createAddressScope({ ...scope, projectId: foreign }, create)).resolves.toMatchObject({ ok: false, error: { code: "context-changed" } });
    session("reader");
    await expect(createAddressScope(scope, create)).resolves.toMatchObject({ ok: false, error: { status: 403 } });
    session();
    mocks.discoverNetworkCapabilities.mockResolvedValueOnce({ discoveryStatus: "available", extensions: [] });
    await expect(createAddressScope(scope, create)).resolves.toMatchObject({ ok: false, error: { code: "service-unavailable" } });
    await expect(createAddressScope(scope, { ...create, shared: true } as never)).resolves.toMatchObject({ ok: false, error: { code: "validation-failed" } });
    await expect(renameAddressScope(scope, resource.id, { name: "New", ipVersion: 4 } as never)).resolves.toMatchObject({ ok: false, error: { code: "validation-failed" } });
    expect(mocks.openstackRequest).not.toHaveBeenCalled();
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
  });

  it("only sends the name when renaming a verified owned scope", async () => {
    await expect(renameAddressScope(scope, resource.id, { name: " Renamed " })).resolves.toMatchObject({ ok: true });
    expect(mocks.openstackRequest).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ path: endpoint }));
    expect(mocks.executeOpenStackMutation).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      method: "PUT", path: endpoint, body: { address_scope: { name: "Renamed" } },
    }));
  });

  it("does not write foreign or mismatched address scopes, even for an admin", async () => {
    session("admin");
    mocks.openstackRequest.mockResolvedValueOnce({ address_scope: { ...resource, project_id: foreign } })
      .mockResolvedValueOnce({ address_scope: { ...resource, project_id: foreign } })
      .mockResolvedValueOnce({ address_scope: { ...resource, id: "e3dbac25-f2d4-40f3-aaee-f648dbfe7d2c" } });
    await expect(renameAddressScope(scope, resource.id, { name: "New" })).resolves.toMatchObject({ ok: false, error: { status: 403 } });
    await expect(deleteAddressScope(scope, resource.id, resource.name)).resolves.toMatchObject({ ok: false, error: { status: 403 } });
    await expect(deleteAddressScope(scope, resource.id, resource.name)).resolves.toMatchObject({ ok: false, error: { code: "service-error" } });
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
  });

  it("requires the current typed name and reports Neutron dependency conflicts", async () => {
    await expect(deleteAddressScope(scope, resource.id, "Old name")).resolves.toMatchObject({ ok: false, error: { code: "validation-failed" } });
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
    mocks.executeOpenStackMutation.mockResolvedValueOnce({ ok: false, error: { code: "conflict", status: 409 } });
    await expect(deleteAddressScope(scope, resource.id, resource.name)).resolves.toMatchObject({
      ok: false, error: { status: 409, message: expect.stringContaining("while a subnet pool is associated") },
    });
    expect(mocks.executeOpenStackMutation).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ method: "DELETE", path: endpoint }));
  });
});
