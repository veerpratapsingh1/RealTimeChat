const express  = require("express");
const http     = require("http");
const WebSocket = require("ws");
const { randomUUID } = require("crypto"); // built-in Node — no extra packages

const app    = express();
app.use(express.static(__dirname));
const server = http.createServer(app);
const wss    = new WebSocket.Server({ server });

// ─── In-memory state (replaces Redis) ────────────────────────────────────────
const onlineUsers = new Set();          // Set<username>
const msgHistory  = [];                 // Array of message objects (max 50)
const typingUsers = new Set();          // Set<username> currently typing
const typingTimers = new Map();         // username → clearTimeout handle
const msgReaders  = new Map();          // msgId → Set<username>

// ─── Broadcast to every open socket ──────────────────────────────────────────
function broadcast(payload, excludeWs = null) {
  const raw = JSON.stringify(payload);
  wss.clients.forEach((ws) => {
    if (ws !== excludeWs && ws.readyState === WebSocket.OPEN) {
      ws.send(raw);
    }
  });
}

// ─── Online presence ──────────────────────────────────────────────────────────
function userJoin(username) {
  onlineUsers.add(username);
  broadcast({ type: "presence", event: "join", username, online: [...onlineUsers] });
}

function userLeave(username) {
  onlineUsers.delete(username);
  clearTyping(username);
  broadcast({ type: "presence", event: "leave", username, online: [...onlineUsers] });
}

// ─── Typing indicators ────────────────────────────────────────────────────────
// Auto-clear after 4 s in case client disconnects without sending typing_stop
const TYPING_TTL = 4000;

function setTyping(username) {
  if (!typingUsers.has(username)) {
    typingUsers.add(username);
    broadcast({ type: "typing", event: "start", username });
  }
  // Reset auto-clear timer on every ping
  clearTimeout(typingTimers.get(username));
  typingTimers.set(username, setTimeout(() => clearTyping(username), TYPING_TTL));
}

function clearTyping(username) {
  clearTimeout(typingTimers.get(username));
  typingTimers.delete(username);
  if (typingUsers.has(username)) {
    typingUsers.delete(username);
    broadcast({ type: "typing", event: "stop", username });
  }
}

// ─── Message history ──────────────────────────────────────────────────────────
function saveMessage(msg) {
  msgHistory.push(msg);
  if (msgHistory.length > 50) msgHistory.shift();
}

// ─── Read receipts ────────────────────────────────────────────────────────────
function markRead(msgId, username) {
  if (!msgReaders.has(msgId)) msgReaders.set(msgId, new Set());
  const readers = msgReaders.get(msgId);
  if (!readers.has(username)) {
    readers.add(username);
    broadcast({ type: "read", msgId, readers: [...readers] });
  }
}

// ─── WebSocket connection ──────────────────────────────────────────────────────
wss.on("connection", (ws) => {
  let username = null;

  // Send history + current online list to this client only
  ws.send(JSON.stringify({ type: "history", messages: msgHistory }));
  ws.send(JSON.stringify({ type: "online_snapshot", online: [...onlineUsers] }));

  ws.on("message", (raw) => {
    let msg;
    try { msg = JSON.parse(raw.toString()); } catch (_) { return; }

    // ── Join ──────────────────────────────────────────────────────────────────
    if (msg.type === "join") {
      username = msg.username;
      userJoin(username);
      return;
    }

    // ── Typing ────────────────────────────────────────────────────────────────
    if (msg.type === "typing_start") { if (username) setTyping(username); return; }
    if (msg.type === "typing_stop")  { if (username) clearTyping(username); return; }

    // ── Read receipt ──────────────────────────────────────────────────────────
    if (msg.type === "read" && msg.msgId && username) {
      markRead(msg.msgId, username);
      return;
    }

    // ── Chat message ──────────────────────────────────────────────────────────
    if (msg.type === "message" && username && msg.text?.trim()) {
      clearTyping(username);

      const payload = {
        type:     "message",
        id:       randomUUID(),
        username,
        text:     msg.text.trim(),
        time:     new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
      };

      saveMessage(payload);
      broadcast(payload); // send to everyone including sender
    }
  });

  ws.on("close", () => {
    if (username) userLeave(username);
  });

  ws.on("error", (err) => console.error("WS error:", err.message));
});

// ─── Start ────────────────────────────────────────────────────────────────────
server.listen(3000, () => {
  console.log("Server running → http://localhost:3000");
});