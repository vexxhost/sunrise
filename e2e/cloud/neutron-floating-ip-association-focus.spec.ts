import { expect, test } from "./fixtures";

const path = "/networking/floating-ips";

test.use({ cloudReturnTo: path });

test("Floating IP association restores focus and discards a cancelled port choice", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const table = page.getByRole("table", { name: "floating IPs", exact: true });
  await expect(table).toBeVisible();
  const link = table.locator(`tbody a[href^="${path}/"]`).first();
  test.skip(
    !(await link.isVisible()),
    "Requires a floating IP in this project",
  );
  await link.click();
  await expect(
    page.getByRole("heading", { name: "Address details", exact: true }),
  ).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: "reduce" });

  const trigger = page.getByRole("button", {
    name: /^(Associate|Change association)$/,
  });
  test.skip(!(await trigger.isVisible()), "Requires an owned floating IP");
  await expect(trigger).not.toHaveAttribute(
    "title",
    /Wait until port forwarding/,
  );
  test.skip(
    await trigger.isDisabled(),
    "Requires a floating IP without forwarding rules",
  );
  const dialog = page.getByRole("dialog", {
    name: "Floating IP association",
    exact: true,
  });
  const port = dialog.getByRole("combobox", { name: "Port", exact: true });
  const url = page.url();
  await trigger.press("Enter");
  await expect(port).toBeEnabled();
  const original = await port.innerText();

  for (const action of ["Escape", "Cancel", "Close"]) {
    await expect(port).toHaveText(original);
    await port.click();
    await expect(
      page.getByRole("option", { name: "Not associated", exact: true }),
    ).toBeVisible();
    const options = page.getByRole("option");
    let selectedDraft = false;
    for (const option of await options.all()) {
      if (
        (await option.isEnabled()) &&
        (await option.innerText()).trim() !== original.trim()
      ) {
        const draft = await option.innerText();
        await option.click();
        await expect(port).toHaveText(draft);
        selectedDraft = true;
        break;
      }
    }
    if (!selectedDraft) {
      await page.keyboard.press("Escape");
      await expect(options.first()).toBeHidden();
    }
    if (action === "Escape") {
      await page.keyboard.press("Escape");
    } else {
      await dialog
        .getByRole("button", { name: action, exact: true })
        .press("Enter");
    }
    await expect(dialog).toBeHidden();
    await expect(trigger).toBeFocused();
    await expect(page).toHaveURL(url);
    await page.keyboard.press("Enter");
    await expect(port).toBeEnabled();
  }
  await expect(port).toHaveText(original);
});
