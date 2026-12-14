import type { PropsWithChildren } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/openstack/octavia-l7-actions", () => ({
  mutateOctaviaL7Action: vi.fn(),
}));
vi.mock("@/lib/openstack/octavia-component-status-actions", () => ({
  getOctaviaComponentStatus: vi.fn(),
}));
vi.mock("@/hooks/useOctaviaMutationRecovery", () => ({
  useOctaviaMutationRecovery: () => ({}),
}));
vi.mock("@/hooks/queries/useQuotas", () => ({
  useProjectQuotaImpact: () => ({ issues: [] }),
}));
vi.mock("@/hooks/useRegisterOctaviaComponent", () => ({
  useRegisterOctaviaComponent: () => vi.fn(),
}));
vi.mock("@/components/ui/dropdown-menu", () => {
  const Container = ({ children }: PropsWithChildren) => <div>{children}</div>;
  return {
    DropdownMenu: Container,
    DropdownMenuContent: Container,
    DropdownMenuTrigger: Container,
    DropdownMenuItem: ({
      children,
      disabled,
    }: PropsWithChildren<{ disabled?: boolean }>) => (
      <button disabled={disabled}>{children}</button>
    ),
  };
});
vi.mock("@/components/mutations/MutationConfirmationDialog", () => ({
  MutationConfirmationDialog: ({
    description,
    children,
  }: {
    description: React.ReactNode;
    children?: React.ReactNode;
  }) => (
    <>
      <p>{description}</p>
      {children}
    </>
  ),
}));

import { L7PolicyDialog } from "./L7PolicyDialog";
import { L7PolicyPanel } from "./L7PolicyPanel";
import type { OctaviaL7Policy, OctaviaL7Rule } from "@/types/openstack";

const policyId = "564c3265-5933-44c7-a8da-3101e2e66a29";
const listenerId = "620630da-7cc9-45a3-97bc-f519aaa46066";
const poolId = "283d1064-329f-4709-a0ae-764fc80cb23e";
const ruleId = "9bc17a79-6c39-447b-9e95-c06bfb3a7e0c";
const headerId = "e31fd12f-0ef2-453c-aa49-86c7d31d99a0";
const scope = { projectId: "project-a", regionId: "RegionOne" };
const active = {
  project_id: scope.projectId,
  provisioning_status: "ACTIVE",
  operating_status: "OFFLINE",
  admin_state_up: true,
};
const rule: OctaviaL7Rule = {
  ...active,
  id: ruleId,
  type: "PATH",
  compare_type: "EQUAL_TO",
  value: "/ready",
  invert: false,
  l7policy_id: policyId,
};
const policy: OctaviaL7Policy = {
  ...active,
  id: policyId,
  name: "QA routing policy",
  listener_id: listenerId,
  redirect_pool_id: poolId,
  action: "REDIRECT_TO_POOL",
  position: 1,
  rules: [{ id: ruleId }],
};

function renderPanel(
  nextPolicy: OctaviaL7Policy | OctaviaL7Policy[],
  nextRule: OctaviaL7Rule | OctaviaL7Rule[] | null = rule,
  supportsChanges = true,
) {
  return renderToStaticMarkup(
    <L7PolicyPanel
      data={{
        loadBalancer: { ...active, id: "lb", name: "test" },
        listeners: [
          {
            ...active,
            id: listenerId,
            name: "web",
            protocol: "HTTP",
            protocol_port: 80,
          },
        ],
        pools: [
          {
            id: poolId,
            name: "backend",
            protocol: "HTTP",
            provisioning_status: "ACTIVE",
          },
        ],
        l7Policies: Array.isArray(nextPolicy) ? nextPolicy : [nextPolicy],
        l7Rules: Array.isArray(nextRule)
          ? nextRule
          : nextRule
            ? [nextRule]
            : [],
      }}
      supportsChanges={supportsChanges}
      busy={false}
      scope={scope}
      onRefresh={async () => {}}
      onChanged={() => {}}
    />,
  );
}

describe("Octavia L7 error recovery controls", () => {
  it("renders deep link targets for the exact policy and rule", () => {
    const markup = renderPanel(policy);
    expect(markup.split(`id="l7-policy-${policyId}"`)).toHaveLength(2);
    expect(markup.split(`id="l7-rule-${ruleId}"`)).toHaveLength(2);
    expect(markup).toContain(`id="compact-l7-policy-${policyId}"`);
  });

  it("preserves policy positions and related links in read-only views", () => {
    const later = { ...policy, id: "later-policy", position: 2, rules: [] };
    const markup = renderPanel([later, policy], rule, false);
    expect(markup.indexOf(`id="compact-l7-policy-${policyId}"`)).toBeLessThan(
      markup.indexOf('id="compact-l7-policy-later-policy"'),
    );
    expect(markup).toContain(`/networking/load-balancers/lb/pools/${poolId}`);
    expect(markup).not.toContain("Create routing policy");
    expect(markup).not.toContain("Actions for");
  });

  it("shows a compact empty state without unusable routing headers", () => {
    const markup = renderPanel([], null);
    expect(markup).toContain("No L7 policies are configured.");
    expect(markup).toContain("Create routing policy");
    expect(markup).not.toContain("<table");
  });

  it("offers only failed policy deletion for a settled failed policy with a rule", () => {
    const markup = renderPanel({ ...policy, provisioning_status: "ERROR" });
    expect(markup).toMatch(
      /<button>(?:(?!<\/button>)[\s\S])*Delete failed policy<\/button>/,
    );
    expect(markup).not.toContain("Delete rule");
    expect(markup).not.toContain("Disable policy");
    expect(renderPanel(policy)).not.toContain("Delete failed policy");
  });

  it("blocks failed policy deletion while its rule is pending", () => {
    const markup = renderPanel(
      { ...policy, provisioning_status: "ERROR" },
      { ...rule, provisioning_status: "PENDING_UPDATE" },
    );
    expect(markup).toMatch(
      /<button disabled=""[^>]*>(?:(?!<\/button>)[\s\S])*Delete failed policy<\/button>/,
    );
  });

  it("names the rule being removed in the failed policy confirmation", () => {
    const markup = renderToStaticMarkup(
      <L7PolicyDialog
        target={{
          action: "confirm",
          listenerId,
          label: policy.name,
          input: {
            action: "delete-failed-policy",
            policyId,
            poolId,
            sourceRules: [
              {
                id: ruleId,
                settings: {
                  type: "PATH",
                  compare_type: "EQUAL_TO",
                  value: "/ready",
                },
              },
            ],
          },
        }}
        scope={scope}
        loadBalancerId="lb"
        listeners={[]}
        pools={[]}
        busy={false}
        onClose={() => {}}
        onCloseAutoFocus={() => {}}
        onRefresh={async () => {}}
        onSuccess={() => {}}
      />,
    );
    expect(markup).toContain("and its rule");
    expect(markup).toContain("/ready");
    expect(markup).toContain("Its listener and pool will remain.");
  });

  it("offers Disable for an enabled policy with no rules but never offers Enable", () => {
    const markup = renderPanel({ ...policy, rules: [] }, null);
    expect(markup).toMatch(
      /<button>(?:(?!<\/button>)[\s\S])*Disable policy<\/button>/,
    );
    expect(markup).not.toContain("Enable policy");
    const disabled = renderPanel(
      { ...policy, admin_state_up: false, rules: [] },
      null,
    );
    expect(disabled).not.toContain("Enable policy");
    expect(disabled).toContain("Add rule");
    expect(disabled).toContain("Delete policy");
  });

  it("does not infer that a rule is absent if a reference remains but its details are unavailable", () => {
    const markup = renderPanel(policy, null);
    expect(markup).toContain("Unavailable");
    expect(markup).not.toContain("Disable policy");
  });

  it.each(["api.example.test", "[2001:db8::10]:8080"])(
    "shows edit and enable actions for an existing Host rule: %s",
    (value) => {
      const markup = renderPanel(
        { ...policy, admin_state_up: false },
        {
          ...rule,
          type: "HOST_NAME",
          compare_type: "EQUAL_TO",
          value,
        },
      );
      expect(markup).toContain("Hostname Equal To");
      expect(markup).toContain(value);
      expect(markup).toContain("Edit rule");
      expect(markup).toContain("Enable policy");
      expect(markup).toContain("Add rule");
    },
  );

  it("displays the header name and value and offers editing for a disabled policy", () => {
    const markup = renderPanel(
      { ...policy, admin_state_up: false },
      {
        ...rule,
        type: "HEADER",
        key: "X-Release-Channel",
        value: "Preview-v2",
      },
    );
    expect(markup).toContain("HTTP header Equal To");
    expect(markup).toContain("X-Release-Channel:");
    expect(markup).toContain("Preview-v2");
    expect(markup).toContain("Edit rule");
    expect(markup).toContain("Add rule");
  });

  it("labels combined matching and targets each rule independently", () => {
    const header = {
      ...rule,
      id: headerId,
      type: "HEADER",
      key: "X-Release",
      value: "preview",
    };
    const combined = {
      ...policy,
      admin_state_up: false,
      rules: [{ id: ruleId }, { id: headerId }],
    };
    const markup = renderPanel(combined, [rule, header]);
    expect(markup).toContain("All must match");
    expect(markup).toContain('aria-label="Edit rule 1: /ready"');
    expect(markup).toContain('aria-label="Delete rule 2: X-Release: preview"');
    expect(markup).toContain("Enable policy");
    expect(markup).toContain("Add rule");
    const incompleteMarkup = renderPanel(combined, [rule]);
    expect(incompleteMarkup).not.toContain("Enable policy");
    expect(incompleteMarkup).not.toContain("Delete rule");
  });
});
