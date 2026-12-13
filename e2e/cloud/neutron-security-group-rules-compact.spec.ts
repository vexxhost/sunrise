import { expect, test } from "./fixtures";

test.use({ cloudReturnTo: "/networking/security-groups" });

test("the security group rules table fits phones and keeps rule actions reachable", async ({
  page,
}) => {
  const project = process.env.SUNRISE_E2E_CLOUD_NETWORK_PROJECT;
  if (project) {
    const trigger = page.getByRole("button", { name: /^Project: / });
    if ((await trigger.getAttribute("aria-label")) !== `Project: ${project}`) {
      await trigger.click();
      await page
        .getByRole("menuitemradio", { name: project, exact: true })
        .click();
      await expect(trigger).toHaveAttribute(
        "aria-label",
        `Project: ${project}`,
      );
    }
  }
  await page.setViewportSize({ width: 320, height: 900 });
  const groups = page.getByRole("table", {
    name: "security groups",
    exact: true,
  });
  const group = groups
    .getByRole("link", { name: "default", exact: true })
    .first();
  await group.click();
  const table = page.getByRole("table", {
    name: "Security group rules",
    exact: true,
  });
  const empty = page.getByText("No rules are defined in this security group.", {
    exact: true,
  });
  await expect(table.or(empty)).toBeVisible();
  test.skip(
    await empty.isVisible(),
    "Requires a default security group with rules",
  );

  const rows = table.locator("tbody tr");
  const row = rows.first();
  const heading = page.getByRole("heading", { name: "Rules", exact: true });
  await expect(
    heading
      .locator("..")
      .getByText(String(await rows.count()), { exact: true }),
  ).toBeVisible();
  await expect(row.getByText(/^(ingress|egress)$/)).toBeVisible();
  await expect(row.getByRole("cell").nth(1)).toHaveText(/IPv[46]$/);
  for (const width of [320, 390, 720, 1440]) {
    await page.setViewportSize({ width, height: 900 });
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
  await expect(
    table.getByRole("columnheader", { name: "Remote", exact: true }),
  ).toBeVisible();

  await page.setViewportSize({ width: 320, height: 540 });
  const edit = row.getByRole("button", { name: "Edit rule", exact: true });
  await edit.press("Enter");
  const editor = page.getByRole("dialog", {
    name: "Edit security group rule",
    exact: true,
  });
  await expect(
    editor.getByRole("button", { name: "Save changes", exact: true }),
  ).toBeVisible();
  await editor.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(editor).toBeHidden();
  await expect(edit).toBeFocused();

  const remove = row.getByRole("button", { name: "Delete rule", exact: true });
  await remove.press("Enter");
  const deletion = page.getByRole("dialog", {
    name: "Delete rule?",
    exact: true,
  });
  await expect(
    deletion.getByRole("button", { name: "Delete rule", exact: true }),
  ).toBeVisible();
  await deletion.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(deletion).toBeHidden();
  await expect(remove).toBeFocused();
});
