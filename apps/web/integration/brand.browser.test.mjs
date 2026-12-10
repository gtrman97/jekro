import assert from "node:assert/strict";
import test from "node:test";
import { launchBrowser } from "./browser.mjs";

test("the welcome and workspace marks follow system and saved appearance", async (t) => {
  const browser = await launchBrowser();
  t.after(() => browser.close());
  const base = process.env.JEKRO_BROWSER_URL ?? "http://127.0.0.1:5173";

  for (const [device, viewport, colorScheme] of [
    ["desktop", { width: 1440, height: 880 }, "light"],
    ["mobile", { width: 390, height: 844 }, "dark"],
  ]) {
    await t.test(device, async () => {
      const page = await browser.newPage({ viewport, colorScheme });
      try {
        const assertMark = async (container, scheme) => {
          const mark = page.locator(`${container} .brand-icon`);
          const filename = scheme === "dark" ? "jekro-mark-dark.svg" : "jekro-mark.svg";
          await page.waitForFunction(({ container, filename }) => {
            const image = document.querySelector(`${container} .brand-icon`);
            return image?.currentSrc.endsWith(`/assets/${filename}`) && image.naturalWidth > 0;
          }, { container, filename });
          assert.equal(await mark.getAttribute("alt"), "");
          const { width, height } = await mark.boundingBox();
          // Engines differ in how they represent the same CSS size as a float.
          assert.ok(Math.abs(width - 35) < 0.01, `Expected 35px width, got ${width}`);
          assert.ok(Math.abs(height - 35) < 0.01, `Expected 35px height, got ${height}`);
        };
        const toggle = page.getByRole("button", { name: "Dark mode" });
        const welcome = ".welcome-header";
        const sidebar = ".sidebar";

        await page.goto(base);
        await assertMark(welcome, colorScheme);
        await page.emulateMedia({ colorScheme: "dark" });
        await assertMark(welcome, "dark");
        await page.emulateMedia({ colorScheme: "light" });
        await assertMark(welcome, "light");
        await toggle.click();
        await assertMark(welcome, "dark");
        await page.reload();
        await assertMark(welcome, "dark");

        await page.getByRole("button", { name: "Try Demo" }).click();
        await assertMark(sidebar, "dark");
        await page.emulateMedia({ colorScheme: "dark" });
        await toggle.click();
        await assertMark(sidebar, "light");
        await page.reload();
        await assertMark(sidebar, "light");
      } finally {
        await page.close();
      }
    });
  }
});
