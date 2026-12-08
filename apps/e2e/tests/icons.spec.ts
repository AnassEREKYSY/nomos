import { expect, test } from "@playwright/test";

// The tab icon shows on the sign-in page too, before anyone has a session: it must never redirect to sign-in.
test("serves the tab icons to visitors who aren't signed in", async ({ page, request }) => {
  await page.goto("/sign-in");
  const icon = page.locator('head link[rel="icon"][type="image/svg+xml"]');
  await expect(icon).toHaveCount(1);
  const href = (await icon.getAttribute("href")) ?? "";
  const svg = await request.get(href, { maxRedirects: 0 });
  expect(svg.status()).toBe(200);
  expect(svg.headers()["content-type"]).toContain("image/svg+xml");
  for (const path of ["/favicon.ico", "/apple-icon.png"]) {
    expect((await request.get(path, { maxRedirects: 0 })).status(), path).toBe(200);
  }
});
