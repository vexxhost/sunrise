import { projectId, projectToken, regionId } from "./fake-block-storage.mjs";

export const transferVolumeId = "a0c32276-a917-4801-8c14-7ac5db58aa01";
export const uncertainTransferVolumeId = "a0c32276-a917-4801-8c14-7ac5db58aa02";
export const fixtureTransferKey = "a123b456c789d000";
export const receiveVolumeId = "a0c32276-a917-4801-8c14-7ac5db58aa03";
export const transferRecipientId = "cb789af234c845cdb48941633c59ccac";
export const transferRecipientToken = "e2e-cinder-transfer-recipient";
export const transferRecipientReaderToken =
  "e2e-cinder-transfer-recipient-reader";
export const transferRecipientUnscopedToken = "e2e-cinder-transfer-unscoped";

const endpoint = `/v3/${projectId}`;
const transfersPath = `${endpoint}/volume-transfers`;
const recipientEndpoint = `/v3/${transferRecipientId}`;
const transferIds = new Map([
  [transferVolumeId, "a8c2319e-fcc2-4c7f-aa03-ee6156e58401"],
  [uncertainTransferVolumeId, "a8c2319e-fcc2-4c7f-aa03-ee6156e58402"],
  [receiveVolumeId, "a8c2319e-fcc2-4c7f-aa03-ee6156e58403"],
]);
const pending = new Map();
let recipientReads = 0;
let moved = false;

function fixtureVolume(id, owner, status) {
  return {
    id,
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
    "os-vol-tenant-attr:tenant_id": owner,
  };
}

export function cinderTransferFixture(method, url, headers, body) {
  const json = (body, status = 200) => ({ status, body });
  const version = headers["openstack-api-version"];
  const token = headers["x-auth-token"];
  const authorized = token === projectToken;
  const recipient =
    token === transferRecipientToken || token === transferRecipientReaderToken;
  const unscopedRecipient = token === transferRecipientUnscopedToken;
  const path = url.pathname;
  if (method === "GET" && (recipient || unscopedRecipient)) {
    if (path === "/v3/auth/projects" && unscopedRecipient) {
      return json({
        projects: [
          {
            id: transferRecipientId,
            name: "Transfer recipient",
            enabled: true,
          },
        ],
      });
    }
    if (path === "/v3/regions" && unscopedRecipient)
      return json({ regions: [{ id: regionId }] });
    if (path === "/v3/auth/tokens" && headers["x-subject-token"] === token)
      return json({ token: {} });
    if (path === "/v3/auth/catalog" && recipient) {
      return json({
        catalog: [
          {
            name: "cinder",
            type: "volumev3",
            endpoints: [
              {
                interface: "public",
                region: regionId,
                url: `${url.origin}${recipientEndpoint}`,
              },
            ],
          },
        ],
      });
    }
    if ((path === "/v3" || path === "/v3/") && recipient) {
      return json({
        version: {
          id: "v3.0",
          status: "CURRENT",
          min_version: "3.0",
          version: "3.71",
        },
      });
    }
  }
  if (path.startsWith(`${recipientEndpoint}/`)) {
    if (!recipient) return json({}, 403);
    if (
      method === "GET" &&
      path === `${recipientEndpoint}/volume-transfers/detail`
    )
      return json({ transfers: [] });
    if (method === "GET" && path === `${recipientEndpoint}/snapshots/detail`)
      return json({ snapshots: [] });
    if (
      method === "GET" &&
      path === `${recipientEndpoint}/volumes/${receiveVolumeId}`
    ) {
      if (!moved || recipientReads++ === 0) return json({}, 404);
      return json({
        volume: fixtureVolume(
          receiveVolumeId,
          transferRecipientId,
          "available",
        ),
      });
    }
    const acceptId = transferIds.get(receiveVolumeId);
    if (
      method === "POST" &&
      path === `${recipientEndpoint}/volume-transfers/${acceptId}/accept`
    ) {
      if (token === transferRecipientReaderToken) return json({}, 403);
      if (version !== "volume 3.59") return json({}, 406);
      if (
        !pending.has(acceptId) ||
        body?.accept?.auth_key !== fixtureTransferKey
      ) {
        return json(
          { message: `Invalid fixture key ${body?.accept?.auth_key ?? ""}` },
          400,
        );
      }
      pending.delete(acceptId);
      moved = true;
      return json(
        { transfer: { id: acceptId, volume_id: receiveVolumeId } },
        202,
      );
    }
    return json({}, 404);
  }
  const volumeId = [...transferIds.keys()].find(
    (id) => url.pathname === `${endpoint}/volumes/${id}`,
  );
  if (method === "GET" && volumeId) {
    if (!authorized) return json({}, 403);
    if (volumeId === receiveVolumeId && moved) return json({}, 404);
    const status = pending.has(transferIds.get(volumeId))
      ? "awaiting-transfer"
      : "available";
    return json({ volume: fixtureVolume(volumeId, projectId, status) });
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
    if (pending.has(id) || (volume_id === receiveVolumeId && moved))
      return json({}, 409);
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
