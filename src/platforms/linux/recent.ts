/** Reads that are shared for a short time, so one burst of lookups makes one read for each key. */
export function recent<T>(ttlMs: number): (key: string, read: () => Promise<T>, reuse?: boolean) => Promise<T> {
  const known = new Map<string, { at: number; value: Promise<T> }>();
  return (key, read, reuse = true) => {
    const now = Date.now();
    const hit = known.get(key);
    if (reuse && hit && now - hit.at < ttlMs) {
      return hit.value;
    }
    for (const [k, { at }] of known) {
      if (now - at >= ttlMs) {
        known.delete(k);
      }
    }
    const value = read();
    known.set(key, { at: now, value });
    return value;
  };
}
