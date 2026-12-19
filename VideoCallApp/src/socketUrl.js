// Shared by the build guard in vite.config.js and the runtime check in
// ReduxContextWrapper, so a value the page would refuse fails the build first.

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);
const SECURE_PROTOCOLS = new Set(["https:", "wss:"]);
const PLAIN_PROTOCOLS = new Set(["http:", "ws:"]);

// Returns why `rawUrl` cannot be used as the signaling server URL, or null.
// Production builds must not talk to a plaintext server, except on loopback
// where nothing leaves the machine.
export const socketUrlProblem = (rawUrl, { production }) => {
  const url = typeof rawUrl === "string" ? rawUrl.trim() : "";
  if (!url) return "VITE_SOCKET_URL is not set, so there is no signaling server to join through.";

  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return `VITE_SOCKET_URL is not a URL: ${url}`;
  }
  if (!SECURE_PROTOCOLS.has(parsed.protocol) && !PLAIN_PROTOCOLS.has(parsed.protocol)) {
    return `VITE_SOCKET_URL must start with https:// or http://, not ${parsed.protocol}`;
  }
  // socket.io-client reads a path as a namespace, which this server does not have.
  if (parsed.username || parsed.password || parsed.pathname !== "/" || parsed.search || parsed.hash) {
    return "VITE_SOCKET_URL must be only the server's origin (https://host[:port]), with no path, query or credentials.";
  }
  if (production && PLAIN_PROTOCOLS.has(parsed.protocol) && !LOOPBACK_HOSTS.has(parsed.hostname)) {
    return "VITE_SOCKET_URL must use https:// in production builds so signaling runs over an encrypted connection.";
  }
  return null;
};
