// ─── WebSocket setup ──────────────────────────────────────────────────────────
const socket = new WebSocket(`ws://${location.host}`);

const chatBox      = document.getElementById("chatBox");
const messageInput = document.getElementById("messageInput");
const usernameInput = document.getElementById("username");
const onlineList   = document.getElementById("onlineList");
const onlineCount  = document.getElementById("onlineCount");
const typingBanner = document.getElementById("typingBanner");
const emptyState   = document.getElementById("emptyState");

// Track which messages we've already sent a read receipt for
const readSent = new Set();
// Map msgId → DOM element (for updating read receipts live)
const msgElements = new Map();
// Who is currently typing
const typingUsers = new Set();
// Typing debounce timer
let typingTimer = null;
let joined = false;

// ─── Intersection Observer for read receipts ──────────────────────────────────
const readObserver = new IntersectionObserver((entries) => {
  entries.forEach((entry) => {
    if (entry.isIntersecting) {
      const msgId = entry.target.dataset.msgId;
      if (msgId && !readSent.has(msgId)) {
        readSent.add(msgId);
        send({ type: "read", msgId });
        readObserver.unobserve(entry.target);
      }
    }
  });
}, { threshold: 0.6 });

// ─── Helpers ──────────────────────────────────────────────────────────────────
function send(obj) {
  if (socket.readyState === WebSocket.OPEN) {
    socket.send(JSON.stringify(obj));
  }
}

function escapeHTML(str) {
  return String(str)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;")
    .replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function getMyName() {
  return usernameInput.value.trim();
}

function scrollBottom() {
  chatBox.scrollTop = chatBox.scrollHeight;
}

// ─── Render a chat message ────────────────────────────────────────────────────
function renderMessage(data, prepend = false) {
  if (emptyState) emptyState.style.display = "none";

  const isMe = data.username === getMyName();
  const colorClass = stringToColor(data.username);

  const div = document.createElement("div");
  div.className = `message ${colorClass}${isMe ? " me" : ""}`;
  div.dataset.msgId = data.id;

  // Build read receipt badge (empty initially for non-own messages)
  const readBadge = isMe
    ? `<div class="read-badge" id="read-${data.id}"></div>`
    : "";

  div.innerHTML = `
    <div class="uname">${escapeHTML(data.username)}</div>
    <div class="bbl">${escapeHTML(data.text)}</div>
    <div class="msg-footer">
      <span class="ts">${data.time}</span>
      ${readBadge}
    </div>
  `;

  if (prepend) {
    chatBox.insertBefore(div, chatBox.firstChild);
  } else {
    chatBox.appendChild(div);
    scrollBottom();
  }

  msgElements.set(data.id, div);

  // Observe for read receipt (only for others' messages)
  if (!isMe) {
    readObserver.observe(div);
  }
}

// ─── Update read receipt display ──────────────────────────────────────────────
function updateReadBadge(msgId, readers) {
  const el = document.getElementById(`read-${msgId}`);
  if (!el) return;
  const myName = getMyName();
  const others = readers.filter((r) => r !== myName);
  if (others.length === 0) {
    el.innerHTML = `<span class="receipt sent" title="Sent">✓</span>`;
  } else if (others.length === 1) {
    el.innerHTML = `<span class="receipt read" title="Read by ${others[0]}">✓✓ <span class="reader-name">${escapeHTML(others[0])}</span></span>`;
  } else {
    el.innerHTML = `<span class="receipt read" title="Read by ${others.join(", ")}">✓✓ <span class="reader-name">${others.length}</span></span>`;
  }
}

// ─── Typing banner ────────────────────────────────────────────────────────────
function updateTypingBanner() {
  const myName = getMyName();
  const others = [...typingUsers].filter((u) => u !== myName);
  if (others.length === 0) {
    typingBanner.style.display = "none";
    typingBanner.textContent = "";
  } else if (others.length === 1) {
    typingBanner.style.display = "flex";
    typingBanner.textContent = `${others[0]} is typing…`;
  } else {
    typingBanner.style.display = "flex";
    typingBanner.textContent = `${others.join(", ")} are typing…`;
  }
}

// ─── Online list ──────────────────────────────────────────────────────────────
function renderOnline(members) {
  onlineCount.textContent = members.length;
  onlineList.innerHTML = members
    .map((u) => `<div class="online-member ${stringToColor(u)}"><span class="online-dot"></span>${escapeHTML(u)}</div>`)
    .join("");
}

// ─── Color cycling by username ────────────────────────────────────────────────
const COLOR_CLASSES = ["c1", "c2", "c3", "c4", "c5"];
const colorCache = {};
let colorIdx = 0;

function stringToColor(name) {
  if (!colorCache[name]) {
    colorCache[name] = COLOR_CLASSES[colorIdx++ % COLOR_CLASSES.length];
  }
  return colorCache[name];
}

// ─── Socket events ────────────────────────────────────────────────────────────
socket.onopen = () => {
  console.log("WebSocket connected");
};

socket.onclose = () => {
  console.log("WebSocket closed");
};

socket.onerror = (err) => {
  console.error("WebSocket error:", err);
};

socket.onmessage = (event) => {
  const data = JSON.parse(event.data);

  switch (data.type) {

    case "history":
      data.messages.forEach((msg) => renderMessage(msg, false));
      break;

    case "online_snapshot":
      renderOnline(data.online);
      break;

    case "message":
      renderMessage(data);
      break;

    case "typing":
      if (data.event === "start") {
        typingUsers.add(data.username);
      } else {
        typingUsers.delete(data.username);
      }
      updateTypingBanner();
      break;

    case "presence":
      renderOnline(data.online);
      break;

    case "read":
      updateReadBadge(data.msgId, data.readers);
      break;
  }
};

// ─── Send message ─────────────────────────────────────────────────────────────
function sendMessage() {
  if (socket.readyState !== WebSocket.OPEN) {
    alert("Not connected to server.");
    return;
  }

  const username = usernameInput.value.trim();
  const text     = messageInput.value.trim();

  if (!username || !text) return;

  // Auto-join on first send
  if (!joined) {
    send({ type: "join", username });
    joined = true;
  }

  send({ type: "message", text });
  messageInput.value = "";
  stopTyping();
}

// ─── Typing detection ─────────────────────────────────────────────────────────
function startTyping() {
  const username = usernameInput.value.trim();
  if (!username || !joined) return;
  send({ type: "typing_start" });

  clearTimeout(typingTimer);
  typingTimer = setTimeout(stopTyping, 3000);
}

function stopTyping() {
  clearTimeout(typingTimer);
  send({ type: "typing_stop" });
}

// ─── Username field: join on blur ──────────────────────────────────────────────
usernameInput.addEventListener("blur", () => {
  const username = usernameInput.value.trim();
  if (username && !joined && socket.readyState === WebSocket.OPEN) {
    send({ type: "join", username });
    joined = true;
  }
});

// ─── Input listeners ──────────────────────────────────────────────────────────
messageInput.addEventListener("input", startTyping);

messageInput.addEventListener("keypress", (e) => {
  if (e.key === "Enter") sendMessage();
});