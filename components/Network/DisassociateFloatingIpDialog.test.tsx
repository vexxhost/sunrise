import type { ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { MutationConfirmationDialog } from "@/components/mutations/MutationConfirmationDialog";
import { mutationFailure } from "@/lib/mutations";

const mocks = vi.hoisted(() => ({
  confirmation: vi.fn(),
  invalidateQueries: vi.fn(),
  useState: vi.fn(),
  ptrWarning: vi.fn(),
  setState: vi.fn(),
  startTransition: vi.fn<(action: () => Promise<void>) => Promise<void>>(),
}));

vi.mock("react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react")>()),
  useState: mocks.useState,
  useTransition: () => [false, mocks.startTransition],
}));
vi.mock("@tanstack/react-query", () => ({
  useQueryClient: () => ({ invalidateQueries: mocks.invalidateQueries }),
}));
vi.mock("@/components/mutations/MutationConfirmationDialog", () => ({
  MutationConfirmationDialog: (
    props: ComponentProps<typeof MutationConfirmationDialog>,
  ) => {
    mocks.confirmation(props);
    return null;
  },
}));
vi.mock("@/components/Network/FloatingIpReleasePtrWarning", () => ({
  FloatingIpReleasePtrWarning: (props: unknown) => {
    mocks.ptrWarning(props);
    return null;
  },
}));

import { DisassociateFloatingIpDialog } from "./DisassociateFloatingIpDialog";

describe("Floating IP disassociation recovery", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.useState.mockImplementation((initial: unknown) => [
      initial,
      mocks.setState,
    ]);
    mocks.startTransition.mockImplementation((action) => action());
    mocks.invalidateQueries.mockResolvedValue(undefined);
  });

  it.each([false, true])(
    "checks reverse DNS only for release intent (%s)",
    (release) => {
      mocks.useState.mockReturnValueOnce([release, mocks.setState]);
      renderToStaticMarkup(
        <DisassociateFloatingIpDialog
          address="203.0.113.1"
          attachment="instance port"
          projectId="project-a"
          regionId="RegionOne"
          releasePtr={{ floatingIpId: "floating-id" }}
          onChange={vi.fn()}
          onClose={vi.fn()}
          onSuccess={vi.fn()}
        />,
      );
      const confirmation = mocks.confirmation.mock
        .lastCall?.[0] as ComponentProps<typeof MutationConfirmationDialog>;
      renderToStaticMarkup(<>{confirmation.children}</>);
      if (release) {
        expect(mocks.ptrWarning).toHaveBeenCalledExactlyOnceWith({
          scope: { projectId: "project-a", regionId: "RegionOne" },
          target: { floatingIpId: "floating-id", address: "203.0.113.1" },
        });
      } else {
        expect(mocks.ptrWarning).not.toHaveBeenCalled();
      }
    },
  );

  it.each(["unconfirmed response", "thrown request"])(
    "locks retries and shows resource-neutral recovery for an %s",
    async (failure) => {
      const onChange =
        vi.fn<
          ComponentProps<typeof DisassociateFloatingIpDialog>["onChange"]
        >();
      if (failure === "thrown request") {
        onChange.mockRejectedValue(new Error("Request interrupted"));
      } else {
        onChange.mockResolvedValue(
          mutationFailure({
            code: "network-error",
            message: "Could not reach Neutron",
            retryable: true,
          }),
        );
      }
      const onSuccess = vi.fn();
      renderToStaticMarkup(
        <DisassociateFloatingIpDialog
          address="203.0.113.1"
          attachment="instance port"
          projectId="project-a"
          regionId="RegionOne"
          onChange={onChange}
          onClose={() => {}}
          onSuccess={onSuccess}
        />,
      );
      const confirmation = mocks.confirmation.mock
        .lastCall?.[0] as ComponentProps<typeof MutationConfirmationDialog>;
      confirmation.onConfirm();
      await mocks.startTransition.mock.results[0].value;

      expect(mocks.setState).toHaveBeenCalledWith(true);
      expect(mocks.setState).toHaveBeenLastCalledWith(
        expect.stringContaining(
          "affected resource and in the Floating IPs list",
        ),
      );
      expect(mocks.invalidateQueries).toHaveBeenCalledExactlyOnceWith({
        queryKey: ["RegionOne", "project-a"],
      });
      expect(onSuccess).not.toHaveBeenCalled();
    },
  );
});
