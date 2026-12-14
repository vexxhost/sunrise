import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./fixtures";

test.use({ cloudReturnTo: "/networking/load-balancers" });

async function openTopology(page: Page) {
  const project = process.env.SUNRISE_E2E_CLOUD_NETWORK_PROJECT;
  const trigger = page.getByRole("button", { name: /^Project: / });
  if (
    project &&
    (await trigger.getAttribute("aria-label")) !== `Project: ${project}`
  ) {
    await trigger.click();
    await page
      .getByRole("menuitemradio", { name: project, exact: true })
      .click();
    await expect(trigger).toHaveAttribute("aria-label", `Project: ${project}`);
  }
  const list = page.getByRole("table", { name: "load balancers", exact: true });
  const link = list.getByRole("link", { name: /\S/ }).first();
  const empty = list.getByText("No load balancers found.", { exact: true });
  await expect(link.or(empty)).toBeVisible();
  test.skip(await empty.isVisible(), "Requires a project with a load balancer");
  await link.click();
  await expect(
    page.getByRole("heading", { name: "Pools and members", exact: true }),
  ).toBeVisible();
}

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

test("Octavia topology fits on narrow screens and retains its desktop columns", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 900 });
  await openTopology(page);

  const resourceTables = [
    { name: "listeners", empty: "No listeners are configured.", field: "Port" },
    { name: "pools", empty: "No pools are configured.", field: "Algorithm" },
    {
      name: "pool members",
      empty: "No pool members are configured.",
      field: "Address",
    },
  ];
  const compactTables: Array<{ table: Locator; field: string }> = [];
  for (const { name, empty, field } of resourceTables) {
    const table = page.getByRole("table", { name, exact: true });
    const message = page.getByText(empty, { exact: true });
    // The members section is only shown when the load balancer has pools.
    if (
      name === "pool members" &&
      (await page
        .getByText("No pools are configured.", { exact: true })
        .isVisible())
    )
      continue;
    await expect(table.or(message)).toBeVisible();
    if (await message.isVisible()) continue;

    compactTables.push({ table, field });
    const toggle = table.getByRole("button", { name: /^Details for / }).first();
    await toggle.press("Enter");
    const details = table.locator(
      `[id="${await toggle.getAttribute("aria-controls")}"]`,
    );
    await expect(details.getByText(field, { exact: true })).toBeVisible();
    const status = details
      .getByText("Provisioning", { exact: true })
      .locator("..")
      .locator("dd");
    await expect(status).not.toBeEmpty();
    if (await status.getByRole("status").count()) {
      for (const action of await details
        .getByRole("button", { name: /^(Edit|Delete|Remove|Add) / })
        .all()) {
        await expect(action).toBeDisabled();
      }
    }
    await expectCompactFit(table);
    await toggle.press("Space");
    await expect(toggle).toBeFocused();
    await expect(details).toBeHidden();
  }
  for (const width of [390, 720]) {
    await page.setViewportSize({ width, height: 900 });
    for (const { table } of compactTables) await expectCompactFit(table);
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  for (const { table, field } of compactTables) {
    await expect(
      table.getByRole("columnheader", { name: field, exact: true }),
    ).toBeVisible();
  }
});

test("an Octavia rule deep link reveals its policy on a phone", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openTopology(page);

  const policies = page.getByRole("table", {
    name: "L7 policies",
    exact: true,
  });
  const rule = policies.locator('[id^="l7-rule-"]').first();
  test.skip(
    !(await rule.count()),
    "Requires an L7 policy with a readable rule",
  );
  const ruleId = (await rule.getAttribute("id"))!;
  const row = rule.locator("xpath=ancestor::tr[1]");
  const policyId = (await row.getAttribute("id"))!;
  const listener = row.locator('a[href*="/listeners/"]').first();
  test.skip(!(await listener.count()), "Requires a readable listener link");
  const listenerHref = (await listener.getAttribute("href"))!;

  await page.setViewportSize({ width: 320, height: 900 });
  await page.goto(`${listenerHref}#${ruleId}`);
  const mobileRule = policies.locator(`[id="compact-${ruleId}"]`);
  await expect(mobileRule).toBeInViewport();
  await expectCompactFit(policies);
  const toggle = policies
    .locator(`[id="compact-${policyId}"]`)
    .getByRole("button", { name: /^Details for / });
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await toggle.press("Space");
  await expect(mobileRule).toBeHidden();

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.reload();
  await expect(policies.locator(`[id="${ruleId}"]`)).toBeInViewport();
});
