import { beforeEach, describe, expect, it, vi } from "vitest";
import { defaultServicePolicy } from "@/lib/service-policy";

const mocks = vi.hoisted(() => ({
  getSession: vi.fn(), getServicePolicy: vi.fn(), discoverNetworkCapabilities: vi.fn(),
  executeOpenStackMutation: vi.fn(), openstackRequest: vi.fn(),
}));
vi.mock("@/lib/session", () => ({ getSession: mocks.getSession }));
vi.mock("@/lib/deployment-config", () => ({ getServicePolicy: mocks.getServicePolicy }));
vi.mock("./capabilities-server", () => ({
  discoverNetworkCapabilities: mocks.discoverNetworkCapabilities, NEUTRON_ADDRESS_SCOPE_EXTENSION: "address-scope",
}));
vi.mock("./mutations", () => ({ executeOpenStackMutation: mocks.executeOpenStackMutation }));
vi.mock("./request-server", () => ({ openstackRequest: mocks.openstackRequest }));

import { createAddressScope, deleteAddressScope, renameAddressScope } from "./neutron-address-scope-actions";

const scope = { projectId: "11111111222243338444555555555555", regionId: "RegionOne" };
const foreign = "22222222333344448555666666666666";
const resource = { id: "09f8cb85-4fc7-4199-ac2f-d5ec3197738a", name: "Private scope", project_id: scope.projectId, ip_version: 6, shared: false };
const endpoint = `/v2.0/address-scopes/${resource.id}`;

function session(role = "member") {
  mocks.getSession.mockResolvedValue({ ...scope, keystoneProjectToken: "scoped-token", keystoneProjectRoles: [{ id: "role", name: role }] });
}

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
