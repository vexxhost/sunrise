import { expect, test } from "./fixtures";
import {
  fixtureTransferKey,
  transferVolumeId,
  uncertainTransferVolumeId,
} from "./support/fake-cinder-transfers.mjs";
import { signInToLocalFixture } from "./support/local-session";

test("a donor can create a transfer, save its one-time key, and cancel it", async ({
  baseURL,
  context,
  page,
}) => {
  await signInToLocalFixture(context, baseURL);
  await page.setViewportSize({ width: 390, height: 800 });
  await page.goto(`/compute/volumes/${transferVolumeId}`);
  await page
    .getByRole("button", { name: "Create volume transfer", exact: true })
    .press("Enter");
  const create = page.getByRole("dialog", {
    name: "Create volume transfer",
    exact: true,
  });
  await expect(
    create.getByRole("checkbox", { name: "Include snapshots" }),
  ).not.toBeChecked();
  await create
    .getByRole("textbox", { name: "Name (optional)" })
    .fill("Fixture donor handoff");
  await create
    .getByRole("button", { name: "Create transfer", exact: true })
    .press("Enter");
  const receipt = page.getByRole("dialog", {
    name: "Transfer request created",
    exact: true,
  });
  await expect(receipt.getByRole("heading")).toBeFocused();
  await receipt
    .getByRole("button", { name: "Copy one-time key", exact: true })
    .click();
  await expect
    .poll(() => page.evaluate(() => navigator.clipboard.readText()))
    .toBe(fixtureTransferKey);
  await receipt
    .getByRole("button", { name: "Done", exact: true })
    .press("Enter");
  await expect(page.getByText(fixtureTransferKey, { exact: true })).toHaveCount(
    0,
  );
  await expect(
    page.getByRole("heading", { name: "Fixture transfer disk" }),
  ).toBeFocused();
  await expect(
    page.getByRole("button", { name: "Create volume transfer", exact: true }),
  ).toHaveCount(0);
  await page.getByRole("link", { name: "View transfers", exact: true }).click();
  const row = page
    .getByRole("row")
    .filter({ hasText: "Fixture donor handoff" });
  await expect(row).toBeVisible();
  await expect(page.getByText(fixtureTransferKey, { exact: true })).toHaveCount(
    0,
  );
  expect(
    await page.evaluate(() => JSON.stringify([localStorage, sessionStorage])),
  ).not.toContain(fixtureTransferKey);
  await row.getByRole("checkbox", { name: "Select row" }).check();
  await page
    .getByRole("button", { name: "Actions", exact: true })
    .press("Enter");
  await page
    .getByRole("menuitem", { name: "Cancel transfer", exact: true })
    .press("Enter");
  const cancel = page.getByRole("dialog", {
    name: "Cancel volume transfer?",
    exact: true,
  });
  await expect(cancel.getByText(/does not delete the volume/)).toBeVisible();
  await cancel
    .getByRole("button", { name: "Cancel transfer", exact: true })
    .press("Enter");
  await expect(
    page.getByText(
      "Transfer canceled. The volume is available in this project.",
    ),
  ).toBeVisible();
  await expect(row).toHaveCount(0);
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth))
    .toBe(390);
  await page.goto(`/compute/volumes/${transferVolumeId}`);
  await expect(
    page.getByRole("button", { name: "Create volume transfer", exact: true }),
  ).toBeEnabled();
});

test("a request without a returned key guides the donor to the pending transfer instead of retrying", async ({
  baseURL,
  context,
  page,
}) => {
  await signInToLocalFixture(context, baseURL);
  await page.goto(`/compute/volumes/${uncertainTransferVolumeId}`);
  const trigger = page.getByRole("button", {
    name: "Create volume transfer",
    exact: true,
  });
  await trigger.press("Enter");
  const create = page.getByRole("dialog", {
    name: "Create volume transfer",
    exact: true,
  });
  await create
    .getByRole("textbox", { name: "Name (optional)" })
    .fill("Fixture request without key");
  await create.getByRole("checkbox", { name: "Include snapshots" }).check();
  await create
    .getByRole("button", { name: "Create transfer", exact: true })
    .press("Enter");
  const uncertain = page.getByRole("dialog", {
    name: "Transfer not confirmed",
    exact: true,
  });
  await expect(uncertain).toBeVisible();
  await expect(
    uncertain.getByRole("button", { name: "Create transfer", exact: true }),
  ).toHaveCount(0);
  await uncertain
    .getByRole("button", { name: "Done", exact: true })
    .press("Enter");
  await page
    .getByRole("button", { name: "Review volume transfer", exact: true })
    .press("Enter");
  await expect(uncertain).toBeVisible();
  await uncertain
    .getByRole("link", { name: "View transfers", exact: true })
    .click();
  await expect(
    page.getByRole("row").filter({ hasText: "Fixture request without key" }),
  ).toContainText("Included");
});
