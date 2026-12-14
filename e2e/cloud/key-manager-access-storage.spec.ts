import { expect, test } from "./fixtures";

test.use({ cloudReturnTo: "/key-manager/secret-stores" });

test("Access and Storage keeps quota and reference sections within a phone viewport", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 900 });
  await expect(
    page.getByRole("heading", { name: "Access and Storage", exact: true }),
  ).toBeVisible();
  for (const name of ["Effective quotas", "Secret stores", "Transport keys"]) {
    const section = page
      .locator("section")
      .filter({ has: page.getByRole("heading", { name, exact: true }) });
    await expect(section).toBeVisible();
    await expect
      .poll(() =>
        section.evaluate((element) => {
          const root = document.documentElement;
          return Math.max(
            element.scrollWidth - element.clientWidth,
            root.scrollWidth - root.clientWidth,
          );
        }),
      )
      .toBe(0);
  }
  await expect(
    page.getByText("Certificate authorities", { exact: true }),
  ).toBeVisible();
  for (const name of [
    "Copy secret store reference",
    "Copy transport key reference",
  ]) {
    const button = page.getByRole("button", { name, exact: true }).first();
    if (await button.count()) await expect(button).toBeVisible();
  }
});
