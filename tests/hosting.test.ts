import { describe, it, expect, vi } from "vitest";
import { backendOrigin } from "../src/lib/hosting";
describe("Mac backend configuration", () => {
  it("uses ordinary local hosting when no proxy is configured", () => {
    vi.stubEnv("MAC_BACKEND_ORIGIN", "");
    expect(backendOrigin()).toBeNull();
    vi.unstubAllEnvs();
  });
  it("normalizes secure tunnel origins", () =>
    expect(backendOrigin("https://example.trycloudflare.com/")).toBe(
      "https://example.trycloudflare.com",
    ));
  it.each([
    "http://example.com",
    "https://user:secret@example.com",
    "https://example.com/path",
    "https://example.com/?key=x",
    "file:///tmp/test",
  ])("rejects unsafe backend configuration: %s", (value) =>
    expect(() => backendOrigin(value)).toThrow(),
  );
  it("does not allow localhost HTTP on Vercel", () => {
    vi.stubEnv("VERCEL", "1");
    expect(() => backendOrigin("http://localhost:3000")).toThrow();
    vi.unstubAllEnvs();
  });
});
