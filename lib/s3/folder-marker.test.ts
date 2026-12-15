import { createServer } from "node:http";
import { S3Client } from "@aws-sdk/client-s3";
import { describe, expect, it, vi } from "vitest";
import { createBrowserFolder } from "@/lib/s3/browser-objects";
import { putS3FolderMarker, S3_FOLDER_MARKER_UNCONFIRMED } from "@/lib/s3/folder-marker";

const bucket = "test-bucket";
const prefix = "/images//";
const name = "caf\u00e9 # %";
const key = `${prefix}${name}/`;

describe("conditional S3 folder marker creation", () => {
  it.each([
    [412, "exists"],
    [409, "conflict"],
    [501, "unsupported"],
    [403, "denied"],
    [400, "failed"],
    [408, "unconfirmed"],
    [500, "unconfirmed"],
  ] as const)("classifies HTTP %i as %s without another write", async (status, problem) => {
    const send = vi.fn().mockRejectedValue({ $metadata: { httpStatusCode: status } });
    await expect(putS3FolderMarker({ send } as unknown as S3Client, bucket, key)).rejects.toMatchObject({ problem });
    expect(send).toHaveBeenCalledOnce();
    expect(send.mock.calls[0][0].input.IfNoneMatch).toBe("*");
  });

  it("sends a signed conditional PUT for either caller, preserves data, and issues one request when the reply is lost", async () => {
    const existing = `${prefix}file-with-a-trailing-slash/`;
    const lost = `${prefix}lost-reply/`;
    const objects = new Map<string, Buffer>([[existing, Buffer.from("keep")]]);
    const calls: { key: string; method: string | undefined; condition: string | undefined; signed: boolean }[] = [];
    const server = createServer((request, response) => {
      const path = new URL(request.url!, "http://127.0.0.1").pathname;
      const exactKey = decodeURIComponent(path.slice(`/${bucket}/`.length));
      const condition = request.headers["if-none-match"];
      const signedHeaders = request.headers.authorization
        ?.split(",")
        .map((field) => field.trimStart())
        .find((field) => field.startsWith("SignedHeaders="));
      const signed = signedHeaders?.slice("SignedHeaders=".length)
        .split(";").includes("if-none-match") ?? false;
      calls.push({ key: exactKey, method: request.method, condition, signed });
      if (request.method !== "PUT" || condition !== "*" || !signed) {
        return response.writeHead(400).end();
      }

      const chunks: Buffer[] = [];
      request.on("data", (chunk: Buffer) => chunks.push(chunk));
      request.on("end", () => {
        if (objects.has(exactKey)) {
          response.writeHead(412, { "Content-Type": "application/xml" });
          return response.end("<Error><Code>PreconditionFailed</Code></Error>");
        }
        objects.set(exactKey, Buffer.concat(chunks));
        if (exactKey === lost) return response.destroy();
        return response.writeHead(200, { ETag: '"fixture"' }).end();
      });
    });
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject).listen(0, "127.0.0.1", resolve);
    });
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing fixture address");
    const client = new S3Client({
      endpoint: `http://127.0.0.1:${address.port}`,
      region: "us-east-1",
      forcePathStyle: true,
      maxAttempts: 1,
      credentials: { accessKeyId: "fixture-access", secretAccessKey: "fixture-secret" },
    });
    try {
      const racing = await Promise.allSettled([
        createBrowserFolder(client, bucket, prefix, name),
        putS3FolderMarker(client, bucket, key),
      ]);
      expect(racing.filter(({ status }) => status === "fulfilled")).toHaveLength(1);
      expect(racing).toContainEqual({ status: "rejected", reason: expect.objectContaining({ problem: "exists" }) });
      expect(objects.get(key)).toEqual(Buffer.alloc(0));
      await expect(putS3FolderMarker(client, bucket, existing)).rejects.toMatchObject({ problem: "exists" });
      expect(objects.get(existing)?.toString()).toBe("keep");
      await expect(createBrowserFolder(client, bucket, prefix, "lost-reply")).rejects.toMatchObject({
        problem: "unconfirmed", message: S3_FOLDER_MARKER_UNCONFIRMED,
      });
      expect(objects.get(lost)).toEqual(Buffer.alloc(0));
      expect(calls.map((request) => request.key)).toEqual([key, key, existing, lost]);
      expect(calls.every(({ method, condition, signed }) => method === "PUT" && condition === "*" && signed)).toBe(true);
    } finally {
      client.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
