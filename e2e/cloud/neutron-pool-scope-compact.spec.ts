import { randomUUID } from "node:crypto";
import type { Locator } from "@playwright/test";
import { expect, test } from "./fixtures";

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

for (const { name, slug, heading } of [
  { name: "subnet pools", slug: "subnet-pools", heading: "Pool details" },
  { name: "address scopes", slug: "address-scopes", heading: "Scope details" },
]) {
  const path = `/networking/${slug}`;

  test.describe(name, () => {
    test.use({ cloudReturnTo: path });

    test.beforeEach(async ({ page }) => {
      const project = process.env.SUNRISE_E2E_CLOUD_NETWORK_PROJECT;
      if (!project) return;
      const trigger = page.getByRole("button", { name: /^Project: / });
      if ((await trigger.getAttribute("aria-label")) === `Project: ${project}`)
        return;
      await trigger.click();
      await page
        .getByRole("menuitemradio", { name: project, exact: true })
        .click();
      await expect(trigger).toHaveAttribute(
        "aria-label",
        `Project: ${project}`,
      );
    });

    test("keeps the filtered empty state in view", async ({ page }) => {
      await page.setViewportSize({ width: 320, height: 900 });
      const table = page.getByRole("table", { name, exact: true });
      await expectCompactFit(table);
      await page.getByRole("combobox", { name: "Filter", exact: true }).click();
      await page.getByRole("option", { name: "Name", exact: true }).click();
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

    test("keeps IP version, ownership and details accessible", async ({
      page,
    }) => {
      await page.setViewportSize({ width: 320, height: 900 });
      const table = page.getByRole("table", { name, exact: true });
      const row = table
        .getByRole("row")
        .filter({
          has: page.getByRole("button", { name: /^Details for / }),
        })
        .first();
      const empty = table.getByText(`No ${name} found.`, { exact: true });
      await expect(row.or(empty)).toBeVisible();
      test.skip(await empty.isVisible(), `Requires a project with ${name}`);

      const family = table.getByRole("columnheader", {
        name: "IP version",
        exact: true,
      });
      await family.getByRole("button").press("Enter");
      await expect(family).toHaveAttribute("aria-sort", "ascending");
      await expect(row.getByText(/^IPv[46]$/)).toBeVisible();
      const link = row.getByRole("link");
      const href = (await link.getAttribute("href"))!;
      const label = (await link.textContent())!;
      expect(href).toMatch(new RegExp(`^${path}/[^/]+$`));
      const toggle = row.getByRole("button", {
        name: `Details for ${label}`,
        exact: true,
      });
      await toggle.press("Enter");
      const details = table.locator(
        `[id="${await toggle.getAttribute("aria-controls")}"]`,
      );
      await expect(
        details.getByRole("link", { name: label, exact: true }),
      ).toHaveAttribute("href", href);
      await expect(
        details.getByRole("button", { name: "Copy ID", exact: true }),
      ).toBeVisible();
      await expect(
        details.getByText("Owner", { exact: true }).locator("..").locator("dd"),
      ).not.toBeEmpty();
      const access = details
        .getByText("Access", { exact: true })
        .locator("..")
        .locator("dd");
      await expect(access).toHaveText(/^(Owned|Shared)$/);
      const shared = (await access.textContent()) === "Shared";
      if (shared)
        await expect(row.getByText("Shared", { exact: true })).toBeVisible();
      if (slug === "subnet-pools") {
        await expect(
          details
            .getByText("Pool prefixes", { exact: true })
            .locator("..")
            .locator("dd"),
        ).not.toBeEmpty();
        await expect(
          details.getByText("Allocatable lengths", { exact: true }),
        ).toBeVisible();
      }

      for (const width of [320, 390, 720]) {
        await page.setViewportSize({ width, height: 900 });
        await expectCompactFit(table);
        await expect
          .poll(() =>
            family
              .getByRole("button")
              .evaluate((button) => button.scrollWidth - button.clientWidth),
          )
          .toBe(0);
      }
      await page.setViewportSize({ width: 1440, height: 900 });
      await expect(family).toHaveAttribute("aria-sort", "ascending");
      await expect(
        table.getByRole("columnheader", { name: "Access", exact: true }),
      ).toBeVisible();

      await page.setViewportSize({ width: 320, height: 900 });
      await toggle.press("Space");
      await expect(toggle).toBeFocused();
      await expect(details).toBeHidden();
      await link.click();
      await expect(page).toHaveURL(new RegExp(`${href}$`));
      await expect(
        page.getByRole("heading", { name: heading, exact: true }),
      ).toBeVisible();
      if (shared) {
        await expect(
          page.getByText("Read-only", { exact: true }),
        ).toBeVisible();
        await expect(
          page.getByRole("button", { name: /^(Edit|Rename|Delete)$/ }),
        ).toHaveCount(0);
      }
    });
  });
}
