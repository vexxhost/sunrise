import { afterEach, describe, expect, it, vi } from "vitest";
import { makeBrowserS3Client } from "./browser-client";
import { prepareBrowserDownloadLinks } from "./browser-objects";
import {
  DIRECT_DOWNLOAD_LINK_MARGIN_MS,
  isDirectDownloadLinkFresh,
  MAX_DIRECT_DOWNLOADS_PER_CLICK,
} from "./direct-downloads";

const signingTime = Date.UTC(2026, 11, 15, 11, 0, 0);

function clientWithExpiration(expiration: number) {
  return makeBrowserS3Client(
    {
      accessKeyId: "fixture-access",
      secretAccessKey: "fixture-secret",
      sessionToken: "fixture-token",
      projectId: "fixture-project",
      expiration,
    },
    "https://s3.example.test",
    "us-east-1",
  );
}

describe("direct download links", () => {
  afterEach(() => vi.restoreAllMocks());

  it.each([
    [300, 3600],
    [30, 30],
  ])(
    "returns an expiry of %i seconds with a %i-second STS session",
    async (ttl, sessionSeconds) => {
      vi.spyOn(Date, "now").mockReturnValue(signingTime + 250);
      const client = clientWithExpiration(signingTime + sessionSeconds * 1000);
      try {
        const key = "a/space %1.txt";
        const [link] = await prepareBrowserDownloadLinks(client, "bucket", [
          key,
        ]);
        const url = new URL(link.url);
        expect(link.key).toBe(key);
        expect(url.pathname).toBe("/bucket/a/space%20%251.txt");
        expect(url.searchParams.get("X-Amz-Date")).toBe("20261215T110000Z");
        expect(url.searchParams.get("X-Amz-Expires")).toBe(String(ttl));
        expect(link.expiresAt).toBe(signingTime + ttl * 1000);
      } finally {
        client.destroy();
      }
    },
  );

  it("does not prepare a known expiring link or sign beyond one batch", async () => {
    vi.spyOn(Date, "now").mockReturnValue(signingTime);
    const client = clientWithExpiration(
      signingTime + DIRECT_DOWNLOAD_LINK_MARGIN_MS,
    );
    try {
      await expect(
        prepareBrowserDownloadLinks(client, "bucket", ["file"]),
      ).rejects.toThrow("close to expiration");
      const provider = vi.spyOn(client.config, "credentials");
      await expect(
        prepareBrowserDownloadLinks(
          client,
          "bucket",
          Array.from(
            { length: MAX_DIRECT_DOWNLOADS_PER_CLICK + 1 },
            (_, index) => String(index),
          ),
        ),
      ).rejects.toThrow("Too many download links");
      expect(provider).not.toHaveBeenCalled();
    } finally {
      client.destroy();
    }
  });

  it("leaves a margin before the signed request expires", () => {
    const link = {
      key: "file",
      url: "https://s3.example.test/example",
      expiresAt: signingTime,
    };
    expect(
      isDirectDownloadLinkFresh(
        link,
        signingTime - DIRECT_DOWNLOAD_LINK_MARGIN_MS - 1,
      ),
    ).toBe(true);
    expect(
      isDirectDownloadLinkFresh(
        link,
        signingTime - DIRECT_DOWNLOAD_LINK_MARGIN_MS,
      ),
    ).toBe(false);
    expect(isDirectDownloadLinkFresh(undefined, signingTime)).toBe(false);
  });
});
