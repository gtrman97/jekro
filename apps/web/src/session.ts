import { DemoSessionSchema } from "@jekro/shared";
import type { DemoSession } from "@jekro/shared";

const storageKey = "jekro-demo-session";

export function restoreSession(storage?: Pick<Storage, "getItem" | "removeItem">, now = Date.now()) {
  try {
    const sessionStorage = storage ?? window.sessionStorage;
    const stored = sessionStorage.getItem(storageKey);
    if (!stored) return { session: null, expired: false };
    const result = DemoSessionSchema.safeParse(JSON.parse(stored));
    if (result.success && Date.parse(result.data.expiresAt) > now) {
      return { session: result.data, expired: false };
    }
    sessionStorage.removeItem(storageKey);
    return { session: null, expired: result.success };
  } catch {
    return { session: null, expired: false };
  }
}

export function saveSession(storage: Pick<Storage, "setItem" | "removeItem"> | undefined, session: DemoSession | null) {
  try {
    const sessionStorage = storage ?? window.sessionStorage;
    if (session) sessionStorage.setItem(storageKey, JSON.stringify(session));
    else sessionStorage.removeItem(storageKey);
  } catch {
    // The current page can still use the session when storage is unavailable.
  }
}
