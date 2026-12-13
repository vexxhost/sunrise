import { randomUUID } from "node:crypto";
import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./fixtures";

test.use({ cloudReturnTo: "/networking/ports" });

test.beforeEach(async ({ page }) => {
  const project = process.env.SUNRISE_E2E_CLOUD_NETWORK_PROJECT;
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

async function filterByName(page: Page, name: string) {
  await page.getByRole("combobox", { name: "Filter", exact: true }).click();
  await page.getByRole("option", { name: "Name", exact: true }).click();
  await page.getByRole("option", { name: "Equals", exact: true }).click();
  await page.getByPlaceholder("Type value...").fill(name);
  await page
    .getByRole("option", { name, exact: true })
    .or(page.getByRole("option", { name: `Use "${name}"`, exact: true }))
    .first()
    .click();
}

test("compact Ports keeps network, fixed IPs, and attachment context accessible", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 900 });
  const table = page.getByRole("table", { name: "ports", exact: true });
  const rows = table.getByRole("row").filter({
    has: page.getByRole("button", { name: /^Details for / }),
  });
  const empty = table.getByText("No ports found.", { exact: true });
  await expect(rows.first().or(empty)).toBeVisible();
  test.skip(await empty.isVisible(), "Requires a project with a port");
  const status = table.getByRole("columnheader", {
    name: "Status",
    exact: true,
  });
  await status.getByRole("button").press("Enter");
  await expect(status).toHaveAttribute("aria-sort", "ascending");
  const row = rows.first();
  await expect(row.getByRole("cell").nth(1)).toHaveText(/\S/);
  const link = row.getByRole("link");
  const href = (await link.getAttribute("href"))!;
  const label = (await link.textContent())!;
  expect(href).toMatch(/^\/networking\/ports\/[^/]+$/);
  const toggle = row.getByRole("button", {
    name: `Details for ${label}`,
    exact: true,
  });
  await toggle.press("Enter");
  const details = table.locator(
    `[id="${await toggle.getAttribute("aria-controls")}"]`,
  );
  const field = (name: string) =>
    details.getByText(name, { exact: true }).locator("..").locator("dd");
  await expect(
    details.getByRole("link", { name: label, exact: true }).first(),
  ).toHaveAttribute("href", href);
  await expect(
    details.getByRole("button", { name: "Copy ID", exact: true }),
  ).toBeVisible();
  await expect(field("Network").getByRole("link")).toHaveAttribute(
    "href",
    /^\/networking\/networks\/[^/]+$/,
  );
  await expect(field("Fixed IPs")).not.toBeEmpty();
  await expect(field("Device owner")).not.toBeEmpty();
  for (const width of [320, 390, 720]) {
    await page.setViewportSize({ width, height: 900 });
    await expectCompactFit(table);
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(status).toHaveAttribute("aria-sort", "ascending");
  await expect(
    table.getByRole("columnheader", { name: "Fixed IPs", exact: true }),
  ).toBeVisible();
  await page.setViewportSize({ width: 320, height: 900 });
  await toggle.press("Space");
  await expect(toggle).toBeFocused();
  await expect(details).toBeHidden();
  await filterByName(page, label);
  const filtered = rows
    .filter({ has: page.locator(`a[href="${href}"]`) })
    .getByRole("link");
  await expect(filtered).toBeVisible();
  await filtered.click();
  await expect(page).toHaveURL(new RegExp(`${href}$`));
  const title = page.getByRole("heading", { name: label, exact: true });
  await expect
    .poll(() =>
      title.evaluate((element) =>
        Math.max(
          0,
          element.getBoundingClientRect().right -
            document.documentElement.clientWidth,
          element.scrollWidth - element.clientWidth,
        ),
      ),
    )
    .toBe(0);
  await expect(
    page.getByRole("heading", { name: "Port details", exact: true }),
  ).toBeVisible();
});

test("compact Ports keeps empty and filtered states in view", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 900 });
  const table = page.getByRole("table", { name: "ports", exact: true });
  await expectCompactFit(table);
  await filterByName(page, randomUUID());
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

test("compact Ports retains Neutron tag filtering", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 900 });
  const table = page.getByRole("table", { name: "ports", exact: true });
  await expectCompactFit(table);
  const filter = page.getByRole("button", { name: "Tag filter", exact: true });
  test.skip(
    !(await filter.isVisible()),
    "Neutron tag filtering is unavailable",
  );
  await filter.click();
  await page
    .getByRole("textbox", { name: "Tag", exact: true })
    .fill(`qa:${randomUUID()}`);
  await page.getByRole("button", { name: "Apply", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Tag filter, 1 active", exact: true }),
  ).toBeVisible();
  await expect(
    table.getByText("No ports found.", { exact: true }),
  ).toBeVisible();
  await expectCompactFit(table);
});
