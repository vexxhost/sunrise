import { randomUUID } from "node:crypto";
import type { Locator } from "@playwright/test";
import { expect, test } from "./fixtures";

test.use({ cloudReturnTo: "/dns/recordsets?type=SOA" });

test.beforeEach(async ({ page }) => {
  const project = process.env.SUNRISE_E2E_CLOUD_DNS_PROJECT;
  if (!project) return;

  const trigger = page.getByRole("button", { name: /^Project: / });
  if ((await trigger.getAttribute("aria-label")) !== `Project: ${project}`) {
    await trigger.click();
    await page
      .getByRole("menuitemradio", { name: project, exact: true })
      .click();
    await expect(trigger).toHaveAttribute("aria-label", `Project: ${project}`);
  }
});

async function expectCompactFit(table: Locator) {
  await expect(table).toHaveAttribute("data-layout", "compact");
  await expect
    .poll(() =>
      table.evaluate((element) => {
        const scroll = element.parentElement!;
        return Math.max(
          scroll.scrollWidth - scroll.clientWidth,
          document.documentElement.scrollWidth -
            document.documentElement.clientWidth,
        );
      }),
    )
    .toBe(0);
}

test("compact recordset search retains server controls and opens the focused zone row", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 900 });
  const table = page.getByRole("table", {
    name: "project recordsets",
    exact: true,
  });
  const empty = table.getByText("No project recordsets found.", {
    exact: true,
  });
  const first = table.locator('tbody a[href*="?recordset="]').first();
  await expect(first.or(empty)).toBeVisible();
  test.skip(
    await empty.isVisible(),
    "An owned zone with an SOA recordset is required",
  );

  await expectCompactFit(table);
  await expect(
    page.getByRole("navigation", { name: "Table pages", exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("combobox", { name: "Filter", exact: true }),
  ).toHaveCount(0);
  await expect(
    table
      .getByRole("columnheader", { name: "Type", exact: true })
      .getByRole("button"),
  ).toHaveCount(0);
  const name = (await first.textContent())!;
  const link = (await first.getAttribute("href"))!;
  expect(new URL(link, page.url()).hash).toBe("#zone-recordsets");
  const disclosure = table.getByRole("button", {
    name: `Details for SOA ${name}`,
    exact: true,
  });
  await disclosure.press("Enter");
  const details = table.locator(
    `[id="${await disclosure.getAttribute("aria-controls")}"]`,
  );
  await expect(
    details.getByRole("link", { name: `${name} SOA recordset`, exact: true }),
  ).toHaveAttribute("href", link);
  await expect(
    details.getByRole("button", {
      name: `Copy SOA records for ${name}`,
      exact: true,
    }),
  ).toBeVisible();
  await expect(details.getByText("Zone", { exact: true })).toBeVisible();
  for (const width of [320, 390, 720]) {
    await page.setViewportSize({ width, height: 900 });
    await expectCompactFit(table);
  }
  await disclosure.press("Space");
  await expect(disclosure).toBeFocused();
  await expect(details).toBeHidden();

  await page.setViewportSize({ width: 320, height: 900 });
  await table.locator(`a[href="${link}"]`).first().click();
  await expect(page).toHaveURL(new URL(link, page.url()).href);
  const focused = page.getByRole("table", { name: "recordsets", exact: true });
  await expectCompactFit(focused);
  const focusedRow = focused.getByRole("button", {
    name: `Details for SOA ${name}`,
    exact: true,
  });
  await expect(focusedRow).toHaveAttribute("aria-expanded", "true");
  await expect(
    focused.getByRole("button", {
      name: `Copy SOA records for ${name}`,
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    focused.getByRole("button", { name: /^(Edit|Delete) SOA recordset/ }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("link", { name: "View all recordsets", exact: true }),
  ).toBeVisible();

  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(
    focused.getByRole("columnheader", { name: "Values", exact: true }),
  ).toBeVisible();
  await expect(
    focused.getByRole("button", {
      name: `Copy SOA records for ${name}`,
      exact: true,
    }),
  ).toBeVisible();
});

test("a compact recordset search keeps its submitted name and no-results message in view", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 900 });
  const name = `missing-${randomUUID()}.test.`;
  await page
    .getByRole("textbox", { name: "Record name", exact: true })
    .fill(name);
  await page.getByRole("button", { name: "Search", exact: true }).click();
  const table = page.getByRole("table", {
    name: "project recordsets",
    exact: true,
  });
  const empty = table.getByText("No project recordsets found.", {
    exact: true,
  });
  await expect(empty).toBeVisible();
  await expectCompactFit(table);
  await expect(
    page.getByRole("textbox", { name: "Record name", exact: true }),
  ).toHaveValue(name);
  const bounds = await empty.boundingBox();
  expect(bounds!.x).toBeGreaterThanOrEqual(0);
  expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(320);
});
