export function parseEncounter(input: string, origin: string): string | null {
  const raw = input.trim();
  const pattern = /^[A-Za-z0-9_-]{43}$/;
  if (pattern.test(raw)) return raw;
  if (raw.startsWith("POKEHUNT:")) {
    const token = raw.slice(9);
    return pattern.test(token) ? token : null;
  }
  try {
    const url = new URL(raw);
    const base = new URL(origin);
    if (
      url.origin !== base.origin ||
      url.username ||
      url.password ||
      url.search ||
      url.hash
    )
      return null;
    const match = url.pathname.match(/^\/catch\/([A-Za-z0-9_-]{43})\/?$/);
    return match?.[1] ?? null;
  } catch {
    return null;
  }
}
