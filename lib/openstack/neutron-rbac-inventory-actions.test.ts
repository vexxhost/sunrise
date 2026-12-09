import { beforeEach, describe, expect, it, vi } from "vitest";

import { defaultServicePolicy, parseServicePolicy } from "@/lib/service-policy";

const mocks = vi.hoisted(() => ({
  getSession: vi.fn(),
  getServicePolicy: vi.fn(),
  openstackRequest: vi.fn(),
}));
vi.mock("@/lib/session", () => ({ getSession: mocks.getSession }));
vi.mock("@/lib/deployment-config", () => ({
  getServicePolicy: mocks.getServicePolicy,
}));
vi.mock("./request-server", () => ({
  openstackRequest: mocks.openstackRequest,
}));

import { listNeutronRbacInventory } from "./neutron-rbac-inventory-actions";
import { OpenStackRequestError } from "./request";

const scope = {
  projectId: "11111111222243338444555555555555",
  regionId: "RegionOne",
};
const owner = "22222222333344448555666666666666";
const unrelated = "33333333444445558666777777777777";
const id = (number: number) =>
  `00000000-0000-4000-8000-${String(number).padStart(12, "0")}`;
const policy = (number: number, project: string, target: string) => ({
  id: id(number),
  object_id: id(number + 100),
  object_type: "network",
  action: "access_as_shared",
  project_id: project,
  target_tenant: target,
});

describe("Neutron RBAC inventory", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.getSession.mockResolvedValue({
      ...scope,
      keystoneProjectToken: "scoped-token",
    });
    mocks.getServicePolicy.mockReturnValue(defaultServicePolicy);
  });

  it("keeps outgoing, targeted incoming, and explicit wildcard policies without unrelated rows or duplicates", async () => {
    const selfWildcard = policy(1, scope.projectId, "*");
    const incoming = {
      ...policy(3, owner, scope.projectId),
      target_tenant: undefined,
      target_project: "11111111-2222-4333-8444-555555555555",
    };
    mocks.openstackRequest
      .mockResolvedValueOnce({
        rbac_policies: [
          selfWildcard,
          policy(2, scope.projectId, owner),
          policy(5, owner, unrelated),
        ],
      })
      .mockResolvedValueOnce({ rbac_policies: [incoming] })
      .mockResolvedValueOnce({
        rbac_policies: [
          selfWildcard,
          { ...policy(4, owner, "*"), action: "access_as_external" },
        ],
      })
      .mockResolvedValueOnce({
        networks: [
          { id: id(102), name: "Project network" },
          { id: id(104), name: "public" },
        ],
      });

    const result = await listNeutronRbacInventory(scope);
    expect(result).toMatchObject({
      ok: true,
      policies: [
        { id: id(1), direction: "Outgoing", targetProjectId: "*" },
        {
          id: id(2),
          direction: "Outgoing",
          resource: { name: "Project network" },
        },
        {
          id: id(3),
          direction: "Incoming",
          ownerProjectId: owner,
          resource: null,
        },
        {
          id: id(4),
          direction: "All-project grant",
          action: "access_as_external",
          resource: { name: "public" },
        },
      ],
    });
    const calls = mocks.openstackRequest.mock.calls.map(
      ([{ path }]) => new URL(path, "https://neutron.invalid"),
    );
    expect(calls.slice(0, 3).map((url) => url.pathname)).toEqual(
      Array(3).fill("/v2.0/rbac-policies"),
    );
    expect(calls[0].searchParams.get("project_id")).toBe(scope.projectId);
    expect(calls[1].searchParams.get("target_tenant")).toBe(scope.projectId);
    expect(calls[2].searchParams.get("target_tenant")).toBe("*");
    expect(calls[3].searchParams.getAll("id")).toEqual([
      id(101),
      id(102),
      id(103),
      id(104),
    ]);
    expect(calls[3].searchParams.getAll("fields")).toEqual(["id", "name"]);
    expect(
      mocks.openstackRequest.mock.calls.every(
        ([request]) =>
          request.regionId === scope.regionId &&
          request.serviceName === "neutron" &&
          request.errorMode === "throw",
      ),
    ).toBe(true);
  });

  it("keeps policies from an older response when resource metadata is not readable", async () => {
    const group = {
      ...policy(1, owner, scope.projectId),
      object_type: "address-group",
      project_id: undefined,
      tenant_id: owner,
    };
    mocks.openstackRequest
      .mockResolvedValueOnce({ rbac_policies: [] })
      .mockResolvedValueOnce({ rbac_policies: [group] })
      .mockResolvedValueOnce({ rbac_policies: [] })
      .mockRejectedValueOnce(new OpenStackRequestError(403, "Forbidden"));
    await expect(listNeutronRbacInventory(scope)).resolves.toMatchObject({
      ok: true,
      policies: [
        {
          objectType: "address_group",
          ownerProjectId: owner,
          direction: "Incoming",
          resource: null,
        },
      ],
    });
  });

  it("does not infer a grant on ambiguous owner or target fields", async () => {
    mocks.openstackRequest.mockResolvedValue({
      rbac_policies: [
        { ...policy(1, scope.projectId, "*"), tenant_id: owner },
        { ...policy(2, owner, scope.projectId), target_project: unrelated },
      ],
    });
    await expect(listNeutronRbacInventory(scope)).resolves.toEqual({
      ok: true,
      policies: [],
    });
    expect(mocks.openstackRequest).toHaveBeenCalledTimes(3);
  });

  it("reconstructs pagination on the original scope even when a next link supplies a foreign host and filters", async () => {
    mocks.openstackRequest
      .mockResolvedValueOnce({
        rbac_policies: [policy(1, scope.projectId, owner)],
        rbac_policies_links: [
          {
            rel: "next",
            href: `https://alternate.invalid/network/v2.0/rbac-policies.json?marker=${id(1)}&project_id=${unrelated}`,
          },
        ],
      })
      .mockResolvedValueOnce({ rbac_policies: [] })
      .mockResolvedValueOnce({ rbac_policies: [] })
      .mockResolvedValueOnce({
        rbac_policies: [policy(2, scope.projectId, owner)],
      })
      .mockResolvedValueOnce({ networks: [] });
    await expect(listNeutronRbacInventory(scope)).resolves.toMatchObject({
      ok: true,
      policies: [{ id: id(1) }, { id: id(2) }],
    });
    expect(mocks.openstackRequest).toHaveBeenNthCalledWith(
      4,
      expect.objectContaining({
        path: `/v2.0/rbac-policies?project_id=${scope.projectId}&marker=${id(1)}`,
      }),
    );
  });

  it("reports pagination failure instead of showing a partial inventory", async () => {
    const repeated = {
      rbac_policies: [policy(1, scope.projectId, owner)],
      rbac_policies_links: [
        { rel: "next", href: `/v2.0/rbac-policies?marker=${id(1)}` },
      ],
    };
    mocks.openstackRequest
      .mockResolvedValueOnce(repeated)
      .mockResolvedValueOnce({ rbac_policies: [] })
      .mockResolvedValueOnce({ rbac_policies: [] })
      .mockResolvedValueOnce(repeated);
    await expect(listNeutronRbacInventory(scope)).resolves.toMatchObject({
      ok: false,
      retryable: true,
    });
    expect(mocks.openstackRequest).toHaveBeenCalledTimes(4);
  });

  it.each([403, 404, 502])(
    "keeps a failed list (HTTP %s) distinct from an empty project",
    async (status) => {
      mocks.openstackRequest
        .mockResolvedValue({ rbac_policies: [] })
        .mockRejectedValueOnce(
          new OpenStackRequestError(status, "Unavailable"),
        );
      await expect(listNeutronRbacInventory(scope)).resolves.toMatchObject({
        ok: false,
        retryable: status === 502,
      });
    },
  );

  it("does not read outside the authenticated project/region or when Networking is disabled", async () => {
    await expect(
      listNeutronRbacInventory({ ...scope, projectId: owner }),
    ).resolves.toMatchObject({ ok: false });
    await expect(
      listNeutronRbacInventory({ ...scope, regionId: "RegionTwo" }),
    ).resolves.toMatchObject({ ok: false });
    mocks.getServicePolicy.mockReturnValue(
      parseServicePolicy({ disabledServices: "network" }),
    );
    await expect(listNeutronRbacInventory(scope)).resolves.toMatchObject({
      ok: false,
    });
    expect(mocks.openstackRequest).not.toHaveBeenCalled();
  });
});
