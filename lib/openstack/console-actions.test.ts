import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getSession: vi.fn(),
  getServicePolicy: vi.fn(),
  openstackRequest: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/session", () => ({ getSession: mocks.getSession }));
vi.mock("@/lib/deployment-config", () => ({ getServicePolicy: mocks.getServicePolicy }));
vi.mock("@/lib/openstack/request-server", () => ({
  openstackRequest: mocks.openstackRequest,
}));

import { getRemoteConsoleAction } from "@/lib/openstack/console-actions";
import { OpenStackRequestError } from "./request";

const scope = { projectId: "project-a", regionId: "RegionOne" };
const serverId = "00000000-0000-4000-8000-00000000001a";
const url = "https://console.example.test/vnc_lite.html?path=%3Ftoken%3Dfixture";
const ownedServer = {
  id: serverId,
  name: "Fixture server",
  tenant_id: scope.projectId,
  addresses: {
    primary: [{ addr: "192.0.2.10" }, { addr: "2001:db8::1" }],
    public: [{ addr: "198.51.100.10", "OS-EXT-IPS:type": "floating" }],
  },
};

describe("remote console actions", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.getSession.mockResolvedValue({ ...scope, keystoneProjectToken: "fixture-project-token" });
    mocks.getServicePolicy.mockReturnValue({ disabledServices: [], disabledServicesByRegion: {} });
    mocks.openstackRequest.mockResolvedValueOnce({ server: ownedServer }).mockResolvedValue({
      remote_console: {
        protocol: "vnc",
        type: "novnc",
        url,
      },
    });
  });

  it("verifies ownership before minting the console URL and projects only needed server data", async () => {
    const remote = await getRemoteConsoleAction(scope, serverId.toUpperCase());
    expect(remote.ok && remote.data).toEqual({
      name: ownedServer.name,
      ipv4: "198.51.100.10",
      protocol: "vnc",
      connection: { ok: true, url },
    });
    expect(mocks.openstackRequest).toHaveBeenNthCalledWith(1, expect.objectContaining({
      path: `/servers/${serverId}`, regionId: scope.regionId,
    }));
    expect(mocks.openstackRequest).toHaveBeenNthCalledWith(2, expect.objectContaining({
      path: `/servers/${serverId}/remote-consoles`, regionId: scope.regionId,
      method: "POST", body: { remote_console: { protocol: "vnc", type: "novnc" } },
    }));
  });

  it.each([{ ...scope, regionId: "RegionTwo" }, { ...scope, projectId: "project-b" }])(
    "does not ask Nova for a stale popup scope",
    async (stale) => {
      await expect(getRemoteConsoleAction(stale, serverId)).resolves.toMatchObject({
        ok: false, error: { code: "context-changed" },
      });
      expect(mocks.openstackRequest).not.toHaveBeenCalled();
    },
  );

  it.each([
    { ...ownedServer, tenant_id: "different-project" },
    { ...ownedServer, id: "00000000-0000-4000-8000-00000000001b" },
  ])("does not expose mismatched instance data or mint a URL", async (server) => {
    mocks.openstackRequest.mockReset().mockResolvedValueOnce({ server });
    const result = await getRemoteConsoleAction(scope, serverId);
    expect(result).toMatchObject({ ok: false, error: { code: "not-found" } });
    expect(result).not.toHaveProperty("data");
    expect(mocks.openstackRequest).toHaveBeenCalledTimes(1);
  });

  it("validates the target and protocol before requesting the session", async () => {
    for (const [id, protocol] of [["not-a-uuid", "vnc"], [serverId, "unsupported"], [serverId, ["serial", "vnc"]]]) {
      await expect(getRemoteConsoleAction(scope, id, protocol)).resolves.toMatchObject({
        ok: false, error: { code: "validation-failed" },
      });
    }
    expect(mocks.getSession).not.toHaveBeenCalled();
    expect(mocks.openstackRequest).not.toHaveBeenCalled();
  });

  it("does not contact Nova when the project token is missing", async () => {
    mocks.getSession.mockResolvedValueOnce(scope);
    await expect(getRemoteConsoleAction(scope, serverId)).resolves.toMatchObject({
      ok: false, error: { code: "authentication-required" },
    });
    expect(mocks.openstackRequest).not.toHaveBeenCalled();
  });

  it("does not contact Nova when Compute is disabled in this region", async () => {
    mocks.getServicePolicy.mockReturnValue({ disabledServices: [], disabledServicesByRegion: { REGIONONE: ["compute"] } });
    await expect(getRemoteConsoleAction(scope, serverId)).resolves.toMatchObject({
      ok: false, error: { code: "service-unavailable" },
    });
    expect(mocks.openstackRequest).not.toHaveBeenCalled();
  });

  it.each([
    { protocol: "serial", type: "serial", url },
    { protocol: "vnc", type: "novnc", url: "ftp://console.example.test/test" },
    { protocol: "vnc", type: "novnc", url: "https://user:pass@console.example.test/" },
  ])("rejects unexpected console URLs or protocols before returning them to the browser", async (remote_console) => {
    mocks.openstackRequest.mockResolvedValue({ remote_console });
    const result = await getRemoteConsoleAction(scope, serverId);
    expect(result.ok && result.data.connection).toMatchObject({ ok: false, error: { code: "invalid-response" } });
    expect(result.ok && result.data.connection).not.toHaveProperty("url");
  });

  it("preserves ownership metadata on a temporary console error so the user can reconnect", async () => {
    mocks.openstackRequest.mockRejectedValue(new OpenStackRequestError(409, "discard backend details"));
    await expect(getRemoteConsoleAction(scope, serverId)).resolves.toMatchObject({
      ok: true,
      data: { name: ownedServer.name, connection: { ok: false, error: { code: "conflict", retryable: true } } },
    });
  });

  it("preserves an authorized serial WebSocket URL without treating it as noVNC", async () => {
    const serialUrl = "wss://console.example.test/serial?token=fixture";
    mocks.openstackRequest.mockResolvedValue({ remote_console: { protocol: "serial", type: "serial", url: serialUrl } });
    await expect(getRemoteConsoleAction(scope, serverId, "serial")).resolves.toMatchObject({
      ok: true, data: { protocol: "serial", connection: { ok: true, url: serialUrl } },
    });
  });
});
