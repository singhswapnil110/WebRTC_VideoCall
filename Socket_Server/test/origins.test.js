const { test } = require("node:test");
const assert = require("node:assert/strict");
const { parseAllowedOrigins, describeAllowedOriginsProblem, isAllowedOrigin } = require("../origins");

test("normalises case, the default port and a trailing slash", () => {
  const parsed = parseAllowedOrigins(" HTTPS://VideoMeet-App.netlify.app:443/ , http://localhost:5173/");
  assert.deepEqual([...parsed.exact], ["https://videomeet-app.netlify.app", "http://localhost:5173"]);
  assert.deepEqual(parsed.invalid, []);
  assert.deepEqual(parsed.insecure, []);
});

test("refuses entries that are more than an origin or hide a typo", () => {
  const entries = [
    "http://localhost:5173/room/x?y=1",
    "https://app.example/?a=1",
    "https://app.example/#top",
    "https://user@app.example",
    "https://https://app.example",
    "https://a.example;https://b.example",
    "https://a.example\nhttps://b.example",
    "https://a.example https://b.example",
    "'https://a.example'",
    "http://192.168.1:5173",
    "http://0177.0.0.1:5173",
  ];
  const parsed = parseAllowedOrigins(entries.join(","));
  assert.deepEqual(parsed.invalid, entries);
  assert.equal(parsed.exact.size, 0);
});

test("keeps non-default ports and rejects entries without a scheme", () => {
  const parsed = parseAllowedOrigins("https://app.example:8443, videomeet-app.netlify.app, ftp://x.example");
  assert.deepEqual([...parsed.exact], ["https://app.example:8443"]);
  assert.deepEqual(parsed.invalid, ["videomeet-app.netlify.app", "ftp://x.example"]);
});

test("keeps a trailing-dot host as its own origin", () => {
  const dotted = parseAllowedOrigins("https://app.example.");
  assert.deepEqual([...dotted.exact], ["https://app.example."]);
  assert.equal(isAllowedOrigin("https://app.example.", dotted), true);
  assert.equal(isAllowedOrigin("https://app.example", dotted), false);
});

test("flags plain http outside loopback as insecure", () => {
  const parsed = parseAllowedOrigins("http://192.168.1.20:5173, http://127.0.0.1:5173, http://[::1]:5173");
  assert.deepEqual(parsed.insecure, ["http://192.168.1.20:5173"]);
});

test("parses a one-label https wildcard", () => {
  const parsed = parseAllowedOrigins("https://*--videomeet-app.netlify.app, HTTPS://*.Example.org, https://*.example.org:443/");
  assert.deepEqual(parsed.wildcards, ["--videomeet-app.netlify.app", ".example.org", ".example.org"]);
  assert.deepEqual(parsed.invalid, []);
});

test("refuses wildcards that are plaintext, too broad or misplaced", () => {
  const entries = [
    "http://*.example.org",
    "https://*.com",
    "https://*-app.com",
    "https://*..com",
    "https://*.example..org",
    "https://*",
    "https://app.*.example.org",
    "https://*.example.org:8443",
    "https://*.example.org/path",
    "*",
  ];
  const parsed = parseAllowedOrigins(entries.join(","));
  assert.deepEqual(parsed.invalid, entries);
  assert.deepEqual(parsed.wildcards, []);
  assert.equal(parsed.exact.size, 0);
});

test("explains an empty or malformed list", () => {
  assert.match(describeAllowedOriginsProblem(parseAllowedOrigins("")), /ALLOWED_ORIGINS must list/);
  assert.match(describeAllowedOriginsProblem(parseAllowedOrigins(" , ")), /ALLOWED_ORIGINS must list/);
  assert.match(describeAllowedOriginsProblem(parseAllowedOrigins("nope")), /not accepted: "nope"/);
  assert.match(describeAllowedOriginsProblem(parseAllowedOrigins("https://a.example\nhttps://b.example")), /not accepted: "https:\/\/a\.example\\nhttps/);
  assert.equal(describeAllowedOriginsProblem(parseAllowedOrigins("https://a.example")), null);
});

const allowed = parseAllowedOrigins("http://localhost:5173/, https://*--videomeet-app.netlify.app");

test("matches origins regardless of header case and default port", () => {
  assert.equal(isAllowedOrigin("http://localhost:5173", allowed), true);
  assert.equal(isAllowedOrigin("HTTP://LOCALHOST:5173", allowed), true);
  assert.equal(isAllowedOrigin("http://localhost:5173/", allowed), true);
  assert.equal(isAllowedOrigin("http://localhost:5174", allowed), false);
  assert.equal(isAllowedOrigin("https://localhost:5173", allowed), false);
});

test("rejects header values that are more than an origin", () => {
  assert.equal(isAllowedOrigin("http://localhost:5173/room", allowed), false);
  assert.equal(isAllowedOrigin("http://evil@localhost:5173", allowed), false);
  assert.equal(isAllowedOrigin("http://localhost:5173 ", allowed), true);
  assert.equal(isAllowedOrigin("http://local\thost:5173", allowed), false);
});

test("rejects oversized header values without parsing them", () => {
  assert.equal(isAllowedOrigin(`https://${"a".repeat(600)}--videomeet-app.netlify.app`, allowed), false);
  assert.equal(isAllowedOrigin(`https://${"a".repeat(40)}--videomeet-app.netlify.app`, allowed), true);
});

test("rejects opaque, empty and non-http origins", () => {
  assert.equal(isAllowedOrigin("null", allowed), false);
  assert.equal(isAllowedOrigin("", allowed), false);
  assert.equal(isAllowedOrigin(undefined, allowed), false);
  assert.equal(isAllowedOrigin("file:///etc/passwd", allowed), false);
});

test("wildcard admits exactly one extra label over https on the default port", () => {
  assert.equal(isAllowedOrigin("https://deploy-preview-12--videomeet-app.netlify.app", allowed), true);
  assert.equal(isAllowedOrigin("https://feat-x--videomeet-app.netlify.app", allowed), true);
  assert.equal(isAllowedOrigin("https://--videomeet-app.netlify.app", allowed), false);
  assert.equal(isAllowedOrigin("https://a.b--videomeet-app.netlify.app", allowed), false);
  assert.equal(isAllowedOrigin("http://deploy-preview-12--videomeet-app.netlify.app", allowed), false);
  assert.equal(isAllowedOrigin("https://deploy-preview-12--videomeet-app.netlify.app:8443", allowed), false);
  assert.equal(isAllowedOrigin("https://x--videomeet-app.netlify.app.evil.example", allowed), false);
});
