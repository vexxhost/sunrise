import type { PropsWithChildren } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  const recovery = { reason: null as string | null };
  return {
    recovery,
    useQuery: vi.fn(({ queryKey }: { queryKey: unknown[] }) => ({
      data: queryKey.includes("octavia-component-recovery")
        ? recovery.reason && { kind: "unconfirmed", message: recovery.reason }
        : [],
    })),
  };
});
vi.mock("@tanstack/react-query", () => ({
  skipToken: Symbol("skipToken"),
  useQuery: mocks.useQuery,
}));
vi.mock("@/components/Providers/Client", () => ({
  getAppQueryClient: () => ({ setQueryData: vi.fn() }),
}));
vi.mock("@/hooks/queries/useLoadBalancers", () => ({
  loadBalancerPoolChoicesQueryOptions: () => ({ queryKey: ["pools"] }),
}));
vi.mock("@/hooks/queries/useQuotas", () => ({
  useProjectQuotaImpact: () => ({ issues: [] }),
}));
vi.mock("@/hooks/useRegisterOctaviaComponent", () => ({
  useRegisterOctaviaComponent: () => vi.fn(),
}));
vi.mock("@/lib/openstack/octavia-actions", () => ({
  listOctaviaTlsSecretsAction: vi.fn(),
  mutateLoadBalancerListenerAction: vi.fn(),
}));
vi.mock("@/components/ui/dialog", () => {
  const Container = ({ children }: PropsWithChildren) => <div>{children}</div>;
  return {
    Dialog: Container,
    DialogContent: Container,
    DialogDescription: Container,
    DialogFooter: Container,
    DialogHeader: Container,
    DialogTitle: Container,
  };
});

import { ListenerMutationDialog } from "./ListenerMutationDialog";

const scope = { projectId: "project-a", regionId: "RegionOne" };
const secretId = "612b9ffa-fbc9-42ea-a78f-600c003c5103";
const active = {
  project_id: scope.projectId,
  provisioning_status: "ACTIVE",
  operating_status: "OFFLINE",
  admin_state_up: false,
};

function renderEdit(
  defaultRef: string | null | undefined,
  clientAuth?: { mode: string; caRef: string | null; crlRef: string | null },
) {
  return renderToStaticMarkup(
    <ListenerMutationDialog
      target={{
        action: "edit",
        listener: {
          ...active,
          id: "listener",
          name: "web",
          protocol: "TERMINATED_HTTPS",
          protocol_port: 443,
          default_tls_container_ref: defaultRef,
          client_authentication: clientAuth?.mode,
          client_ca_tls_container_ref: clientAuth?.caRef,
          client_crl_container_ref: clientAuth?.crlRef,
          sni_container_refs: [
            `https://barbican.example.test/v1/secrets/${secretId}`,
          ],
        },
      }}
      loadBalancer={{
        ...active,
        id: "load-balancer",
        name: "web-lb",
        provider: "amphorav2",
      }}
      capabilities={{
        serviceType: "load-balancer",
        discoveryStatus: "available",
        microversions: { minimum: "2.0", maximum: "2.12" },
        message: "",
      }}
      scope={scope}
      onClose={() => {}}
      onReload={async () => {}}
      onSuccess={() => {}}
    />,
  );
}

it("offers only read-only recovery for an unconfirmed listener edit", () => {
  mocks.recovery.reason = "Octavia did not confirm the update.";
  try {
    const markup = renderEdit(null);
    expect(markup).toContain("Octavia did not confirm the update.");
    expect(markup).toContain("Reload and close");
    expect(markup).not.toContain("Save changes");
    expect(mocks.useQuery).toHaveBeenCalledWith(
      expect.objectContaining({
        queryKey: ["RegionOne", "project-a", "octavia-component-recovery"],
      }),
      expect.objectContaining({ setQueryData: expect.any(Function) }),
    );
  } finally {
    mocks.recovery.reason = null;
  }
});

describe("SNI-only listener editing", () => {
  it("renders SNI controls and loads certificate choices without a default certificate", () => {
    const markup = renderEdit(null);
    expect(markup).toContain("Add SNI certificate");
    expect(markup).toContain(`href="/key-manager/secrets/${secretId}"`);
    expect(markup).toContain("Open SNI certificate 1");
    expect(markup).toContain("Remove SNI certificate 1");
    expect(markup).not.toContain("Replacement certificate");
    expect(mocks.useQuery).toHaveBeenCalledWith(
      expect.objectContaining({
        enabled: true,
        queryKey: [scope.regionId, scope.projectId, "octavia", "tls-secrets"],
      }),
    );
  });

  it("does not offer SNI edits when the default certificate state was not reported", () => {
    expect(renderEdit(undefined)).not.toContain("Add SNI certificate");
  });
});

describe("Listener client certificate authentication", () => {
  it("shows the CA selector for a listener with client authentication enabled", () => {
    const markup = renderEdit(null, {
      mode: "OPTIONAL",
      caRef: "existing-client-ca",
      crlRef: null,
    });
    expect(markup).toContain('id="octavia-listener-client-auth"');
    expect(markup).toContain('id="octavia-listener-client-ca"');
    expect(markup).toContain('id="octavia-listener-client-crl"');
    expect(markup).toContain("PEM-encoded CA certificate");
  });

  it("leaves authentication read-only when a CRL is configured", () => {
    const markup = renderEdit(null, {
      mode: "MANDATORY",
      caRef: "existing-client-ca",
      crlRef: "existing-crl",
    });
    expect(markup).not.toContain('id="octavia-listener-client-auth"');
    expect(markup).toContain('id="octavia-listener-client-crl"');
    expect(markup).toContain("read-only while a revocation list is configured");
    expect(markup).toContain("Add SNI certificate");
  });

  it("allows clearing a list on a listener with authentication disabled", () => {
    const markup = renderEdit(null, {
      mode: "NONE",
      caRef: "existing-client-ca",
      crlRef: "existing-crl",
    });
    expect(markup).toContain('id="octavia-listener-client-crl"');
  });

  it.each([
    { mode: "NONE", caRef: "existing-client-ca", crlRef: null },
    { mode: "OPTIONAL", caRef: null, crlRef: null },
  ])(
    "requires an active client CA configuration before attaching a CRL",
    (config) => {
      expect(renderEdit(null, config)).not.toContain(
        'id="octavia-listener-client-crl"',
      );
    },
  );
});
