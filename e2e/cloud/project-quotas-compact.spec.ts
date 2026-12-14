import { expect, test } from "./fixtures";

test.use({ cloudReturnTo: "/quotas" });

test("project quotas fit on phones and show the breakdown without losing filters", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 900 });
  const search = page.getByRole("textbox", {
    name: "Search quotas",
    exact: true,
  });
  const table = page.getByRole("table", {
    name: "project quotas",
    exact: true,
  });
  const empty = page.getByText("No project quotas available", { exact: true });
  await expect(table.or(empty)).toBeVisible();
  test.skip(await empty.isVisible(), "Requires project quota data");
  await expect(table).toHaveAttribute("data-layout", "compact");
  await expect
    .poll(() =>
      table.evaluate((element) => {
        const root = document.documentElement;
        const scroller = element.parentElement!;
        return Math.max(
          scroller.scrollWidth - scroller.clientWidth,
          root.scrollWidth - root.clientWidth,
        );
      }),
    )
    .toBe(0);

  const toggle = table.getByRole("button", { name: /^Details for / }).first();
  await toggle.press("Enter");
  const detail = table.locator(
    `[id="${await toggle.getAttribute("aria-controls")}"]`,
  );
  for (const label of ["Used", "Reserved", "State", "Service"]) {
    await expect(detail.getByText(label, { exact: true })).toBeVisible();
  }
  await toggle.press("Space");
  await expect(detail).toBeHidden();

  await search.fill("no such quota e2e fixture value");
  await expect(
    page.getByText("No matching quotas", { exact: true }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Clear filters", exact: true })
    .click();
  await expect(search).toBeFocused();
  await expect(table).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Reporting services", exact: true }),
  ).toBeVisible();
});

test("an unpaired reporting service fills the final desktop row", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const grid = page
    .getByRole("heading", { name: "Reporting services", exact: true })
    .locator("..")
    .locator(":scope > div");
  await expect(grid).toBeVisible();
  const count = await grid.locator(":scope > div").count();
  test.skip(count % 2 === 0, "Requires an odd number of reporting services");
  await expect
    .poll(() =>
      grid.evaluate((element) => {
        return Math.abs(
          element.clientWidth -
            element.lastElementChild!.getBoundingClientRect().width,
        );
      }),
    )
    .toBeLessThan(1);
});
