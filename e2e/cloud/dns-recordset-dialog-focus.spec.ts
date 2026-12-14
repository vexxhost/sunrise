import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./fixtures";

const cases = [
  {
    path: "/dns/zones",
    section: "Recordsets",
    ready: "Recordsets",
    width: 1440,
  },
  {
    path: "/networking/floating-ips",
    section: "DNS records",
    ready: "Address details",
    width: 390,
  },
];

async function dismiss(page: Page, dialog: Locator, action: string) {
  if (action === "Escape") await page.keyboard.press("Escape");
  else
    await dialog
      .getByRole("button", { name: action, exact: true })
      .press("Enter");
  await expect(dialog).toBeHidden();
}

for (const { path, section, ready, width } of cases) {
  test.describe(section, () => {
    test.use({ cloudReturnTo: path });

    test("returns focus and discards a cancelled recordset draft", async ({
      page,
    }) => {
      await page.setViewportSize({ width: 1440, height: 900 });
      const table = page.getByRole("table").first();
      const unavailable = page.getByRole("heading", {
        name: "Designate service is unavailable",
        exact: true,
      });
      await expect(table.or(unavailable)).toBeVisible();
      test.skip(await unavailable.isVisible(), "Requires Designate");
      const link = table.locator(`tbody a[href^="${path}/"]`).first();
      test.skip(!(await link.isVisible()), `Requires a resource under ${path}`);
      await link.click();
      await expect(
        page.getByRole("heading", { name: ready, exact: true }),
      ).toBeVisible();
      await page.setViewportSize({ width, height: 844 });
      await page.emulateMedia({ reducedMotion: "reduce" });
      const content = page.getByRole("region", { name: section, exact: true });
      test.skip(
        !(await content.isVisible()),
        "Requires DNS recordsets for this resource",
      );
      await expect(
        content.getByText(/^(Loading|Checking DNS records)\.\.\.$/),
      ).toBeHidden();
      const editorTrigger = content
        .getByRole("button", { name: /^Edit .* recordset for / })
        .and(page.locator(":enabled"))
        .first();
      test.skip(
        !(await editorTrigger.isVisible()),
        "Requires an editable recordset",
      );
      const label = (await editorTrigger.getAttribute("aria-label"))!;
      const deleteTrigger = content.getByRole("button", {
        name: label.replace(/^Edit /, "Delete "),
        exact: true,
      });
      const editor = page.getByRole("dialog", {
        name: "Edit recordset",
        exact: true,
      });
      const confirmation = page.getByRole("dialog", {
        name: "Delete recordset?",
        exact: true,
      });
      const description = editor.getByRole("textbox", {
        name: "Description",
        exact: true,
      });
      const url = page.url();
      await editorTrigger.press("Enter");
      const saved = await description.inputValue();
      for (const action of ["Escape", "Cancel", "Close"]) {
        await expect(description).toHaveValue(saved);
        await description.fill("Unsaved description");
        await dismiss(page, editor, action);
        await expect(editorTrigger).toBeFocused();

        await deleteTrigger.press("Enter");
        await expect(confirmation).toBeVisible();
        await dismiss(page, confirmation, action);
        await expect(deleteTrigger).toBeFocused();
        await expect(page).toHaveURL(url);
        await editorTrigger.press("Enter");
      }
      await expect(description).toHaveValue(saved);
    });
  });
}
