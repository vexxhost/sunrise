import { expect, test } from "./fixtures";

test.use({ cloudReturnTo: "/key-manager/secrets" });

test("compact secrets show metadata without requesting payloads", async ({
  page,
}) => {
  const payloadRequests: string[] = [];
  await page.route("**/api/key-manager/secrets/**/payload*", (route) => {
    payloadRequests.push(route.request().url());
    return route.fulfill({
      contentType: "text/plain",
      body: "Synthetic QA value",
    });
  });
  await page.setViewportSize({ width: 320, height: 900 });
  const table = page.getByRole("table", { name: "secrets", exact: true });
  await expect(table).toHaveAttribute("data-layout", "compact");
  await expect
    .poll(() =>
      table.evaluate((element) => {
        const scroller = element.parentElement!;
        const root = document.documentElement;
        return Math.max(
          scroller.scrollWidth - scroller.clientWidth,
          root.scrollWidth - root.clientWidth,
        );
      }),
    )
    .toBe(0);

  const toggle = table.getByRole("button", { name: /^Details for / }).first();
  const empty = table.getByText("No secrets found.", { exact: true });
  await expect(toggle.or(empty)).toBeVisible();
  test.skip(
    await empty.isVisible(),
    "Requires a project with a Barbican secret",
  );

  const row = table
    .getByRole("row")
    .filter({ has: page.getByRole("button", { name: /^Details for / }) })
    .first();
  await expect(row.getByRole("cell").nth(1)).not.toBeEmpty();
  const link = row.getByRole("link");
  const href = (await link.getAttribute("href"))!;
  await toggle.press("Enter");
  const details = table.locator(
    `[id="${await toggle.getAttribute("aria-controls")}"]`,
  );
  const name = details.getByText("Name", { exact: true }).locator("..");
  await expect(name.getByRole("link")).toHaveAttribute("href", href);
  await expect(details.getByRole("button", { name: "Copy ID" })).toBeVisible();
  const remove = details.getByRole("button", {
    name: "Delete secret",
    exact: true,
  });
  await remove.click();
  const dialog = page.getByRole("dialog", {
    name: "Delete secret?",
    exact: true,
  });
  await expect(
    dialog.getByRole("button", { name: "Delete secret", exact: true }),
  ).toBeDisabled();
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(remove).toBeFocused();

  await link.click();
  await expect(page).toHaveURL(new RegExp(`${href}$`));
  const reveal = page.getByRole("button", {
    name: "View payload",
    exact: true,
  });
  await expect(
    reveal.or(page.getByRole("button", { name: "Add payload", exact: true })),
  ).toBeVisible();
  if (await reveal.isVisible()) {
    await reveal.click();
    const payloadDialog = page.getByRole("dialog", { name: "Secret payload" });
    const confirm = payloadDialog.getByRole("button", {
      name: "Reveal payload",
      exact: true,
    });
    const value = payloadDialog.getByRole("textbox", {
      name: "Revealed secret payload",
    });
    await expect(confirm).toBeVisible();
    expect(payloadRequests).toEqual([]);
    await confirm.click();
    await expect(value).toHaveValue("Synthetic QA value");
    await payloadDialog
      .getByRole("button", { name: "Close", exact: true })
      .filter({ hasText: /^Close$/ })
      .first()
      .click();
    await expect(reveal).toBeFocused();
    await reveal.click();
    await expect(confirm).toBeVisible();
    await expect(value).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(reveal).toBeFocused();
    expect(payloadRequests).toHaveLength(1);
  } else {
    const upload = page.getByRole("button", {
      name: "Add payload",
      exact: true,
    });
    const dialog = page.getByRole("dialog", {
      name: "Add secret payload",
      exact: true,
    });
    const payload = dialog.getByRole("textbox", {
      name: "Payload",
      exact: true,
    });
    await upload.press("Enter");
    await payload.fill("Synthetic unsent payload draft");
    await page.keyboard.press("Escape");
    await expect(upload).toBeFocused();
    await upload.press("Enter");
    await expect(payload).toHaveValue("");
    await page.keyboard.press("Escape");
    expect(payloadRequests).toEqual([]);
  }
});
