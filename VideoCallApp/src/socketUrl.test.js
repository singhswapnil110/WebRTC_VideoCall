import { describe, expect, it } from "vitest";
import { socketUrlProblem } from "./socketUrl";

describe("socketUrlProblem", () => {
  it("rejects a missing or blank URL in every mode", () => {
    for (const production of [false, true]) {
      expect(socketUrlProblem(undefined, { production })).toMatch(/VITE_SOCKET_URL is not set/);
      expect(socketUrlProblem("   ", { production })).toMatch(/VITE_SOCKET_URL is not set/);
    }
  });

  it("rejects values that are not http(s) URLs", () => {
    expect(socketUrlProblem("signal.example", { production: false })).toMatch(/not a URL/);
    expect(socketUrlProblem("ftp://signal.example", { production: false })).toMatch(/must start with https/);
  });

  it("rejects anything beyond the server's origin", () => {
    for (const url of ["https://signal.example/socket.io", "https://signal.example/?a=1", "https://user:pw@signal.example"]) {
      expect(socketUrlProblem(url, { production: true })).toMatch(/only the server's origin/);
    }
    expect(socketUrlProblem("https://signal.example/", { production: true })).toBeNull();
    expect(socketUrlProblem("HTTPS://Signal.Example", { production: true })).toBeNull();
  });

  it("accepts plaintext http in development", () => {
    expect(socketUrlProblem("http://signal.example", { production: false })).toBeNull();
    expect(socketUrlProblem(" http://localhost:8002 ", { production: false })).toBeNull();
  });

  it("requires https in production except on loopback", () => {
    expect(socketUrlProblem("http://socket-server.onrender.com", { production: true })).toMatch(/https:\/\/ in production/);
    expect(socketUrlProblem("ws://socket-server.onrender.com", { production: true })).toMatch(/https:\/\/ in production/);
    expect(socketUrlProblem("https://socket-server.onrender.com", { production: true })).toBeNull();
    expect(socketUrlProblem("wss://socket-server.onrender.com", { production: true })).toBeNull();
    expect(socketUrlProblem("http://localhost:8002", { production: true })).toBeNull();
    expect(socketUrlProblem("http://127.0.0.1:8002", { production: true })).toBeNull();
  });
});
