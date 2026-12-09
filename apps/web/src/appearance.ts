export const appearanceStorageKey = "jekro-appearance";
const colorSchemeStorageKey = "jekro-color-scheme";
export const colorSchemeSelector = "[data-jekro-appearance='%s']";
export const defaultAppearance = "system";

export const appearanceInitProps = {
  attribute: colorSchemeSelector,
  modeStorageKey: appearanceStorageKey,
  colorSchemeStorageKey,
  defaultMode: defaultAppearance,
} as const;

function isAppearance(value: unknown) {
  return value === "light" || value === "dark" || value === "system";
}

export function appearanceStorage({ key, storageWindow }: { key: string; storageWindow?: Window | null | undefined }) {
  return {
    get(defaultValue: unknown): unknown {
      if (key !== appearanceStorageKey) return defaultValue;
      try {
        const saved = storageWindow?.localStorage.getItem(key);
        return isAppearance(saved) ? saved : defaultValue;
      } catch {
        return defaultValue;
      }
    },
    set(value: unknown) {
      if (key !== appearanceStorageKey || !isAppearance(value)) return;
      try {
        storageWindow?.localStorage.setItem(key, value);
      } catch {
        // Material UI keeps the active choice in memory if storage is blocked.
      }
    },
    subscribe(handler: (value: unknown) => void) {
      const onStorage = (event: StorageEvent) => {
        if (key === appearanceStorageKey && event.key === key) handler(event.newValue);
      };
      storageWindow?.addEventListener("storage", onStorage);
      return () => storageWindow?.removeEventListener("storage", onStorage);
    },
  };
}
