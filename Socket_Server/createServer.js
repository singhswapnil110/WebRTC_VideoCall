const http = require("http");
const express = require("express");
const { Server: SocketIO } = require("socket.io");
const path = require("path");
const { SOCKET_EVENTS, CAPTION_LIMITS } = require("./socketEvents");
const { isAllowedOrigin, toOrigin } = require("./origins");

const MAX_MESSAGE_LENGTH = 4000;
// PeerJS ids are 36-character UUIDs.
const MAX_USER_ID_LENGTH = 64;
// Each hand change is broadcast to the whole room.
const HAND_CHANGE_INTERVAL_MS = 500;
// Rejected origins are logged so a missing deploy-preview entry is diagnosable:
// each origin once per window, and at most this many per window so junk Origin
// headers cannot flood the log or grow the set.
const MAX_LOGGED_REJECTIONS = 100;
const REJECTION_LOG_WINDOW_MS = 10 * 60 * 1000;
const MAX_LOGGED_ORIGIN_LENGTH = 200;

// The header is attacker-controlled, so everything outside printable ASCII is escaped.
const printable = (value) =>
  JSON.stringify(value).replace(/[^\x20-\x7e]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);

// Browsers omit Origin on no-cors requests such as <script src>, but label
// them with Sec-Fetch-Site. Command-line and native clients send neither header.
const isCrossSiteBrowserRequest = (headers) => {
  const site = headers["sec-fetch-site"];
  return site !== undefined && site !== "same-origin" && site !== "none";
};

const isValidRoomID = (roomID) => typeof roomID === "string" && roomID.length > 0 && roomID.length <= 64;

// Identity is stamped from the socket on relay, so only content is validated.
const isValidCaptionContent = (caption) => {
  if (!caption || typeof caption !== "object") return false;
  if (
    typeof caption.captionId !== "string" ||
    caption.captionId.length === 0 ||
    caption.captionId.length > CAPTION_LIMITS.MAX_ID_LENGTH
  ) {
    return false;
  }
  if (
    typeof caption.text !== "string" ||
    caption.text.trim().length === 0 ||
    caption.text.length > CAPTION_LIMITS.MAX_TEXT_LENGTH
  ) {
    return false;
  }
  return typeof caption.isFinal === "boolean";
};

// `allowedOrigins` is the parsed form from origins.js. Nothing listens until the
// caller calls server.listen, so tests can boot one per case.
const createServer = ({ allowedOrigins }) => {
  const app = express();
  const server = http.createServer(app);

  const loggedRejections = new Set();
  let rejectionWindowStart = 0;
  const noteRejectedOrigin = (rawOrigin) => {
    const now = Date.now();
    if (now - rejectionWindowStart >= REJECTION_LOG_WINDOW_MS) {
      loggedRejections.clear();
      rejectionWindowStart = now;
    }
    const origin = rawOrigin.slice(0, MAX_LOGGED_ORIGIN_LENGTH);
    if (loggedRejections.has(origin) || loggedRejections.size >= MAX_LOGGED_REJECTIONS) return;
    loggedRejections.add(origin);
    // "null" and malformed values cannot be listed, so do not suggest it.
    const hint = toOrigin(rawOrigin) ? "add it to ALLOWED_ORIGINS if it is yours" : "it is not an origin that can be listed in ALLOWED_ORIGINS";
    console.warn(`Rejected signaling handshake from origin ${printable(origin)}; ${hint}.`);
    if (loggedRejections.size === MAX_LOGGED_REJECTIONS) {
      console.warn(`Not logging further rejected origins for up to ${REJECTION_LOG_WINDOW_MS / 60000} minutes.`);
    }
  };

  const io = new SocketIO(server, {
    cors: { origin: (origin, callback) => callback(null, isAllowedOrigin(origin, allowedOrigins)) },
    // CORS headers only stop browsers reading polling responses; WebSocket
    // upgrades ignore them, so the origin is checked on every handshake.
    // Requests that carry a session id skip this hook, so a page must never be
    // able to read a session id it was not allowed to open.
    allowRequest: (req, callback) => {
      // JSONP polling exists so a <script> tag, which sends no Origin, can read
      // the handshake from any site. The app's client never uses it.
      if (req._query?.j !== undefined) return callback("jsonp is not supported", false);
      const { origin } = req.headers;
      const allowed = origin ? isAllowedOrigin(origin, allowedOrigins) : !isCrossSiteBrowserRequest(req.headers);
      if (origin && !allowed) noteRejectedOrigin(origin);
      callback(allowed ? null : "origin not allowed", allowed);
    },
  });

  app.use(express.static(path.resolve("./public")));

  const isUserInRoomOnAnotherSocket = (roomID, userID, socketID) => {
    const members = io.sockets.adapter.rooms.get(roomID);
    if (!members || !userID) return false;
    for (const memberID of members) {
      if (memberID !== socketID && io.sockets.sockets.get(memberID)?.data.userID === userID) return true;
    }
    return false;
  };

  // Raised hands: room id -> (user id -> hand). In memory only, like the rooms themselves.
  const roomHands = new Map();

  const lowerHand = (roomID, userID) => {
    const hands = roomHands.get(roomID);
    if (!hands?.delete(userID)) return;
    if (hands.size === 0) roomHands.delete(roomID);
    io.to(roomID).emit(SOCKET_EVENTS.RAISED_HAND_UPDATED, { userID, hand: null });
  };

  io.on("connection", (socket) => {
    socket.on(SOCKET_EVENTS.JOIN_ROOM, ({ roomID, userID, userName }) => {
      if (!isValidRoomID(roomID) || typeof userID !== "string" || userID.length === 0 || userID.length > MAX_USER_ID_LENGTH) return;
      const normalizedUserName = typeof userName === "string" ? userName.trim().slice(0, CAPTION_LIMITS.MAX_NAME_LENGTH) : "";
      socket.join(roomID);
      socket.data.userID = userID;
      socket.data.userName = normalizedUserName;
      socket.to(roomID).emit(SOCKET_EVENTS.USER_JOINED, { userID, userName: normalizedUserName });
      socket.emit(SOCKET_EVENTS.ROOM_HAND_STATE, { hands: Object.fromEntries(roomHands.get(roomID) || []) });
    });

    socket.on(SOCKET_EVENTS.USER_DISCONNECT, ({ roomID }) => {
      if (!isValidRoomID(roomID)) return;
      lowerHand(roomID, socket.data.userID);
      socket.to(roomID).emit(SOCKET_EVENTS.USER_DISCONNECTED, { userID: socket.data.userID });
      socket.leave(roomID);
    });

    socket.on(SOCKET_EVENTS.CHECK_ROOM, ({ roomID }, callback) => {
      if (typeof callback !== "function") return;
      if (!isValidRoomID(roomID)) {
        callback({ count: 0 });
        return;
      }
      const room = io.sockets.adapter.rooms.get(roomID);
      const count = room ? room.size : 0;
      callback({ count });
    });

    socket.on(SOCKET_EVENTS.SEND_MESSAGE, ({ roomID, message }) => {
      if (!isValidRoomID(roomID) || !socket.rooms.has(roomID)) return;
      if (!message || typeof message.text !== "string" || message.text.length === 0 || message.text.length > MAX_MESSAGE_LENGTH) return;
      io.to(roomID).emit(SOCKET_EVENTS.RECEIVE_MESSAGE, message);
    });

    socket.on(SOCKET_EVENTS.SEND_CAPTION, ({ roomID, caption }) => {
      if (!isValidRoomID(roomID) || !socket.rooms.has(roomID)) return;
      if (!isValidCaptionContent(caption)) return;
      // Senders render their own captions locally.
      socket.to(roomID).emit(SOCKET_EVENTS.RECEIVE_CAPTION, {
        captionId: caption.captionId,
        text: caption.text,
        isFinal: caption.isFinal,
        senderId: socket.id,
        senderName: socket.data.userName || "",
      });
    });

    socket.on(SOCKET_EVENTS.SET_RAISED_HAND, ({ roomID, raised } = {}) => {
      const { userID, userName } = socket.data;
      if (!isValidRoomID(roomID) || !socket.rooms.has(roomID) || !userID || typeof raised !== "boolean") return;
      const now = Date.now();
      if (now - (socket.data.lastHandChangeAt || 0) < HAND_CHANGE_INTERVAL_MS) return;
      socket.data.lastHandChangeAt = now;
      if (!raised) {
        lowerHand(roomID, userID);
        return;
      }
      // Identity comes from the socket, as for captions.
      const hand = { userID, userName: userName || "", raised: true, timestamp: now };
      if (!roomHands.has(roomID)) roomHands.set(roomID, new Map());
      roomHands.get(roomID).set(userID, hand);
      io.to(roomID).emit(SOCKET_EVENTS.RAISED_HAND_UPDATED, { userID, hand });
    });

    socket.on("disconnecting", () => {
      const { userID } = socket.data;
      for (const room of socket.rooms) {
        if (room === socket.id) continue;
        // The server can notice a dropped connection only after the client has
        // already reconnected and rejoined; announcing that stale socket would
        // tear down the call that was just restored.
        if (isUserInRoomOnAnotherSocket(room, userID, socket.id)) continue;
        lowerHand(room, userID);
        socket.to(room).emit(SOCKET_EVENTS.USER_DISCONNECTED, { userID });
      }
    });
  });

  return { app, server, io };
};

module.exports = { createServer };
