const $ = id => document.getElementById(id);
let token = "", username = "", room = "main", socket = null;
let localStream = null, screenStream = null, micEnabled = false, cameraEnabled = false;
const peers = new Map(), pendingIce = new Map(), channels = new Map();
const fileParts = new Map();

async function postJSON(path, data) {
  const response = await fetch(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(data)
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error || "درخواست ناموفق بود.");
  return result;
}

$("loginForm").addEventListener("submit", async event => {
  event.preventDefault();
  $("loginError").textContent = "";
  try {
    const result = await postJSON("/api/login", {
      username: $("username").value.trim(),
      password: $("password").value
    });
    token = result.token;
    username = result.username;
    $("currentUser").textContent = username;
    $("loginView").classList.add("hidden");
    $("appView").classList.remove("hidden");
    connect();
  } catch (error) {
    $("loginError").textContent = error.message;
  }
});

function connect() {
  if (socket) socket.close();
  const scheme = location.protocol === "https:" ? "wss:" : "ws:";
  socket = new WebSocket(`${scheme}//${location.host}/api/ws?room=${encodeURIComponent(room)}&token=${encodeURIComponent(token)}`);
  socket.onopen = () => {
    $("roomName").textContent = room;
    $("connectionStatus").textContent = "متصل به اتاق";
    systemMessage(`به اتاق ${room} وارد شدی.`);
  };
  socket.onmessage = event => {
    let message;
    try { message = JSON.parse(event.data); } catch { return; }
    handleMessage(message);
  };
  socket.onclose = () => $("connectionStatus").textContent = "اتصال قطع شد";
  socket.onerror = () => $("connectionStatus").textContent = "خطا در اتصال";
}

function send(message) {
  if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
}

function systemMessage(text) { addMessage("سیستم", text); }
function addMessage(from, text) {
  const div = document.createElement("div");
  div.className = "message";
  const bold = document.createElement("b");
  bold.textContent = `${from}: `;
  div.append(bold, document.createTextNode(text));
  $("messages").append(div);
  $("messages").scrollTop = $("messages").scrollHeight;
}

function handleMessage(message) {
  if (message.type === "users") {
    renderMembers(message.users || []);
    (message.users || []).filter(name => name !== username).forEach(ensurePeer);
    for (const name of peers.keys()) {
      if (!(message.users || []).includes(name)) removePeer(name);
    }
  } else if (message.type === "chat") {
    addMessage(message.from, message.text);
  } else if (message.type === "signal") {
    receiveSignal(message.from, message.data);
  } else if (message.type === "board") {
    drawLine(message.data, false);
  } else if (message.type === "board-clear") {
    clearBoard(false);
  } else if (message.type === "file") {
    receiveFile(message);
  }
}

function renderMembers(users) {
  $("memberCount").textContent = users.length;
  $("members").replaceChildren();
  users.forEach(name => {
    const row = document.createElement("div");
    row.className = "member";
    row.textContent = `${name === username ? "●" : "○"}  ${name}`;
    $("members").append(row);
  });
  $("emptyState").classList.toggle("hidden", users.length > 1);
}

function ensurePeer(name) {
  if (peers.has(name)) return peers.get(name);
  const pc = new RTCPeerConnection({
    iceServers: [
      { urls: "stun:stun.cloudflare.com:3478" },
      { urls: "stun:stun.l.google.com:19302" }
    ]
  });
  peers.set(name, pc);
  if (localStream) localStream.getTracks().forEach(track => pc.addTrack(track, localStream));
  pc.onicecandidate = event => {
    if (event.candidate) send({ type: "signal", to: name, data: { candidate: event.candidate } });
  };
  pc.ontrack = event => attachVideo(name, event.streams[0], false);
  pc.ondatachannel = event => setupChannel(name, event.channel);
  const channel = pc.createDataChannel("apex-files");
  setupChannel(name, channel);
  pc.onnegotiationneeded = async () => {
    if (username.localeCompare(name) < 0) {
      try {
        await pc.setLocalDescription(await pc.createOffer());
        send({ type: "signal", to: name, data: { description: pc.localDescription } });
      } catch (error) { console.error(error); }
    }
  };
  return pc;
}

function setupChannel(name, channel) {
  channels.set(name, channel);
  channel.onmessage = event => {
    try {
      const part = JSON.parse(event.data);
      if (part.type !== "file-part") return;
      const record = fileParts.get(part.id) || { chunks: [], total: part.total, name: part.name, mime: part.mime };
      record.chunks[part.index] = part.chunk;
      fileParts.set(part.id, record);
      if (record.chunks.filter(Boolean).length === record.total) {
        const binary = atob(record.chunks.join(""));
        const bytes = Uint8Array.from(binary, char => char.charCodeAt(0));
        saveFile(record.name, record.mime, new Blob([bytes]));
        fileParts.delete(part.id);
      }
    } catch (error) { console.error(error); }
  };
}

async function receiveSignal(from, data) {
  const pc = ensurePeer(from);
  try {
    if (data.description) {
      await pc.setRemoteDescription(data.description);
      if (data.description.type === "offer") {
        await pc.setLocalDescription(await pc.createAnswer());
        send({ type: "signal", to: from, data: { description: pc.localDescription } });
      }
      const queued = pendingIce.get(from) || [];
      for (const candidate of queued) await pc.addIceCandidate(candidate);
      pendingIce.delete(from);
    }
    if (data.candidate) {
      if (pc.remoteDescription) await pc.addIceCandidate(data.candidate);
      else pendingIce.set(from, [...(pendingIce.get(from) || []), data.candidate]);
    }
  } catch (error) { console.error("WebRTC signaling:", error); }
}

function attachVideo(name, stream, muted) {
  const id = `tile-${encodeURIComponent(name).replace(/%/g, "_")}`;
  let tile = document.getElementById(id);
  if (!tile) {
    tile = document.createElement("div");
    tile.className = "video-tile";
    tile.id = id;
    const video = document.createElement("video");
    video.autoplay = true;
    video.playsInline = true;
    video.muted = !!muted;
    const label = document.createElement("div");
    label.className = "video-name";
    label.textContent = name;
    tile.append(video, label);
    $("videoGrid").append(tile);
  }
  tile.querySelector("video").srcObject = stream;
}

function removePeer(name) {
  peers.get(name)?.close();
  peers.delete(name);
  channels.delete(name);
  const id = `tile-${encodeURIComponent(name).replace(/%/g, "_")}`;
  document.getElementById(id)?.remove();
}

async function getLocalMedia(kind) {
  if (!localStream) localStream = new MediaStream();
  const constraints = kind === "audio" ? { audio: true } : { video: { width: 640, height: 360 } };
  const stream = await navigator.mediaDevices.getUserMedia(constraints);
  for (const track of stream.getTracks()) {
    localStream.addTrack(track);
    for (const pc of peers.values()) {
      const senderExists = pc.getSenders().some(sender => sender.track?.kind === track.kind);
      if (!senderExists) pc.addTrack(track, localStream);
    }
  }
  attachVideo(username, localStream, true);
}

$("micBtn").onclick = async () => {
  try {
    if (!micEnabled) {
      await getLocalMedia("audio");
      micEnabled = true;
    } else {
      localStream?.getAudioTracks().forEach(track => {
        track.stop();
        localStream.removeTrack(track);
      });
      micEnabled = false;
    }
    $("micBtn").textContent = micEnabled ? "🔴 خاموش کردن میکروفون" : "🎙️ میکروفون";
  } catch (error) { alert(`دسترسی میکروفون ممکن نشد: ${error.message}`); }
};

$("cameraBtn").onclick = async () => {
  try {
    if (!cameraEnabled) {
      await getLocalMedia("video");
      cameraEnabled = true;
    } else {
      localStream?.getVideoTracks().forEach(track => {
        track.stop();
        localStream.removeTrack(track);
      });
      cameraEnabled = false;
    }
    $("cameraBtn").textContent = cameraEnabled ? "🔴 خاموش کردن دوربین" : "📷 دوربین";
  } catch (error) { alert(`دسترسی دوربین ممکن نشد: ${error.message}`); }
};

$("screenBtn").onclick = async () => {
  try {
    if (screenStream) {
      screenStream.getTracks().forEach(track => track.stop());
      screenStream = null;
      $("screenBtn").textContent = "🖥️ اشتراک صفحه";
      return;
    }
    screenStream = await navigator.mediaDevices.getDisplayMedia({ video: true });
    const track = screenStream.getVideoTracks()[0];
    for (const pc of peers.values()) {
      const sender = pc.getSenders().find(item => item.track?.kind === "video");
      if (sender) await sender.replaceTrack(track);
      else pc.addTrack(track, screenStream);
    }
    attachVideo(`${username} · صفحه`, screenStream, true);
    track.onended = () => {
      screenStream = null;
      $("screenBtn").textContent = "🖥️ اشتراک صفحه";
    };
    $("screenBtn").textContent = "⏹ توقف اشتراک";
  } catch (error) { alert("اشتراک صفحه شروع نشد یا لغو شد."); }
};

$("chatForm").onsubmit = event => {
  event.preventDefault();
  const text = $("chatInput").value.trim();
  if (text) {
    send({ type: "chat", text });
    $("chatInput").value = "";
  }
};

$("roomForm").onsubmit = event => {
  event.preventDefault();
  const next = $("roomInput").value.trim().replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 40);
  if (!next || next === room) return;
  for (const name of peers.keys()) removePeer(name);
  if (socket) socket.close();
  $("messages").replaceChildren();
  room = next;
  connect();
};

$("logoutBtn").onclick = () => {
  socket?.close();
  for (const name of peers.keys()) removePeer(name);
  localStream?.getTracks().forEach(track => track.stop());
  screenStream?.getTracks().forEach(track => track.stop());
  location.reload();
};

$("whiteboardBtn").onclick = () => {
  $("videoPanel").classList.add("hidden");
  $("boardPanel").classList.remove("hidden");
};
$("backToVideo").onclick = () => {
  $("boardPanel").classList.add("hidden");
  $("videoPanel").classList.remove("hidden");
};

const canvas = $("board");
const context = canvas.getContext("2d");
let drawing = false, previous = null;
function point(event) {
  const rect = canvas.getBoundingClientRect();
  return {
    x: (event.clientX - rect.left) * canvas.width / rect.width,
    y: (event.clientY - rect.top) * canvas.height / rect.height
  };
}
function drawLine(data, broadcast) {
  if (!data?.from || !data?.to) return;
  context.strokeStyle = data.color || "#e11d48";
  context.lineWidth = 5;
  context.lineCap = "round";
  context.beginPath();
  context.moveTo(data.from.x, data.from.y);
  context.lineTo(data.to.x, data.to.y);
  context.stroke();
  if (broadcast) send({ type: "board", data });
}
canvas.onpointerdown = event => {
  drawing = true;
  previous = point(event);
  canvas.setPointerCapture(event.pointerId);
};
canvas.onpointermove = event => {
  if (!drawing) return;
  const next = point(event);
  drawLine({ from: previous, to: next, color: $("boardColor").value }, true);
  previous = next;
};
canvas.onpointerup = canvas.onpointercancel = () => { drawing = false; previous = null; };

function clearBoard(broadcast) {
  context.fillStyle = "#fff";
  context.fillRect(0, 0, canvas.width, canvas.height);
  if (broadcast) send({ type: "board-clear" });
}
clearBoard(false);
$("clearBoard").onclick = () => clearBoard(true);

$("filesBtn").onclick = () => $("fileInput").click();
$("fileInput").onchange = async event => {
  const file = event.target.files[0];
  if (!file) return;
  if (file.size > 650 * 1024) {
    alert("حجم فایل باید کمتر از ۶۵۰ کیلوبایت باشد.");
    event.target.value = "";
    return;
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  send({ type: "file", name: file.name, mime: file.type, data: btoa(binary) });
  saveFile(file.name, file.type, file);
  event.target.value = "";
};

function receiveFile(message) {
  const binary = atob(message.data);
  const bytes = Uint8Array.from(binary, char => char.charCodeAt(0));
  saveFile(message.name, message.mime, new Blob([bytes], { type: message.mime }));
}
function saveFile(name, mime, blob) {
  const link = document.createElement("a");
  link.className = "file-link";
  link.href = URL.createObjectURL(blob);
  link.download = name;
  link.textContent = `${name} — دریافت`;
  $("fileList").prepend(link);
}
