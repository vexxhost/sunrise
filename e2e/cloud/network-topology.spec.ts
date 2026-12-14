import { expect, test } from "./fixtures";

const path = "/networking/topology";
test.use({ cloudReturnTo: path });

test("the Neutron graph and resource details stay usable while Nova loads", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const release = Promise.withResolvers<void>();
  let pendingRead = false;
  await page.route(
    (url) => url.pathname === path,
    async (route) => {
      const request = route.request();
      if (request.method() === "POST" && request.headers()["next-action"]) {
        pendingRead = true;
        await release.promise;
      }
      await route.fallback();
    },
  );

  try {
    await page.reload();
    const graph = page.getByRole("application", {
      name: "Interactive project network topology",
    });
    const loading = page.getByText("Loading instances...", { exact: true });
    await expect(graph).toBeVisible();
    await expect(loading).toBeVisible();
    await expect.poll(() => pendingRead).toBe(true);

    const node = graph.locator("[data-topology-node]").first();
    test.skip(
      !(await node.isVisible()),
      "Requires a visible topology resource",
    );
    const name = (await node.getAttribute("title"))!;
    await page.getByRole("button", { name: "Zoom in", exact: true }).click();
    const view = (await graph.getAttribute("viewBox"))!;
    await node.press("Enter");
    const details = page.getByRole("dialog", { name, exact: true });
    await expect(details).toBeVisible();

    release.resolve();
    await expect(loading).toHaveCount(0);
    await expect(details).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(graph).toHaveAttribute("viewBox", view);
  } finally {
    release.resolve();
  }
});
