import { projectId, projectToken } from "./fake-block-storage.mjs";

const collection = `/v2/${projectId}/messages`;
const messages = ["Accepted", "Retryable", "Unconfirmed", "Denied", "Preflight"].map((label, index) => ({
  id: `42ae9549-fafa-4e31-b0a2-3706228a010${index + 1}`,
  project_id: projectId,
  user_message: `Fixture ${label} message`,
  message_level: "ERROR",
  resource_type: "SHARE",
  resource_id: "42ae9549-fafa-4e31-b0a2-3706228a0181",
  created_at: "2025-01-01T00:00:00Z",
}));
const deleteResponses = [[202], [409, 202], [503], [403], []];

export function manilaFixture(method, url, headers) {
  const json = (body, status = 200) => ({ body, status });
  if (url.pathname !== collection && !url.pathname.startsWith(`${collection}/`)) return null;
  if (headers["x-auth-token"] !== projectToken) return json({}, 403);
  if (headers["x-openstack-manila-api-version"] !== "2.51") return json({}, 406);
  if (method === "GET" && url.pathname === collection) return json({ messages });

  const index = messages.findIndex(({ id }) => url.pathname === `${collection}/${id}`);
  if (index < 0) return json({}, 404);
  if (method === "GET") return index === 4 ? json({}, 429) : json({ message: messages[index] });
  if (method !== "DELETE") return null;
  const status = deleteResponses[index].shift();
  // An accepted request can still be present when the inventory refreshes.
  return status ? json(null, status) : json({ message: "Unexpected replay" }, 400);
}
