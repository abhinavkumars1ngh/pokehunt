/** Server-only deployment boundary. No database/session secrets are needed on the frontend host. */
export function backendOrigin(
  value = process.env.MAC_BACKEND_ORIGIN,
): string | null {
  if (!value) return null;
  const url = new URL(value);
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname !== "/" ||
    (url.protocol !== "https:" &&
      !(url.protocol === "http:" && local && !process.env.VERCEL))
  ) {
    throw new Error(
      "MAC_BACKEND_ORIGIN must be an HTTPS origin without a path or credentials.",
    );
  }
  return url.origin;
}
