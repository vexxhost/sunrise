import { randomUUID } from "node:crypto";
import type { Locator } from "@playwright/test";
import { expect, test } from "./fixtures";

test.use({ cloudReturnTo: "/compute/snapshots" });

test.beforeEach(async ({ page }) => {
  const project = process.env.SUNRISE_E2E_CLOUD_SNAPSHOT_PROJECT;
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

test("compact Snapshots keeps source volume, capacity, age and actions in reach", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 900 });
  const table = page.getByRole("table", { name: "snapshots", exact: true });
  const rows = table.getByRole("row").filter({
    has: page.getByRole("checkbox", { name: "Select row", exact: true }),
  });
  const empty = table.getByText("No snapshots found.", { exact: true });
  await expect(rows.first().or(empty)).toBeVisible();
  test.skip(
    await empty.isVisible(),
    "A project with at least one Cinder snapshot is required",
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
  await expect(
    table.getByRole("columnheader", { name: "Source volume", exact: true }),
  ).toHaveCount(0);
  const row = rows.first();
  const link = row.getByRole("link").first();
  const href = (await link.getAttribute("href"))!;
  const name = (await link.textContent())!;
  expect(href).toMatch(/^\/compute\/snapshots\/[^/]+$/);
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
  await expect(details.getByText(/^[0-9]+ GiB$/)).toBeVisible();
  await expect(details.getByText("Age", { exact: true })).toBeVisible();
  const volume = details.locator('a[href^="/compute/volumes/"]');
  await expect(
    volume.or(details.getByText("Not reported", { exact: true })),
  ).toBeVisible();

  for (const width of [320, 390, 720]) {
    await page.setViewportSize({ width, height: 900 });
    await expectCompactFit(table);
  }
  await toggle.press("Space");
  await expect(toggle).toBeFocused();
  await expect(details).toBeHidden();
  const selected = row.getByRole("checkbox", { name: "Select row" });
  await selected.press("Space");
  await expect(selected).toBeChecked();
  const actions = page.getByRole("button", { name: "Actions", exact: true });
  await actions.press("Enter");
  const remove = page.getByRole("menuitem", { name: "Delete", exact: true });
  if (await row.getByRole("status").count()) {
    await expect(remove).toBeDisabled();
  }
  if (await remove.isEnabled()) {
    await remove.click();
    const dialog = page.getByRole("dialog", { name: "Delete snapshots?" });
    await expect(
      dialog.getByText(
        name === "Unnamed snapshot"
          ? decodeURIComponent(href.split("/").at(-1)!)
          : name,
        { exact: true },
      ),
    ).toBeVisible();
    await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(dialog).toBeHidden();
  } else {
    await page.keyboard.press("Escape");
  }

  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(nameHeader).toHaveAttribute("aria-sort", "ascending");
  await expect(
    table.getByRole("columnheader", { name: "Source volume", exact: true }),
  ).toBeVisible();
  await expect(selected).toBeChecked();
});

test("snapshot filters keep the no-results state in view", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 900 });
  const table = page.getByRole("table", { name: "snapshots", exact: true });
  await expect(table).toBeVisible();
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
