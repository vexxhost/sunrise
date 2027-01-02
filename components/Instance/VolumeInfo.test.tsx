import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { imageQueryOptions } from "@/hooks/queries/useImages";
import { volumeQueryOptions } from "@/hooks/queries/useVolumes";
import type { Image, Server, Volume } from "@/types/openstack";
import { InstanceOverview } from "./InstanceOverview";

vi.mock("@/lib/openstack/actions", () => ({ openstack: vi.fn() }));
vi.mock("@/lib/openstack/nova-server-group-actions", () => ({
  getNovaServerGroup: vi.fn(),
  listNovaServerGroups: vi.fn(),
}));
vi.mock("@/lib/openstack/nova-instance-configuration-actions", () => ({
  getNovaInstanceConfiguration: vi.fn(),
}));
vi.mock("@/lib/openstack/nova-boot-image-properties-actions", () => ({
  getNovaBootImageProperties: vi.fn(),
}));
vi.mock("@/lib/openstack/cinder-actions", () => ({
  detachVolumeAction: vi.fn(),
  updateVolumeAttachmentAction: vi.fn(),
}));
vi.mock("@/hooks/useRegisterVolumeAttachment", () => ({
  useRegisterVolumeAttachment: () => vi.fn(),
}));

const region = "RegionOne";
const projectId = "project";

function server(attachments: string[], image: Server["image"] = "") {
  return {
    id: "server-a",
    status: "ACTIVE",
    flavor: { disk: 4, vcpus: 1, ram: 512 },
    created: "2026-01-01T00:00:00Z",
    addresses: {},
    image,
    "os-extended-volumes:volumes_attached": attachments.map((id) => ({ id })),
    "OS-EXT-SRV-ATTR:root_device_name": "/dev/vda",
  } as Server;
}

function volume(id: string, owner = "server-a", device = "/dev/vdb") {
  return {
    id,
    name: id,
    status: "in-use",
    attachments: [{ volume_id: id, server_id: owner, device }],
    volume_image_metadata: {
      image_id: "data-disk-image-id",
      image_name: "Wrong image from data disk",
    },
  } as Volume;
}

function render(client: QueryClient, instance: Server, selectedVolumeId?: string) {
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <InstanceOverview
        server={instance}
        regionId={region}
        projectId={projectId}
        selectedVolumeId={selectedVolumeId}
      />
    </QueryClientProvider>,
  );
}

function summary(markup: string) {
  return (
    markup.match(
      /<section aria-labelledby="[^"]+"[^>]*><h2[^>]*>Summary<\/h2>[\s\S]*?<\/section>/,
    )?.[0] ?? ""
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
  it("brings the selected Nova attachment to the top without inserting a missing volume", () => {
    const client = new QueryClient();
    const instance = server(["first-volume", "selected-volume"]);
    for (const id of ["first-volume", "selected-volume", "detached-volume"]) {
      client.setQueryData(
        volumeQueryOptions(region, projectId, id).queryKey,
        volume(id),
      );
    }

    const selected = render(client, instance, "selected-volume");
    const suffix = `?instance=${instance.id}&amp;project=${projectId}&amp;region=${region}#volume-attachments-heading"`;
    const focused = 'href="/compute/volumes/selected-volume' + suffix;
    const first = 'href="/compute/volumes/first-volume' + suffix;
    expect(selected).toContain('id="instance-storage"');
    expect(selected).toContain("Selected volume");
    expect(selected).toContain(focused);
    expect(selected.indexOf(focused)).toBeLessThan(selected.indexOf(first));
    const stale = render(client, instance, "detached-volume");
    expect(stale).toContain("no longer listed");
    expect(stale).not.toContain("/volumes/detached-volume");
    expect(stale).toContain(first);
  });

  it("shows clear empty states when Nova reports no addresses or security groups", () => {
    const markup = render(new QueryClient(), server([]));
    expect(summary(markup)).toContain("No address");
    expect(markup).toContain("No addresses reported");
    expect(markup).toContain("No security groups reported");
  });

  it("keeps the preferred floating address and storage details visible before diagnostics", () => {
    const instance = server([]);
    instance.addresses = {
      "project network": [
        {
          addr: "192.0.2.10",
          version: 4,
          "OS-EXT-IPS:type": "fixed",
          "OS-EXT-IPS-MAC:mac_addr": "fa:16:3e:00:00:01",
        },
        {
          addr: "2001:db8::1",
          version: 6,
          "OS-EXT-IPS:type": "floating",
          "OS-EXT-IPS-MAC:mac_addr": "fa:16:3e:00:00:01",
        },
      ],
    };

    const markup = render(new QueryClient(), instance);
    const header = summary(markup);
    expect(header).toContain("2001:db8::1");
    expect(header).not.toContain("192.0.2.10");
    expect(header).toContain("2 addresses");
    expect(header).toContain("2026-01-01 00:00:00 UTC");
    expect(markup.indexOf("Storage and boot")).toBeLessThan(
      markup.indexOf("Diagnostics"),
    );
    expect(markup.indexOf("Network addresses")).toBeLessThan(
      markup.indexOf("Diagnostics"),
    );
  });

  it("links the named Glance image directly in the boot source summary", () => {
    const client = new QueryClient();
    const imageId = "original-image-id";
    client.setQueryData(
      imageQueryOptions(region, projectId, imageId).queryKey,
      { id: imageId, name: "cirros" } as Image,
    );

    const header = summary(render(client, server([], { id: imageId })));
    expect(header).toContain("Boot source");
    expect(header).toContain("Image-backed");
    expect(header).toContain(`href="/compute/images/${imageId}">cirros</a>`);
  });

  it("links an unnamed boot image without requiring optional Glance metadata", () => {
    const client = new QueryClient();
    const imageId = "original-image-id";
    client.setQueryData(
      imageQueryOptions(region, projectId, imageId).queryKey,
      {
        id: imageId,
        name: null,
      } as Image,
    );
    const header = summary(render(client, server([], { id: imageId })));
    expect(header).toContain(
      `href="/compute/images/${imageId}">Unnamed image</a>`,
    );
  });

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
    expect(summary(markup)).toContain("Image unavailable");
    expect(markup).toContain('aria-label="Copy image ID"');
    expect(markup).toContain(`aria-label="Retry loading image ${imageId}"`);
    expect(markup).toContain(`href="/compute/volumes/data-volume?instance=${server([]).id}&amp;project=${projectId}&amp;region=${region}#volume-attachments-heading"`);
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
    expect(markup).toContain(`href="/compute/volumes/data-volume?instance=${server([]).id}&amp;project=${projectId}&amp;region=${region}#volume-attachments-heading"`);
    expect(markup).toContain("Boot volume not identifiable");
    expect(markup).not.toContain("data-disk-image-id");
    expect(markup).not.toContain("Wrong image from data disk");
    expect(summary(markup)).not.toContain("Source image:");
  });

  it("uses the verified root's source when a differently sourced data disk comes first", () => {
    const client = new QueryClient();
    const serverId = "bedd5bc4-e60c-4ccb-8c92-c6c20a031e00";
    const dataId = "bedd5bc4-e60c-4ccb-8c92-c6c20a031e01";
    const root = volume("root-volume", serverId, "/dev/vda");
    const data = { ...volume(dataId, serverId), name: "data-volume" };
    data.attachments[0].attachment_id = "bedd5bc4-e60c-4ccb-8c92-c6c20a031e02";
    client.setQueryData(
      volumeQueryOptions(region, projectId, "root-volume").queryKey,
      {
        ...root,
        volume_image_metadata: {
          ...root.volume_image_metadata!,
          image_id: "root-image-id",
          image_name: "Verified root image",
          os_distro: "debian",
        },
      },
    );
    client.setQueryData(
      volumeQueryOptions(region, projectId, dataId).queryKey,
      data,
    );
    client.setQueryData(
      imageQueryOptions(region, projectId, "root-image-id").queryKey,
      { id: "root-image-id", name: "Current root image" } as Image,
    );

    const markup = render(client, { ...server([dataId, "root-volume"]), id: serverId });

    expect(markup).toContain('href="/compute/images/root-image-id"');
    const header = summary(markup);
    expect(header).toContain("Volume-backed");
    expect(header).toContain("Source image:");
    expect(header).toContain(
      'href="/compute/images/root-image-id">Current root image</a>',
    );
    expect(markup).toContain("Boot image properties");
    expect(markup).not.toContain('href="/compute/images/data-disk-image-id"');
    expect(markup).toMatch(
      /<button[^>]*disabled[^>]*aria-label="Detach root-volume"/,
    );
    expect(markup).not.toMatch(
      /<button[^>]*disabled[^>]*aria-label="Detach data-volume"/,
    );
    expect(markup).toContain("Delete with instance");
  });

  it("keeps attachment controls read-only when the root device is not visible", () => {
    const client = new QueryClient();
    client.setQueryData(
      volumeQueryOptions(region, projectId, "root-volume").queryKey,
      volume("root-volume", "server-a", "/dev/vda"),
    );
    const markup = render(client, {
      ...server(["root-volume"]),
      "OS-EXT-SRV-ATTR:root_device_name": null,
    });

    expect(markup).toContain("Boot volume not identifiable");
    expect(markup).toContain("Volume role unknown");
    expect(markup).not.toContain("Root volume");
    expect(markup).toMatch(
      /<button[^>]*disabled[^>]*aria-label="Detach root-volume"/,
    );
    expect(markup).toMatch(
      /<button[^>]*disabled[^>]*role="checkbox"|<button[^>]*role="checkbox"[^>]*disabled/,
    );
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
