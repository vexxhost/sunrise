export const projectId = "297c1aa4ef4f42bf9fdb6a7c6ced78b2";
export const regionId = "RegionOne";
export const projectToken = "e2e-block-storage-project";
export const unscopedToken = "e2e-block-storage-unscoped";
export const requestId = "req-21fda59b-7770-4b9d-9e44-34ddbd2003a3";
export const backupName = "Nightly & archive";
export const opaqueFailureBackupName = "Fixture unavailable backup copy";
export const opaqueBackupFailure = "synthetic backend error at /var/lib/cinder/fixture";
export const createdBackupName = "Fixture full backup";
export const incrementalBackupName = "Fixture incremental backup";
export const restoredVolumeId = "cb30f2d5-a938-4fa9-aa11-8538b6c0a845";
export const restoredVolumeName = "Fixture recovered disk";
export const unconfirmedRestoreName = "Fixture restore without worker";
export const volumeId = "232c19ab-219a-4271-9532-6b59ad5097bc";
export const attachedInstance = "2de94315-4fb9-4c3b-ba79-a397035fe167";
export const attachedVolumeId = "cb30f2d5-a938-4fa9-aa11-8538b6c0a801";
export const unbackedVolumeId = "cb30f2d5-a938-4fa9-aa11-8538b6c0a802";
export const foreignAttachmentVolumeId = "cb30f2d5-a938-4fa9-aa11-8538b6c0a866";
export const olderVolumeName = "Archive disk & logs";
const resourceId = "2de94315-4fb9-4c3b-ba79-a397035fe142";
const endpoint = `/v3/${projectId}`;

const sourceVolume = {
  id: volumeId, name: "Fixture source volume", status: "available", size: 12,
  bootable: "false", encrypted: false, multiattach: false, volume_type: "default",
  availability_zone: "nova", attachments: [], metadata: {},
  created_at: "2025-01-01T00:00:00Z", "os-vol-tenant-attr:tenant_id": projectId,
};
const volumes = [
  sourceVolume,
  ...Array.from({ length: 21 }, (_, i) => ({
    ...sourceVolume,
    id: `cb30f2d5-a938-4fa9-aa11-8538b6c0a8${String(i + 1).padStart(2, "0")}`,
    name: i === 20 ? olderVolumeName : `Project disk ${i + 1}`,
    status: i === 20 ? "error" : i === 0 ? "in-use" : "available",
    attachments: i === 0 ? [{
      attachment_id: "cb30f2d5-a938-4fa9-aa11-8538b6c0a850",
      volume_id: attachedVolumeId,
      server_id: attachedInstance, device: "/dev/vdb", host_name: "internal-host",
    }] : [],
    created_at: new Date(Date.UTC(2025, 0, 1, 0, 0, -i - 1)).toISOString(),
  })),
];
let extensionReads = 0;
const attachmentNavigationReads = { instance: 0, detachedVolume: 0, attachedVolume: 0 };

function message(index, resourceType, text) {
  return {
    id: `cb30f2d5-a938-4fa9-aa11-8538b6c0a5${String(index).padStart(2, "0")}`,
    project_id: projectId,
    resource_type: resourceType,
    resource_uuid: resourceId,
    request_id: index === 21 || index === 50 ? requestId
      : `req-529095ed-24c9-44f3-b2a7-c4d57d${String(index).padStart(6, "0")}`,
    user_message: text,
    message_level: "ERROR",
    event_id: "fixture-storage-error",
    created_at: new Date(Date.UTC(2025, 0, 1, 0, 0, -index)).toISOString(),
  };
}

const messages = [
  ...Array.from({ length: 21 }, (_, i) => message(i + 1, "VOLUME_BACKUP", `Backup message ${i + 1}`)),
  ...Array.from({ length: 21 }, (_, i) => message(i + 22, "VOLUME_SNAPSHOT", `Snapshot message ${i + 1}`)),
  message(50, "VOLUME", "Related volume message"),
];

const backups = Array.from({ length: 22 }, (_, i) => ({
  id: `cb30f2d5-a938-4fa9-aa11-8538b6c0a6${String(i + 1).padStart(2, "0")}`,
  name: i === 20 ? backupName : `Daily backup ${i + 1}`,
  volume_id: volumeId,
  status: i === 20 ? "error" : "available",
  size: 12,
  ...(i === 20 ? { fail_reason: "incomplete backup reset on manager restart" } : {}),
  has_dependent_backups: i === 0,
  created_at: new Date(Date.UTC(2025, 0, 1, 0, 0, -i)).toISOString(),
}));
const createdBackupId = "cb30f2d5-a938-4fa9-aa11-8538b6c0a640";
const incrementalBackupId = "cb30f2d5-a938-4fa9-aa11-8538b6c0a641";
const restoreBackupId = backups.at(-1).id;
backups.push({
  ...backups.at(-1), id: "cb30f2d5-a938-4fa9-aa11-8538b6c0a623",
  name: opaqueFailureBackupName, status: "error_deleting", fail_reason: opaqueBackupFailure,
});
export const disposableBackupId = backups.find(({ name }) => name === backupName).id;
const batchDeleteIds = new Set(backups.slice(1, 5).map(({ id }) => id));
const rejectedDeleteId = backups[3].id;
const unconfirmedDeleteId = backups[4].id;
const backupReadyAt = new Map();
let restoreReadyAt = 0;
const backupDeletedAt = new Map();

function currentVolume(volume) {
  return volume.id === restoredVolumeId && Date.now() >= restoreReadyAt ? { ...volume, status: "available" } : volume;
}

function currentBackup(backup) {
  if (backupReadyAt.has(backup.id) && Date.now() >= backupReadyAt.get(backup.id)) return { ...backup, status: "available" };
  if (backup.id === restoreBackupId && Date.now() < restoreReadyAt) return { ...backup, status: "restoring" };
  const removedAt = backupDeletedAt.get(backup.id);
  if (removedAt) {
    return Date.now() >= removedAt ? null : { ...backup, status: "deleting" };
  }
  return backup;
}

const snapshots = Array.from({ length: 21 }, (_, i) => ({
  id: `cb30f2d5-a938-4fa9-aa11-8538b6c0a7${String(i + 1).padStart(2, "0")}`,
  name: `Source snapshot ${i + 1}`,
  description: `Recovery point ${i + 1}`,
  volume_id: volumeId,
  status: i === 20 ? "error" : i === 1 ? "creating" : "available",
  size: 12,
  created_at: new Date(Date.UTC(2025, 0, 1, 0, 0, -i)).toISOString(),
  "os-extended-snapshot-attributes:project_id": projectId,
}));
snapshots.unshift({
  ...snapshots[0],
  id: "cb30f2d5-a938-4fa9-aa11-8538b6c0a750",
  name: "Other volume snapshot",
  volume_id: resourceId,
});

const deletionStatuses = [[202], [409, 202], [503], [400], [403]];
const deletionResponses = new Map(
  [
    ["volumes", volumes.slice(2, 7)],
    ["snapshots", snapshots.slice(3, 8)],
  ].flatMap(([kind, resources]) =>
    resources.map(({ id }, index) => [`${endpoint}/${kind}/${id}`, [...deletionStatuses[index]]]),
  ),
);

export function blockStorageFixture(method, url, headers, body) {
  const token = headers["x-auth-token"];
  const authenticated = token === projectToken || token === unscopedToken;
  const json = (body, status = 200) => ({ status, body });

  const deletion = deletionResponses.get(url.pathname);
  if (method === "DELETE" && deletion) {
    if (token !== projectToken) return json({}, 403);
    if (headers["openstack-api-version"] !== "volume 3.0") return json({}, 406);
    const status = deletion.shift();
    return status ? json(null, status) : json({ message: "Unexpected replay" }, 400);
  }

  if (method === "POST" && url.pathname === `${endpoint}/volumes/${attachedVolumeId}/action`) {
    if (token !== projectToken) return json({}, 403);
    if (headers["openstack-api-version"] !== "volume 3.42") return json({}, 406);
    const volume = volumes.find(({ id }) => id === attachedVolumeId);
    if (extensionReads || body?.["os-extend"]?.new_size !== volume.size + 1) return json({}, 409);
    extensionReads = 2;
    return json(null, 202);
  }
  if (method === "POST" && url.pathname === `${endpoint}/backups`) {
    if (token !== projectToken) return json({}, 403);
    if (headers["openstack-api-version"] !== "volume 3.0") return json({}, 406);
    const backup = body?.backup;
    const incremental = backup?.name === incrementalBackupName;
    const id = incremental ? incrementalBackupId : createdBackupId;
    if (backup?.volume_id !== volumeId || (!incremental && backup.name !== createdBackupName) || backup.force !== false ||
      backup.incremental !== incremental || backup.snapshot_id || backupReadyAt.has(id)) return json({}, 400);
    if (incremental) {
      const parent = backups.find((row) => row.volume_id === volumeId && currentBackup(row)?.status === "available");
      if (!parent) return json({}, 400);
      parent.has_dependent_backups = true;
    }
    backupReadyAt.set(id, Date.now() + 5_000);
    backups.unshift({
      id, name: backup.name, description: backup.description, volume_id: volumeId,
      status: "creating", size: sourceVolume.size, is_incremental: incremental, has_dependent_backups: false,
      created_at: new Date().toISOString(),
    });
    return json({ backup: { id } }, 202);
  }
  if (method === "POST" && url.pathname === `${endpoint}/backups/${restoreBackupId}/restore`) {
    if (token !== projectToken) return json({}, 403);
    if (headers["openstack-api-version"] !== "volume 3.0") return json({}, 406);
    if (body?.restore?.name === unconfirmedRestoreName) return json({}, 404);
    if (body?.restore?.name !== restoredVolumeName || Object.keys(body.restore).length !== 1 || restoreReadyAt) return json({}, 400);
    restoreReadyAt = Date.now() + 5_000;
    volumes.unshift({
      ...sourceVolume, id: restoredVolumeId, name: restoredVolumeName,
      status: "restoring-backup", created_at: new Date().toISOString(),
    });
    return json({ restore: {
      backup_id: restoreBackupId, volume_id: restoredVolumeId, volume_name: restoredVolumeName,
    } }, 202);
  }
  const detailBackup = backups.find(({ id }) => url.pathname === `${endpoint}/backups/${id}`);
  if (method === "DELETE" && detailBackup && (detailBackup.id === disposableBackupId || batchDeleteIds.has(detailBackup.id))) {
    if (token !== projectToken) return json({}, 403);
    if (headers["openstack-api-version"] !== "volume 3.0") return json({}, 406);
    if (detailBackup.id === rejectedDeleteId || backupDeletedAt.has(detailBackup.id)) return json({}, 409);
    if (detailBackup.id === unconfirmedDeleteId) return json({}, 503);
    backupDeletedAt.set(detailBackup.id, Date.now() + 5_000);
    return json(null, 202);
  }
  if (method !== "GET") return null;
  if (detailBackup) {
    if (token !== projectToken) return json({}, 403);
    const backup = currentBackup(detailBackup);
    return backup ? json({ backup }) : json({}, 404);
  }
  switch (url.pathname) {
    case "/v3/auth/tokens":
      return authenticated && headers["x-subject-token"] === token
        ? json({ token: {} }) : json({}, 401);
    case "/v3/auth/projects":
      return token === unscopedToken
        ? json({ projects: [{ id: projectId, name: "Fixture project", enabled: true }] })
        : json({}, 401);
    case "/v3/regions":
      return token === unscopedToken ? json({ regions: [{ id: regionId }] }) : json({}, 401);
    case "/v3/auth/catalog":
      return token === projectToken ? json({ catalog: [
        { name: "cinder", type: "volumev3",
          endpoints: [{ interface: "public", region: regionId, url: `${url.origin}${endpoint}` }] },
        { name: "nova", type: "compute",
          endpoints: [{ interface: "public", region: regionId, url: `${url.origin}/v2.1` }] },
        { name: "glance", type: "image",
          endpoints: [{ interface: "public", region: regionId, url: url.origin }] },
        { name: "manila", type: "sharev2",
          endpoints: [{ interface: "public", region: regionId, url: `${url.origin}/v2` }] },
        { name: "neutron", type: "network",
          endpoints: [{ interface: "public", region: regionId, url: url.origin }] },
      ] }) : json({}, 401);
    case "/v3":
    case "/v3/":
      return token === projectToken
        ? json({ version: { id: "v3.0", status: "CURRENT", min_version: "3.0", version: "3.71" } })
        : json({}, 401);
    case `${endpoint}/os-quota-sets/${projectId}`:
      return token === projectToken
        ? json({ quota_set: {
          volumes: { limit: 50, in_use: 1, reserved: 0 },
          snapshots: { limit: 50, in_use: 0, reserved: 0 },
          gigabytes: { limit: 500, in_use: 12, reserved: 0 },
          backups: { limit: 50, in_use: backups.length, reserved: 0 },
          backup_gigabytes: { limit: 500, in_use: backups.length * 12, reserved: 0 },
        } })
        : json({}, 401);
    case `${endpoint}/volumes/detail`: {
      if (token !== projectToken || url.searchParams.has("all_tenants")) return json({}, 403);
      if (url.searchParams.get("limit") !== "21") return json({}, 400);
      const selected = volumes.map(currentVolume).filter((row) =>
        ["name", "status"].every(
          (field) => !url.searchParams.has(field) || row[field] === url.searchParams.get(field),
        ),
      );
      const marker = url.searchParams.get("marker");
      const index = marker ? selected.findIndex(({ id }) => id === marker) : -1;
      if (marker && index === -1) return json({}, 404);
      return json({ volumes: selected.slice(index + 1, index + 22) });
    }
    case `${endpoint}/snapshots/detail`: {
      if (token !== projectToken || url.searchParams.has("all_tenants")) return json({}, 403);
      if (url.searchParams.get("limit") !== "21") return json({}, 400);
      const selected = snapshots.filter((row) =>
        ["name", "status", "volume_id"].every(
          (field) => !url.searchParams.has(field) || row[field] === url.searchParams.get(field),
        ),
      );
      const marker = url.searchParams.get("marker");
      const index = marker ? selected.findIndex(({ id }) => id === marker) : -1;
      if (marker && index === -1) return json({}, 404);
      return json({ snapshots: selected.slice(index + 1, index + 22) });
    }
    case `${endpoint}/backups/detail`: {
      if (token !== projectToken || url.searchParams.has("all_tenants")) return json({}, 403);
      if (url.searchParams.get("limit") !== "21") return json({}, 400);
      const selected = backups.map(currentBackup).filter((row) => row &&
        ["name", "status", "volume_id"].every(
          (field) => !url.searchParams.has(field) || row[field] === url.searchParams.get(field),
        ),
      );
      const marker = url.searchParams.get("marker");
      if (marker && url.searchParams.get("status") === "available") return json({}, 404);
      const index = marker ? selected.findIndex(({ id }) => id === marker) : -1;
      if (marker && index === -1) return json({}, 404);
      return json({ backups: selected.slice(index + 1, index + 22) });
    }
    case `${endpoint}/messages`:
      break;
    case "/fixture-volume-attachment-navigation-reads":
      return json(attachmentNavigationReads);
    case `${endpoint}/volumes/${foreignAttachmentVolumeId}`:
      return token === projectToken ? json({ volume: {
        ...sourceVolume,
        id: foreignAttachmentVolumeId,
        name: "Foreign fixture disk",
        "os-vol-tenant-attr:tenant_id": "different-project",
      } }) : json({}, 403);
    case `/v2.1/servers/${attachedInstance}`:
      attachmentNavigationReads.instance++;
      return token === projectToken ? json({ server: {
        id: attachedInstance, tenant_id: projectId, name: "Fixture instance",
        status: "ACTIVE", "OS-EXT-STS:task_state": null, "OS-EXT-SRV-ATTR:root_device_name": "/dev/vda",
        addresses: {}, image: "", flavor: { disk: 4, vcpus: 1, ram: 512 },
        "os-extended-volumes:volumes_attached": [{ id: attachedVolumeId }],
      } }) : json({}, 401);
    case `/v2.1/servers/${attachedInstance}/os-volume_attachments/${attachedVolumeId}`:
      return token === projectToken ? json({ volumeAttachment: {
        volumeId: attachedVolumeId, serverId: attachedInstance, device: "/dev/vdb",
      } }) : json({}, 401);
    default: {
      const volume = volumes.find(({ id }) => url.pathname === `${endpoint}/volumes/${id}`);
      if (volume) {
        if (volume.id === unbackedVolumeId) attachmentNavigationReads.detachedVolume++;
        if (volume.id === attachedVolumeId) attachmentNavigationReads.attachedVolume++;
        if (token !== projectToken) return json({}, 401);
        if (volume.id === attachedVolumeId && extensionReads > 0) {
          extensionReads -= 1;
          if (extensionReads) return json({ volume: { ...volume, status: "extending" } });
          volume.size += 1;
        }
        return json({ volume: currentVolume(volume) });
      }
      const snapshot = snapshots.find(({ id }) => url.pathname === `${endpoint}/snapshots/${id}`);
      if (snapshot) return token === projectToken ? json({ snapshot }) : json({}, 401);
      return null;
    }
  }

  const params = url.searchParams;
  if (token !== projectToken || params.get("project_id") !== projectId)
    return json({}, 403);
  if (headers["openstack-api-version"] !== "volume 3.5")
    return json({}, 406);

  const matches = messages.filter((row) =>
    ["id", "resource_type", "resource_uuid", "request_id"].every(
      (field) => !params.has(field) || row[field] === params.get(field),
    ),
  );
  const marker = params.get("marker");
  if (marker && params.get("resource_type") === "VOLUME_SNAPSHOT")
    return json({}, 404);
  const markerIndex = marker ? matches.findIndex(({ id }) => id === marker) : -1;
  if (marker && markerIndex === -1) return json({}, 404);
  const limit = Number(params.get("limit"));
  if (![2, 20, 21].includes(limit)) return json({}, 400);
  const start = markerIndex + 1;
  return json({ messages: matches.slice(start, start + limit) });
}
