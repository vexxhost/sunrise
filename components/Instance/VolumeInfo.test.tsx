import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { imageQueryOptions } from "@/hooks/queries/useImages";
import { volumeQueryOptions } from "@/hooks/queries/useVolumes";
import type { Image, Server, Volume } from "@/types/openstack";
import VolumeInfo from "./VolumeInfo";

vi.mock("@/lib/openstack/actions", () => ({ openstack: vi.fn() }));
vi.mock("@/lib/openstack/cinder-actions", () => ({
  detachVolumeAction: vi.fn(),
  updateVolumeAttachmentAction: vi.fn(),
}));

const region = "RegionOne";
const projectId = "project";

function server(attachments: string[], image: Server["image"] = "") {
  return {
    id: "server-a",
    status: "ACTIVE",
    flavor: { disk: 4 },
    image,
    "os-extended-volumes:volumes_attached": attachments.map((id) => ({ id })),
    "OS-EXT-SRV-ATTR:root_device_name": "/dev/vda",
  } as Server;
}

function volume(id: string, owner = "server-a") {
  return {
    id,
    name: id,
    status: "in-use",
    attachments: [{ server_id: owner, device: "/dev/vdb" }],
    volume_image_metadata: {
      image_id: "data-disk-image-id",
      image_name: "Wrong image from data disk",
    },
  } as Volume;
}

function render(client: QueryClient, instance: Server) {
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <VolumeInfo
        server={instance}
        regionId={region}
        projectId={projectId}
        attachmentPolicySupport={{ status: "supported", message: "" }}
      />
    </QueryClientProvider>,
  );
}

async function cacheFailure(client: QueryClient, queryKey: readonly unknown[]) {
  await expect(
    client.fetchQuery({
      queryKey,
      retry: false,
      queryFn: async () => {
        throw new Error("Resource no longer accessible");
      },
    }),
  ).rejects.toThrow("Resource no longer accessible");
}

describe("Instance Overview storage reads", () => {
  it("keeps the original image ID when Glance fails instead of substituting a data disk image", async () => {
    const client = new QueryClient();
    const imageId = "original-image-id";
    await cacheFailure(
      client,
      imageQueryOptions(region, projectId, imageId).queryKey,
    );
    client.setQueryData(
      volumeQueryOptions(region, projectId, "data-volume").queryKey,
      volume("data-volume"),
    );

    const markup = render(client, server(["data-volume"], { id: imageId }));

    expect(markup).toContain("Image unavailable");
    expect(markup).toContain('aria-label="Copy image ID"');
    expect(markup).toContain(`aria-label="Retry loading image ${imageId}"`);
    expect(markup).toContain('href="/compute/volumes/data-volume"');
    expect(markup).not.toContain("Wrong image from data disk");
    expect(markup).not.toContain('href="/compute/images/');
  });

  it("renders a readable boot image even when an attached volume cannot be read", async () => {
    const client = new QueryClient();
    await cacheFailure(
      client,
      volumeQueryOptions(region, projectId, "missing-volume").queryKey,
    );
    client.setQueryData(
      imageQueryOptions(region, projectId, "original-image-id").queryKey,
      { id: "original-image-id", name: "Original image" } as Image,
    );

    const markup = render(
      client,
      server(["missing-volume"], { id: "original-image-id" }),
    );

    expect(markup).toContain('href="/compute/images/original-image-id"');
    expect(markup).toContain("Original image");
    expect(markup).toContain("Volume unavailable");
    expect(markup).toContain('aria-label="Copy volume ID"');
    expect(markup).toContain(
      'aria-label="Retry loading volume missing-volume"',
    );
    expect(markup).not.toContain('aria-label="Detach missing-volume"');
  });

  it("keeps readable volumes when one fails and does not infer a boot image from a partial response", async () => {
    const client = new QueryClient();
    await cacheFailure(
      client,
      volumeQueryOptions(region, projectId, "missing-volume").queryKey,
    );
    client.setQueryData(
      volumeQueryOptions(region, projectId, "data-volume").queryKey,
      volume("data-volume"),
    );

    const markup = render(client, server(["missing-volume", "data-volume"]));

    expect(markup).toContain("Volume unavailable");
    expect(markup).toContain('href="/compute/volumes/data-volume"');
    expect(markup).not.toContain("data-disk-image-id");
    expect(markup).not.toContain("Wrong image from data disk");
  });

  it("does not display another server's device or offer an active detach when Cinder lacks this attachment", () => {
    const client = new QueryClient();
    client.setQueryData(
      volumeQueryOptions(region, projectId, "data-volume").queryKey,
      volume("data-volume", "server-b"),
    );

    const markup = render(
      client,
      server(["data-volume"], { id: "original-image-id" }),
    );

    expect(markup).toContain("Loading image...");
    expect(markup).not.toContain("/dev/vdb");
    expect(markup).toMatch(
      /<button[^>]*disabled[^>]*aria-label="Detach data-volume"/,
    );
  });
});
