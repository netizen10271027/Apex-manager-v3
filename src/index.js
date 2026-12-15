const JSON_HEADERS = {
  "content-type": "application/json; charset=utf-8",
  "cache-control": "no-store"
};

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === "/api/login" && request.method === "POST") {
      try {
        const { username, password } = await request.json();
        const users = JSON.parse(env.USERS_JSON || "{}");
        if (typeof username !== "string" || typeof password !== "string" ||
            typeof users[username] !== "string" || users[username] !== password) {
          return json({ error: "نام کاربری یا رمز عبور اشتباه است." }, 401);
        }
        if (!env.SESSION_SECRET || env.SESSION_SECRET.length < 32) {
          return json({ error: "Secret ورود تنظیم نشده یا کوتاه است." }, 500);
        }
        const token = await createToken(username, env.SESSION_SECRET);
        return json({ token, username });
      } catch {
        return json({ error: "تنظیمات ورود یا درخواست نامعتبر است." }, 400);
      }
    }

    if (url.pathname === "/api/ws") {
      if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
        return new Response("WebSocket required", { status: 426 });
      }
      const username = await verifyToken(url.searchParams.get("token") || "", env.SESSION_SECRET);
      if (!username) return new Response("Unauthorized", { status: 401 });

      const room = (url.searchParams.get("room") || "main")
        .replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 40) || "main";
      const id = env.CHAT_ROOMS.idFromName(room);
      const stub = env.CHAT_ROOMS.get(id);
      const headers = new Headers(request.headers);
      headers.set("X-Apex-User", username);
      headers.set("X-Apex-Room", room);
      return stub.fetch(new Request(request, { headers }));
    }

    const JSON_HEADERS = {
  "content-type": "application/json; charset=utf-8",
  "cache-control": "no-store"
};

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === "/api/login" && request.method === "POST") {
      try {
        const { username, password } = await request.json();
        const users = JSON.parse(env.USERS_JSON || "{}");
        if (typeof username !== "string" || typeof password !== "string" ||
            typeof users[username] !== "string" || users[username] !== password) {
          return json({ error: "نام کاربری یا رمز عبور اشتباه است." }, 401);
        }
        if (!env.SESSION_SECRET || env.SESSION_SECRET.length < 32) {
          return json({ error: "Secret ورود تنظیم نشده یا کوتاه است." }, 500);
        }
        const token = await createToken(username, env.SESSION_SECRET);
        return json({ token, username });
      } catch {
        return json({ error: "تنظیمات ورود یا درخواست نامعتبر است." }, 400);
      }
    }

    if (url.pathname === "/api/ws") {
      if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
        return new Response("WebSocket required", { status: 426 });
      }
      const username = await verifyToken(url.searchParams.get("token") || "", env.SESSION_SECRET);
      if (!username) return new Response("Unauthorized", { status: 401 });

      const room = (url.searchParams.get("room") || "main")
        .replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 40) || "main";
      const id = env.CHAT_ROOMS.idFromName(room);
      const stub = env.CHAT_ROOMS.get(id);
      const headers = new Headers(request.headers);
      headers.set("X-Apex-User", username);
      headers.set("X-Apex-Room", room);
      return stub.fetch(new Request(request, { headers }));
    }

    return env.ASSETS.fetch(request);
  }
};

export class ChatRoom {
  constructor(state, env) {
    this.state = state;
    this.env = env;
    this.sockets = new Set();
  }

  async fetch(request) {
    const username = request.headers.get("X-Apex-User");
    if (!username) return new Response("Unauthorized", { status: 401 });
    const current = this.activeUsers();
    if (!current.includes(username) && current.length >= 7) {
      return new Response("Room is full (maximum 7 participants)", { status: 403 });
    }

    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];
    server.accept();
    server.serializeAttachment({ username });
    this.sockets.add(server);

    server.addEventListener("message", event => this.onMessage(server, event.data));
    const remove = () => {
      this.sockets.delete(server);
      this.broadcastUsers();
    };
    server.addEventListener("close", remove);
    server.addEventListener("error", remove);
    this.broadcastUsers();

    return new Response(null, { status: 101, webSocket: client });
  }

  activeUsers() {
    return [...new Set([...this.sockets].map(socket => {
      try { return socket.deserializeAttachment()?.username; }
      catch { return null; }
    }).filter(Boolean))];
  }

  send(socket, payload) {
    try { socket.send(JSON.stringify(payload)); return true; }
    catch { this.sockets.delete(socket); return false; }
  }

  broadcast(payload, except = null) {
    for (const socket of this.sockets) {
      if (socket !== except) this.send(socket, payload);
    }
  }

  broadcastUsers() {
    this.broadcast({ type: "users", users: this.activeUsers() });
  }

  onMessage(socket, raw) {
    if (typeof raw !== "string" || raw.length > 1_000_000) return;
    let message;
    try { message = JSON.parse(raw); } catch { return; }
    let username;
    try { username = socket.deserializeAttachment()?.username; } catch { return; }
    if (!username || !message || typeof message.type !== "string") return;

    if (message.type === "chat" && typeof message.text === "string") {
      const text = message.text.trim().slice(0, 2000);
      if (text) this.broadcast({ type: "chat", from: username, text, at: Date.now() });
      return;
    }

    if (message.type === "signal" && typeof message.to === "string" &&
        message.data && typeof message.data === "object") {
      const target = [...this.sockets].find(s => {
        try { return s.deserializeAttachment()?.username === message.to; }
        catch { return false; }
      });
      if (target && target !== socket) {
        this.send(target, { type: "signal", from: username, data: message.data });
      }
      return;
    }

    if (message.type === "board" && message.data &&
        JSON.stringify(message.data).length < 5000) {
      this.broadcast({ type: "board", from: username, data: message.data }, socket);
      return;
    }

    if (message.type === "board-clear") {
      this.broadcast({ type: "board-clear", from: username }, socket);
      return;
    }

    if (message.type === "file" && typeof message.name === "string" &&
        typeof message.data === "string" && message.data.length <= 900_000) {
      this.broadcast({
        type: "file", from: username,
        name: message.name.slice(0, 120),
        mime: String(message.mime || "application/octet-stream").slice(0, 100),
        data: message.data
      }, socket);
    }
  }
}

async function createToken(username, secret) {
  const payload = btoa(unescape(encodeURIComponent(JSON.stringify({
    sub: username, exp: Math.floor(Date.now() / 1000) + 60 * 60 * 12
  })))).replace(/=/g, "");
  const signature = await hmac(payload, secret);
  return `${payload}.${signature}`;
}

async function verifyToken(token, secret) {
  try {
    if (!secret || typeof token !== "string") return null;
    const [payload, signature] = token.split(".");
    if (!payload || !signature) return null;
    const expected = await hmac(payload, secret);
    if (!constantTimeEqual(signature, expected)) return null;
    const data = JSON.parse(decodeURIComponent(escape(atob(payload))));
    if (!data.sub || data.exp < Math.floor(Date.now() / 1000)) return null;
    return data.sub;
  } catch { return null; }
}

async function hmac(value, secret) {
  const key = await crypto.subtle.importKey(
    "raw", new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"]
  );
  const signed = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(value));
  return btoa(String.fromCharCode(...new Uint8Array(signed)))
    .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function constantTimeEqual(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: JSON_HEADERS });
}

export class ChatRoom {
  constructor(state, env) {
    this.state = state;
    this.env = env;
    this.sockets = new Set();
  }

  async fetch(request) {
    const username = request.headers.get("X-Apex-User");
    if (!username) return new Response("Unauthorized", { status: 401 });
    const current = this.activeUsers();
    if (!current.includes(username) && current.length >= 7) {
      return new Response("Room is full (maximum 7 participants)", { status: 403 });
    }

    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];
    server.accept();
    server.serializeAttachment({ username });
    this.sockets.add(server);

    server.addEventListener("message", event => this.onMessage(server, event.data));
    const remove = () => {
      this.sockets.delete(server);
      this.broadcastUsers();
    };
    server.addEventListener("close", remove);
    server.addEventListener("error", remove);
    this.broadcastUsers();

    return new Response(null, { status: 101, webSocket: client });
  }

  activeUsers() {
    return [...new Set([...this.sockets].map(socket => {
      try { return socket.deserializeAttachment()?.username; }
      catch { return null; }
    }).filter(Boolean))];
  }

  send(socket, payload) {
    try { socket.send(JSON.stringify(payload)); return true; }
    catch { this.sockets.delete(socket); return false; }
  }

  broadcast(payload, except = null) {
    for (const socket of this.sockets) {
      if (socket !== except) this.send(socket, payload);
    }
  }

  broadcastUsers() {
    this.broadcast({ type: "users", users: this.activeUsers() });
  }

  onMessage(socket, raw) {
    if (typeof raw !== "string" || raw.length > 1_000_000) return;
    let message;
    try { message = JSON.parse(raw); } catch { return; }
    let username;
    try { username = socket.deserializeAttachment()?.username; } catch { return; }
    if (!username || !message || typeof message.type !== "string") return;

    if (message.type === "chat" && typeof message.text === "string") {
      const text = message.text.trim().slice(0, 2000);
      if (text) this.broadcast({ type: "chat", from: username, text, at: Date.now() });
      return;
    }

    if (message.type === "signal" && typeof message.to === "string" &&
        message.data && typeof message.data === "object") {
      const target = [...this.sockets].find(s => {
        try { return s.deserializeAttachment()?.username === message.to; }
        catch { return false; }
      });
      if (target && target !== socket) {
        this.send(target, { type: "signal", from: username, data: message.data });
      }
      return;
    }

    if (message.type === "board" && message.data &&
        JSON.stringify(message.data).length < 5000) {
      this.broadcast({ type: "board", from: username, data: message.data }, socket);
      return;
    }

    if (message.type === "board-clear") {
      this.broadcast({ type: "board-clear", from: username }, socket);
      return;
    }

    if (message.type === "file" && typeof message.name === "string" &&
        typeof message.data === "string" && message.data.length <= 900_000) {
      this.broadcast({
        type: "file", from: username,
        name: message.name.slice(0, 120),
        mime: String(message.mime || "application/octet-stream").slice(0, 100),
        data: message.data
      }, socket);
    }
  }
}

async function createToken(username, secret) {
  const payload = btoa(unescape(encodeURIComponent(JSON.stringify({
    sub: username, exp: Math.floor(Date.now() / 1000) + 60 * 60 * 12
  })))).replace(/=/g, "");
  const signature = await hmac(payload, secret);
  return `${payload}.${signature}`;
}

async function verifyToken(token, secret) {
  try {
    if (!secret || typeof token !== "string") return null;
    const [payload, signature] = token.split(".");
    if (!payload || !signature) return null;
    const expected = await hmac(payload, secret);
    if (!constantTimeEqual(signature, expected)) return null;
    const data = JSON.parse(decodeURIComponent(escape(atob(payload))));
    if (!data.sub || data.exp < Math.floor(Date.now() / 1000)) return null;
    return data.sub;
  } catch { return null; }
}

async function hmac(value, secret) {
  const key = await crypto.subtle.importKey(
    "raw", new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"]
  );
  const signed = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(value));
  return btoa(String.fromCharCode(...new Uint8Array(signed)))
    .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function constantTimeEqual(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: JSON_HEADERS });
}
