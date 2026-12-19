// Allowed-origin parsing and matching for the signaling server.
//
// ALLOWED_ORIGINS is a comma-separated list. An entry is either an origin
// (scheme://host[:port]; case, a default port and a trailing slash are
// normalised away) or an https wildcard standing for exactly one hostname
// label, such as https://*--videomeet-app.netlify.app for Netlify deploy
// previews and branch deploys. Anything else (a path, userinfo, a stray
// separator) is reported as invalid instead of being parsed into an origin
// that can never match.

const { isIPv4 } = require("net");

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);
// A DNS name is at most 253 characters. Parsing cost grows faster than length
// for punycode hosts, and the Origin header is attacker-controlled.
const MAX_ORIGIN_LENGTH = 512;
// Two full labels must follow the label that holds the "*", so https://*.com
// and https://*-app.com are refused. A public suffix with two labels
// (https://*.co.uk) or a shared host (https://*.netlify.app) still passes and
// is the operator's mistake to avoid.
const WILDCARD_RE = /^https:\/\/\*((?:\.|-[a-z0-9-]*\.)[a-z0-9-]+(?:\.[a-z0-9-]+)+)(?::443)?\/?$/;
const LABEL_RE = /^[a-z0-9-]+$/;
// The URL parser lets ";", quotes and similar through in a hostname, which is
// how a list typed with the wrong separator would otherwise slip by.
// A trailing dot is kept: browsers treat https://a.example. as its own origin.
const HOSTNAME_RE = /^(?:[a-z0-9_-]+(?:\.[a-z0-9_-]+)*\.?|\[[0-9a-f:.]+\])$/;
// The URL parser silently deletes tabs and newlines, joining two entries into one.
const WHITESPACE_OR_CONTROL_RE = /[\s\u0000-\u001f\u007f]/;

// Parsed URL of a list entry or an Origin header, or null when the value is
// anything more than an origin with an optional trailing slash.
const parseOrigin = (value) => {
  const text = String(value).trim();
  if (text.length > MAX_ORIGIN_LENGTH || WHITESPACE_OR_CONTROL_RE.test(text)) return null;
  let url;
  try {
    url = new URL(text);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (url.username || url.password || url.pathname !== "/" || url.search || url.hash) return null;
  if (!HOSTNAME_RE.test(url.hostname)) return null;
  // The URL parser expands IPv4 shorthand (http://10.1 becomes 10.0.0.1), so an
  // address has to be typed the way a browser will send it.
  if (isIPv4(url.hostname) && !text.includes(`//${url.hostname}`)) return null;
  return url;
};

// Canonical origin: lower-case scheme and host, default port dropped.
const toOrigin = (value) => parseOrigin(value)?.origin ?? null;

const isLoopback = (origin) => LOOPBACK_HOSTS.has(new URL(origin).hostname);

const parseAllowedOrigins = (raw) => {
  const entries = String(raw ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const exact = new Set();
  const wildcards = [];
  const invalid = [];
  const insecure = [];
  for (const entry of entries) {
    if (entry.includes("*")) {
      // URL parsing accepts "*" in a hostname, so a malformed wildcard must not
      // fall through and become an exact origin that can never match.
      const wildcard = entry.toLowerCase().match(WILDCARD_RE);
      if (wildcard) wildcards.push(wildcard[1]);
      else invalid.push(entry);
      continue;
    }
    const origin = toOrigin(entry);
    if (!origin) {
      invalid.push(entry);
      continue;
    }
    exact.add(origin);
    if (origin.startsWith("http:") && !isLoopback(origin)) insecure.push(origin);
  }
  return { exact, wildcards, invalid, insecure, isEmpty: entries.length === 0 };
};

// Why the server cannot start with this configuration, or null.
const describeAllowedOriginsProblem = ({ isEmpty, invalid }) => {
  if (isEmpty) return "ALLOWED_ORIGINS must list the app origins allowed to connect, e.g. http://localhost:5173";
  if (invalid.length === 0) return null;
  // Entries are echoed through JSON.stringify so a stray newline or tab shows up.
  const listed = invalid.map((entry) => JSON.stringify(entry)).join(", ");
  return `ALLOWED_ORIGINS must be a comma-separated list of http(s) origins (https://host[:port], no path) or wildcards such as https://*--site.example.org (https only, default port, at least two labels after the "*" label); not accepted: ${listed}`;
};

const matchesWildcard = (url, suffix) => {
  if (url.protocol !== "https:" || url.port !== "") return false;
  const { hostname } = url;
  if (hostname.length <= suffix.length || !hostname.endsWith(suffix)) return false;
  return LABEL_RE.test(hostname.slice(0, -suffix.length));
};

// `origin` is a raw Origin header value. The caller decides about absent headers.
const isAllowedOrigin = (origin, allowed) => {
  if (typeof origin !== "string") return false;
  const url = parseOrigin(origin);
  if (!url) return false;
  if (allowed.exact.has(url.origin)) return true;
  return allowed.wildcards.some((suffix) => matchesWildcard(url, suffix));
};

module.exports = { parseAllowedOrigins, describeAllowedOriginsProblem, isAllowedOrigin, toOrigin };
