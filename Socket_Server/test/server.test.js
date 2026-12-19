const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const http = require("node:http");
const path = require("node:path");
const { io: connect } = require("socket.io-client");
const { createServer } = require("../createServer");
const { parseAllowedOrigins } = require("../origins");
const { SOCKET_EVENTS } = require("../socketEvents");

const ALLOWED = "http://localhost:5173";
const allowedOrigins = parseAllowedOrigins(`${ALLOWED}/, https://*--videomeet-app.netlify.app`);

let io;
let url;

before(async () => {
  ({ io } = createServer({ allowedOrigins }));
  await new Promise((resolve) => io.httpServer.listen(0, "127.0.0.1", resolve));
  url = `http://127.0.0.1:${io.httpServer.address().port}`;
});

after(() => new Promise((resolve) => io.close(resolve)));

const client = (transport, origin) =>
  connect(url, {
    transports: [transport],
    forceNew: true,
    reconnection: false,
    timeout: 3000,
    extraHeaders: origin === undefined ? {} : { Origin: origin },
  });

const handshake = (transport, origin) =>
  new Promise((resolve) => {
    const socket = client(transport, origin);
    const finish = (outcome) => {
      socket.close();
      resolve(outcome);
    };
    socket.on("connect", () => finish("connected"));
    socket.on("connect_error", () => finish("rejected"));
  });

// Fails instead of waiting forever when the event never comes.
const once = (socket, event) =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`no "${event}" within 3s`)), 3000);
    const settle = (fn) => (value) => {
      clearTimeout(timer);
      fn(value);
    };
    socket.once(event, settle(resolve));
    if (event !== "connect_error") socket.once("connect_error", settle(reject));
  });

// A bare polling handshake, so response status and headers can be inspected.
const pollingHandshake = ({ headers = {}, query = "", base = url } = {}) =>
  new Promise((resolve, reject) => {
    http
      .get(`${base}/socket.io/?EIO=4&transport=polling${query}`, { headers }, (res) => {
        let body = "";
        res.on("data", (chunk) => (body += chunk));
        res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body }));
      })
      .on("error", reject);
  });

const cases = [
  ["exact origin", ALLOWED, "connected"],
  ["origin in a different case", "HTTP://LOCALHOST:5173", "connected"],
  ["Netlify deploy preview via wildcard", "https://deploy-preview-12--videomeet-app.netlify.app", "connected"],
  ["Netlify branch deploy via wildcard", "https://feat-x--videomeet-app.netlify.app", "connected"],
  ["no Origin header (non-browser client)", undefined, "connected"],
  ["foreign origin", "https://evil.example", "rejected"],
  ["wildcard with an extra label", "https://a.b--videomeet-app.netlify.app", "rejected"],
  ["same host over http", "http://deploy-preview-12--videomeet-app.netlify.app", "rejected"],
  ["opaque null origin", "null", "rejected"],
];

for (const transport of ["polling", "websocket"]) {
  for (const [name, origin, expected] of cases) {
    test(`${transport}: ${name} is ${expected}`, async () => {
      assert.equal(await handshake(transport, origin), expected);
    });
  }
}

// A bare WebSocket upgrade request; resolves with the HTTP status the server answers.
const upgradeStatus = (query, origin) =>
  new Promise((resolve, reject) => {
    const req = http.request(`${url}/socket.io/?EIO=4&${query}`, {
      headers: {
        Connection: "Upgrade",
        Upgrade: "websocket",
        "Sec-WebSocket-Version": "13",
        "Sec-WebSocket-Key": "dGhlIHNhbXBsZSBub25jZQ==",
        Origin: origin,
      },
    });
    req.on("response", (res) => {
      res.resume();
      resolve(res.statusCode);
    });
    req.on("upgrade", (res, socket) => {
      socket.destroy();
      resolve(res.statusCode);
    });
    req.on("error", reject);
    req.end();
  });

const checkRoom = (socket, roomID) => socket.timeout(3000).emitWithAck(SOCKET_EVENTS.CHECK_ROOM, { roomID });

test("polling responses carry CORS headers only for allowed origins", async () => {
  const allowed = await pollingHandshake({ headers: { Origin: ALLOWED } });
  assert.equal(allowed.status, 200);
  assert.equal(allowed.headers["access-control-allow-origin"], ALLOWED);

  const foreign = await pollingHandshake({ headers: { Origin: "https://evil.example" } });
  assert.equal(foreign.status, 403);
  assert.equal(foreign.headers["access-control-allow-origin"], undefined);
});

test("a page cannot open a session through requests that carry no Origin", async () => {
  // <script src> JSONP handshake: no Origin, and the response would be readable.
  const jsonp = await pollingHandshake({ query: "&j=0" });
  assert.equal(jsonp.status, 403);
  assert.doesNotMatch(jsonp.body, /sid/);
  const jsonpFromAllowed = await pollingHandshake({ query: "&j=0", headers: { Origin: ALLOWED } });
  assert.equal(jsonpFromAllowed.status, 403);

  // Any other no-cors request a browser makes from another site.
  for (const site of ["cross-site", "same-site"]) {
    const noCors = await pollingHandshake({ headers: { "Sec-Fetch-Site": site } });
    assert.equal(noCors.status, 403, site);
  }
  // Same-origin pages and non-browser clients are not what the gate is for.
  for (const site of ["same-origin", "none"]) {
    const sameOrigin = await pollingHandshake({ headers: { "Sec-Fetch-Site": site } });
    assert.equal(sameOrigin.status, 200, site);
  }
});

test("a rejected origin is logged once, escaped and truncated", async (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  const listable = "https://log-once.example";
  const unlistable = `https://log-junk.example\u009b${"a".repeat(300)}`;
  for (const origin of [listable, listable, unlistable, unlistable]) {
    await pollingHandshake({ headers: { Origin: origin } });
  }

  const lines = warn.mock.calls.map((call) => call.arguments[0]);
  assert.deepEqual(
    lines.filter((line) => line.includes("log-once.example")),
    ['Rejected signaling handshake from origin "https://log-once.example"; add it to ALLOWED_ORIGINS if it is yours.']
  );
  const junk = lines.filter((line) => line.includes("log-junk.example"));
  assert.equal(junk.length, 1);
  assert.match(junk[0], /log-junk\.example\\u009ba+"; it is not an origin that can be listed/);
  assert.ok(junk[0].length < 320);
});

test("rejection logging is capped per window and resumes in the next one", async (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  let now = 1_000_000;
  t.mock.method(Date, "now", () => now);
  const { io: other } = createServer({ allowedOrigins });
  await new Promise((resolve) => other.httpServer.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => other.close(resolve)));
  const base = `http://127.0.0.1:${other.httpServer.address().port}`;
  const reject = (n) => pollingHandshake({ base, headers: { Origin: `https://junk-${n}.example` } });
  const lines = () => warn.mock.calls.map((call) => call.arguments[0]);

  for (let n = 0; n < 105; n++) await reject(n);
  assert.equal(lines().filter((line) => line.startsWith("Rejected signaling handshake")).length, 100);
  assert.equal(lines().filter((line) => line.startsWith("Not logging further")).length, 1);

  now += 10 * 60 * 1000;
  await reject(0);
  assert.equal(lines().filter((line) => line.includes("junk-0.example")).length, 2);
});

// Both crashed the process on socket.io 4.6.1; the first also skipped the origin check.
test("a WebSocket upgrade naming an unknown transport is refused and leaves the server up", async () => {
  for (const transport of ["__proto__", "toString", "nosuchtransport"]) {
    assert.equal(await upgradeStatus(`transport=${transport}`, "https://evil.example"), 400, transport);
  }
  assert.equal(await upgradeStatus("transport=websocket", "https://evil.example"), 400);
  assert.equal((await pollingHandshake({ headers: { Origin: ALLOWED } })).status, 200);
});

test('a client emitting "error" does not take the server down', async () => {
  const socket = client("websocket", ALLOWED);
  try {
    await once(socket, "connect");
    socket.emit("error", "boom");
    assert.deepEqual(await checkRoom(socket, "nobody-here"), { count: 0 });
  } finally {
    socket.close();
  }
});

test("room events still flow after an allowed handshake", async () => {
  const a = client("websocket", ALLOWED);
  const b = client("websocket", ALLOWED);
  try {
    await Promise.all([once(a, "connect"), once(b, "connect")]);

    const aJoined = once(a, SOCKET_EVENTS.ROOM_HAND_STATE);
    a.emit(SOCKET_EVENTS.JOIN_ROOM, { roomID: "room-1", userID: "peer-a", userName: "Asha" });
    await aJoined;

    const seenByA = once(a, SOCKET_EVENTS.USER_JOINED);
    b.emit(SOCKET_EVENTS.JOIN_ROOM, { roomID: "room-1", userID: "peer-b", userName: "  Bo  " });
    assert.deepEqual(await seenByA, { userID: "peer-b", userName: "Bo" });

    assert.deepEqual(await checkRoom(a, "room-1"), { count: 2 });
  } finally {
    a.close();
    b.close();
  }
});

const serverPath = path.join(__dirname, "..", "server.js");
// PORT 0 so that a server.js which wrongly keeps running always binds, and the
// timeout then fails the test instead of a busy :8002 making it look like an exit.
const boot = (allowedOriginsEnv) =>
  spawnSync(process.execPath, [serverPath], {
    env: { ...process.env, ALLOWED_ORIGINS: allowedOriginsEnv, PORT: "0" },
    encoding: "utf8",
    timeout: 3000,
    killSignal: "SIGKILL",
  });

test("server.js exits when ALLOWED_ORIGINS is unset", () => {
  const result = boot("");
  assert.equal(result.status, 1);
  assert.match(result.stderr, /ALLOWED_ORIGINS must list/);
});

test("server.js exits when an entry is not an origin", () => {
  const result = boot("videomeet-app.netlify.app");
  assert.equal(result.status, 1);
  assert.match(result.stderr, /not accepted: "videomeet-app\.netlify\.app"/);
});

test("server.js exits when a wildcard is too broad", () => {
  const result = boot("https://*-app.com");
  assert.equal(result.status, 1);
  assert.match(result.stderr, /not accepted: "https:\/\/\*-app\.com"/);
});
