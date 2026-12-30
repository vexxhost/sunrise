import {
  test as testWithExpectedNetworkError,
  type Page,
} from "@playwright/test";
import { expect, test } from "./fixtures";
import { signInToLocalFixture } from "./support/local-session";

async function openUpload(page: Page, name: string, size: number) {
  await page.goto("/compute/images");
  await page.getByRole("button", { name: "Upload image", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Upload image" });
  await dialog.getByLabel("Name", { exact: true }).fill(name);
  await dialog.locator('input[type="file"]').setInputFiles({
    name: "fixture.qcow2",
    mimeType: "application/x-qemu-disk",
    buffer: Buffer.alloc(size, 5),
  });
  return dialog;
}

test("Glance receives the image file directly while Sunrise receives only metadata", async ({
  baseURL,
  context,
  page,
  request,
}) => {
  await signInToLocalFixture(context, baseURL);
  await page.setViewportSize({ width: 390, height: 900 });
  const name = "Direct upload fixture";
  const size = 12 * 1024 * 1024;
  const dialog = await openUpload(page, name, size);
  const control = page.waitForResponse((response) =>
    response.url().endsWith("/api/images/upload-target"),
  );
  const data = page.waitForResponse(
    (response) =>
      response.request().method() === "PUT" && response.url().endsWith("/file"),
  );
  await dialog
    .getByRole("button", { name: "Upload image", exact: true })
    .click();

  const prepared = await control;
  expect(prepared.ok()).toBe(true);
  expect(prepared.headers()["cache-control"]).toBe("private, no-store");
  expect(prepared.request().postDataJSON()).toMatchObject({
    mode: "create",
    metadata: { name },
  });
  expect(prepared.request().postDataBuffer()!.length).toBeLessThan(2048);
  const upload = await data;
  expect(upload.status()).toBe(204);
  expect(new URL(upload.url()).origin).not.toBe(baseURL);
  expect(await upload.request().headerValue("content-type")).toBe(
    "application/octet-stream",
  );
  expect(await upload.request().headerValue("cookie")).toBeNull();
  await expect(dialog).toBeHidden();

  const status = await request.get(upload.url().replace(/\/file$/, ""), {
    headers: { "X-Auth-Token": "e2e-block-storage-project" },
  });
  expect(await status.json()).toMatchObject({ name, size, status: "active" });
});

test("the upload footer shows elapsed time without claiming a percentage", async ({
  baseURL,
  context,
  page,
}) => {
  await signInToLocalFixture(context, baseURL);
  await page.setViewportSize({ width: 390, height: 900 });
  const dialog = await openUpload(page, "Timed upload fixture", 512);
  const release = Promise.withResolvers<void>();
  await page.route("**/v2/images/*/file", async (route) => {
    if (route.request().method() === "PUT") await release.promise;
    await route.continue();
  });

  await page.clock.install();
  const elapsed = dialog.getByRole("timer", { name: "Upload elapsed time" });
  try {
    await dialog
      .getByRole("button", { name: "Upload image", exact: true })
      .click();
    await expect(elapsed).toHaveText("Elapsed 00:00");
    await page.clock.fastForward(3_000);
    await expect(elapsed).toHaveText(/^Elapsed 00:0[3-9]$/);
    await expect(
      dialog.getByRole("button", { name: "Uploading", exact: true }),
    ).toBeDisabled();
    await expect(
      dialog.getByRole("button", { name: "Stop upload" }),
    ).toBeEnabled();
    await expect(dialog.getByRole("progressbar")).toHaveCount(0);
  } finally {
    release.resolve();
  }
  await expect(dialog).toBeHidden();
});

testWithExpectedNetworkError(
  "a rejected redirect never sees the file or token, and retry keeps the original image",
  async ({ baseURL, context, page }) => {
    await signInToLocalFixture(context, baseURL);
    const dialog = await openUpload(page, "Redirect fixture", 512);
    const fileDestinations: string[] = [];
    page.on("request", (request) => {
      if (request.method() === "PUT") fileDestinations.push(request.url());
    });
    await dialog
      .getByRole("button", { name: "Upload image", exact: true })
      .click();
    await expect(
      dialog.getByText(
        "Could not confirm the upload. Check the image status before retrying.",
      ),
    ).toBeVisible();
    expect(fileDestinations).toHaveLength(1);
    const retry = page.waitForResponse(
      (response) =>
        response.request().method() === "PUT" &&
        response.url().endsWith("/file"),
    );
    await dialog.getByRole("button", { name: "Retry upload" }).click();
    expect((await retry).status()).toBe(204);
    await expect(dialog).toBeHidden();
    expect(fileDestinations).toEqual([
      fileDestinations[0],
      fileDestinations[0],
    ]);
  },
);
