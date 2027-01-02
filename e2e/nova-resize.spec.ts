import type { APIRequestContext, Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import { projectId } from "./support/fake-block-storage.mjs";
import { resizeRequestId, resizeServerId } from "./support/fake-nova.mjs";
import { signInToLocalFixture } from "./support/local-session";

const fixture = "http://127.0.0.1:18888/fixture-nova-resize";
const instancePath = `/compute/instances/${resizeServerId}`;

async function setFixture(request: APIRequestContext, data: Record<string, string | number | boolean>) {
  expect((await request.post(fixture, { data })).ok()).toBe(true);
}

async function writes(request: APIRequestContext) {
  const response = await request.get(fixture);
  expect(response.ok()).toBe(true);
  return (await response.json()).writes;
}

async function openResize(page: Page) {
  await page.getByRole("button", { name: "Instance actions" }).press("Enter");
  await page.getByRole("menuitem", { name: "Resize", exact: true }).press("Enter");
  const dialog = page.getByRole("dialog", { name: "Resize instance" });
  await dialog.getByRole("combobox", { name: "New flavor" }).click();
  await page.getByRole("option", { name: /Larger fixture flavor/ }).click();
  return dialog;
}

test("rechecks a resize from the flavor dialog and links an unconfirmed response without replaying it", async ({
  baseURL, context, page, request,
}) => {
  await setFixture(request, {});
  await signInToLocalFixture(context, baseURL);
  await page.setViewportSize({ width: 390, height: 900 });
  try {
    await page.goto(instancePath + "/overview");
    const dialog = await openResize(page);
    const submit = dialog.getByRole("button", { name: "Resize instance" });
    await setFixture(request, { updated: "2025-01-01T00:00:10Z" });
    await submit.click();
    await expect(dialog.getByText(/The instance changed since you opened this dialog/)).toBeVisible();
    await expect(submit).toBeDisabled();
    expect(await writes(request)).toEqual([]);
    await dialog.getByRole("button", { name: "Close", exact: true }).last().click();

    await openResize(page);
    await setFixture(request, { reply: 503 });
    await submit.click();
    await expect(dialog.getByText(/Nova did not confirm this resize action/)).toBeVisible();
    await expect(submit).toBeDisabled();
    const activity = dialog.getByRole("link", { name: "View activity" });
    const path = `${instancePath}/action-log?request=${resizeRequestId}&project=${projectId}&region=RegionOne`;
    await expect(activity).toHaveAttribute("href", path);
    const popupPromise = page.waitForEvent("popup");
    await activity.press("Enter");
    const popup = await popupPromise;
    await expect(popup).toHaveURL(path);
    await expect(popup.getByRole("searchbox", { name: "Request ID" })).toHaveValue(resizeRequestId);
    await popup.close();
    await dialog.getByRole("button", { name: "Close", exact: true }).last().click();
    await page.getByRole("button", { name: "Instance actions" }).press("Enter");
    await expect(page.getByRole("menuitem", { name: "Resize", exact: true })).toBeDisabled();
    expect(await writes(request)).toEqual([{ resize: { flavorRef: "larger" } }]);
  } finally {
    await setFixture(request, { reset: true });
  }
});

test("an accepted resize opens the existing review controls", async ({ baseURL, context, page, request }) => {
  await setFixture(request, {});
  await signInToLocalFixture(context, baseURL);
  try {
    await page.goto(instancePath + "/overview");
    const dialog = await openResize(page);
    await dialog.getByRole("button", { name: "Resize instance" }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Confirm resize", exact: true })).toBeEnabled();
    await expect(page.getByRole("button", { name: "Revert", exact: true })).toBeEnabled();
    expect(await writes(request)).toEqual([{ resize: { flavorRef: "larger" } }]);
  } finally {
    await setFixture(request, { reset: true });
  }
});

for (const { button, confirm, body } of [
  { button: "Confirm resize", confirm: "Confirm resize", body: { confirmResize: null } },
  { button: "Revert", confirm: "Revert resize", body: { revertResize: null } },
]) {
  test(`${confirm} rejects a changed review and accepts a fresh one`, async ({ baseURL, context, page, request }) => {
    await setFixture(request, { status: "VERIFY_RESIZE" });
    await signInToLocalFixture(context, baseURL);
    try {
      await page.goto(instancePath + "/overview");
      const open = page.getByRole("button", { name: button, exact: true });
      await open.click();
      const dialog = page.getByRole("dialog", { name: confirm + "?" });
      const submit = dialog.getByRole("button", { name: confirm, exact: true });
      await setFixture(request, { updated: "2025-01-01T00:00:10Z" });
      await submit.click();
      await expect(dialog.getByText(/The instance changed since you opened this dialog/)).toBeVisible();
      await expect(submit).toHaveCount(0);
      expect(await writes(request)).toEqual([]);
      await dialog.getByRole("button", { name: "Close", exact: true }).last().click();

      await open.click();
      await submit.click();
      await expect(dialog).toHaveCount(0);
      expect(await writes(request)).toEqual([body]);
    } finally {
      await setFixture(request, { reset: true });
    }
  });
}
