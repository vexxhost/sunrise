import { randomUUID } from "node:crypto";
import type { Locator } from "@playwright/test";
import { expect, test } from "./fixtures";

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

for (const { name, countLabel, slug } of [
  { name: "security groups", countLabel: "Rules", slug: "security-groups" },
  { name: "address groups", countLabel: "Addresses", slug: "address-groups" },
]) {
  const path = `/networking/${slug}`;
  test.describe(name, () => {
    test.use({ cloudReturnTo: path });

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

    test("keeps counts, details and group links accessible", async ({
      page,
    }) => {
      await page.setViewportSize({ width: 320, height: 900 });
      const table = page.getByRole("table", { name, exact: true });
      const rows = table.getByRole("row").filter({
        has: page.getByRole("button", { name: /^Details for / }),
      });
      const empty = table.getByText(`No ${name} found.`, { exact: true });
      await expect(rows.first().or(empty)).toBeVisible();
      test.skip(await empty.isVisible(), `Requires a project with ${name}`);

      const countHeader = table.getByRole("columnheader", {
        name: countLabel,
        exact: true,
      });
      await countHeader.getByRole("button").press("Enter");
      await expect(countHeader).toHaveAttribute("aria-sort", "ascending");
      const row = rows.first();
      const total = row.getByRole("cell").nth(1);
      await expect(total).toHaveText(/^\d+$/);
      const count = (await total.textContent())!;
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
        details.getByText("Description", { exact: true }),
      ).toBeVisible();
      const access = details
        .getByText("Access", { exact: true })
        .locator("..")
        .locator("dd");
      const shared =
        slug === "address-groups" && (await access.textContent()) === "Shared";
      if (shared)
        await expect(row.getByText("Shared", { exact: true })).toBeVisible();
      for (const width of [320, 390, 720]) {
        await page.setViewportSize({ width, height: 900 });
        await expectCompactFit(table);
      }

      await page.setViewportSize({ width: 1440, height: 900 });
      await expect(countHeader).toHaveAttribute("aria-sort", "ascending");
      await expect(
        table.getByRole("columnheader", { name: "Description", exact: true }),
      ).toBeVisible();
      await page.setViewportSize({ width: 320, height: 900 });
      await toggle.press("Space");
      await expect(toggle).toBeFocused();
      await expect(details).toBeHidden();
      await link.click();
      await expect(page).toHaveURL(new RegExp(`${href}$`));
      const title = page.getByRole("heading", { name: label, exact: true });
      await expect
        .poll(() =>
          title.evaluate((element) => {
            const box = element.getBoundingClientRect();
            return Math.max(
              0,
              box.right - document.documentElement.clientWidth,
              element.scrollWidth - element.clientWidth,
            );
          }),
        )
        .toBe(0);
      const heading = page.getByRole("heading", {
        name: countLabel,
        exact: true,
      });
      await expect(
        heading.locator("..").getByText(count, { exact: true }),
      ).toBeVisible();
      const remove = page.getByRole("button", { name: "Delete", exact: true });
      if (shared) {
        await expect(
          page.getByText("Read-only context", { exact: true }),
        ).toBeVisible();
        await expect(remove).toHaveCount(0);
      } else if (slug === "security-groups" && label === "default") {
        await expect(remove).toBeDisabled();
      }
    });
  });
}

test.describe("security group tag filtering", () => {
  test.use({ cloudReturnTo: "/networking/security-groups" });

  test("keeps the tag control and filtered result in the compact layout", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 320, height: 900 });
    const table = page.getByRole("table", {
      name: "security groups",
      exact: true,
    });
    await expectCompactFit(table);
    const filter = page.getByRole("button", {
      name: "Tag filter",
      exact: true,
    });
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
      table.getByText("No security groups found.", { exact: true }),
    ).toBeVisible();
    await expectCompactFit(table);
  });
});
