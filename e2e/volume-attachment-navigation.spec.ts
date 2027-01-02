import type { APIRequestContext } from "@playwright/test";
import { expect, test } from "./fixtures";
import {
  attachedInstance,
  attachedVolumeId,
  foreignAttachmentVolumeId,
  projectId,
  unbackedVolumeId,
} from "./support/fake-block-storage.mjs";
import { signInToLocalFixture } from "./support/local-session";

const volumePath = `/compute/volumes/${attachedVolumeId}`;
const attachmentPath = `${volumePath}#volume-attachments-heading`;
const scopedAttachmentPath = `${volumePath}?instance=${attachedInstance}&project=${projectId}&region=RegionOne#volume-attachments-heading`;
const instancePath = `/compute/instances/${attachedInstance}/overview?volume=${attachedVolumeId}&project=${projectId}&region=RegionOne#instance-storage`;

async function attachmentReads(request: APIRequestContext) {
  const response = await request.get(
    "http://127.0.0.1:18888/fixture-volume-attachment-navigation-reads",
  );
  expect(response.ok()).toBe(true);
  return response.json() as Promise<{
    instance: number;
    detachedVolume: number;
    attachedVolume: number;
  }>;
}

test("follow an attachment between the volume and instance storage without prefetching Nova", async ({
  baseURL,
  context,
  page,
  request,
}) => {
  await signInToLocalFixture(context, baseURL);
  await page.setViewportSize({ width: 390, height: 900 });
  const before = await attachmentReads(request);
  await page.goto(attachmentPath);
  const instance = page.getByRole("link", {
    name: attachedInstance,
    exact: true,
  });
  await expect(instance).toHaveAttribute("href", instancePath);
  expect(await attachmentReads(request)).toMatchObject({
    instance: before.instance,
    detachedVolume: before.detachedVolume,
  });
  await instance.press("Enter");
  await expect(page).toHaveURL(instancePath);
  const storage = page.getByRole("heading", {
    name: "Storage and boot",
    exact: true,
  });
  await expect(storage).toBeFocused();
  await expect(storage).toBeInViewport();
  await expect(
    page.getByText("Selected volume", { exact: true }).filter({ visible: true }),
  ).toBeVisible();
  const volume = page.getByRole("link", {
    name: "Project disk 1",
    exact: true,
  });
  await expect(volume).toHaveAttribute("href", scopedAttachmentPath);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    390,
  );
  await volume.press("Enter");
  await expect(page).toHaveURL(scopedAttachmentPath);
  await expect(
    page.getByRole("heading", { name: "Attachments", exact: true }),
  ).toBeFocused();
  await expect(page.getByText("Selected instance", { exact: true })).toBeVisible();
});

test("a stale volume or project link does not cause a lookup for the stale target", async ({
  baseURL,
  context,
  page,
  request,
}) => {
  await signInToLocalFixture(context, baseURL);
  const before = await attachmentReads(request);
  await page.goto(instancePath.replace(attachedVolumeId, unbackedVolumeId));
  await expect(
    page.getByText(
      "This volume is no longer listed among the instance's attachments.",
    ),
  ).toBeVisible();
  await expect(
    page.getByRole("link", { name: "Project disk 1", exact: true }),
  ).toBeVisible();
  expect((await attachmentReads(request)).detachedVolume).toBe(
    before.detachedVolume,
  );

  const noLongerAttached = scopedAttachmentPath.replace(attachedVolumeId, unbackedVolumeId);
  const beforeDetached = await attachmentReads(request);
  await page.goto(noLongerAttached);
  await expect(page.getByText(/This instance is no longer listed/)).toBeVisible();
  await expect(page.getByRole("link", { name: attachedInstance, exact: true })).toHaveCount(0);
  expect((await attachmentReads(request)).instance).toBe(beforeDetached.instance);

  await page.goto(scopedAttachmentPath.replace(attachedVolumeId, foreignAttachmentVolumeId));
  await expect(page.getByRole("heading", { name: "Volume unavailable" })).toBeVisible();
  await expect(page.getByText("This volume is not available in the active project.")).toBeVisible();
  await expect(page.getByText("Foreign fixture disk")).toHaveCount(0);

  const current = await attachmentReads(request);
  await page.goto(scopedAttachmentPath.replace("region=RegionOne", "region=RegionOne&region=RegionTwo"));
  await expect(page.getByText("This link is invalid.")).toBeVisible();
  await signInToLocalFixture(context, baseURL, "transfer-recipient");
  await page.goto(scopedAttachmentPath);
  await expect(page.getByRole("heading", { name: "Volume unavailable" })).toBeVisible();
  await expect(page.getByText("This link belongs to a different project or region.")).toBeVisible();
  await page.goto(instancePath);
  await expect(
    page.getByRole("heading", { name: "Instance unavailable" }),
  ).toBeVisible();
  await expect(
    page.getByText(
      "This instance link belongs to a different project or region.",
    ),
  ).toBeVisible();
  expect(await attachmentReads(request)).toEqual(current);
});
