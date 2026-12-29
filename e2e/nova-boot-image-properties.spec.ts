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

test("shows stored Nova scheduling hints as copyable IDs on the instance overview", async ({
  baseURL,
  context,
  page,
}) => {
  await signInToLocalFixture(context, baseURL);
  await page.setViewportSize({ width: 390, height: 900 });
  await page.goto("/compute/instances/d7cd477a-f9a2-4f3d-bd1f-84dba2d87101");

  await expect(page.getByText("Requested scheduling hints")).toBeVisible();
  await expect(page.getByText("fixture-instance", { exact: true })).toBeVisible();
  await expect(page.getByText("fixture-zone", { exact: true })).toBeVisible();
  await expect(page.getByText("Same host as", { exact: true })).toBeVisible();
  await expect(
    page.getByText("Different host from", { exact: true }),
  ).toBeVisible();
  const groupId = "efa9c5fd-c76c-4a43-8275-d85020dc250c";
  await page
    .getByRole("button", { name: `Copy server group ID ${groupId}` })
    .click();
  await expect
    .poll(() => page.evaluate(() => navigator.clipboard.readText()))
    .toBe(groupId);
  await expect(page.getByText("internal-fixture-cell")).toHaveCount(0);
  await expect(
    page.getByRole("link", { name: "d7cd477a-f9a2-4f3d-bd1f-84dba2d87102" }),
  ).toHaveCount(0);
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth))
    .toBe(390);

  await page.goto("/compute/instances/d7cd477a-f9a2-4f3d-bd1f-84dba2d87102");
  await expect(page.getByText("fixture-zone", { exact: true })).toBeVisible();
  await expect(page.getByText("Requested scheduling hints")).toHaveCount(0);
});
