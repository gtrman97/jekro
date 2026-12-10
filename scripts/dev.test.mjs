import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import test from "node:test";
import { promisify } from "node:util";

const run = promisify(execFile);
function dev(overrides) {
  return run(process.execPath, ["scripts/dev.mjs"], {
    env: { ...process.env, PORT: "3000", JEKRO_WEB_PORT: "5173", ...overrides },
    timeout: 5_000,
  });
}

test("rejects invalid or duplicate port overrides before startup", async () => {
  await assert.rejects(dev({ PORT: "65536" }), /Invalid PORT/);
  await assert.rejects(dev({ PORT: "5173" }), /PORT and JEKRO_WEB_PORT must differ/);
});

test("reports an occupied port before starting dependencies", async (t) => {
  const server = createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise((resolve) => server.close(resolve)));
  await assert.rejects(dev({ PORT: String(server.address().port) }), /API cannot bind .* EADDRINUSE|API cannot bind .*\(EADDRINUSE\)/);
});
