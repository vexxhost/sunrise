import type { FormEvent, ReactElement, ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  state: vi.fn(),
  transition: vi.fn(),
  start: vi.fn<(action: () => void | Promise<void>) => void | Promise<void>>(),
  query: vi.fn(),
  refetch: vi.fn(),
  submit: vi.fn<(event: FormEvent<HTMLFormElement>) => void>(),
  mutate: vi.fn(),
  setDialog: vi.fn(),
  setNotice: vi.fn(),
  setError: vi.fn(),
}));

vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useState: mocks.state,
  useTransition: mocks.transition,
}));
vi.mock("@tanstack/react-query", () => ({ useQuery: mocks.query }));
vi.mock("@/components/cloud/CloudContext", () => ({
  useCloudContext: () => ({ projects: [] }),
}));
vi.mock("@/lib/openstack/designate-actions", () => ({
  listDesignateZoneSharesAction: vi.fn(),
  mutateDesignateZoneShareAction: mocks.mutate,
}));
vi.mock("@/components/ui/dialog", () => ({
  Dialog: ({ open, children }: { open: boolean; children: ReactNode }) =>
    open ? <div>{children}</div> : null,
  DialogContent: ({
    children,
  }: {
    children: ReactElement<{ onSubmit: typeof mocks.submit }>;
  }) => {
    mocks.submit.mockImplementation(children.props.onSubmit);
    return <div>{children}</div>;
  },
  DialogHeader: ({ children }: { children: ReactNode }) => (
    <div>{children}</div>
  ),
  DialogTitle: ({ children }: { children: ReactNode }) => <h2>{children}</h2>,
  DialogDescription: ({ children }: { children: ReactNode }) => (
    <p>{children}</p>
  ),
  DialogFooter: ({ children }: { children: ReactNode }) => (
    <div>{children}</div>
  ),
}));

import { DesignateZoneShares } from "./DesignateZoneShares";

const scope = {
  projectId: "16ade46c85a1435bb86d9138d37da57e",
  regionId: "RegionOne",
};
const zone = {
  id: "a86dba58-0043-4cc6-a1bb-69d5e86f3ca3",
  name: "example.test.",
  type: "PRIMARY",
  status: "ACTIVE",
  action: "NONE",
};
const target = "232e37df46af42089710e2ae39111c2f";
const share = {
  id: "8ec17fe1-d1f9-41b4-aa98-4eeb4c27b720",
  target_project_id: target,
};
const duplicate = "This zone is already shared with that project.";

function renderDialog({
  pending = false,
  existing = false,
  fetching = false,
  error = "",
} = {}) {
  mocks.state
    .mockReturnValueOnce(["share", mocks.setDialog])
    .mockReturnValueOnce(["", vi.fn()])
    .mockReturnValueOnce([target, vi.fn()])
    .mockReturnValueOnce([error, mocks.setError])
    .mockReturnValueOnce(["", mocks.setNotice]);
  mocks.transition.mockReturnValue([pending, mocks.start]);
  mocks.query.mockReturnValue({
    data: existing ? [share] : [],
    isSuccess: true,
    isFetching: fetching,
    refetch: mocks.refetch,
  });
  return renderToStaticMarkup(
    <DesignateZoneShares scope={scope} zone={zone} />,
  );
}

describe("sharing a DNS zone", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.state.mockImplementation((initial) => [initial, vi.fn()]);
    mocks.start.mockImplementation((action) => action());
  });

  it("uses the shared button loading state while the shares list refreshes", () => {
    const markup = renderDialog({ fetching: true });
    const refreshButton = markup.match(
      /<button[^>]*aria-label="Refresh zone shares"[^>]*>/,
    )?.[0];
    expect(refreshButton).toContain('aria-busy="true"');
    expect(refreshButton).toContain('data-loading=""');
  });

  it("keeps the dialog open until the shares refresh so focus can return to an enabled action", async () => {
    mocks.mutate.mockResolvedValue({ ok: true, message: "Zone shared." });
    mocks.refetch.mockImplementation(async () => {
      expect(mocks.setDialog).not.toHaveBeenCalled();
      expect(mocks.setNotice).not.toHaveBeenCalled();
    });
    renderDialog();

    mocks.submit({ preventDefault() {} } as FormEvent<HTMLFormElement>);
    await mocks.start.mock.results[0].value;
    expect(mocks.setDialog).toHaveBeenLastCalledWith(null);
    expect(mocks.setNotice).toHaveBeenLastCalledWith("Zone shared.");
    expect(mocks.refetch).toHaveBeenCalledTimes(1);
  });

  it("refreshes the shares without closing the draft after a conflict", async () => {
    mocks.mutate.mockResolvedValue({
      ok: false,
      error: { message: "Share conflict" },
    });
    renderDialog();

    mocks.submit({ preventDefault() {} } as FormEvent<HTMLFormElement>);
    await mocks.start.mock.results[0].value;
    expect(mocks.setError).toHaveBeenLastCalledWith("Share conflict");
    expect(mocks.refetch).toHaveBeenCalledTimes(1);
    expect(mocks.setDialog).not.toHaveBeenCalled();
    expect(mocks.setNotice).not.toHaveBeenCalled();
  });

  it("does not flash a duplicate error if the refreshed list includes the pending target", () => {
    const markup = renderDialog({ existing: true, pending: true });
    expect(markup).not.toContain(duplicate);
    expect(markup).not.toContain('aria-invalid="true"');
  });

  it("keeps duplicate validation for an idle form", () => {
    const markup = renderDialog({ existing: true });
    expect(markup).toContain(duplicate);
    expect(markup).toContain('aria-invalid="true"');
  });

  it("shows a real request error after submission settles", () => {
    const error = "Policy does not allow this zone to be shared.";
    const markup = renderDialog({ existing: true, error });
    expect(markup).toContain(error);
    expect(markup).not.toContain(duplicate);
  });
});
