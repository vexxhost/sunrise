import { expect, test } from "./fixtures";
import { signInToLocalFixture } from "./support/local-session";

const instances = [
  { index: 1, source: "Stored by Nova", stored: "ubuntu", current: "debian" },
  { index: 2, source: "Stored by Nova", stored: "ubuntu", current: undefined },
  {
    index: 3,
    source: "Stored on root volume",
    stored: "fedora",
    current: "debian",
  },
];

for (const { index, source, stored, current } of instances) {
  test(`compares boot image properties with the proper source (fixture ${index})`, async ({
    baseURL,
    context,
    page,
  }) => {
    await signInToLocalFixture(context, baseURL);
    await page.setViewportSize({
      width: index === 1 ? 390 : 1440,
      height: 900,
    });
    await page.goto(
      `/compute/instances/d7cd477a-f9a2-4f3d-bd1f-84dba2d8710${index}`,
    );
    const disclosure = page.getByText("Boot image properties", { exact: true });
    await expect(disclosure).toBeVisible();
    await expect(page.getByRole("columnheader", { name: source })).toHaveCount(
      0,
    );
    await disclosure.press("Enter");
    await expect(
      page.getByRole("columnheader", { name: source }),
    ).toBeVisible();
    const distro = page
      .getByRole("row")
      .filter({
        has: page.getByRole("rowheader", { name: "OS distribution" }),
      });
    await expect(distro.getByRole("cell").first()).toHaveText(stored);
    if (current) {
      await expect(
        page.getByRole("columnheader", { name: "Current image" }),
      ).toBeVisible();
      await expect(distro.getByRole("cell").nth(1)).toHaveText(current);
      if (index === 1)
        await expect(
          page.getByRole("cell", { name: "Not reported" }),
        ).toBeVisible();
    } else {
      await expect(
        page.getByText("Current image unavailable.", { exact: true }),
      ).toBeVisible();
      await expect(
        page.getByRole("columnheader", { name: "Current image" }),
      ).toHaveCount(0);
      await expect(page.locator('a[href^="/compute/images/"]')).toHaveCount(0);
    }
    await expect(page.getByText("alpine", { exact: true })).toHaveCount(0);
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth))
      .toBe(index === 1 ? 390 : 1440);
  });
}
