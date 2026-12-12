import assert from "node:assert/strict";
import test from "node:test";
import { launchBrowser } from "./browser.mjs";

const phrases = [
  "with AI agents in the loop.",
  "with humans in control.",
  "with every action recorded.",
  "from ticket to code.",
];
const accessibleHeadline = `Engineering work, ${phrases[0]}`;
const base = process.env.JEKRO_BROWSER_URL ?? "http://127.0.0.1:5173";
const animation = ".welcome-headline-typing";

test("the demo headline cycles without moving the card or changing its accessible name", { timeout: 40000 }, async (t) => {
  const browser = await launchBrowser();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 880 }, colorScheme: "light" });
  // Freeze before navigation so setup time cannot consume the initial 2.4-second hold.
  const start = new Date("2026-01-01T00:00:00Z");
  await page.clock.install({ time: start });
  await page.clock.pauseAt(new Date(start.getTime() + 60_000));
  await page.goto(base);
  const heading = page.getByRole("heading", { level: 1, name: accessibleHeadline, exact: true });
  const line = page.locator(animation);
  const card = page.locator(".welcome-card");
  const button = page.getByRole("button", { name: "Try Demo" });
  await button.waitFor();
  // Flush the availability query notification before measuring the button with its final icon.
  let elapsed = 0;
  while (await button.isDisabled() && elapsed < 2000) {
    await page.clock.runFor(16);
    elapsed += 16;
  }
  assert.ok(await button.isEnabled());
  assert.equal(await line.textContent(), phrases[0]);
  const initialCard = await card.boundingBox();
  const initialButton = await button.boundingBox();
  assert.ok(await line.evaluate((element) => Math.abs(
    element.getBoundingClientRect().height - Number.parseFloat(getComputedStyle(element).lineHeight),
  ) < 1), "every phrase fits one line on desktop");

  await page.locator(".welcome-headline-phrase").evaluate((element, selector) => {
    const values = [];
    const initialSize = element.getBoundingClientRect().height;
    let resized = false;
    const observer = new MutationObserver(() => {
      values.push(element.querySelector(selector)?.textContent);
      resized ||= element.getBoundingClientRect().height !== initialSize;
    });
    observer.observe(element, { childList: true, subtree: true });
    element.addEventListener("read-headline-states", (event) => {
      observer.disconnect();
      Object.assign(event.detail, { values, resized });
    }, { once: true });
  }, animation);
  await page.clock.runFor(2000 - elapsed);
  assert.equal(await line.textContent(), phrases[0]);
  await page.clock.runFor(18000);

  const { values: states, resized } = await page.locator(".welcome-headline-phrase").evaluate((element) => {
    const detail = {};
    element.dispatchEvent(new CustomEvent("read-headline-states", { detail }));
    return detail;
  });
  assert.deepEqual(states.filter((value, index) => phrases.includes(value) && value !== states[index - 1]),
    [...phrases.slice(1), phrases[0]]);
  assert.ok(states.includes(phrases[0].slice(0, -1)), "the first phrase deletes character by character");
  assert.ok(states.includes(""), "the line clears before typing the next phrase");
  assert.ok(states.includes(phrases[1].slice(0, -1)), "the next phrase types character by character");
  assert.equal(resized, false);
  assert.equal(await heading.count(), 1);
  assert.deepEqual(await card.boundingBox(), initialCard);
  assert.deepEqual(await button.boundingBox(), initialButton);
});

test("the mobile demo headline respects reduced motion and fits the dark landing page", async (t) => {
  const browser = await launchBrowser();
  t.after(() => browser.close());
  const page = await browser.newPage({
    viewport: { width: 320, height: 760 }, colorScheme: "dark", reducedMotion: "reduce",
  });
  await page.goto(base);
  const heading = page.getByRole("heading", { level: 1, name: accessibleHeadline, exact: true });
  await heading.waitFor();
  assert.equal(await page.locator(animation).count(), 0);
  assert.equal(await page.locator(".welcome-headline-phrase > span:visible").textContent(), phrases[0]);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320);

  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.locator(animation).waitFor();
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.locator(animation).waitFor({ state: "detached" });
  assert.equal(await heading.count(), 1);
});
