// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import config from "./vite.config.js";

afterEach(() => vi.unstubAllEnvs());

describe("vite.config build guard", () => {
  it("refuses any build without a usable signaling URL, whatever the mode", () => {
    for (const mode of ["production", "staging", "development"]) {
      vi.stubEnv("VITE_SOCKET_URL", "");
      expect(() => config({ command: "build", mode })).toThrow(/Refusing to build: VITE_SOCKET_URL is not set/);
      vi.stubEnv("VITE_SOCKET_URL", "http://192.168.1.20:8002");
      expect(() => config({ command: "build", mode })).toThrow(/Refusing to build: .*https:\/\//);
    }
  });

  it("builds with an https URL and never blocks dev or preview", () => {
    vi.stubEnv("VITE_SOCKET_URL", "https://signal.example.test");
    expect(config({ command: "build", mode: "production" }).worker).toEqual({ format: "es" });
    vi.stubEnv("VITE_SOCKET_URL", "");
    expect(() => config({ command: "serve", mode: "production" })).not.toThrow();
    expect(() => config({ command: "serve", mode: "development" })).not.toThrow();
  });
});
