import { randomUUID } from "node:crypto";
import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./fixtures";

test.use({ cloudReturnTo: "/networking/floating-ips" });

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

const floatingIpTable = (page: Page) =>
  page.getByRole("table", { name: /^floating IPs$/i });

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

test("compact Floating IPs keeps status, association, and DNS details accessible", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 900 });
  const table = floatingIpTable(page);
  const rows = table.getByRole("row").filter({
    has: page.getByRole("button", { name: /^Details for / }),
  });
  const empty = table.getByText(/^No floating IPs found\.$/i);
  await expect(rows.first().or(empty)).toBeVisible();
  test.skip(await empty.isVisible(), "Requires a project with a floating IP");

  const status = table.getByRole("columnheader", {
    name: "Status",
    exact: true,
  });
  await status.getByRole("button").press("Enter");
  await expect(status).toHaveAttribute("aria-sort", "ascending");
  const associated = rows.filter({
    has: page.getByText("Associated", { exact: true }),
  });
  const row = (await associated.count()) ? associated.first() : rows.first();
  await expect(
    row.getByText(/^(Associated|Not associated)$/, { exact: true }),
  ).toBeVisible();
  const address = row.getByRole("link");
  const href = (await address.getAttribute("href"))!;
  const label = (await address.textContent())!;
  expect(href).toMatch(/^\/networking\/floating-ips\/[^/]+$/);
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
    details.getByRole("link", { name: label, exact: true }),
  ).toHaveAttribute("href", href);
  await expect(field("Fixed IP")).not.toBeEmpty();
  if (await row.getByText("Associated", { exact: true }).isVisible()) {
    await expect(field("Port ID").getByRole("link")).toHaveAttribute(
      "href",
      /^\/networking\/ports\/[^/]+$/,
    );
  } else {
    await expect(field("Port ID")).toHaveText("None");
  }
  if (await field("DNS records").count()) {
    await expect(field("DNS records")).not.toHaveText(/^(Checking\.\.\.)?$/);
  }
  for (const width of [320, 390, 720]) {
    await page.setViewportSize({ width, height: 900 });
    await expectCompactFit(table);
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(status).toHaveAttribute("aria-sort", "ascending");
  await expect(
    table.getByRole("columnheader", { name: "Fixed IP", exact: true }),
  ).toBeVisible();
  await page.setViewportSize({ width: 320, height: 900 });
  await toggle.press("Space");
  await expect(toggle).toBeFocused();
  await expect(details).toBeHidden();
  await address.click();
  await expect(page).toHaveURL(new RegExp(`${href}$`));
  await expect(
    page.getByRole("heading", { name: "Address details", exact: true }),
  ).toBeVisible();
});

test("compact Port forwarding keeps endpoints and rule actions reachable", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 900 });
  const floatingIps = floatingIpTable(page);
  const link = floatingIps.getByRole("link").first();
  const emptyList = floatingIps.getByText(/^No floating IPs found\.$/i);
  await expect(link.or(emptyList)).toBeVisible();
  test.skip(
    await emptyList.isVisible(),
    "Requires a project with a floating IP",
  );
  await link.click();

  const section = page.getByRole("region", {
    name: "Port forwarding",
    exact: true,
  });
  const table = section.getByRole("table", {
    name: "port forwarding rules",
    exact: true,
  });
  const empty = section.getByText(
    /^(No port forwarding rules are configured\.|Port forwarding unavailable|Read-only context|Port forwarding rules could not be loaded)$/,
  );
  await expect(table.or(empty)).toBeVisible();
  const add = section.getByRole("button", { name: "Add rule", exact: true });
  const associated = section.getByText("Floating IP is associated", {
    exact: true,
  });
  if (await associated.isVisible()) await expect(add).toBeDisabled();
  if (await empty.isVisible()) return;

  const row = table
    .getByRole("row")
    .filter({
      has: page.getByRole("button", { name: /^Details for / }),
    })
    .first();
  await expect(row.getByRole("cell").nth(0)).toHaveText(/\S/);
  await expect(row.getByRole("cell").nth(1)).toHaveText(/\S/);
  const toggle = row.getByRole("button", { name: /^Details for / });
  await toggle.press("Enter");
  const details = table.locator(
    `[id="${await toggle.getAttribute("aria-controls")}"]`,
  );
  const field = (label: string) =>
    details.getByText(label, { exact: true }).locator("..").locator("dd");
  await expect(field("Internal port")).not.toBeEmpty();
  await expect(field("Description")).toBeVisible();
  const edit = details.getByRole("button", { name: /^Edit forwarding rule / });
  const remove = details.getByRole("button", {
    name: /^Delete forwarding rule /,
  });
  if (await associated.isVisible()) {
    await expect(edit.or(remove)).toHaveCount(0);
    await expect(field("Actions")).toHaveText("Read-only");
  } else {
    if (await edit.isVisible()) {
      await edit.press("Enter");
      const dialog = page.getByRole("dialog", {
        name: "Edit forwarding rule",
        exact: true,
      });
      await expect(
        dialog.getByRole("spinbutton", { name: /^Public port/ }),
      ).toHaveValue(/^\d+$/);
      await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
      await expect(edit).toBeFocused();
    }
    await remove.press("Enter");
    const dialog = page.getByRole("dialog", {
      name: "Delete forwarding rule?",
      exact: true,
    });
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(remove).toBeFocused();
  }
  for (const width of [320, 390, 720, 768, 1024]) {
    await page.setViewportSize({ width, height: 900 });
    await expectCompactFit(table);
  }
});

test("compact Floating IPs retains address and Neutron tag filtering", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 900 });
  const table = floatingIpTable(page);
  await expectCompactFit(table);
  await page.getByRole("combobox", { name: "Filter", exact: true }).click();
  await page.getByRole("option", { name: "Floating IP", exact: true }).click();
  await page.getByRole("option", { name: "Equals", exact: true }).click();
  const address = randomUUID();
  await page.getByPlaceholder("Type value...").fill(address);
  await page
    .getByRole("option", { name: `Use "${address}"`, exact: true })
    .click();
  await expect(
    table.getByText("No loaded rows match the filters.", { exact: true }),
  ).toBeVisible();
  await expectCompactFit(table);
  await page
    .getByRole("button", { name: "Clear filters", exact: true })
    .click();
  const tagFilter = page.getByRole("button", {
    name: "Tag filter",
    exact: true,
  });
  if (await tagFilter.isVisible()) {
    await tagFilter.click();
    await page
      .getByRole("textbox", { name: "Tag", exact: true })
      .fill(`qa:${randomUUID()}`);
    await page.getByRole("button", { name: "Apply", exact: true }).click();
    await expect(
      page.getByRole("button", { name: "Tag filter, 1 active", exact: true }),
    ).toBeVisible();
    await expect(table.getByText(/^No floating IPs found\.$/i)).toBeVisible();
    await expectCompactFit(table);
  }
});
