import { projectId, projectToken } from "./fake-block-storage.mjs";

export const transferVolumeId = "a0c32276-a917-4801-8c14-7ac5db58aa01";
export const uncertainTransferVolumeId = "a0c32276-a917-4801-8c14-7ac5db58aa02";
export const fixtureTransferKey = "a123b456c789d000";

const endpoint = `/v3/${projectId}`;
const transfersPath = `${endpoint}/volume-transfers`;
const transferIds = new Map([
  [transferVolumeId, "a8c2319e-fcc2-4c7f-aa03-ee6156e58401"],
  [uncertainTransferVolumeId, "a8c2319e-fcc2-4c7f-aa03-ee6156e58402"],
]);
const pending = new Map();

export function cinderTransferFixture(method, url, headers, body) {
  const json = (body, status = 200) => ({ status, body });
  const version = headers["openstack-api-version"];
  const authorized = headers["x-auth-token"] === projectToken;
  const volumeId = [...transferIds.keys()].find(
    (id) => url.pathname === `${endpoint}/volumes/${id}`,
  );
  if (method === "GET" && volumeId) {
    if (!authorized) return json({}, 403);
    const status = pending.has(transferIds.get(volumeId))
      ? "awaiting-transfer"
      : "available";
    return json({
      volume: {
        id: volumeId,
        name: "Fixture transfer disk",
        status,
        size: 2,
        bootable: "false",
        encrypted: false,
        multiattach: false,
        volume_type: "default",
        availability_zone: "nova",
        attachments: [],
        metadata: {},
        created_at: "2025-01-01T00:00:00Z",
        "os-vol-tenant-attr:tenant_id": projectId,
      },
    });
  }
  if (
    url.pathname !== transfersPath &&
    !url.pathname.startsWith(`${transfersPath}/`)
  )
    return null;
  if (!authorized) return json({}, 403);
  if (version !== "volume 3.59") return json({}, 406);

  if (method === "POST" && url.pathname === transfersPath) {
    const { volume_id, no_snapshots, name } = body?.transfer ?? {};
    const id = transferIds.get(volume_id);
    if (!id || typeof no_snapshots !== "boolean") return json({}, 400);
    if (pending.has(id)) return json({}, 409);
    const transfer = {
      id,
      volume_id,
      name,
      no_snapshots,
      created_at: "2025-01-01T00:00:00Z",
      source_project_id: projectId,
      destination_project_id: null,
      accepted: false,
    };
    pending.set(id, transfer);
    return json(
      {
        transfer:
          volume_id === uncertainTransferVolumeId
            ? transfer
            : { ...transfer, auth_key: fixtureTransferKey },
      },
      202,
    );
  }
  if (method === "GET" && url.pathname === `${transfersPath}/detail`) {
    if (
      url.searchParams.get("limit") !== "21" ||
      url.searchParams.has("all_tenants")
    )
      return json({}, 400);
    return json({ transfers: [...pending.values()] });
  }
  const id = url.pathname.slice(transfersPath.length + 1);
  const transfer = pending.get(id);
  if (!transfer) return json({}, 404);
  if (method === "GET") return json({ transfer });
  if (method === "DELETE") {
    pending.delete(id);
    return json(null, 202);
  }
  return json({}, 405);
}
