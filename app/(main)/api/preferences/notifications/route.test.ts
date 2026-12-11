import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({ getSession: vi.fn(), writePrefs: vi.fn() }));
vi.mock("@/lib/session", () => ({ getSession: mocks.getSession }));
vi.mock("@/lib/prefs", () => ({ writePrefs: mocks.writePrefs }));

import { POST } from "./route";

const oidcIdentity = {
  issuer: "https://identity.example.test/realms/demo",
  subject: "user-one",
};

function request(body: string, origin: string | null = "http://localhost") {
  const headers = new Headers({ "Content-Type": "application/json" });
  if (origin) headers.set("Origin", origin);
  return new NextRequest("http://localhost/api/preferences/notifications", {
    method: "POST",
    headers,
    body,
  });
}

describe("notification mute preferences", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.getSession.mockResolvedValue({ keystoneProjectToken: "project-token", oidcIdentity });
  });

  it.each([true, false])("stores muted=%s only for the current identity", async (muted) => {
    const response = await POST(request(JSON.stringify({ muted, subject: "someone-else" })));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ muted });
    expect(mocks.writePrefs).toHaveBeenCalledWith({ notificationsMuted: muted }, oidcIdentity);
  });

  it("saves normalized account rules without changing global mute", async () => {
    const response = await POST(request(JSON.stringify({
      rules: { services: ["dns", "compute", "dns"], outcomes: ["failed", "succeeded"] },
      subject: "someone-else",
    })));
    const rules = { services: ["compute", "dns"], outcomes: ["succeeded", "failed"] };
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ rules });
    expect(mocks.writePrefs).toHaveBeenCalledWith({ notificationMuteRules: rules }, oidcIdentity);
  });

  it.each(["https://elsewhere.test", null])("refuses an invalid or missing origin (%s)", async (origin) => {
    const response = await POST(request('{"muted":true}', origin));
    expect(response.status).toBe(403);
    expect(mocks.getSession).not.toHaveBeenCalled();
    expect(mocks.writePrefs).not.toHaveBeenCalled();
  });

  it.each([
    "invalid JSON", '{"muted":"false"}', '{}', '{"rules":null}',
    '{"rules":{"services":["unknown"],"outcomes":[]}}',
    '{"rules":{"services":[],"outcomes":["pending"]}}',
    '{"muted":true,"rules":{"services":[],"outcomes":[]}}',
  ])("rejects an invalid payload (%s)", async (body) => {
    expect((await POST(request(body))).status).toBe(400);
    expect(mocks.writePrefs).not.toHaveBeenCalled();
  });

  it.each([{ oidcIdentity }, { keystoneProjectToken: "project-token" }])(
    "requires both a project session and stable identity",
    async (session) => {
      mocks.getSession.mockResolvedValue(session);
      expect((await POST(request('{"muted":true}'))).status).toBe(401);
      expect(mocks.writePrefs).not.toHaveBeenCalled();
    },
  );
});
