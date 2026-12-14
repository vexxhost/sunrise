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

test("pool member and monitor dialogs restore their topology controls", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await openTopology(page);

  const member = page
    .getByRole("table", { name: "pools", exact: true })
    .getByRole("button", { name: /^Add member to / })
    .first();
  test.skip(
    !(await member.isVisible()) || (await member.isDisabled()),
    "Requires a pool that allows member changes",
  );
  await member.press("Enter");
  const memberDialog = page.getByRole("dialog", {
    name: "Add pool member",
    exact: true,
  });
  await expect(memberDialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(memberDialog).toBeHidden();
  await expect(member).toBeFocused();

  const monitors = page.getByRole("region", {
    name: "Health monitors",
    exact: true,
  });
  const monitor = monitors
    .getByRole("button", {
      name: /^(Add health monitor to |Edit health monitor )/,
    })
    .first();
  test.skip(
    !(await monitor.isVisible()) || (await monitor.isDisabled()),
    "Requires a pool that allows monitor changes",
  );
  await monitor.press("Enter");
  const monitorDialog = page.getByRole("dialog", {
    name: /^(Add|Edit) health monitor$/,
  });
  await expect(monitorDialog).toBeVisible();
  await monitorDialog
    .getByRole("button", { name: "Cancel", exact: true })
    .press("Enter");
  await expect(monitorDialog).toBeHidden();
  await expect(monitor).toBeFocused();
});

test("pool detail cancels member and monitor dialogs without losing focus", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await openTopology(page);
  const pool = page
    .getByRole("table", { name: "pools", exact: true })
    .locator('a[href*="/pools/"]')
    .first();
  test.skip(
    !(await pool.isVisible()),
    "Requires a pool in the selected load balancer",
  );
  await pool.click();

  const member = page.getByRole("button", { name: "Add member", exact: true });
  await expect(
    page.getByRole("heading", { name: "Members", exact: true }),
  ).toBeVisible();
  test.skip(
    !(await member.isVisible()) || (await member.isDisabled()),
    "Requires a pool that allows member changes",
  );
  await member.press("Enter");
  const memberDialog = page.getByRole("dialog", {
    name: "Add pool member",
    exact: true,
  });
  await memberDialog
    .getByRole("button", { name: "Close", exact: true })
    .press("Enter");
  await expect(memberDialog).toBeHidden();
  await expect(member).toBeFocused();

  const monitor = page.getByRole("button", {
    name: /^(Add|Edit) health monitor$/,
  });
  test.skip(
    !(await monitor.isVisible()) || (await monitor.isDisabled()),
    "Requires a pool that allows monitor changes",
  );
  await monitor.press("Enter");
  const monitorDialog = page.getByRole("dialog", {
    name: /^(Add|Edit) health monitor$/,
  });
  await page.keyboard.press("Escape");
  await expect(monitorDialog).toBeHidden();
  await expect(monitor).toBeFocused();
});

test("listener creation returns focus and discards a canceled draft", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await openTopology(page);

  const section = page.getByRole("region", { name: "Listeners", exact: true });
  const create = section.getByRole("button", {
    name: "Create listener",
    exact: true,
  });
  test.skip(await create.isDisabled(), "Listener changes are unavailable");
  const dialog = page.getByRole("dialog", {
    name: "Create listener",
    exact: true,
  });
  const name = dialog.getByRole("textbox", { name: "Name", exact: true });
  await create.press("Enter");
  await name.fill("Discarded listener draft");
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(create).toBeFocused();
  await create.press("Enter");
  await expect(name).toHaveValue("");
  await dialog
    .getByRole("button", { name: "Cancel", exact: true })
    .press("Enter");
  await expect(create).toBeFocused();
});

test("listener row and detail dialogs return focus to their action controls", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await openTopology(page);
  const section = page.getByRole("region", { name: "Listeners", exact: true });
  const toggle = section.getByRole("button", { name: /^Details for / }).first();
  test.skip(
    !(await toggle.isVisible()),
    "Requires a listener in the selected load balancer",
  );
  await toggle.press("Enter");
  const rowEdit = section
    .getByRole("button", { name: /^Edit listener / })
    .first();
  await expect(rowEdit).toBeVisible();
  test.skip(await rowEdit.isDisabled(), "Listener changes are unavailable");
  const edit = page.getByRole("dialog", { name: "Edit listener", exact: true });
  await rowEdit.press("Enter");
  await expect(edit).toBeVisible();
  await edit.getByRole("button", { name: "Close", exact: true }).press("Enter");
  await expect(edit).toBeHidden();
  await expect(rowEdit).toBeFocused();

  await section.locator('a[href*="/listeners/"]').first().click();
  const remove = page.getByRole("button", {
    name: "Delete listener",
    exact: true,
  });
  await expect(remove).toBeVisible();
  test.skip(await remove.isDisabled(), "Listener changes are unavailable");
  const dialog = page.getByRole("dialog", {
    name: "Delete listener?",
    exact: true,
  });
  await remove.press("Enter");
  await expect(dialog).toBeVisible();
  await dialog
    .getByRole("button", { name: "Cancel", exact: true })
    .press("Enter");
  await expect(dialog).toBeHidden();
  await expect(remove).toBeFocused();
});

test("pool creation returns focus and discards a canceled draft", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await openTopology(page);

  const section = page.getByRole("region", {
    name: "Pools and members",
    exact: true,
  });
  const create = section.getByRole("button", {
    name: "Create pool",
    exact: true,
  });
  test.skip(
    !(await create.isVisible()) || (await create.isDisabled()),
    "Pool changes are unavailable",
  );
  const dialog = page.getByRole("dialog", { name: "Create pool", exact: true });
  const name = dialog.getByRole("textbox", { name: "Name", exact: true });
  await create.press("Enter");
  await name.fill("Discarded pool draft");
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(create).toBeFocused();
  await create.press("Enter");
  await expect(name).toHaveValue("");
  await dialog
    .getByRole("button", { name: "Cancel", exact: true })
    .press("Enter");
  await expect(create).toBeFocused();
});

test("pool row and detail dialogs return focus to their action controls", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await openTopology(page);
  const pools = page.getByRole("table", { name: "pools", exact: true });
  const toggle = pools.getByRole("button", { name: /^Details for / }).first();
  test.skip(
    !(await toggle.isVisible()),
    "Requires a pool in the selected load balancer",
  );
  const link = pools.locator('a[href*="/pools/"]').first();
  await toggle.press("Enter");
  const rowEdit = pools.getByRole("button", { name: /^Edit pool / }).first();
  test.skip(
    !(await rowEdit.isVisible()) || (await rowEdit.isDisabled()),
    "Pool changes are unavailable",
  );
  const edit = page.getByRole("dialog", { name: "Edit pool", exact: true });
  await rowEdit.press("Enter");
  await expect(edit).toBeVisible();
  await edit.getByRole("button", { name: "Close", exact: true }).press("Enter");
  await expect(edit).toBeHidden();
  await expect(rowEdit).toBeFocused();

  await toggle.press("Space");
  await link.click();
  const remove = page.getByRole("button", { name: "Delete pool", exact: true });
  await expect(remove).toBeVisible();
  test.skip(await remove.isDisabled(), "Pool changes are unavailable");
  const dialog = page.getByRole("dialog", {
    name: "Delete pool?",
    exact: true,
  });
  await remove.press("Enter");
  await expect(dialog).toBeVisible();
  await dialog
    .getByRole("button", { name: "Cancel", exact: true })
    .press("Enter");
  await expect(dialog).toBeHidden();
  await expect(remove).toBeFocused();
});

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

test("routing policy dialogs return focus without changing resources", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openTopology(page);

  const create = page.getByRole("button", {
    name: "Create routing policy",
    exact: true,
  });
  test.skip(
    !(await create.count()) || !(await create.isEnabled()),
    "Requires an editable HTTP listener and an Active HTTP pool",
  );
  await create.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Create routing policy" });
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(create).toBeFocused();

  const listener = page
    .getByRole("table", { name: "L7 policies", exact: true })
    .locator('a[href*="/listeners/"]')
    .first();
  test.skip(
    !(await listener.count()),
    "Requires a policy with a readable listener",
  );
  const listenerHref = (await listener.getAttribute("href"))!;
  await page.setViewportSize({ width: 320, height: 900 });
  await page.goto(listenerHref);
  const section = page.locator("#l7-policies");
  await expect(
    section.getByRole("table", { name: "L7 policies", exact: true }),
  ).toBeVisible();
  test.skip(
    !(await create.count()) || !(await create.isEnabled()),
    "Requires routing changes on the listener detail page",
  );
  await create.press("Enter");
  await expect(dialog).toBeVisible();
  await expect(
    dialog.getByRole("combobox", { name: "HTTP listener" }),
  ).toHaveCount(0);
  await dialog
    .getByRole("button", { name: "Cancel", exact: true })
    .press("Enter");
  await expect(dialog).toBeHidden();
  await expect(create).toBeFocused();
});

test("an Octavia member deep link opens the dedicated pool row on a phone", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openTopology(page);

  const pools = page.getByRole("table", { name: "pools", exact: true });
  const pool = pools.locator('a[href*="/pools/"]').first();
  test.skip(!(await pool.count()), "Requires a project with an Octavia pool");
  const poolHref = (await pool.getAttribute("href"))!;
  await pool.click();
  const members = page.getByRole("table", {
    name: "pool members",
    exact: true,
  });
  const empty = page.getByText(
    /^(No members configured\.|Member details are unavailable\.)$/,
  );
  await expect(members.or(empty)).toBeVisible();
  test.skip(await empty.isVisible(), "Requires a pool with a readable member");
  const row = members.locator('[id^="member-"]').first();
  const memberId = (await row.getAttribute("id"))!;

  await page.setViewportSize({ width: 320, height: 900 });
  await page.goto(`${poolHref}#${memberId}`);
  const compactRow = members.locator(`[id="compact-${memberId}"]`);
  const toggle = compactRow.getByRole("button", { name: /^Details for / });
  await expect(compactRow).toBeInViewport();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  const details = members.locator(
    `[id="${await toggle.getAttribute("aria-controls")}"]`,
  );
  await expect(details.getByText("Address", { exact: true })).toBeVisible();
  await expectCompactFit(members);
  await toggle.press("Space");
  await expect(toggle).toBeFocused();
  await expect(details).toBeHidden();

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.reload();
  await expect(members.locator(`[id="${memberId}"]`)).toBeInViewport();
});
