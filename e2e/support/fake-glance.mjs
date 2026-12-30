import { randomUUID } from "node:crypto";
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
const uploads = new Map();
const deleteResponses = [[204], [409, 204], [503], [403], [202]];

export function glanceFixture(method, url, headers, body) {
  const json = (body, status = 200, headers) => ({ status, body, headers });
  if (url.pathname === "/v2/images") {
    if (headers["x-auth-token"] !== projectToken) return json({}, 403);
    if (method === "GET") {
      return json({ images: [...images.filter(({ id }) => !deleted.has(id)), ...uploads.values()] });
    }
    if (method === "POST") {
      const image = {
        id: randomUUID(), name: body.name, owner: projectId, status: "queued",
        visibility: body.visibility, disk_format: body.disk_format,
        container_format: body.container_format, size: null, tags: [],
        created_at: "2025-01-01T00:00:00Z",
      };
      uploads.set(image.id, image);
      return json(image, 201);
    }
  }
  const uploaded = uploads.get(url.pathname.match(/^\/v2\/images\/([^/]+)$/)?.[1]);
  if (method === "GET" && uploaded) {
    return headers["x-auth-token"] === projectToken ? json(uploaded) : json({}, 403);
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

const redirectedOnce = new Set();

export function handleGlanceFileUpload(request, response, url) {
  const image = uploads.get(url.pathname.match(/^\/v2\/images\/([^/]+)\/file$/)?.[1]);
  if (!image || !["OPTIONS", "PUT"].includes(request.method)) return false;

  const origin = request.headers.origin;
  if (origin === process.env.SUNRISE_E2E_APP_ORIGIN) {
    response.setHeader("Access-Control-Allow-Origin", origin);
    response.setHeader("Access-Control-Expose-Headers", "X-Openstack-Request-Id");
    response.setHeader("Vary", "Origin");
  }
  if (request.method === "OPTIONS") {
    response.setHeader("Access-Control-Allow-Methods", "PUT");
    response.setHeader("Access-Control-Allow-Headers", "Content-Type, X-Auth-Token");
    response.writeHead(204).end();
    return true;
  }

  let transferred = 0;
  request.on("data", (chunk) => { transferred += chunk.length; });
  request.on("end", () => {
    if (request.headers["x-auth-token"] !== projectToken || request.headers.cookie) {
      response.writeHead(403).end();
    } else if (request.headers["content-type"] !== "application/octet-stream" || !transferred) {
      response.writeHead(400).end();
    } else if (image.name === "Redirect fixture" && !redirectedOnce.has(image.id)) {
      redirectedOnce.add(image.id);
      const sink = new URL("/redirect-sink", url);
      sink.hostname = "localhost";
      response.writeHead(307, { Location: sink.href }).end();
    } else {
      image.status = "active";
      image.size = transferred;
      response.writeHead(204, { "X-Openstack-Request-Id": `req-${image.id}` }).end();
    }
  });
  return true;
}
