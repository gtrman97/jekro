import assert from "node:assert/strict";
import test from "node:test";
import { runInNewContext } from "node:vm";
import InitColorSchemeScript from "@mui/material/InitColorSchemeScript";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { appearanceInitProps, appearanceStorage, appearanceStorageKey } from "../src/appearance.ts";
import { restoreSession, saveSession } from "../src/session.ts";

const startupHtml = renderToStaticMarkup(createElement(InitColorSchemeScript, appearanceInitProps));
const startupScript = startupHtml.match(/<script[^>]*>([\s\S]+)<\/script>/)?.[1];

function startupAppearance(saved, prefersDark) {
  assert.ok(startupScript);
  const attributes = new Map();
  runInNewContext(startupScript, {
    localStorage: { getItem: (key) => key === appearanceStorageKey ? saved : null },
    window: { matchMedia: () => ({ matches: prefersDark }) },
    document: { documentElement: { setAttribute: (name, value) => attributes.set(name, value) } },
  });
  return attributes.get("data-jekro-appearance");
}

test("resolves startup appearance from the system until explicitly overridden", () => {
  assert.equal(startupAppearance(null, false), "light");
  assert.equal(startupAppearance(null, true), "dark");
  assert.equal(startupAppearance("light", true), "light");
  assert.equal(startupAppearance("dark", false), "dark");
});

test("persists an appearance independently of expired and reset demo sessions", () => {
  const data = new Map();
  const storage = {
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => data.set(key, value),
    removeItem: (key) => data.delete(key),
  };
  const openPreferences = () => appearanceStorage({
    key: appearanceStorageKey, storageWindow: { localStorage: storage },
  });
  const session = {
    token: "demo-token",
    projectId: "6426e59e-6060-462a-81df-99b10db422a1",
    expiresAt: "2026-01-01T12:00:00.000Z",
  };

  openPreferences().set("dark");
  saveSession(storage, session);
  assert.equal(restoreSession(storage, Date.parse(session.expiresAt)).expired, true);
  saveSession(storage, { ...session, token: "fresh-demo-token" });
  assert.equal(openPreferences().get("system"), "dark");
  openPreferences().set("light");
  assert.equal(openPreferences().get("system"), "light");
});

test("falls back to system for invalid values and tolerates storage access failures", () => {
  const invalid = appearanceStorage({
    key: appearanceStorageKey, storageWindow: { localStorage: { getItem: () => "invalid" } },
  });
  assert.equal(invalid.get("system"), "system");

  const blocked = appearanceStorage({
    key: appearanceStorageKey,
    storageWindow: { get localStorage() { throw new Error("Storage denied"); } },
  });
  assert.equal(blocked.get("system"), "system");
  assert.doesNotThrow(() => blocked.set("dark"));
});
