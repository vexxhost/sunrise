import type { APIRequestContext, Locator, Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import { projectId } from "./support/fake-block-storage.mjs";
import { recoveryRequestId, recoveryServerId } from "./support/fake-boot-images.mjs";
import { signInToLocalFixture } from "./support/local-session";

const fixture = "http://127.0.0.1:18888/fixture-nova-image-recovery";
const instancePath = `/compute/instances/${recoveryServerId}`;

async function setFixture(request: APIRequestContext, data: Record<string, boolean | number>) {
  expect((await request.post(fixture, { data })).ok()).toBe(true);
}

async function writes(request: APIRequestContext) {
  const response = await request.get(fixture);
  expect(response.ok()).toBe(true);
  return (await response.json()).writes;
}

test.beforeEach(async ({ request }) => {
  await setFixture(request, { reset: true });
});

async function openAction(page: Page, name: string) {
  await page.getByRole("button", { name: "Instance actions" }).press("Enter");
  await page.getByRole("menuitem", { name, exact: true }).press("Enter");
}

async function checkActivityLink(page: Page, dialog: Locator, requestId?: string) {
  const params = new URLSearchParams(requestId ? { request: requestId } : {});
  params.set("project", projectId);
  params.set("region", "RegionOne");
  const path = `${instancePath}/action-log?${params}`;
  const link = dialog.getByRole("link", { name: "View activity (opens in a new tab)", exact: true });
  await expect(link).toHaveAttribute("href", path);
  const opened = page.waitForEvent("popup");
  await link.press("Enter");
  const activity = await opened;
  await expect(activity).toHaveURL(path);
  await expect(activity.getByRole("searchbox", { name: "Request ID" })).toHaveValue(requestId ?? "");
  await activity.close();
  await expect(dialog).toBeVisible();
}

for (const omitReceipt of [false, true]) {
  test(`unconfirmed rebuild keeps its dialog open with a scoped Activity link (receipt omitted: ${omitReceipt})`, async ({
    baseURL, context, page, request,
  }) => {
    await setFixture(request, { omitReceipt });
    await signInToLocalFixture(context, baseURL);
    await page.setViewportSize({ width: 390, height: 900 });
    try {
      await page.goto(instancePath + "/overview");
      await openAction(page, "Rebuild");
      const dialog = page.getByRole("dialog", { name: "Rebuild instance" });
      await dialog.getByRole("button", { name: "Rebuild instance", exact: true }).click();
      const unconfirmed = page.getByRole("dialog", { name: "Rebuild request unconfirmed" });
      await expect(unconfirmed.getByRole("button", { name: "Rebuild instance" })).toHaveCount(0);
      await checkActivityLink(page, unconfirmed, omitReceipt ? undefined : recoveryRequestId);
      expect(await writes(request)).toEqual(["rebuild"]);
    } finally {
      await setFixture(request, { reset: true });
    }
  });
}

test("snapshot recovery allows a preflight retry but not an ambiguous replay", async ({
  baseURL, context, page, request,
}) => {
  await setFixture(request, { sourceFailure: true });
  await signInToLocalFixture(context, baseURL);
  await page.setViewportSize({ width: 390, height: 900 });
  try {
    await page.goto(instancePath + "/overview");
    await openAction(page, "Create snapshot");
    const dialog = page.getByRole("dialog", { name: "Create instance snapshot" });
    const submit = dialog.getByRole("button", { name: "Create snapshot", exact: true });
    await dialog.getByRole("textbox", { name: "Snapshot name" }).fill("Fixture recovery");
    await submit.click();
    await expect(dialog.getByRole("alert")).toBeVisible();
    await expect(submit).toBeEnabled();
    expect(await writes(request)).toEqual([]);
    await setFixture(request, { sourceFailure: false });
    await submit.click();
    const unconfirmed = page.getByRole("dialog", { name: "Snapshot request unconfirmed" });
    await expect(unconfirmed.getByRole("button", { name: "Create snapshot" })).toHaveCount(0);
    await expect(unconfirmed.getByRole("link", { name: "View images" })).toBeVisible();
    await checkActivityLink(page, unconfirmed, recoveryRequestId);
    expect(await writes(request)).toEqual(["createImage"]);
  } finally {
    await setFixture(request, { reset: true });
  }
});

test("a snapshot that fails after acceptance keeps its exact Activity receipt", async ({
  baseURL, context, page, request,
}) => {
  await setFixture(request, { reply: 202 });
  await signInToLocalFixture(context, baseURL);
  try {
    await page.goto(instancePath + "/overview");
    await openAction(page, "Create snapshot");
    const dialog = page.getByRole("dialog", { name: "Create instance snapshot" });
    await dialog.getByRole("textbox", { name: "Snapshot name" }).fill("Fixture receipt");
    await dialog.getByRole("button", { name: "Create snapshot", exact: true }).click();
    const receipt = page.getByRole("dialog", { name: "Instance snapshot", exact: true });
    await expect(receipt.getByText("Snapshot image is killed.")).toBeVisible();
    await checkActivityLink(page, receipt, recoveryRequestId);
    expect(await writes(request)).toEqual(["createImage"]);
  } finally {
    await setFixture(request, { reset: true });
  }
});
