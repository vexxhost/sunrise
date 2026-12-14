import { expect, test } from "./fixtures";

test.use({ cloudReturnTo: "/compute/instances" });

test("cancelling volume detachment returns focus to the selected volume", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  const table = page.getByRole("table", { name: "instances", exact: true });
  await table
    .locator('a[href^="/compute/instances/"][href$="/overview"]')
    .first()
    .click();
  await expect(
    page.getByRole("heading", { name: "Storage and boot", exact: true }),
  ).toBeVisible();
  const detach = page
    .getByRole("button", { name: /^Detach / })
    .and(page.locator(":enabled"))
    .first();
  test.skip(
    !(await detach.count()),
    "No detachable data volume on this instance",
  );
  const dialog = page.getByRole("dialog", {
    name: "Detach volume?",
    exact: true,
  });

  for (const action of ["Cancel", "Escape"]) {
    await detach.press("Enter");
    await expect(dialog).toBeVisible();
    if (action === "Escape") await page.keyboard.press("Escape");
    else
      await dialog
        .getByRole("button", { name: action, exact: true })
        .press("Enter");
    await expect(dialog).toBeHidden();
    await expect(detach).toBeFocused();
  }
});
