import { redirect } from "next/navigation";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  guard: vi.fn(),
  request: vi.fn(),
  enabled: vi.fn(),
  mutate: vi.fn(),
}));
vi.mock("@/lib/mutation-context", () => ({
  guardMutationContext: mocks.guard,
}));
vi.mock("@/lib/deployment-config", () => ({ getServicePolicy: () => ({}) }));
vi.mock("@/lib/service-policy", () => ({ isServiceEnabled: mocks.enabled }));
vi.mock("./request-server", () => ({ openstackRequest: mocks.request }));
vi.mock("./mutations", () => ({ executeOpenStackMutation: mocks.mutate }));

import {
  createNovaServerGroup,
  deleteNovaServerGroup,
  getNovaServerGroup,
  getNovaServerGroupMembers,
  listNovaServerGroups,
} from "./nova-server-group-actions";
import { OpenStackRequestError } from "./request";

const scope = { projectId: "project-a", regionId: "RegionOne" };
const group = {
  id: "00000000-0000-4000-8000-000000000001",
  name: "spread workers",
  policy: "anti-affinity",
  rules: { max_server_per_host: 2 },
  members: ["00000000-0000-4000-8000-000000000003"],
  project_id: scope.projectId,
};
const otherId = "00000000-0000-4000-8000-000000000002";
const foreign = { ...group, id: otherId, project_id: "project-b" };

beforeEach(() => {
  vi.resetAllMocks();
  mocks.enabled.mockReturnValue(true);
  mocks.guard.mockResolvedValue({ ok: true, context: { scope } });
  mocks.mutate.mockResolvedValue({ ok: true });
});

describe("reading Nova server groups", () => {
  it.each([
    ["the list", () => listNovaServerGroups(scope)],
    ["a detail", () => getNovaServerGroup(scope, group.id)],
    [
      "the pre-delete lookup",
      () =>
        deleteNovaServerGroup(scope, {
          id: group.id,
          confirmation: group.name,
        }),
    ],
  ])("preserves the auth refresh redirect from %s", async (_label, run) => {
    mocks.request.mockImplementationOnce(() => redirect("/auth/refresh"));
    await expect(run()).rejects.toMatchObject({
      digest: expect.stringContaining(";/auth/refresh;"),
    });
    expect(mocks.mutate).not.toHaveBeenCalled();
  });

  it("uses the actual offset through capped pages and preserves the active project scope", async () => {
    mocks.request
      .mockResolvedValueOnce({ server_groups: [group] })
      .mockResolvedValueOnce({ server_groups: [foreign] })
      .mockResolvedValueOnce({ server_groups: [] });
    await expect(listNovaServerGroups(scope)).resolves.toMatchObject({
      ok: true,
      data: [group],
    });
    for (const offset of [0, 1, 2]) {
      expect(mocks.request).toHaveBeenNthCalledWith(offset + 1, {
        serviceType: "compute",
        serviceName: "nova",
        apiVersion: "compute 2.64",
        regionId: scope.regionId,
        path: `/os-server-groups?limit=50&offset=${offset}`,
        errorMode: "throw",
      });
    }
  });

  it("does not claim a partial catalog is complete when Nova repeats a page", async () => {
    mocks.request.mockResolvedValue({ server_groups: [group] });
    await expect(listNovaServerGroups(scope)).resolves.toMatchObject({
      ok: false,
      error: { code: "invalid-response" },
    });
    expect(mocks.request).toHaveBeenCalledTimes(2);
  });

  it("returns an owned group's actual members and rules", async () => {
    mocks.request.mockResolvedValue({ server_group: group });
    await expect(getNovaServerGroup(scope, group.id)).resolves.toMatchObject({
      ok: true,
      data: group,
    });
  });

  it("does not expose foreign groups even if Nova allows an admin to read them", async () => {
    mocks.request.mockResolvedValue({ server_group: foreign });
    await expect(getNovaServerGroup(scope, foreign.id)).resolves.toMatchObject({
      ok: false,
      error: { code: "not-found" },
    });
  });

  it("only resolves exact, current group members and omits foreign or missing names", async () => {
    const valid = group.members[0];
    const wrongIdentity = "00000000-0000-4000-8000-000000000004";
    const gone = "00000000-0000-4000-8000-000000000005";
    const transient = "00000000-0000-4000-8000-000000000006";
    const removed = "00000000-0000-4000-8000-000000000007";
    const ids = [valid, otherId, wrongIdentity, gone, transient, removed];
    mocks.request
      .mockResolvedValueOnce({ server_group: { ...group, members: ids.slice(0, -1) } })
      .mockResolvedValueOnce({ server: { id: valid, tenant_id: scope.projectId, name: "worker 1", host: "internal-host" } })
      .mockResolvedValueOnce({ server: { id: otherId, tenant_id: "project-b", name: "foreign worker" } })
      .mockResolvedValueOnce({ server: { id: valid, tenant_id: scope.projectId, name: "unrelated worker" } })
      .mockRejectedValueOnce(new OpenStackRequestError(404, "Missing"))
      .mockRejectedValueOnce(new OpenStackRequestError(503, "Unavailable"));
    const result = await getNovaServerGroupMembers(scope, group.id, ids);
    if (!result.ok) throw new Error(result.error.message);
    expect(result.data).toEqual([
      { id: valid, state: "available", name: "worker 1" },
      { id: otherId, state: "unavailable" },
      { id: wrongIdentity, state: "unavailable" },
      { id: gone, state: "unavailable" },
      { id: transient, state: "unverified" },
      { id: removed, state: "unavailable" },
    ]);
    expect(mocks.request.mock.calls.map(([input]) => input.path)).toEqual([
      "/os-server-groups/" + group.id,
      ...ids.slice(0, -1).map((id) => "/servers/" + id),
    ]);
  });

  it("rejects malformed or oversized member pages and never resolves members of a foreign group", async () => {
    for (const ids of [[], [otherId, otherId], ["../detail"], Array.from({ length: 11 }, (_, i) =>
      "00000000-0000-4000-8000-0000000001" + String(i).padStart(2, "0"),
    )]) {
      await expect(getNovaServerGroupMembers(scope, group.id, ids)).resolves.toMatchObject({
        ok: false, error: { code: "validation-failed" },
      });
    }
    expect(mocks.request).not.toHaveBeenCalled();
    mocks.request.mockResolvedValueOnce({ server_group: foreign });
    await expect(getNovaServerGroupMembers(scope, foreign.id, group.members)).resolves.toMatchObject({
      ok: false, error: { code: "not-found" },
    });
    expect(mocks.request).toHaveBeenCalledOnce();
  });

  it("reports an unsupported microversion distinctly from an empty collection", async () => {
    mocks.request.mockRejectedValue(
      new OpenStackRequestError(406, "Not Acceptable"),
    );
    await expect(listNovaServerGroups(scope)).resolves.toMatchObject({
      ok: false,
      error: { code: "service-unavailable" },
    });
  });

  it("does not read Nova with a changed scope or malformed ID", async () => {
    mocks.guard.mockResolvedValueOnce({
      ok: false,
      result: { ok: false, error: { code: "context-changed" } },
    });
    await expect(listNovaServerGroups(scope)).resolves.toMatchObject({
      ok: false,
      error: { code: "context-changed" },
    });
    await expect(
      getNovaServerGroup(scope, "not-a-uuid"),
    ).resolves.toMatchObject({
      ok: false,
      error: { code: "validation-failed" },
    });
    expect(mocks.request).not.toHaveBeenCalled();
  });
});

describe("managing Nova server groups", () => {
  it("sends a 2.64 policy and rule for strict anti-affinity, with no membership mutation", async () => {
    await createNovaServerGroup(scope, {
      name: " spread workers ",
      policy: "anti-affinity",
      maxServersPerHost: 2,
    });
    expect(mocks.mutate).toHaveBeenCalledWith(
      expect.objectContaining({
        method: "POST",
        apiVersion: "compute 2.64",
        path: "/os-server-groups",
        scope,
        body: {
          server_group: {
            name: group.name,
            policy: group.policy,
            rules: group.rules,
          },
        },
      }),
    );
    const [{ transform }] = mocks.mutate.mock.calls[0];
    expect(transform({ server_group: group })).toMatchObject(group);
    expect(() => transform({ server_group: foreign })).toThrow(
      "Unexpected server group project",
    );
  });

  it("omits rules when Nova should use the policy default", async () => {
    await createNovaServerGroup(scope, {
      name: "prefer spread",
      policy: "soft-anti-affinity",
    });
    expect(mocks.mutate).toHaveBeenCalledWith(
      expect.objectContaining({
        body: {
          server_group: { name: "prefer spread", policy: "soft-anti-affinity" },
        },
      }),
    );
  });

  it.each([
    { policy: "affinity" as const, maxServersPerHost: 2 },
    { policy: "anti-affinity" as const, maxServersPerHost: 0 },
    { policy: "anti-affinity" as const, maxServersPerHost: 1.5 },
  ])(
    "rejects invalid policy/rule combinations without a Nova mutation: %j",
    async (input) => {
      await expect(
        createNovaServerGroup(scope, { name: "workers", ...input }),
      ).resolves.toMatchObject({
        ok: false,
        error: { code: "validation-failed" },
      });
      expect(mocks.mutate).not.toHaveBeenCalled();
    },
  );

  it("verifies the live group and requires its exact name before deleting", async () => {
    mocks.request
      .mockResolvedValueOnce({ server_group: foreign })
      .mockResolvedValue({ server_group: group });
    await expect(
      deleteNovaServerGroup(scope, {
        id: foreign.id,
        confirmation: foreign.name,
      }),
    ).resolves.toMatchObject({
      ok: false,
      error: { code: "not-found" },
    });
    await expect(
      deleteNovaServerGroup(scope, {
        id: group.id,
        confirmation: "wrong name",
      }),
    ).resolves.toMatchObject({
      ok: false,
      error: { code: "validation-failed" },
    });
    expect(mocks.mutate).not.toHaveBeenCalled();
    await deleteNovaServerGroup(scope, {
      id: group.id,
      confirmation: group.name,
    });
    expect(mocks.mutate).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        method: "DELETE",
        path: `/os-server-groups/${group.id}`,
        scope,
      }),
    );
  });
});
