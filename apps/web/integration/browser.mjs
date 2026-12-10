import { chromium, firefox, webkit } from "playwright-core";

export const engine = process.env.JEKRO_BROWSER_ENGINE ?? "chromium";

export function launchBrowser() {
  switch (engine) {
    case "chromium": return chromium.launch({ executablePath: process.env.JEKRO_CHROMIUM_PATH });
    case "firefox": return firefox.launch();
    case "webkit": return webkit.launch();
    default: throw new Error(`Unsupported browser engine: ${engine}`);
  }
}
