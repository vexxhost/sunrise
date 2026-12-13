import { randomUUID } from "node:crypto";
import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./fixtures";

test.use({ cloudReturnTo: "/shared-file-systems/shares" });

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

function selectableRows(page: Page, table: Locator) {
  return table.getByRole("row").filter({
    has: page.getByRole("checkbox", { name: "Select row", exact: true }),
  });
}

test("Shares filters keep the compact no-results state in view", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 900 });
  const table = page.getByRole("table", { name: "shares", exact: true });
  await expectCompactFit(table);
  await page.getByRole("combobox", { name: "Filter", exact: true }).click();
  await page.getByRole("option", { name: "Name", exact: true }).click();
  await page.getByRole("option", { name: "Equals", exact: true }).click();
  await page.getByPlaceholder("Type value...").fill(randomUUID());
  await page.getByRole("option", { name: /^Use "/ }).click();
  await expect(
    table.getByText("No loaded rows match the filters.", { exact: true }),
  ).toBeVisible();
  await expectCompactFit(table);
  await page
    .getByRole("button", { name: "Clear filters", exact: true })
    .click();
  await expect(
    table.getByText("No loaded rows match the filters.", { exact: true }),
  ).toBeHidden();
});

test("compact Shares preserves row details, selection, and lock restrictions", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 900 });
  const table = page.getByRole("table", { name: "shares", exact: true });
  const row = selectableRows(page, table).first();
  const empty = table.getByText("No shares found.", { exact: true });
  await expect(row.or(empty)).toBeVisible();
  test.skip(
    await empty.isVisible(),
    "A project with at least one Manila share is required",
  );

  await expect(
    table.getByRole("columnheader", { name: "Status", exact: true }),
  ).toBeVisible();
  const nameHeader = table.getByRole("columnheader", {
    name: "Name",
    exact: true,
  });
  await nameHeader.getByRole("button").press("Enter");
  const toggle = row.getByRole("button", { name: /^Details for / });
  const link = row.getByRole("link").first();
  const name = (await link.textContent())!;
  const href = (await link.getAttribute("href"))!;
  expect(href).toMatch(/^\/shared-file-systems\/shares\/[^/]+$/);
  await toggle.press("Enter");
  const details = table.locator(
    `[id="${await toggle.getAttribute("aria-controls")}"]`,
  );
  await expect(
    details.getByRole("link", { name, exact: true }),
  ).toHaveAttribute("href", href);
  await expect(details.getByText("Protocol", { exact: true })).toBeVisible();
  await expect(details.getByText(/^\d+ GiB$/)).toBeVisible();
  await expect(
    details.getByRole("button", { name: "Copy ID", exact: true }),
  ).toBeVisible();
  await expectCompactFit(table);
  await toggle.press("Space");
  await expect(toggle).toBeFocused();
  await expect(details).toBeHidden();

  const selected = row.getByRole("checkbox", {
    name: "Select row",
    exact: true,
  });
  await selected.press("Space");
  await page
    .getByRole("button", { name: "Actions", exact: true })
    .press("Enter");
  const remove = page.getByRole("menuitem", { name: "Delete", exact: true });
  await expect(remove).toBeVisible();
  if (await row.getByText("Deletion locked", { exact: true }).count()) {
    await expect(remove).toBeDisabled();
    const recycle = page.getByRole("menuitem", {
      name: "Move to recycle bin",
      exact: true,
    });
    if (await recycle.count()) await expect(recycle).toBeDisabled();
  }
  await page.keyboard.press("Escape");
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(nameHeader).toHaveAttribute("aria-sort", "ascending");
  await expect(
    table.getByRole("columnheader", { name: "Protocol", exact: true }),
  ).toBeVisible();
  await expect(selected).toBeChecked();
});

test("compact Recycle bin prioritizes deletion time and preserves read-only share details", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 900 });
  const recycle = page
    .getByRole("navigation", { name: "Share views" })
    .getByRole("link", { name: "Recycle bin", exact: true });
  test.skip(
    !(await recycle.isVisible()),
    "Manila recycle bin support is required",
  );
  await recycle.click();
  const table = page.getByRole("table", {
    name: "recycled shares",
    exact: true,
  });
  await expect(
    table.getByRole("columnheader", { name: "Deletes at", exact: true }),
  ).toBeVisible();
  await expectCompactFit(table);
  const row = selectableRows(page, table).first();
  const empty = table.getByText("No recycled shares found.", { exact: true });
  await expect(row.or(empty)).toBeVisible();
  if (await empty.isVisible()) return;

  const link = row.getByRole("link").first();
  const href = (await link.getAttribute("href"))!;
  const time = row.locator("time");
  const utc = (await time.count()) ? await time.textContent() : null;
  if (utc) expect(utc).toMatch(/ UTC$/);
  const disclosure = row.getByRole("button", { name: /^Details for / });
  await disclosure.press("Enter");
  const details = table.locator(
    `[id="${await disclosure.getAttribute("aria-controls")}"]`,
  );
  await expect(details.getByText("Status", { exact: true })).toBeVisible();
  await expect(details.getByText(/^\d+ GiB$/)).toBeVisible();
  await expect(
    details.getByRole("button", { name: "Copy ID", exact: true }),
  ).toBeVisible();
  await expectCompactFit(table);
  await disclosure.press("Space");
  await row
    .getByRole("checkbox", { name: "Select row", exact: true })
    .press("Space");
  await page
    .getByRole("button", { name: "Actions", exact: true })
    .press("Enter");
  const restore = page.getByRole("menuitem", { name: "Restore", exact: true });
  await expect(page.getByRole("menuitem")).toHaveCount(1);
  if (await restore.isEnabled()) {
    await restore.click();
    const dialog = page.getByRole("dialog", {
      name: "Restore share",
      exact: true,
    });
    await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(dialog).toBeHidden();
  } else {
    await page.keyboard.press("Escape");
  }

  await link.click();
  await expect(page).toHaveURL(new RegExp(`${href}$`));
  await expect(page.getByText("In recycle bin", { exact: true })).toBeVisible();
  if (utc)
    await expect(
      page.getByText(`Scheduled deletion: ${utc}`, { exact: true }),
    ).toBeVisible();
  await expect(
    page.getByRole("button", { name: /^(Edit|Resize|Restore|Delete)$/ }),
  ).toHaveCount(0);
});
