import { randomUUID } from "node:crypto";
import { expect, test } from "./fixtures";

test.use({ cloudReturnTo: "/compute/instances" });

test("the launch wizard restores focus and keeps tab navigation on the tab strip", async ({
  page,
}) => {
  const launch = page.getByRole("button", {
    name: "Launch instance",
    exact: true,
  });
  const dialog = page.getByRole("dialog", { name: "Launch instance" });
  const name = dialog.getByLabel("Name", { exact: true });

  await expect(launch).toBeEnabled();
  await launch.focus();
  await page.keyboard.press("Enter");
  await expect(name).toBeFocused();
  await name.fill("focus regression check");

  const source = dialog.getByRole("tab", { name: "Source" });
  const details = dialog.getByRole("tab", { name: "Details" });
  await details.press("ArrowRight");
  await expect(source).toBeFocused();
  await expect(source).toHaveAttribute("aria-selected", "true");
  await source.press("ArrowLeft");
  await expect(details).toBeFocused();
  await expect(name).toBeVisible();
  await name.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(launch).toBeFocused();

  await page.keyboard.press("Enter");
  await expect(name).toBeFocused();
  await expect(name).toHaveValue("");
  await dialog.getByRole("button", { name: "Close", exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(launch).toBeFocused();
});

test("cancelling a direct snapshot launch preserves the list URL and restores focus", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(
    `/compute/instances?create=instance&bootSnapshot=${randomUUID()}&focusCheck=keep#launch`,
  );
  const dialog = page.getByRole("dialog", { name: "Launch instance" });
  const source = dialog.getByRole("tab", { name: "Source" });
  const launch = page.getByRole("button", {
    name: "Launch instance",
    exact: true,
  });

  await expect(dialog.getByLabel("Name", { exact: true })).toBeFocused();
  await source.click();
  await expect(
    dialog.getByRole("radio", { name: /Volume snapshot/ }),
  ).toBeChecked();
  await dialog
    .getByRole("button", { name: "Cancel", exact: true })
    .press("Enter");
  await expect(dialog).toBeHidden();
  await expect(page).toHaveURL(/\/compute\/instances\?focusCheck=keep#launch$/);
  await expect(launch).toBeFocused();

  await page.keyboard.press("Enter");
  await expect(dialog.getByLabel("Name", { exact: true })).toBeFocused();
  await source.click();
  await expect(
    dialog.getByRole("radio", { name: /Local image disk/ }),
  ).toBeChecked();
});

test("global search can reopen a dismissed launch on the same list", async ({
  page,
}) => {
  const searchButton = page.getByRole("button", {
    name: /^Search Sunrise/,
  });
  const searchInput = page.getByPlaceholder(
    "Search pages, resources, services, and actions...",
  );
  const wizard = page.getByRole("dialog", { name: "Launch instance" });
  const launch = page.getByRole("button", {
    name: "Launch instance",
    exact: true,
  });

  for (let attempt = 0; attempt < 2; attempt++) {
    await searchButton.click();
    await expect(searchInput).toBeVisible();
    await searchInput.fill("launch instance");
    const launchOption = page.getByRole("option", { name: /^Launch instance/ });
    await expect(launchOption).toBeVisible();
    await launchOption.click();
    await expect(page).toHaveURL(/\/compute\/instances\?create=instance$/);
    await expect(wizard.getByLabel("Name", { exact: true })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(wizard).toBeHidden();
    await expect(page).toHaveURL(/\/compute\/instances$/);
    await expect(launch).toBeFocused();
  }
});
