import { expect, signUpWithCompany, test } from "./support";

test("the menu folds into a top bar, opens, navigates and closes", async ({ page, baseURL }) => {
  await signUpWithCompany(page, baseURL);
  await page.goto("/clients");

  const menu = page.getByRole("button", { name: "Menu" });
  await expect(menu).toHaveAttribute("aria-expanded", "false");
  await expect(page.getByRole("link", { name: "Products & services" })).toBeHidden();

  await menu.click();
  await expect(page.getByRole("button", { name: "Close" })).toHaveAttribute("aria-expanded", "true");
  await page.getByRole("link", { name: "Products & services" }).click();

  await expect(page).toHaveURL(/\/products$/);
  await expect(page.getByRole("button", { name: "Menu" })).toHaveAttribute("aria-expanded", "false");

  await page.getByRole("button", { name: "Menu" }).click();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: "Menu" })).toHaveAttribute("aria-expanded", "false");
});

test("the detail panel takes the whole screen", async ({ page, baseURL }) => {
  await signUpWithCompany(page, baseURL);
  await page.goto("/products");
  await page.getByRole("button", { name: "Add your first item" }).click();
  // Covering the screen, it is a modal dialog: the page behind can't take focus.
  const panel = page.getByRole("dialog", { name: "New item" });
  await expect(panel).toBeVisible();
  const box = await panel.boundingBox();
  expect(box?.width).toBe(page.viewportSize()?.width);
  for (let i = 0; i < 12; i++) {
    await page.keyboard.press("Tab");
    // Past the last control, focus leaves the page (body), never lands on the list or the menu behind.
    const where = await page.evaluate(() =>
      document.activeElement === document.body
        ? "outside"
        : document.activeElement?.closest("[role=dialog]")
          ? "dialog"
          : "behind",
    );
    expect(where).not.toBe("behind");
  }
});
