import { projectId, projectToken } from "./fake-block-storage.mjs";

const images = ["Confirmed", "Retryable", "Unconfirmed", "Denied", "Unacknowledged"].map((label, index) => ({
  id: `77c41749-f5eb-4bc7-a63a-1e57f402b40${index + 1}`,
  owner: projectId,
  name: `Fixture ${label} image`,
  status: "active",
  visibility: "private",
  protected: false,
  tags: [],
  size: 8192,
  disk_format: "qcow2",
  created_at: "2025-01-01T00:00:00Z",
}));
const deleted = new Set();
const deleteResponses = [[204], [409, 204], [503], [403], [202]];

export function glanceFixture(method, url, headers) {
  const json = (body, status = 200, headers) => ({ status, body, headers });
  if (method === "GET" && url.pathname === "/v2/images") {
    if (headers["x-auth-token"] !== projectToken) return json({}, 403);
    return json({ images: images.filter(({ id }) => !deleted.has(id)) });
  }
  const index = images.findIndex(({ id }) => url.pathname === `/v2/images/${id}`);
  if (index < 0) return null;
  if (headers["x-auth-token"] !== projectToken) return json({}, 403);
  const image = images[index];
  if (method === "GET") return deleted.has(image.id) ? json({}, 404) : json(image);
  if (method !== "DELETE") return null;
  const status = deleteResponses[index].shift();
  if (!status) return json({ message: "Unexpected replay" }, 400);
  if (status === 204) deleted.add(image.id);
  return json(null, status, { "x-openstack-request-id": `req-${image.id}` });
}
