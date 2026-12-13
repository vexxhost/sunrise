import { randomUUID } from "node:crypto";
import type { Locator } from "@playwright/test";
import { expect, test } from "./fixtures";

test.use({ cloudReturnTo: "/shared-file-systems/snapshots" });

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

test("compact Share Snapshots preserves source links, selection and confirmation", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 900 });
  const table = page.getByRole("table", {
    name: "share snapshots",
    exact: true,
  });
  const row = table
    .getByRole("row")
    .filter({
      has: page.getByRole("checkbox", { name: "Select row", exact: true }),
    })
    .first();
  const empty = table.getByText("No share snapshots found.", { exact: true });
  await expect(row.or(empty)).toBeVisible();
  test.skip(
    await empty.isVisible(),
    "A project with at least one Manila share snapshot is required",
  );

  const nameHeader = table.getByRole("columnheader", {
    name: "Name",
    exact: true,
  });
  await nameHeader.getByRole("button").press("Enter");
  await expect(nameHeader).toHaveAttribute("aria-sort", "ascending");
  await expect(
    table.getByRole("columnheader", { name: "Status", exact: true }),
  ).toBeVisible();
  const link = row.getByRole("link").first();
  const href = (await link.getAttribute("href"))!;
  const name = (await link.textContent())!;
  expect(href).toMatch(/^\/shared-file-systems\/snapshots\/[^/]+$/);
  const toggle = row.getByRole("button", { name: /^Details for / });
  await toggle.press("Enter");
  const details = table.locator(
    `[id="${await toggle.getAttribute("aria-controls")}"]`,
  );
  await expect(
    details.getByRole("link", { name, exact: true }),
  ).toHaveAttribute("href", href);
  await expect(
    details.getByRole("button", { name: "Copy ID", exact: true }),
  ).toBeVisible();
  await expect(details.getByText(/^\d+ GiB$/)).toBeVisible();
  await expect(details.getByText("Age", { exact: true })).toBeVisible();
  const source = details
    .getByText("Source Share", { exact: true })
    .locator("..")
    .locator("dd");
  await expect(source).not.toBeEmpty();
  const sourceLink = source.getByRole("link");
  if (await sourceLink.count()) {
    await expect(sourceLink).toHaveAttribute(
      "href",
      /^\/shared-file-systems\/shares\/[^/]+$/,
    );
  }
  for (const width of [320, 390, 720]) {
    await page.setViewportSize({ width, height: 900 });
    await expectCompactFit(table);
  }
  await page.setViewportSize({ width: 320, height: 900 });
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
  if (await row.getByRole("status").count()) {
    await expect(remove).toBeDisabled();
    await expect(
      page.getByRole("menuitem", { name: "Edit", exact: true }),
    ).toBeDisabled();
  }
  if (await remove.isEnabled()) {
    await remove.click();
    const dialog = page.getByRole("dialog", {
      name: "Delete share snapshot",
      exact: true,
    });
    await expect(
      dialog.getByRole("button", { name: "Delete snapshot", exact: true }),
    ).toBeDisabled();
    await expect
      .poll(() =>
        dialog.evaluate((element) => element.scrollWidth - element.clientWidth),
      )
      .toBe(0);
    await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(dialog).toBeHidden();
  } else {
    await page.keyboard.press("Escape");
  }

  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(nameHeader).toHaveAttribute("aria-sort", "ascending");
  await expect(
    table.getByRole("columnheader", { name: "Source Share", exact: true }),
  ).toBeVisible();
  await expect(selected).toBeChecked();
});

test("compact Share Snapshots keeps source-share filtering and no-results in view", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 900 });
  const table = page.getByRole("table", {
    name: "share snapshots",
    exact: true,
  });
  await expectCompactFit(table);
  await page.getByRole("combobox", { name: "Filter", exact: true }).click();
  await page.getByRole("option", { name: "Source Share", exact: true }).click();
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
