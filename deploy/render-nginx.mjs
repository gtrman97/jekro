import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";

const html = await readFile("apps/web/dist/index.html", "utf8");
const scripts = [...html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/gi)]
  .map(([, script]) => script).filter((script) => script.trim());
if (scripts.length !== 1) throw new Error("Expected one inline appearance script");
const hash = createHash("sha256").update(scripts[0]).digest("base64");
const template = await readFile("deploy/nginx.conf", "utf8");
await writeFile("deploy/nginx.generated.conf", template.replace("APPEARANCE_SCRIPT_HASH", hash));
