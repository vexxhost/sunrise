import { expect, test } from "./fixtures";
import { attachedVolumeId } from "./support/fake-block-storage.mjs";
import { signInToLocalFixture } from "./support/local-session";

test("an attached data volume can extend without claiming the guest was resized", async ({ baseURL, context, page }) => {
  await signInToLocalFixture(context, baseURL);
  await page.setViewportSize({ width: 320, height: 680 });
  await page.goto(`/compute/volumes/${attachedVolumeId}`);
  const extend = page.getByRole("button", { name: "Extend volume", exact: true });
  await expect(extend).toBeEnabled();
  await extend.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Extend volume", exact: true });
  await expect(dialog.getByText("The volume will stay attached.", { exact: false })).toBeVisible();
  const oldSize = await dialog.getByText(/^Current size: \d+ GiB$/).textContent();
  const size = Number(/\d+/.exec(oldSize ?? "")?.[0]) + 1;
  await dialog.getByRole("spinbutton", { name: "New size (GiB)" }).fill(String(size));
  await dialog.getByRole("button", { name: "Extend volume", exact: true }).press("Enter");
  await expect(dialog).toHaveCount(0);
  await expect(page.getByText(`Cinder capacity: ${size} GiB. Verify the new size in the guest.`, { exact: true })).toBeVisible();
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
});
