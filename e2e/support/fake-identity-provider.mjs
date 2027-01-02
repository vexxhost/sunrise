import { createServer } from "node:http";
import { blockStorageFixture } from "./fake-block-storage.mjs";
import { novaFixture } from "./fake-nova.mjs";
import { bootImageFixture } from "./fake-boot-images.mjs";
import { cinderTransferFixture } from "./fake-cinder-transfers.mjs";
import { glanceFixture, handleGlanceFileUpload } from "./fake-glance.mjs";
import { manilaFixture } from "./fake-manila.mjs";
import { floatingIpDetailsFixture } from "./fake-floating-ip-details.mjs";
import { novaServerGroupsFixture } from "./fake-nova-server-groups.mjs";

const host = process.env.SUNRISE_E2E_IDENTITY_PROVIDER_HOST ?? "127.0.0.1";
const port = Number(process.env.SUNRISE_E2E_IDENTITY_PROVIDER_PORT ?? "18888");
const issuer = `http://${host}:${port}/realms/e2e`;

function send(response, status, contentType, body, headers) {
  response.writeHead(status, { "content-type": contentType, ...headers });
  response.end(body);
}

const server = createServer((request, response) => {
  const url = new URL(request.url ?? "/", issuer);

  if (url.pathname === "/realms/e2e/healthz") {
    send(response, 200, "text/plain; charset=utf-8", "ok");
    return;
  }

  if (url.pathname === "/realms/e2e/.well-known/openid-configuration") {
    send(
      response,
      200,
      "application/json; charset=utf-8",
      JSON.stringify({
        issuer,
        authorization_endpoint: `${issuer}/protocol/openid-connect/auth`,
        token_endpoint: `${issuer}/protocol/openid-connect/token`,
        end_session_endpoint: `${issuer}/protocol/openid-connect/logout`,
        userinfo_endpoint: `${issuer}/protocol/openid-connect/userinfo`,
      }),
    );
    return;
  }

  if (url.pathname === "/realms/e2e/protocol/openid-connect/auth") {
    send(
      response,
      200,
      "text/html; charset=utf-8",
      '<!doctype html><html lang="en"><title>Test identity provider</title><body><h1>Test identity provider</h1></body></html>',
    );
    return;
  }

  if (handleGlanceFileUpload(request, response, url)) return;

  const respond = (body) => {
    const fixture = floatingIpDetailsFixture(request.method, url, request.headers, body) ??
      novaServerGroupsFixture(request.method, url, request.headers, body) ??
      bootImageFixture(request.method, url, request.headers, body) ??
      novaFixture(request.method, url, request.headers, body) ??
      glanceFixture(request.method, url, request.headers, body) ??
      manilaFixture(request.method, url, request.headers) ??
      cinderTransferFixture(request.method, url, request.headers, body) ??
      blockStorageFixture(request.method, url, request.headers, body);
    if (fixture) {
      send(response, fixture.status, "application/json; charset=utf-8", JSON.stringify(fixture.body), fixture.headers);
    } else {
      send(response, 404, "text/plain; charset=utf-8", "Not found");
    }
  };
  if (request.method === "POST" || request.method === "PUT") {
    let data = "";
    request.setEncoding("utf8");
    request.on("data", (chunk) => {
      if (response.writableEnded) return;
      data += chunk;
      if (data.length > 4096) send(response, 413, "text/plain; charset=utf-8", "Request too large");
    });
    request.on("end", () => {
      if (response.writableEnded) return;
      let body;
      try {
        body = JSON.parse(data);
      } catch {
        send(response, 400, "text/plain; charset=utf-8", "Invalid JSON");
        return;
      }
      respond(body);
    });
  } else {
    respond();
  }
});

server.listen(port, host);

function shutdown() {
  server.close(() => process.exit(0));
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
