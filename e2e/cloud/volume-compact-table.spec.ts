import { randomUUID } from "node:crypto";
import type { Locator } from "@playwright/test";
import { expect, test } from "./fixtures";

test.use({ cloudReturnTo: "/compute/volumes" });

test.beforeEach(async ({ page }) => {
  const project = process.env.SUNRISE_E2E_CLOUD_VOLUME_PROJECT;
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

test("Available status stays on one line at laptop and compact widths", async ({ page }) => {
  await page.setViewportSize({ width: 1512, height: 982 });
  const table = page.getByRole("table", { name: "volumes", exact: true });
  const available = table.getByText("Available", { exact: true }).first();
  const rows = table.getByRole("row").filter({
    has: page.getByRole("checkbox", { name: "Select row", exact: true }),
  });
  await expect(rows.first().or(table.getByText("No volumes found.", { exact: true }))).toBeVisible();
  test.skip(!(await available.isVisible()), "An available volume is required");

  for (const width of [1512, 1280, 320]) {
    await page.setViewportSize({ width, height: 982 });
    await expect(available).toBeVisible();
    await expect.poll(() => available.evaluate((label) => {
      const text = document.createRange();
      text.selectNodeContents(label);
      return [...text.getClientRects()].filter((rect) => rect.width > 0).length;
    })).toBe(1);
  }
  await expectCompactFit(table);
});

test("compact Volumes keeps status, attachments and actions in reach", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 900 });
  const table = page.getByRole("table", { name: "volumes", exact: true });
  const rows = table.getByRole("row").filter({
    has: page.getByRole("checkbox", { name: "Select row", exact: true }),
  });
  const empty = table.getByText("No volumes found.", { exact: true });
  await expect(rows.first().or(empty)).toBeVisible();
  test.skip(
    await empty.isVisible(),
    "A project with at least one volume is required",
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
    table.getByRole("columnheader", { name: "ID", exact: true }),
  ).toHaveCount(0);
  const row = rows.first();
  const link = row.getByRole("link").first();
  const href = (await link.getAttribute("href"))!;
  expect(href).toMatch(/^\/compute\/volumes\/[^/]+$/);
  const status = (await row.getByRole("cell").nth(2).textContent())!.trim();
  const disclosure = row.getByRole("button", { name: /^Details for / });
  await disclosure.press("Enter");
  await expect(disclosure).toHaveAttribute("aria-expanded", "true");
  const details = table.locator(
    `[id="${await disclosure.getAttribute("aria-controls")}"]`,
  );
  await expect(
    details.getByRole("link", {
      name: (await link.textContent()) ?? "",
      exact: true,
    }),
  ).toHaveAttribute("href", href);
  await expect(details.getByText(/^[0-9]+ GiB$/)).toBeVisible();
  await expect(
    details.getByRole("button", { name: "Copy ID", exact: true }),
  ).toBeVisible();
  await expect(details.getByText("Attachments", { exact: true })).toBeVisible();
  const instanceLinks = details.locator('a[href^="/compute/instances/"]');
  if (status === "In Use") {
    await expect(
      instanceLinks
        .first()
        .or(
          details.getByText(/^(Instance not reported|None reported)$/).first(),
        )
        .first(),
    ).toBeVisible();
    if (await instanceLinks.count()) {
      await expect(instanceLinks.first()).toHaveAttribute(
        "href",
        /^\/compute\/instances\/[^/]+\/overview$/,
      );
    }
  }
  for (const width of [320, 390, 720]) {
    await page.setViewportSize({ width, height: 900 });
    await expectCompactFit(table);
  }

  await disclosure.press("Space");
  await expect(disclosure).toBeFocused();
  await expect(details).toBeHidden();
  const selected = row.getByRole("checkbox", { name: "Select row" });
  await selected.press("Space");
  await expect(selected).toBeChecked();
  const actions = page.getByRole("button", { name: "Actions", exact: true });
  await actions.press("Enter");
  if (status === "In Use") {
    await expect(
      page.getByRole("menuitem", { name: "Delete", exact: true }),
    ).toBeDisabled();
  }
  const edit = page.getByRole("menuitem", { name: "Edit", exact: true });
  if (await edit.isEnabled()) {
    await edit.press("Enter");
    const dialog = page.getByRole("dialog", {
      name: "Edit volume",
      exact: true,
    });
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(dialog).toBeHidden();
  } else {
    await page.keyboard.press("Escape");
  }

  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(nameHeader).toHaveAttribute("aria-sort", "ascending");
  await expect(
    table.getByRole("columnheader", { name: "ID", exact: true }),
  ).toBeVisible();
  await expect(
    table.getByRole("columnheader", { name: "Multiattach", exact: true }),
  ).toBeVisible();
  await expect(
    rows.first().getByRole("checkbox", { name: "Select row" }),
  ).toBeChecked();
  await expect(actions).toBeEnabled();
});

test("volume filters keep a compact no-results state in view", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 900 });
  const table = page.getByRole("table", { name: "volumes", exact: true });
  await expect(table).toBeVisible();
  const filter = page.getByRole("combobox", { name: "Filter", exact: true });
  await filter.click();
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
