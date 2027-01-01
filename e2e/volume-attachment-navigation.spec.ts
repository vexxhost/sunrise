import type { APIRequestContext } from "@playwright/test";
import { expect, test } from "./fixtures";
import {
  attachedInstance,
  attachedVolumeId,
  projectId,
  unbackedVolumeId,
} from "./support/fake-block-storage.mjs";
import { signInToLocalFixture } from "./support/local-session";

const volumePath = `/compute/volumes/${attachedVolumeId}`;
const attachmentPath = `${volumePath}#volume-attachments-heading`;
const instancePath = `/compute/instances/${attachedInstance}/overview?volume=${attachedVolumeId}&project=${projectId}&region=RegionOne#instance-storage`;

async function attachmentReads(request: APIRequestContext) {
  const response = await request.get(
    "http://127.0.0.1:18888/fixture-volume-attachment-navigation-reads",
  );
  expect(response.ok()).toBe(true);
  return response.json() as Promise<{
    instance: number;
    detachedVolume: number;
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
  expect(await attachmentReads(request)).toEqual(before);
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
  await expect(volume).toHaveAttribute("href", attachmentPath);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    390,
  );
  await volume.press("Enter");
  await expect(page).toHaveURL(attachmentPath);
  await expect(
    page.getByRole("heading", { name: "Attachments", exact: true }),
  ).toBeFocused();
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

  const current = await attachmentReads(request);
  await signInToLocalFixture(context, baseURL, "transfer-recipient");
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
