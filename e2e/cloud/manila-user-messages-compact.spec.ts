import { randomUUID } from "node:crypto";
import type { Locator } from "@playwright/test";
import { expect, test } from "./fixtures";

const path = "/shared-file-systems/user-messages";
test.use({ cloudReturnTo: path });

test.beforeEach(async ({ page }) => {
  const project = process.env.SUNRISE_E2E_CLOUD_SHARE_PROJECT;
  if (!project) return;
  const trigger = page.getByRole("button", { name: /^Project: / });
  if ((await trigger.getAttribute("aria-label")) === `Project: ${project}`)
    return;
  await trigger.click();
  await page.getByRole("menuitemradio", { name: project, exact: true }).click();
  await expect(trigger).toHaveAttribute("aria-label", `Project: ${project}`);
});

async function expectCompactFit(table: Locator) {
  await expect(table).toHaveAttribute("data-layout", "compact");
  await expect
    .poll(() =>
      table.evaluate((element) => {
        const scroller = element.parentElement!;
        return Math.max(
          scroller.scrollWidth - scroller.clientWidth,
          document.documentElement.scrollWidth -
            document.documentElement.clientWidth,
        );
      }),
    )
    .toBe(0);
}

test("compact User Messages keeps filtered empty states in view", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 900 });
  const table = page.getByRole("table", { name: "user messages", exact: true });
  await expectCompactFit(table);
  await page.getByRole("combobox", { name: "Filter", exact: true }).click();
  await page.getByRole("option", { name: "User Message", exact: true }).click();
  await page.getByRole("option", { name: "Equals", exact: true }).click();
  await page.getByPlaceholder("Type value...").fill(randomUUID());
  await page.getByRole("option", { name: /^Use "/ }).click();
  const empty = table.getByText("No loaded rows match the filters.", {
    exact: true,
  });
  await expect(empty).toBeVisible();
  await expectCompactFit(table);
  await page
    .getByRole("button", { name: "Clear filters", exact: true })
    .click();
  await expect(empty).toBeHidden();
});

test("compact User Messages retains diagnostic links and bulk delete confirmation", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 900 });
  const table = page.getByRole("table", { name: "user messages", exact: true });
  const selected = table.getByRole("checkbox", {
    name: "Select row",
    exact: true,
  });
  const rows = table.getByRole("row").filter({
    has: page.getByRole("checkbox", { name: "Select row", exact: true }),
  });
  const row = rows.first();
  const empty = table.getByText("No user messages found.", { exact: true });
  await expect(row.or(empty)).toBeVisible();
  test.skip(
    await empty.isVisible(),
    "Requires a project with at least one Manila user message",
  );
  const levelHeader = table.getByRole("columnheader", {
    name: "Level",
    exact: true,
  });
  await expect(levelHeader).toBeVisible();
  await expect(row.getByRole("cell").nth(2)).toHaveText(/\S/);

  const link = row.getByRole("link");
  const href = (await link.getAttribute("href"))!;
  const message = (await link.textContent())!;
  expect(href).toMatch(new RegExp(`^${path}/[^/]+$`));
  const toggle = row.getByRole("button", { name: /^Details for / });
  await toggle.press("Enter");
  const details = table.locator(
    `[id="${await toggle.getAttribute("aria-controls")}"]`,
  );
  await expect(details.getByText(message, { exact: true })).toBeVisible();
  await expect(
    details.getByRole("button", { name: "Copy ID", exact: true }),
  ).toBeVisible();
  const resource = details
    .getByText("Resource ID", { exact: true })
    .locator("..")
    .locator("dd");
  await expect(resource).not.toBeEmpty();
  const resourceLink = resource.getByRole("link");
  if (await resourceLink.count()) {
    await expect(resourceLink).toHaveAttribute(
      "href",
      /^\/shared-file-systems\/(shares|share-networks|snapshots|security-services)\/[^/]+$/,
    );
  }
  for (const width of [320, 390, 720]) {
    await page.setViewportSize({ width, height: 900 });
    await expectCompactFit(table);
  }

  await page.setViewportSize({ width: 320, height: 540 });
  await toggle.press("Space");
  await expect(toggle).toBeFocused();
  await expect(details).toBeHidden();
  const actions = page.getByRole("button", { name: "Actions", exact: true });
  await expect(actions).toBeDisabled();
  await selected.first().press("Space");
  const multiple = (await rows.count()) > 1;
  if (multiple) await selected.nth(1).press("Space");
  await actions.press("Enter");
  await page.getByRole("menuitem", { name: "Delete", exact: true }).click();
  const dialog = page.getByRole("dialog", {
    name: multiple ? "Delete user messages?" : "Delete user message?",
    exact: true,
  });
  await expect(
    dialog.getByText(/does not change affected resources/),
  ).toBeVisible();
  await expect
    .poll(() =>
      dialog.evaluate((element) => element.scrollWidth - element.clientWidth),
    )
    .toBe(0);
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(actions).toBeFocused();

  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(
    table.getByRole("columnheader", { name: "Resource ID", exact: true }),
  ).toBeVisible();
  await expect(selected.first()).toBeChecked();
  if (multiple) await expect(selected.nth(1)).toBeChecked();

  await page.setViewportSize({ width: 320, height: 900 });
  await link.click();
  await expect(page).toHaveURL(new RegExp(`${href}$`));
  await expect(
    page.getByRole("heading", { name: "Diagnostic", exact: true }),
  ).toBeVisible();

  const deleteMessage = page.getByRole("button", {
    name: "Delete user message",
    exact: true,
  });
  const detailConfirmation = page.getByRole("dialog", {
    name: "Delete user message?",
    exact: true,
  });
  for (const action of ["Escape", "Cancel", "Close"]) {
    await deleteMessage.press("Enter");
    await expect(detailConfirmation).toBeVisible();
    if (action === "Escape") await page.keyboard.press("Escape");
    else {
      await detailConfirmation
        .getByRole("button", { name: action, exact: true })
        .press("Enter");
    }
    await expect(detailConfirmation).toBeHidden();
    await expect(deleteMessage).toBeFocused();
  }
});
