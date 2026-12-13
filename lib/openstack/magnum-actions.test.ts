import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  executeOpenStackMutation: vi.fn(),
  guardMutationContext: vi.fn(),
  getClusterTemplate: vi.fn(),
  getOwnedClusterStatus: vi.fn(),
  getOwnedNodeGroupStatus: vi.fn(),
}));

vi.mock("@/lib/openstack/mutations", () => ({
  executeOpenStackMutation: mocks.executeOpenStackMutation,
}));

vi.mock("@/lib/mutation-context", () => ({
  guardMutationContext: mocks.guardMutationContext,
}));
vi.mock("@/lib/openstack/magnum-server", () => ({
  getClusterTemplate: mocks.getClusterTemplate,
  getOwnedClusterStatus: mocks.getOwnedClusterStatus,
  getOwnedNodeGroupStatus: mocks.getOwnedNodeGroupStatus,
}));
vi.mock("@/lib/deployment-config", () => ({
  getServicePolicy: () => ({ disabledServices: [], disabledServicesByRegion: {} }),
}));

import {
  createClusterAction,
  createClusterNodeGroupAction,
  createClusterTemplateAction,
  deleteClusterNodeGroupAction,
  deleteClusterTemplateAction,
  resizeClusterAction,
  signClusterCertificateAction,
  updateClusterTemplateAction,
  upgradeClusterAction,
} from "@/lib/openstack/magnum-actions";
import { deleteMagnumCluster } from "@/lib/openstack/magnum-delete.server";
import {
  buildClusterTemplateLabels,
  buildClusterTemplateRequest,
  resolveClusterTemplateDnsNameserver,
} from "@/lib/openstack/magnum-template";
import type {
  MagnumClusterTemplate,
  MagnumClusterTemplateMutationInput,
} from "@/types/openstack";

const scope = { projectId: "project-a", regionId: "RegionOne" };
const templateId = "8fdbf9b9-64b1-42aa-9fbe-a0b1c64c63b2";
const otherTemplateId = "6a915cdd-ad25-4097-a587-c81bb3038ff7";

function input(
  overrides: Partial<MagnumClusterTemplateMutationInput> = {},
): MagnumClusterTemplateMutationInput {
  return {
    name: "k8s-v1.35.4",
    imageId: "image-a",
    kubernetesVersion: "1.35.4",
    workerFlavorId: "m1.medium",
    controlPlaneFlavorId: "m1.medium",
    networkDriver: "cilium",
    externalNetworkId: "public",
    dnsNameserver: "10.13.55.1",
    public: false,
    masterLoadBalancerEnabled: true,
    apiFloatingIpEnabled: true,
    autoHealingEnabled: true,
    autoScalingEnabled: false,
    ciliumHubbleUiEnabled: false,
    podCidr: "10.100.0.0/16",
    serviceCidr: "10.254.0.0/16",
    clusterDomain: "cluster.local",
    kubeletServingCertVerificationEnabled: false,
    differentFailureDomain: false,
    octaviaLbHealthcheck: true,
    cinderCsiEnabled: true,
    manilaCsiEnabled: true,
    manilaCsiShareNetworkId: "share-network-a",
    keystoneAuthEnabled: true,
    auditLogEnabled: false,
    ...overrides,
  };
}

function template(
  value: MagnumClusterTemplateMutationInput = input(),
): MagnumClusterTemplate {
  return {
    uuid: templateId,
    project_id: scope.projectId,
    ...buildClusterTemplateRequest(value),
  } as unknown as MagnumClusterTemplate;
}

describe("Magnum cluster template mutations", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.guardMutationContext.mockResolvedValue({ ok: true, context: { scope } });
    mocks.getClusterTemplate.mockResolvedValue(template());
    mocks.executeOpenStackMutation.mockResolvedValue({
      ok: true,
      status: "success",
      data: null,
      message: "done",
      scope,
    });
  });

  it("resolves optional DNS from subnet DHCP with a safe driver fallback", () => {
    expect(
      resolveClusterTemplateDnsNameserver("", ["10.13.55.1", " 10.13.55.2 "]),
    ).toBe("10.13.55.1,10.13.55.2");
    expect(
      resolveClusterTemplateDnsNameserver(" 9.9.9.9 ", ["10.13.55.1"]),
    ).toBe("9.9.9.9");
    expect(resolveClusterTemplateDnsNameserver(undefined)).toBe("1.1.1.1");
  });

  it("creates a Kubernetes-only CAPI template with a full version", async () => {
    await createClusterTemplateAction(scope, input());

    expect(mocks.executeOpenStackMutation).toHaveBeenCalledWith(
      expect.objectContaining({
        method: "POST",
        path: "/clustertemplates",
        apiVersion: "container-infra 1.12",
        body: expect.objectContaining({
          coe: "kubernetes",
          server_type: "vm",
          labels: expect.objectContaining({
            kube_tag: "v1.35.4",
            cilium_ipv4pool: "10.100.0.0/16",
            manila_csi_share_network_id: "share-network-a",
          }),
        }),
      }),
    );
  });

  it("uses the selected CNI pool and preserves unknown labels", () => {
    const labels = buildClusterTemplateLabels(
      input({
        networkDriver: "calico",
        customLabels: {
          cilium_ipv4pool: "stale",
          vendor_extension: "preserved",
        },
      }),
    );

    expect(labels.calico_ipv4pool).toBe("10.100.0.0/16");
    expect(labels.cilium_ipv4pool).toBeUndefined();
    expect(labels.vendor_extension).toBe("preserved");
  });

  it("omits unedited driver defaults from labels", () => {
    const labels = buildClusterTemplateLabels(
      input({
        podCidr: "",
        serviceCidr: "",
        clusterDomain: "",
        manilaCsiEnabled: true,
        manilaCsiShareNetworkId: "",
      }),
    );

    expect(labels).toEqual({ kube_tag: "v1.35.4" });
  });

  it("enables verified kubelet serving certificates for new clusters", () => {
    expect(
      buildClusterTemplateLabels(
        input({ kubeletServingCertVerificationEnabled: true }),
      ),
    ).toMatchObject({
      kubelet_serving_cert_verification_enabled: "true",
    });
  });

  it("allows a template to leave DNS and a Manila share network unset", async () => {
    await createClusterTemplateAction(
      scope,
      input({ dnsNameserver: "", manilaCsiShareNetworkId: "" }),
    );

    expect(mocks.executeOpenStackMutation).toHaveBeenCalledWith(
      expect.objectContaining({
        body: expect.objectContaining({ dns_nameserver: null }),
      }),
    );
  });

  it("serializes source-backed driver overrides without materializing defaults", () => {
    const labels = buildClusterTemplateLabels(
      input({
        cniVersion: "v1.18.0",
        ciliumHubbleUiEnabled: true,
        fixedSubnetCidr: "10.42.0.0/24",
        apiServerFloatingIp: "203.0.113.10",
        apiServerCertSans: "kubernetes.example.test,203.0.113.10",
        admissionControlList: "PodSecurity",
        differentFailureDomain: true,
        serverGroupPolicies: "anti-affinity",
        octaviaProvider: "ovn",
        octaviaLbAlgorithm: "SOURCE_IP_PORT",
        octaviaLbHealthcheck: false,
        apiServerLbFlavor: "api-small",
        cinderCsiPluginTag: "v1.35.0",
        cloudProviderTag: "v1.35.0",
        csiSnapshotterTag: "v8.2.0",
      }),
    );

    expect(labels).toMatchObject({
      cilium_tag: "v1.18.0",
      cilium_hubble_ui_enabled: "true",
      fixed_subnet_cidr: "10.42.0.0/24",
      api_server_floating_ip: "203.0.113.10",
      api_server_cert_sans: "kubernetes.example.test,203.0.113.10",
      admission_control_list: "PodSecurity",
      different_failure_domain: "true",
      server_group_policies: "anti-affinity",
      octavia_provider: "ovn",
      octavia_lb_algorithm: "SOURCE_IP_PORT",
      octavia_lb_healthcheck: "false",
      api_server_lb_flavor: "api-small",
      cinder_csi_plugin_tag: "v1.35.0",
      cloud_provider_tag: "v1.35.0",
      csi_snapshotter_tag: "v8.2.0",
    });
    expect(labels).not.toHaveProperty("auto_healing_enabled");
    expect(labels).not.toHaveProperty("auto_scaling_enabled");
    expect(labels).not.toHaveProperty("cinder_csi_enabled");
    expect(labels).not.toHaveProperty("manila_csi_enabled");
  });

  it("sends JSON Patch operations for an edit", async () => {
    await updateClusterTemplateAction(
      scope,
      templateId,
      input({ name: "production" }),
      template(),
    );

    const call = mocks.executeOpenStackMutation.mock.calls[0][0];
    expect(call).toMatchObject({
      method: "PATCH",
      path: `/clustertemplates/${templateId}`,
    });
    expect(call.body).toEqual([
      { op: "replace", path: "/name", value: "production" },
    ]);
  });

  it("serializes changed labels for Magnum JSON Patch", async () => {
    const original = input();
    await updateClusterTemplateAction(
      scope,
      templateId,
      input({ autoScalingEnabled: true }),
      template(original),
    );

    const labelsOperation =
      mocks.executeOpenStackMutation.mock.calls[0][0].body[0];
    expect(labelsOperation).toMatchObject({
      op: "replace",
      path: "/labels",
    });
    expect(JSON.parse(labelsOperation.value)).toMatchObject({
      auto_scaling_enabled: "true",
      kube_tag: "v1.35.4",
    });
  });

  it("deletes a cluster template by UUID", async () => {
    await deleteClusterTemplateAction(scope, templateId);

    expect(mocks.executeOpenStackMutation).toHaveBeenCalledWith(
      expect.objectContaining({
        method: "DELETE",
        path: `/clustertemplates/${templateId}`,
        apiVersion: "container-infra 1.12",
      }),
    );
  });

  it("returns only confirmed template identity and name for creation and updates", async () => {
    const state = { uuid: templateId, project_id: scope.projectId, name: "Saved name", labels: { ignored: "example" } };
    await createClusterTemplateAction(scope, input());
    const created = mocks.executeOpenStackMutation.mock.calls[0][0].transform;
    expect(created(state, 201)).toEqual({ uuid: templateId, name: state.name });
    expect(() => created(state, 202)).toThrow();
    expect(() => created({ ...state, uuid: "not-an-id" }, 201)).toThrow();
    expect(() => created({ ...state, project_id: "project-b" }, 201)).toThrow();

    await updateClusterTemplateAction(scope, templateId, input({ name: state.name }), template());
    const updated = mocks.executeOpenStackMutation.mock.calls[1][0].transform;
    expect(updated({ clustertemplate: state }, 200)).toEqual({ uuid: templateId, name: state.name });
    expect(() => updated(state, 202)).toThrow();
    expect(() => updated({ ...state, uuid: otherTemplateId }, 200)).toThrow();
  });

  it("only acknowledges a completed delete and uses the verified template name", async () => {
    mocks.getClusterTemplate.mockResolvedValueOnce({ ...template(), name: "Renamed template" });
    await deleteClusterTemplateAction(scope, templateId);
    const confirmDeletion = mocks.executeOpenStackMutation.mock.calls[0][0].transform;
    expect(confirmDeletion(null, 204)).toEqual({ uuid: templateId, name: "Renamed template" });
    expect(() => confirmDeletion(null, 202)).toThrow();
  });

  it.each([{ project_id: "project-b" }, { project_id: undefined }, { uuid: otherTemplateId }])(
    "rejects an edit or delete when the lookup does not confirm ownership and identity (%j)",
    async (overrides) => {
      mocks.getClusterTemplate.mockResolvedValue({ ...template(), ...overrides, public: true });
      await expect(updateClusterTemplateAction(scope, templateId, input({ name: "Changed" }), template()))
        .resolves.toMatchObject({ ok: false, error: { code: "permission-denied" } });
      await expect(deleteClusterTemplateAction(scope, templateId))
        .resolves.toMatchObject({ ok: false, error: { code: "permission-denied" } });
      expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
    },
  );

  it("does not read or mutate templates for a no-op, another baseline ID, or a name alias", async () => {
    for (const result of [
      await updateClusterTemplateAction(scope, templateId, input(), template()),
      await updateClusterTemplateAction(scope, otherTemplateId, input({ name: "Changed" }), template()),
      await deleteClusterTemplateAction(scope, "template-name"),
    ]) expect(result).toMatchObject({ ok: false, error: { code: "validation-failed" } });
    expect(mocks.getClusterTemplate).not.toHaveBeenCalled();
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
  });

  it("rejects a version without a patch component", async () => {
    const result = await createClusterTemplateAction(
      scope,
      input({ kubernetesVersion: "1.35" }),
    );

    expect(result).toMatchObject({
      ok: false,
      error: { code: "validation-failed" },
    });
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
  });

  it("rejects prefixed and prerelease Kubernetes versions", async () => {
    for (const kubernetesVersion of ["v1.35.4", "1.35.4-rc.1"]) {
      const result = await createClusterTemplateAction(
        scope,
        input({ kubernetesVersion }),
      );

      expect(result).toMatchObject({
        ok: false,
        error: { code: "validation-failed" },
      });
    }
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
  });

  it("requires the external network used by the current CAPI driver", async () => {
    const invalid = await createClusterTemplateAction(
      scope,
      input({ externalNetworkId: "" }),
    );
    expect(invalid).toMatchObject({
      ok: false,
      error: {
        message:
          "Select the external network required by the current Cluster API driver.",
      },
    });

    const privateApi = await createClusterTemplateAction(
      scope,
      input({ apiFloatingIpEnabled: false, externalNetworkId: "" }),
    );
    expect(privateApi).toMatchObject({ ok: false });
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
  });

  it("accepts blank network ranges to inherit driver defaults", async () => {
    await createClusterTemplateAction(
      scope,
      input({
        podCidr: "",
        serviceCidr: "",
        clusterDomain: "",
      }),
    );

    const body = mocks.executeOpenStackMutation.mock.calls[0][0].body;
    expect(body.labels).not.toHaveProperty("cilium_ipv4pool");
    expect(body.labels).not.toHaveProperty("service_cluster_ip_range");
    expect(body.labels).not.toHaveProperty("dns_cluster_domain");
  });

  it("returns a field-specific message for an empty name", async () => {
    const result = await createClusterTemplateAction(
      scope,
      input({ name: "" }),
    );

    expect(result).toMatchObject({
      ok: false,
      error: { message: "Enter a template name." },
    });
  });
});

describe("Magnum cluster lifecycle mutations", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.executeOpenStackMutation.mockResolvedValue({
      ok: true,
      status: "success",
      data: null,
      message: "done",
      scope,
    });
  });

  it("creates a cluster with explicit capacity and inherited optional settings", async () => {
    await createClusterAction(scope, {
      name: "production-k8s",
      clusterTemplateId: "template-a",
      networkDriver: "cilium",
      controlPlaneCount: 3,
      workerCount: 2,
      createTimeout: 60,
    });

    expect(mocks.executeOpenStackMutation).toHaveBeenCalledWith(
      expect.objectContaining({
        method: "POST",
        path: "/clusters",
        body: {
          name: "production-k8s",
          cluster_template_id: "template-a",
          master_count: 3,
          node_count: 2,
          create_timeout: 60,
          keypair: undefined,
          master_flavor_id: undefined,
          flavor_id: undefined,
          fixed_network: undefined,
          fixed_subnet: undefined,
          master_lb_enabled: undefined,
          floating_ip_enabled: undefined,
        },
      }),
    );
  });

  it("rejects an even control-plane count", async () => {
    const result = await createClusterAction(scope, {
      name: "production-k8s",
      clusterTemplateId: "template-a",
      networkDriver: "cilium",
      controlPlaneCount: 2,
      workerCount: 2,
      createTimeout: 60,
    });

    expect(result).toMatchObject({
      ok: false,
      error: { message: "Control-plane size must be an odd number." },
    });
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
  });

  it("requires project-scoped Manila and OIDC settings at cluster creation", async () => {
    const missingShareNetwork = await createClusterAction(scope, {
      name: "production-k8s",
      clusterTemplateId: "template-a",
      networkDriver: "cilium",
      controlPlaneCount: 3,
      workerCount: 0,
      createTimeout: 60,
      manilaCsiEnabled: true,
    });
    expect(missingShareNetwork).toMatchObject({
      ok: false,
      error: {
        message: "Select a project Manila share network or disable Manila CSI.",
      },
    });

    const missingOidcClient = await createClusterAction(scope, {
      name: "production-k8s",
      clusterTemplateId: "template-a",
      networkDriver: "cilium",
      controlPlaneCount: 3,
      workerCount: 0,
      createTimeout: 60,
      manilaCsiEnabled: false,
      oidcIssuerUrl: "https://identity.example/realms/tenant-a",
    });
    expect(missingOidcClient).toMatchObject({
      ok: false,
      error: {
        message: "Enter an OIDC client ID for the configured issuer.",
      },
    });
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
  });

  describe("manual node-group resize", () => {
    const clusterId = "746e779a-751a-456b-a3e9-c883d734946f";
    const nodeGroupId = "3e1cbb0f-6aea-4a7d-a09b-bcdf74ee8b7b";
    const cluster = { autoScalingEnabled: false, status: "UPDATE_COMPLETE" };
    const group = { role: "worker", nodeCount: 2, minNodeCount: 0, maxNodeCount: 6, status: "UPDATE_COMPLETE" };

    beforeEach(() => {
      mocks.guardMutationContext.mockResolvedValue({ ok: true, context: { scope } });
      mocks.getOwnedClusterStatus.mockResolvedValue(cluster);
      mocks.getOwnedNodeGroupStatus.mockResolvedValue(group);
    });

    it.each([4, 0])("uses the verified worker UUID and records HTTP 202 for a target of %i nodes", async (nodeCount) => {
      await resizeClusterAction(scope, clusterId.toUpperCase(), { nodeGroupId: nodeGroupId.toUpperCase(), nodeCount });
      expect(mocks.getOwnedClusterStatus).toHaveBeenCalledExactlyOnceWith(clusterId, scope.regionId, scope.projectId);
      expect(mocks.getOwnedNodeGroupStatus).toHaveBeenCalledExactlyOnceWith(
        clusterId, nodeGroupId, scope.regionId, scope.projectId,
      );
      expect(mocks.executeOpenStackMutation).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        path: `/clusters/${clusterId}/actions/resize`,
        body: { node_count: nodeCount, nodegroup: nodeGroupId },
      }));
      const [{ transform }] = mocks.executeOpenStackMutation.mock.calls[0];
      expect(transform({ uuid: clusterId }, 202)).toEqual({
        clusterId, nodeGroupId, previousNodeCount: group.nodeCount, nodeCount, canVerifyFailure: true,
      });
      expect(() => transform({ uuid: nodeGroupId }, 202)).toThrow("did not acknowledge");
      expect(() => transform({ uuid: clusterId }, 200)).toThrow("did not acknowledge");
    });

    it("allows an odd control-plane resize even if workers use autoscaling", async () => {
      mocks.getOwnedClusterStatus.mockResolvedValueOnce({ ...cluster, autoScalingEnabled: true });
      mocks.getOwnedNodeGroupStatus.mockResolvedValueOnce({ ...group, role: "master", nodeCount: 1 });
      await resizeClusterAction(scope, clusterId, { nodeGroupId, nodeCount: 3 });
      expect(mocks.executeOpenStackMutation).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        body: { node_count: 3, nodegroup: nodeGroupId },
      }));
    });

    it.each([
      [{ role: "master" }, 2, "odd number"],
      [{ minNodeCount: 1 }, 0, "minimum of 1"],
      [{ maxNodeCount: 3 }, 4, "maximum of 3"],
      [{}, 2, "different from the current"],
    ])("validates the requested count against fresh role, bounds and capacity (%j)", async (changes, nodeCount, message) => {
      mocks.getOwnedNodeGroupStatus.mockResolvedValueOnce({ ...group, ...changes });
      await expect(resizeClusterAction(scope, clusterId, { nodeGroupId, nodeCount })).resolves.toMatchObject({
        ok: false, error: { code: "validation-failed", message: expect.stringContaining(message) },
      });
      expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
    });

    it("does not submit a worker resize if Magnum reports autoscaling", async () => {
      mocks.getOwnedClusterStatus.mockResolvedValueOnce({ ...cluster, autoScalingEnabled: true });
      await expect(resizeClusterAction(scope, clusterId, { nodeGroupId, nodeCount: 4 })).resolves.toMatchObject({
        ok: false, error: { code: "validation-failed", message: expect.stringContaining("Cluster Autoscaler controls") },
      });
      expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
    });

    it("does not inspect or resize children of a foreign or deleting cluster", async () => {
      mocks.getOwnedClusterStatus.mockResolvedValueOnce(null).mockResolvedValueOnce({ ...cluster, status: "DELETE_IN_PROGRESS" });
      for (let attempt = 0; attempt < 2; attempt++) {
        await expect(resizeClusterAction(scope, clusterId, { nodeGroupId, nodeCount: 4 }))
          .resolves.toMatchObject({ ok: false, error: { code: "not-found" } });
      }
      expect(mocks.getOwnedNodeGroupStatus).not.toHaveBeenCalled();
      expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
    });

    it("will not attribute an old failure to a newly accepted retry", async () => {
      mocks.getOwnedNodeGroupStatus.mockResolvedValueOnce({ ...group, status: "UPDATE_FAILED" });
      await resizeClusterAction(scope, clusterId, { nodeGroupId, nodeCount: 4 });
      const [{ transform }] = mocks.executeOpenStackMutation.mock.calls[0];
      expect(transform({ uuid: clusterId }, 202)).toMatchObject({ canVerifyFailure: false });
    });
  });

  it("upgrades the whole cluster without a node-group selector", async () => {
    const clusterId = "746e779a-751a-456b-a3e9-c883d734946f";
    const previousTemplateId = "98c8442b-daf3-4f04-80ef-f1983cbca515";
    const targetTemplateId = "3e1cbb0f-6aea-4a7d-a09b-bcdf74ee8b7b";
    mocks.guardMutationContext.mockResolvedValue({ ok: true, context: { scope } });
    mocks.getOwnedClusterStatus.mockResolvedValueOnce({ status: "UPDATE_COMPLETE", templateId: previousTemplateId });
    await upgradeClusterAction(scope, clusterId.toUpperCase(), {
      clusterTemplateId: targetTemplateId.toUpperCase(),
      maxBatchSize: 2,
    });

    expect(mocks.getOwnedClusterStatus).toHaveBeenCalledExactlyOnceWith(clusterId, scope.regionId, scope.projectId);
    expect(mocks.executeOpenStackMutation).toHaveBeenCalledWith(
      expect.objectContaining({
        method: "POST",
        path: `/clusters/${clusterId}/actions/upgrade`,
        body: { cluster_template: targetTemplateId, max_batch_size: 2 },
      }),
    );
    const [{ transform }] = mocks.executeOpenStackMutation.mock.calls[0];
    expect(transform({ uuid: clusterId }, 202)).toEqual({ uuid: clusterId, previousTemplateId, targetTemplateId });
    expect(() => transform({ uuid: clusterId }, 200)).toThrow("did not acknowledge");
    expect(() => transform({ uuid: targetTemplateId }, 202)).toThrow("did not acknowledge");
  });

  it("does not submit an upgrade for the cluster's current template", async () => {
    const clusterId = "746e779a-751a-456b-a3e9-c883d734946f";
    const targetTemplateId = "3e1cbb0f-6aea-4a7d-a09b-bcdf74ee8b7b";
    mocks.guardMutationContext.mockResolvedValue({ ok: true, context: { scope } });
    mocks.getOwnedClusterStatus.mockResolvedValueOnce({ templateId: targetTemplateId });
    await expect(upgradeClusterAction(scope, clusterId, { clusterTemplateId: targetTemplateId }))
      .resolves.toMatchObject({ ok: false, error: { code: "validation-failed" } });
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
  });

  it("does not submit an upgrade when the cluster does not belong to the active project", async () => {
    mocks.guardMutationContext.mockResolvedValue({ ok: true, context: { scope } });
    mocks.getOwnedClusterStatus.mockResolvedValueOnce(null);
    await expect(upgradeClusterAction(scope, "746e779a-751a-456b-a3e9-c883d734946f", {
      clusterTemplateId: "3e1cbb0f-6aea-4a7d-a09b-bcdf74ee8b7b",
    })).resolves.toMatchObject({ ok: false, error: { code: "not-found" } });
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
  });

  it("acknowledges deletion only for the exact owned cluster and HTTP 204", async () => {
    const clusterId = "746e779a-751a-456b-a3e9-c883d734946f";
    mocks.guardMutationContext.mockResolvedValue({ ok: true, context: { scope } });
    mocks.getOwnedClusterStatus.mockResolvedValueOnce({ status: "CREATE_FAILED" });

    await deleteMagnumCluster(scope, clusterId.toUpperCase());

    expect(mocks.getOwnedClusterStatus).toHaveBeenCalledWith(
      clusterId, scope.regionId, scope.projectId,
    );
    expect(mocks.executeOpenStackMutation).toHaveBeenCalledWith(
      expect.objectContaining({
        method: "DELETE",
        path: `/clusters/${clusterId}`,
        removedResource: { kind: "cluster", id: clusterId },
      }),
    );
    const [{ transform }] = mocks.executeOpenStackMutation.mock.calls[0];
    expect(transform(undefined, 204)).toEqual({ clusterId, canVerifyFailure: true });
    expect(() => transform(undefined, 202)).toThrow("did not acknowledge");
  });

  it("does not mistake an existing DELETE_FAILED for a new failed delete", async () => {
    const clusterId = "746e779a-751a-456b-a3e9-c883d734946f";
    mocks.guardMutationContext.mockResolvedValue({ ok: true, context: { scope } });
    mocks.getOwnedClusterStatus.mockResolvedValueOnce({ status: "DELETE_FAILED" });
    await deleteMagnumCluster(scope, clusterId);
    const [{ transform }] = mocks.executeOpenStackMutation.mock.calls[0];
    expect(transform(undefined, 204)).toEqual({ clusterId, canVerifyFailure: false });
  });

  it("does not delete a cluster without confirming its ownership", async () => {
    mocks.guardMutationContext.mockResolvedValue({ ok: true, context: { scope } });
    mocks.getOwnedClusterStatus.mockResolvedValueOnce(null);
    const result = await deleteMagnumCluster(scope, "746e779a-751a-456b-a3e9-c883d734946f");
    expect(result).toMatchObject({ ok: false, error: { code: "not-found" } });
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
  });

  it("signs a browser-generated client certificate request", async () => {
    const csr = [
      "-----BEGIN CERTIFICATE REQUEST-----",
      "ZmFrZS1jZXJ0aWZpY2F0ZS1yZXF1ZXN0",
      "-----END CERTIFICATE REQUEST-----",
    ].join("\n");

    await signClusterCertificateAction(scope, "cluster-a", csr);

    expect(mocks.executeOpenStackMutation).toHaveBeenCalledWith(
      expect.objectContaining({
        method: "POST",
        path: "/certificates",
        body: { cluster_uuid: "cluster-a", csr },
      }),
    );
  });

  it("rejects certificate data that is not a PKCS#10 PEM request", async () => {
    const result = await signClusterCertificateAction(
      scope,
      "cluster-a",
      "not-a-csr",
    );

    expect(result).toMatchObject({
      ok: false,
      error: { code: "validation-failed" },
    });
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
  });
});

describe("Magnum node-group lifecycle mutations", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.executeOpenStackMutation.mockResolvedValue({
      ok: true,
      status: "success",
      data: null,
      message: "done",
      scope,
    });
  });

  it("creates a node group with its RFC 1123 Kubernetes role", async () => {
    await createClusterNodeGroupAction(scope, "cluster-a", {
      name: "gpu-workers",
      role: "gpu",
      nodeCount: 2,
      minNodeCount: 1,
      maxNodeCount: 4,
      flavorId: "gpu.large",
    });

    expect(mocks.executeOpenStackMutation).toHaveBeenCalledWith(
      expect.objectContaining({
        method: "POST",
        path: "/clusters/cluster-a/nodegroups",
        body: expect.objectContaining({
          name: "gpu-workers",
          role: "gpu",
          merge_labels: true,
          node_count: 2,
          min_node_count: 1,
          max_node_count: 4,
        }),
      }),
    );
    expect(
      mocks.executeOpenStackMutation.mock.calls[0]?.[0]?.body,
    ).not.toHaveProperty("image_id");
  });

  it("rejects node-group names outside RFC 1123", async () => {
    const result = await createClusterNodeGroupAction(scope, "cluster-a", {
      name: "GPU Workers",
      role: "worker",
      nodeCount: 1,
      minNodeCount: 0,
      maxNodeCount: 2,
    });

    expect(result).toMatchObject({
      ok: false,
      error: { code: "validation-failed" },
    });
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
  });

  it("rejects the reserved control-plane role for additional groups", async () => {
    const result = await createClusterNodeGroupAction(scope, "cluster-a", {
      name: "extra-control-plane",
      role: "master",
      nodeCount: 1,
      minNodeCount: 1,
      maxNodeCount: 1,
    });

    expect(result).toMatchObject({
      ok: false,
      error: { code: "validation-failed" },
    });
  });

});

describe("Magnum node-group deletion submission", () => {
  const clusterId = "746e779a-751a-456b-a3e9-c883d734946f";
  const nodeGroupId = "3e1cbb0f-6aea-4a7d-a09b-bcdf74ee8b7b";

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.guardMutationContext.mockResolvedValue({ ok: true, context: { scope } });
    mocks.getOwnedClusterStatus.mockResolvedValue({ status: "CREATE_COMPLETE" });
    mocks.getOwnedNodeGroupStatus.mockResolvedValue({
      is_default: false, role: "worker", status: "CREATE_COMPLETE",
    });
  });

  it.each([{ is_default: true }, { is_default: undefined }, { is_default: false, role: "master" }])(
    "does not delete a protected or unverified group (%j)", async (group) => {
      mocks.getOwnedNodeGroupStatus.mockResolvedValueOnce(group);
      await expect(deleteClusterNodeGroupAction(scope, clusterId, nodeGroupId)).resolves.toMatchObject({
        ok: false, error: { code: "validation-failed" },
      });
      expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
    },
  );

  it.each([null, { status: "DELETE_IN_PROGRESS" }])("does not read children of an unverified parent (%j)", async (parent) => {
    mocks.getOwnedClusterStatus.mockResolvedValueOnce(parent);
    await expect(deleteClusterNodeGroupAction(scope, clusterId, nodeGroupId)).resolves.toMatchObject({ ok: false });
    expect(mocks.getOwnedNodeGroupStatus).not.toHaveBeenCalled();
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
  });

  it("does not mutate when detail does not match the selected group", async () => {
    mocks.getOwnedNodeGroupStatus.mockResolvedValueOnce(null);
    await expect(deleteClusterNodeGroupAction(scope, clusterId, nodeGroupId)).resolves.toMatchObject({
      ok: false, error: { code: "not-found" },
    });
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
  });

  it.each([["CREATE_COMPLETE", true], ["DELETE_FAILED", false]])(
    "requires the exact 204 acceptance and sets the failure guard from %s", async (status, canVerifyFailure) => {
      mocks.getOwnedNodeGroupStatus.mockResolvedValueOnce({
        is_default: false, role: "worker", status,
      });
      await deleteClusterNodeGroupAction(scope, clusterId.toUpperCase(), nodeGroupId.toUpperCase());
      expect(mocks.getOwnedClusterStatus).toHaveBeenCalledExactlyOnceWith(
        clusterId, scope.regionId, scope.projectId,
      );
      expect(mocks.getOwnedNodeGroupStatus).toHaveBeenCalledExactlyOnceWith(
        clusterId, nodeGroupId, scope.regionId, scope.projectId,
      );
      expect(mocks.executeOpenStackMutation).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        method: "DELETE", path: `/clusters/${clusterId}/nodegroups/${nodeGroupId}`, scope,
      }));
      const [{ transform }] = mocks.executeOpenStackMutation.mock.calls[0];
      expect(transform(undefined, 204)).toEqual({ clusterId, nodeGroupId, canVerifyFailure });
      expect(() => transform(undefined, 202)).toThrow("did not acknowledge");
    },
  );
});
