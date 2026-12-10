function limit(name: string, fallback: number, min: number, max: number): number {
  const value = Number(process.env[name] ?? fallback);
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${name} must be an integer between ${min} and ${max}`);
  }
  return value;
}

export function demoConfig() {
  return {
    active: limit("JEKRO_DEMO_ACTIVE_LIMIT", 100, 1, 1_000),
    retained: limit("JEKRO_DEMO_RETAINED_LIMIT", 1_000, 1, 10_000),
    recent: limit("JEKRO_DEMO_REQUESTS_PER_MINUTE", 20, 1, 100),
    lifetime: limit("JEKRO_DEMO_LIFETIME_MINUTES", 60, 1, 1_440),
    grace: limit("JEKRO_DEMO_CLEANUP_GRACE_MINUTES", 5, 0, 1_440),
  };
}
