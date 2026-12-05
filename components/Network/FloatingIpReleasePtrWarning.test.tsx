import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  useQuery: vi.fn(),
  readPtr: vi.fn(),
}));

vi.mock("@tanstack/react-query", async (original) => ({
  ...(await original<typeof import("@tanstack/react-query")>()),
  useQuery: mocks.useQuery,
}));
vi.mock("@/lib/openstack/floating-ip-dns-actions", () => ({
  getFloatingIpReverseDnsAction: mocks.readPtr,
}));

import { FloatingIpReleasePtrWarning } from "./FloatingIpReleasePtrWarning";

const scope = { projectId: "project-a", regionId: "RegionOne" };
const target = { floatingIpId: "floating-id", address: "203.0.113.1" };
const empty = {
  status: "INACTIVE",
  action: "NONE",
  name: null,
  ttl: null,
  description: null,
  writeAccess: "allowed",
};
const configured = {
  ...empty,
  status: "ACTIVE",
  name: "mail.example.test.",
  ttl: 300,
};

function render(data: unknown, state = {}) {
  mocks.useQuery.mockReturnValue({
    data,
    isFetching: false,
    isPending: false,
    isError: false,
    ...state,
  });
  return renderToStaticMarkup(
    <FloatingIpReleasePtrWarning scope={scope} target={target} />,
  );
}

describe("Floating IP PTR release warning", () => {
  beforeEach(() => vi.resetAllMocks());

  it("shows a confirmed PTR and advises clearing it before release", () => {
    const markup = render(configured);
    expect(markup).toContain("mail.example.test.");
    expect(markup).toContain("may remain after release");
    expect(markup).toContain("Clear it before releasing");
  });

  it("does not ask a reader to clear a PTR they cannot edit", () => {
    const markup = render({ ...configured, writeAccess: "read-only-role" });
    expect(markup).toContain("mail.example.test.");
    expect(markup).not.toContain("Clear it before releasing");
  });

  it("does not suggest clearing a PTR whose removal is still pending", () => {
    const markup = render({
      ...configured,
      status: "PENDING",
      action: "DELETE",
    });
    expect(markup).toContain("mail.example.test.");
    expect(markup).not.toContain("Clear it before releasing");
  });

  it("keeps the last known target visible during a recheck", () => {
    const markup = render(configured, { isFetching: true });
    expect(markup).toContain("Last known PTR target");
    expect(markup).toContain("mail.example.test.");
  });

  it("does not warn when the current PTR is confirmed absent", () => {
    expect(render(empty)).toBe("");
  });

  it("warns until a fresh read confirms a cached empty state", () => {
    const markup = render(empty, { isFetching: true });
    expect(markup).toContain("Checking reverse DNS");
    expect(markup).toContain("may remain after release");
  });

  it.each([
    [empty, { isError: true }],
    [{ ...empty, status: "PENDING", action: "DELETE" }, {}],
  ])("does not infer absence from an unverified PTR state", (data, state) => {
    expect(render(data, state)).toContain("Reverse DNS could not be confirmed");
  });

  it("rechecks the scoped address and instance binding on mount", async () => {
    const instance = {
      serverId: "server",
      portId: "port",
      fixedIpAddress: "10.0.0.5",
    };
    mocks.useQuery.mockReturnValue({ data: empty });
    renderToStaticMarkup(
      <FloatingIpReleasePtrWarning
        scope={scope}
        target={{ ...target, instance }}
      />,
    );
    const options = mocks.useQuery.mock.lastCall?.[0];
    expect(options).toMatchObject({
      refetchOnMount: "always",
      retry: false,
      queryKey: [
        scope.regionId,
        scope.projectId,
        "floating-ip-dns",
        "reverse-dns",
        target.floatingIpId,
        target.address,
        instance,
      ],
    });
    await options.queryFn();
    expect(mocks.readPtr).toHaveBeenCalledExactlyOnceWith(scope, {
      floatingIpId: target.floatingIpId,
      expectedAddress: target.address,
      instance,
    });
  });
});
