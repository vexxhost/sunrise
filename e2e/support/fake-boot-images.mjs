import { projectId, projectToken } from "./fake-block-storage.mjs";

const currentImageId = "23374d7b-b27c-4c79-8ac4-bff820dcfe01";
const missingImageId = "23374d7b-b27c-4c79-8ac4-bff820dcfe02";
const rootId = "757ca61a-0294-44db-935c-f969709f3801";
const dataId = "757ca61a-0294-44db-935c-f969709f3802";
const serverIds = [1, 2, 3].map(
  (n) => `d7cd477a-f9a2-4f3d-bd1f-84dba2d8710${n}`,
);
const rootAttachmentId = "757ca61a-0294-44db-935c-f969709f3803";
const dataAttachmentId = "757ca61a-0294-44db-935c-f969709f3804";
const replacementAttachmentId = "757ca61a-0294-44db-935c-f969709f3805";
const dataAttachmentPath = `/v2.1/servers/${serverIds[2]}/os-volume_attachments/${dataId}`;
let fixtureAttachment = { id: dataAttachmentId, deleteWithInstance: false, attached: true };
let attachmentWrites = [];
export const candidateAttachmentVolumeId = "757ca61a-0294-44db-935c-f969709f3806";
export const candidateAttachmentVolumeName = "Fixture attachable disk";
export const candidateAttachmentServerId = serverIds[2];
const candidateRequestId = "req-28484b3a-5936-4930-a0da-9c2ce62858a9";
const firstVolumeMarker = "757ca61a-0294-44db-935c-f969709f3808";
const firstServerMarker = serverIds[0];
let attachScenario;
let recoveryScenario;
export const recoveryServerId = serverIds[0];
export const recoveryRequestId = "req-28484b3a-5936-4930-a0da-9c2ce6285810";
const recoverySnapshotId = "23374d7b-b27c-4c79-8ac4-bff820dcfe10";

function candidateVolume() {
  return {
    id: candidateAttachmentVolumeId,
    name: candidateAttachmentVolumeName,
    status: attachScenario.confirmed ? "in-use" : attachScenario.volumeStatus,
    size: 2,
    volume_type: "default",
    multiattach: false,
    bootable: "false",
    attachments: attachScenario.confirmed ? [{
      volume_id: candidateAttachmentVolumeId,
      server_id: candidateAttachmentServerId,
      attachment_id: "757ca61a-0294-44db-935c-f969709f3807",
      device: "/dev/vdc",
    }] : [],
    "os-vol-tenant-attr:tenant_id": projectId,
  };
}

const attachedNetworks = ["Private fixture network", "External fixture network"].map((name, index) => ({
  id: `c6ed46d9-60c3-4fdb-bd82-6bf0b8d2910${index + 1}`,
  name, project_id: projectId, shared: false, admin_state_up: true, subnets: [],
  "router:external": index === 1,
}));
const unavailableNetworkId = "c6ed46d9-60c3-4fdb-bd82-6bf0b8d29103";
const portNetworks = [attachedNetworks[0].id, attachedNetworks[0].id, attachedNetworks[1].id, unavailableNetworkId];
const attachedPorts = ["private-a", "private-b", "external", "unverified"].map((name, index) => ({
  id: `c6ed46d9-60c3-4fdb-bd82-6bf0b8d2920${index + 1}`,
  name, network_id: portNetworks[index],
  project_id: projectId, device_id: serverIds[2], device_owner: "compute:nova",
  admin_state_up: true, status: "ACTIVE", mac_address: `02:00:00:00:00:0${index + 1}`,
  fixed_ips: [{ ip_address: `192.0.2.${index + 10}`, subnet_id: "" }], security_groups: [],
}));
const instanceFloatingIp = {
  id: "c6ed46d9-60c3-4fdb-bd82-6bf0b8d29301",
  project_id: projectId,
  floating_network_id: attachedNetworks[1].id,
  floating_ip_address: "203.0.113.10",
  port_id: attachedPorts[3].id,
  fixed_ip_address: attachedPorts[3].fixed_ips[0].ip_address,
  description: "",
  status: "ACTIVE",
  revision_number: 1,
};
const unreadableInstanceId = "d7cd477a-f9a2-4f3d-bd1f-84dba2d87104";
const foreignInstanceId = "d7cd477a-f9a2-4f3d-bd1f-84dba2d87105";
const detailPorts = [
  { name: "unattached fixture", device_owner: "", device_id: "" },
  { name: "unreadable instance fixture", device_id: unreadableInstanceId },
  { name: "foreign instance fixture", device_id: foreignInstanceId },
  { name: "router fixture", device_owner: "network:router_interface", device_id: serverIds[2] },
].map((port, index) => ({
  ...attachedPorts[0],
  id: `c6ed46d9-60c3-4fdb-bd82-6bf0b8d2940${index + 1}`,
  ...port,
}));

let recentLogReads = 0;
let olderActivityPageReads = 0;
let consoleRequests = 0;
let consoleInstanceReads = 0;
const portInstanceReads = { catalog: 0, instance: 0 };
let unattachedPortReads = 0;
let rejectNextInstanceCatalog = false;
const detailReads = { flavors: 0, computeDiscovery: 0, networkDiscovery: 0, networkCatalog: 0, externalNetworks: 0, attachedNetworks: 0 };

export function bootImageFixture(method, url, headers, body) {
  const json = (body, status = 200) => ({ status, body });
  const authorized = headers["x-auth-token"] === projectToken;
  const version = headers["openstack-api-version"];
  if (url.pathname === "/fixture-nova-image-recovery") {
    if (method === "POST") {
      if (body?.reset) recoveryScenario = undefined;
      else {
        recoveryScenario ??= { writes: [], reply: 503, sourceFailure: false, omitReceipt: false };
        for (const prop of ["reply", "sourceFailure", "omitReceipt"]) {
          if (Object.hasOwn(body ?? {}, prop)) recoveryScenario[prop] = body[prop];
        }
      }
    }
    return json(recoveryScenario ?? null);
  }
  if (recoveryScenario) {
    const path = `/v2.1/servers/${recoveryServerId}`;
    if (method === "POST" && url.pathname === path + "/action") {
      if (!authorized) return json({}, 403);
      if (!(body?.rebuild && version === "compute 2.79") &&
          !(body?.createImage && version === "compute 2.45")) return json({}, 400);
      recoveryScenario.writes.push(body.rebuild ? "rebuild" : "createImage");
      return {
        ...json(body.createImage && recoveryScenario.reply === 202 ? { image_id: recoverySnapshotId } : {}, recoveryScenario.reply),
        headers: recoveryScenario.omitReceipt ? undefined : { "x-openstack-request-id": recoveryRequestId },
      };
    }
    const activityPath = path + "/os-instance-actions";
    if (method === "GET" && url.pathname.startsWith(activityPath)) {
      if (!authorized) return json({}, 403);
      const request = {
        action: recoveryScenario.writes.at(-1), instance_uuid: recoveryServerId, project_id: projectId,
        request_id: recoveryRequestId, start_time: "2025-01-01T00:01:00Z", user_id: null, message: null,
      };
      if (url.pathname === activityPath) return json({ instanceActions: [] });
      return url.pathname === activityPath + "/" + recoveryRequestId && request.action
        ? json({ instanceAction: { ...request, events: [] } })
        : json({}, 404);
    }
    if (method === "GET" && url.pathname === path && version === "compute 2.45" && recoveryScenario.sourceFailure)
      return json({}, 503);
    if (method === "GET" && url.pathname === `/v2/images/${recoverySnapshotId}`) {
      return authorized
        ? json({ id: recoverySnapshotId, owner: projectId, name: "Fixture snapshot", status: "killed" })
        : json({}, 403);
    }
  }
  if (url.pathname === "/fixture-new-volume-attach") {
    if (method === "POST") {
      if (body?.reset) attachScenario = undefined;
      else {
        attachScenario ??= {
          locked: false, volumeStatus: "available", confirmed: false, rejectReply: false, writes: [],
          catalogReads: { volume: [], instance: [] },
          exactReads: { volume: 0, instance: 0 },
        };
        if (typeof body?.locked === "boolean") attachScenario.locked = body.locked;
        if (typeof body?.volumeStatus === "string") attachScenario.volumeStatus = body.volumeStatus;
        if (typeof body?.confirmed === "boolean") attachScenario.confirmed = body.confirmed;
        if (typeof body?.rejectReply === "boolean") attachScenario.rejectReply = body.rejectReply;
        if (typeof body?.completeBeforeReply === "boolean")
          attachScenario.completeBeforeReply = body.completeBeforeReply;
        if (typeof body?.paged === "boolean") attachScenario.paged = body.paged;
        if (typeof body?.failNextPage === "boolean") attachScenario.failNextPage = body.failNextPage;
        if (typeof body?.targetMissing === "boolean") attachScenario.targetMissing = body.targetMissing;
      }
    }
    return json(attachScenario ?? null);
  }
  if (attachScenario) {
    const serverPath = `/v2.1/servers/${candidateAttachmentServerId}`;
    const volumePath = `/v3/${projectId}/volumes`;
    if (method === "GET" && url.pathname === `${volumePath}/${candidateAttachmentVolumeId}`) {
      attachScenario.exactReads.volume++;
      if (!authorized) return json({}, 403);
      return attachScenario.targetMissing ? json({}, 404) : json({ volume: candidateVolume() });
    }
    if (method === "GET" && url.pathname === `${volumePath}/detail`) {
      if (!authorized) return json({}, 403);
      const marker = url.searchParams.get("marker");
      const name = url.searchParams.get("name");
      attachScenario.catalogReads.volume.push({ marker, limit: url.searchParams.get("limit"), ...(name && { name }) });
      if (name) return json({ volumes: name === candidateAttachmentVolumeName ? [candidateVolume()] : [] });
      if (!attachScenario.paged) return json({ volumes: [candidateVolume()] });
      if (!marker) return json({
        volumes: [{ ...candidateVolume(), id: firstVolumeMarker, status: "maintenance" }],
        volumes_links: [{ rel: "next" }],
      });
      if (marker !== firstVolumeMarker) return json({}, 400);
      if (attachScenario.failNextPage) {
        attachScenario.failNextPage = false;
        return json({}, 503);
      }
      return json({ volumes: [candidateVolume()] });
    }
    if (method === "GET" && url.pathname === "/v2.1/servers/detail") {
      if (!authorized) return json({}, 403);
      const marker = url.searchParams.get("marker");
      const name = url.searchParams.get("name");
      attachScenario.catalogReads.instance.push({ marker, limit: url.searchParams.get("limit"), ...(name && { name }) });
      const candidate = {
        id: candidateAttachmentServerId,
        tenant_id: projectId,
        name: "Fixture boot provenance",
        status: "ACTIVE",
        locked: attachScenario.locked,
        "os-extended-volumes:volumes_attached": attachScenario.confirmed
          ? [{ id: candidateAttachmentVolumeId }]
          : [],
      };
      if (name) return json({ servers: name === "^" + candidate.name + "$" ? [candidate] : [] });
      if (!attachScenario.paged) return json({ servers: [candidate] });
      if (!marker) return json({
        servers: [{ ...candidate, id: firstServerMarker, locked: true }],
        servers_links: [{ rel: "next", href: `/v2.1/servers/detail?marker=${firstServerMarker}` }],
      });
      if (marker !== firstServerMarker) return json({}, 400);
      if (attachScenario.failNextPage) {
        attachScenario.failNextPage = false;
        return json({}, 503);
      }
      return json({ servers: [candidate] });
    }
    if (method === "POST" && url.pathname === `${serverPath}/os-volume_attachments`) {
      if (!authorized) return json({}, 403);
      attachScenario.writes.push({ version, body });
      if (body?.volumeAttachment?.volumeId !== candidateAttachmentVolumeId || version !== "compute 2.79")
        return json({}, 400);
      if (attachScenario.completeBeforeReply) attachScenario.confirmed = true;
      if (attachScenario.rejectReply) return json({}, 503);
      return {
        ...json({ volumeAttachment: { volumeId: candidateAttachmentVolumeId, serverId: candidateAttachmentServerId, device: "/dev/vdc" } }),
        headers: { "x-openstack-request-id": candidateRequestId },
      };
    }
    if (method === "GET" && url.pathname === `${serverPath}/os-instance-actions/${candidateRequestId}`) {
      return authorized ? json({ instanceAction: {
        action: "attach_volume",
        instance_uuid: candidateAttachmentServerId,
        project_id: projectId,
        request_id: candidateRequestId,
        events: [{
          event: "compute_attach_volume",
          result: attachScenario.confirmed ? "Success" : null,
          finish_time: attachScenario.confirmed ? "2025-01-01T00:01:00Z" : null,
        }],
      } }) : json({}, 403);
    }
  }
  if (method === "POST" && url.pathname === "/fixture-boot-volume-attachment") {
    if (body?.reset) {
      fixtureAttachment = { id: dataAttachmentId, deleteWithInstance: false, attached: true };
      attachmentWrites = [];
    } else {
      if (body?.replace) fixtureAttachment.id = replacementAttachmentId;
      if (typeof body?.deleteWithInstance === "boolean")
        fixtureAttachment.deleteWithInstance = body.deleteWithInstance;
    }
    return json(fixtureAttachment);
  }
  if (method === "GET" && url.pathname === "/fixture-boot-volume-attachment")
    return json({ ...fixtureAttachment, writes: attachmentWrites });
  if (url.pathname === dataAttachmentPath) {
    if (!authorized) return json({}, 403);
    if (method === "DELETE" || method === "PUT") {
      attachmentWrites.push({ method, version, body });
      if (!fixtureAttachment.attached) return json({}, 404);
      if (method === "DELETE" && version === "compute 2.79") {
        fixtureAttachment.attached = false;
        return json(null, 202);
      }
      if (method === "PUT" && version === "compute 2.85" && body?.volumeAttachment?.volumeId === dataId) {
        fixtureAttachment.deleteWithInstance = body.volumeAttachment.delete_on_termination;
        return json(null, 202);
      }
      return json({}, 400);
    }
    if (method === "GET" && version === "compute 2.89" && fixtureAttachment.attached) {
      return json({ volumeAttachment: {
        volumeId: dataId, serverId: serverIds[2], device: "/dev/vdb",
        attachment_id: fixtureAttachment.id,
        delete_on_termination: fixtureAttachment.deleteWithInstance,
      } });
    }
    return json({}, 404);
  }
  if (method === "POST" && url.pathname === "/fixture-reject-next-instance-catalog") {
    rejectNextInstanceCatalog = true;
    return json({});
  }
  if (method === "POST" && url.pathname === `/v2.1/servers/${serverIds[0]}/remote-consoles`) {
    if (!authorized) return json({}, 403);
    if (version !== "compute 2.79") return json({}, 406);
    const { protocol, type } = body?.remote_console ?? {};
    if (protocol !== "vnc" || type !== "novnc") return json({}, 400);
    if (++consoleRequests % 3 === 2) return json({}, 503);
    const path = `/fixture-console-socket?token=fixture-${consoleRequests}`;
    return json({ remote_console: {
      protocol,
      type,
      url: `http://127.0.0.1:18888/fixture-console?${new URLSearchParams({ path })}`,
    } });
  }
  if (
    method === "POST" &&
    url.pathname === `/v2.1/servers/${serverIds[0]}/action` &&
    body?.["os-getConsoleOutput"]
  ) {
    if (!authorized) return json({}, 403);
    if (version !== "compute 2.79") return json({}, 406);
    const { length } = body["os-getConsoleOutput"];
    if (length === undefined) return json({ output: "x".repeat(2 * 1024 * 1024) });
    if (length === 35) return json({ output: "Boot complete\nConsole ready\n" });
    if (length === 80) {
      switch (recentLogReads++ % 5) {
        case 0:
          return json({ output: `${"long-".repeat(150)}\nConsole ready\n` });
        case 1:
        case 3:
          return json({}, 503);
        case 2:
          return json({}, 403);
        default:
          return json({ output: "Fresh console output\n" });
      }
    }
    return json({}, 400);
  }
  if (method !== "GET") return null;
  if (url.pathname === "/fixture-console-instance-reads") return json(consoleInstanceReads);
  if (url.pathname === "/fixture-port-instance-reads") return json(portInstanceReads);
  if (url.pathname === "/fixture-unattached-port-reads") return json(unattachedPortReads);
  if (url.pathname === "/v2.1/servers/detail") {
    portInstanceReads.catalog++;
    if (rejectNextInstanceCatalog) {
      rejectNextInstanceCatalog = false;
      return json({}, 503);
    }
  }
  if (url.pathname === "/fixture-instance-detail-reads") return json(detailReads);
  if (authorized && url.pathname === "/v2.1/flavors/detail") detailReads.flavors++;
  if (url.pathname === "/v2.1/" || url.pathname === "/v2.1") {
    if (authorized) detailReads.computeDiscovery++;
    return authorized
      ? json({
          version: {
            id: "v2.1",
            status: "CURRENT",
            min_version: "2.1",
            version: "2.100",
          },
        })
      : json({}, 403);
  }
  if (url.pathname === "/v2.0/extensions") {
    if (!authorized) return json({}, 403);
    detailReads.networkDiscovery++;
    return json({ extensions: [
      { alias: "revision-if-match" }, { alias: "floating-ip-port-forwarding" },
    ] });
  }
  if (url.pathname === "/v2.0/networks") {
    if (!authorized) return json({}, 403);
    if (url.searchParams.get("router:external") === "true") {
      detailReads.externalNetworks++;
      return json({ networks: attachedNetworks.filter((network) => network["router:external"]) });
    }
    detailReads.networkCatalog++;
    return json({ networks: attachedNetworks });
  }
  if (url.pathname === `/v2.0/networks/${unavailableNetworkId}`) {
    if (authorized) detailReads.attachedNetworks++;
    return json({}, 403);
  }
  const network = attachedNetworks.find(({ id }) => url.pathname === `/v2.0/networks/${id}`);
  if (network) {
    if (!authorized) return json({}, 403);
    detailReads.attachedNetworks++;
    return json({ network });
  }
  const port = [...attachedPorts, ...detailPorts].find(({ id }) => url.pathname === `/v2.0/ports/${id}`);
  if (port === detailPorts[0]) unattachedPortReads++;
  if (port) return authorized ? json({ port }) : json({}, 403);
  if (url.pathname === "/v2.0/floatingips") {
    if (!authorized) return json({}, 403);
    const portId = url.searchParams.get("port_id");
    return json({ floatingips: portId === instanceFloatingIp.port_id ? [instanceFloatingIp] : [] });
  }
  if (method === "GET" && url.pathname === `/v2.0/floatingips/${instanceFloatingIp.id}`) {
    return authorized ? json({ floatingip: instanceFloatingIp }) : json({}, 403);
  }
  if (method === "GET" && url.pathname === `/v2.0/floatingips/${instanceFloatingIp.id}/port_forwardings`) {
    return authorized ? json({ port_forwardings: [] }) : json({}, 403);
  }
  if (serverIds.some((id) => url.pathname === `/v2.1/servers/${id}/os-interface`)) {
    if (!authorized) return json({}, 403);
    return json({ interfaceAttachments: url.pathname.includes(serverIds[2])
      ? attachedPorts.map(({ id }) => ({ port_id: id })) : [] });
  }
  const activityServer = serverIds.slice(1).find((id) =>
    url.pathname.startsWith(`/v2.1/servers/${id}/os-instance-actions`),
  );
  if (activityServer) {
    const activityPath = `/v2.1/servers/${activityServer}/os-instance-actions`;
    if (!authorized) return json({}, 403);
    if (version !== "compute 2.79") return json({}, 406);
    const summary = {
      action: "start",
      instance_uuid: activityServer,
      project_id: projectId,
      user_id: null,
      request_id: `req-${activityServer}`,
      start_time: "2025-01-01T00:00:00Z",
      message: null,
    };
    const olderRequest = `req-${serverIds[2]}`;
    const older = { ...summary, action: "stop", request_id: olderRequest };
    if (url.pathname === activityPath) {
      if (url.searchParams.get("limit") !== "25") return json({}, 400);
      const marker = url.searchParams.get("marker");
      if (!marker) return json({
        instanceActions: [summary],
        links: [{ rel: "next", href: `${activityPath}?limit=25&marker=${summary.request_id}` }],
      });
      if (activityServer === serverIds[2] || marker !== summary.request_id) return json({}, 400);
      return json({ instanceActions: [{
        ...older,
        message: `Fixture page read ${++olderActivityPageReads}`,
      }] });
    }
    if (url.pathname !== `${activityPath}/${olderRequest}`) return json({}, 404);
    return json({ instanceAction: {
      ...older,
      events: [{
        event: "compute_stop_instance",
        start_time: null,
        finish_time: "2025-01-01T00:01:00Z",
        result: "Success",
        host: "internal-fixture-host",
        traceback: "internal trace",
      }],
    } });
  }
  const serverIndex = serverIds.findIndex(
    (id) => url.pathname === `/v2.1/servers/${id}`,
  );
  if (
    [serverIds[2], unreadableInstanceId, foreignInstanceId].some(
      (id) => url.pathname === `/v2.1/servers/${id}`,
    )
  ) portInstanceReads.instance++;
  if (url.pathname === `/v2.1/servers/${unreadableInstanceId}`) return json({}, 403);
  if (url.pathname === `/v2.1/servers/${foreignInstanceId}`) return authorized
    ? json({ server: { id: foreignInstanceId, tenant_id: "other-project", name: "Foreign fixture instance" } })
    : json({}, 403);
  if (serverIndex !== -1) {
    if (serverIndex === 0) consoleInstanceReads++;
    if (!authorized) return json({}, 403);
    const rootBacked = serverIndex === 2;
    if (rootBacked && attachScenario && method === "GET") {
      attachScenario.exactReads.instance++;
      if (attachScenario.targetMissing) return json({}, 404);
    }
    if (
      version !== "compute 2.79" &&
      version !== "compute 2.89" &&
      !(version === "compute 2.45" && recoveryScenario && serverIndex === 0) &&
      version !== "compute 2.96" &&
      version !== "compute 2.100" &&
      (version !== "compute 2.98" || rootBacked)
    )
      return json({}, 406);
    const imageId = serverIndex === 1 ? missingImageId : currentImageId;
    return json({
      server: {
        id: serverIds[serverIndex],
        tenant_id: projectId,
        name: "Fixture boot provenance",
        status: "ACTIVE",
        locked: rootBacked && attachScenario?.locked === true,
        ...(recoveryScenario ? { "OS-EXT-STS:task_state": null } : {}),
        addresses: {},
        created: "2025-01-01T00:00:00Z",
        updated: "2025-01-01T00:00:01Z",
        flavor: {
          original_name: "Fixture flavor",
          vcpus: 1,
          ram: 512,
          disk: 8,
        },
        "OS-EXT-SRV-ATTR:root_device_name": "/dev/vda",
        "OS-EXT-SRV-ATTR:hostname": "fixture-instance",
        pinned_availability_zone: "fixture-zone",
        ...(version === "compute 2.100"
          ? {
              scheduler_hints: {
                target_cell: ["internal-fixture-cell"],
                ...(serverIndex === 0
                  ? {
                      group: ["efa9c5fd-c76c-4a43-8275-d85020dc250c"],
                      same_host: [serverIds[1]],
                      different_host: [serverIds[2]],
                    }
                  : {}),
              },
            }
          : {}),
        image: rootBacked
          ? ""
          : {
              id: imageId,
              ...(version === "compute 2.98"
                ? {
                    properties: {
                      os_distro: "ubuntu",
                      hw_firmware_type: "bios",
                    },
                  }
                : {}),
            },
        "os-extended-volumes:volumes_attached": rootBacked
          ? [
              ...(fixtureAttachment.attached ? [{ id: dataId, delete_on_termination: fixtureAttachment.deleteWithInstance }] : []),
              ...(attachScenario?.confirmed ? [{ id: candidateAttachmentVolumeId, delete_on_termination: false }] : []),
              { id: rootId },
            ]
          : [],
      },
    });
  }
  if (url.pathname === `/v2/images/${currentImageId}`) {
    return authorized
      ? json({
          id: currentImageId,
          name: "Fixture current image",
          os_distro: "debian",
          ...(recoveryScenario ? { status: "active", owner: projectId, disk_format: "qcow2", size: 4194304 } : {}),
        })
      : json({}, 403);
  }
  if (url.pathname === `/v2/images/${missingImageId}`) return json({}, 404);
  const volumeId = [rootId, dataId].find(
    (id) => url.pathname === `/v3/${projectId}/volumes/${id}`,
  );
  if (volumeId) {
    if (!authorized) return json({}, 403);
    const root = volumeId === rootId;
    return json({
      volume: {
        id: volumeId,
        size: 8,
        name: root ? "Fixture root disk" : "Fixture data disk",
        status: root || fixtureAttachment.attached ? "in-use" : "available",
        "os-vol-tenant-attr:tenant_id": projectId,
        attachments: root || fixtureAttachment.attached ? [
          {
            attachment_id: root ? rootAttachmentId : fixtureAttachment.id,
            volume_id: volumeId,
            server_id: serverIds[2],
            device: root ? "/dev/vda" : "/dev/vdb",
          },
        ] : [],
        volume_image_metadata: {
          image_id: root ? currentImageId : missingImageId,
          image_name: root ? "Recorded root image" : "Unrelated data image",
          os_distro: root ? "fedora" : "alpine",
        },
      },
    });
  }
  return null;
}
