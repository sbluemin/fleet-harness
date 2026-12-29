import { runCommand, getActiveGroup } from "./tabs.js";

const DEFAULT_HOST_NAME = "com.dotobokuri.fleet.chrome";
const MAX_RESPONSE_BYTES = 8 * 1024 * 1024;
const KEEPALIVE_ALARM = "fleet-chrome-keepalive";
const PROFILE_ID_KEY = "fleetChromeProfileId";

let port = null;
let reconnectTimer = null;
let reconnectAttempt = 0;
let cachedHostName = null;
let identity;

function exceedsResponseLimit(text) {
  // Each UTF-16 code unit contributes 1–3 UTF-8 bytes (4 per surrogate pair).
  // Most replies, including compact frames, fit without allocating a byte copy.
  if (text.length * 3 <= MAX_RESPONSE_BYTES) return false;
  return text.length > MAX_RESPONSE_BYTES || new TextEncoder().encode(text).byteLength > MAX_RESPONSE_BYTES;
}

async function resolveHostName() {
  if (cachedHostName) return cachedHostName;
  try {
    const res = await fetch(chrome.runtime.getURL("fleet-chrome-config.json"));
    if (res.ok) {
      const cfg = await res.json();
      if (typeof cfg?.hostName === "string" && cfg.hostName.length > 0) {
        cachedHostName = cfg.hostName;
        return cachedHostName;
      }
    }
  } catch {
    // Default prod host name when running without a stamped config file.
  }
  cachedHostName = DEFAULT_HOST_NAME;
  return cachedHostName;
}

async function resolveProfileId() {
  const stored = await chrome.storage.local.get(PROFILE_ID_KEY);
  if (typeof stored?.[PROFILE_ID_KEY] === "string" && stored[PROFILE_ID_KEY]) return stored[PROFILE_ID_KEY];
  const created = crypto.randomUUID();
  await chrome.storage.local.set({ [PROFILE_ID_KEY]: created });
  return created;
}

function sendSafe(activePort, message) {
  if (port !== activePort) return;
  try {
    const encoded = JSON.stringify(message);
    if (exceedsResponseLimit(encoded)) {
      if (message && typeof message.id === "string") {
        activePort.postMessage({ type: "response", id: message.id, error: "response_too_large" });
      }
      return;
    }
    activePort.postMessage(message);
  } catch (err) {
    if (message && typeof message.id === "string") {
      try {
        activePort.postMessage({
          type: "response",
          id: message.id,
          error: err instanceof Error ? err.message : String(err),
        });
      } catch {
        // Port closed while replying.
      }
    }
  }
}

function scheduleReconnect() {
  if (reconnectTimer !== null) return;
  const delay = Math.min(200 * 2 ** Math.min(reconnectAttempt++, 5), 5000);
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    void connect();
  }, delay);
}

function readActiveGroup() {
  try {
    const value = typeof getActiveGroup === "function" ? getActiveGroup() : null;
    return typeof value === "string" && value.length > 0 ? value : null;
  } catch {
    return null;
  }
}

async function handleCommand(activePort, msg) {
  const id = typeof msg?.id === "string" ? msg.id : "";
  const cmd = msg?.cmd;
  if (!id || !cmd || typeof cmd !== "object" || typeof cmd.action !== "string") {
    if (id) sendSafe(activePort, { type: "response", id, error: "invalid_command", activeGroup: readActiveGroup() });
    return;
  }
  try {
    const value = await runCommand(cmd);
    sendSafe(activePort, { type: "response", id, value, activeGroup: readActiveGroup() });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    sendSafe(activePort, { type: "response", id, error: message || "command_failed", activeGroup: readActiveGroup() });
  }
}

async function notifyDisconnect() {
  try {
    await runCommand({
      action: "release",
      input: { reason: "disconnected" },
      owner: "*",
      participant: "*",
    });
  } catch {
    // Cleanup on disconnect is best-effort and must not block reconnect.
  }
}

async function connect() {
  if (port) return;
  // onInstalled, onStartup and module evaluation can all race on first boot.
  // Use one durable profile id for the handshake, including after an update.
  identity ??= Promise.all([resolveHostName(), resolveProfileId()]);
  const resolved = await identity.catch(() => null);
  if (!resolved) {
    identity = undefined;
    scheduleReconnect();
    return;
  }
  const [hostName, profileId] = resolved;
  if (port) return;
  let activePort;
  try {
    activePort = chrome.runtime.connectNative(hostName);
  } catch {
    scheduleReconnect();
    return;
  }
  port = activePort;

  activePort.onMessage.addListener((msg) => {
    if (!msg || typeof msg !== "object") return;
    reconnectAttempt = 0;
    if (msg.type === "reload") {
      try {
        chrome.runtime.reload();
      } catch {
        // Ignore reload errors if already tearing down.
      }
      return;
    }
    if (msg.type === "ping") {
      sendSafe(activePort, { type: "pong", id: msg.id });
      return;
    }
    if (msg.type === "command") {
      void handleCommand(activePort, msg);
    }
  });

  activePort.onDisconnect.addListener(() => {
    void chrome.runtime.lastError;
    if (port !== activePort) return;
    port = null;
    void notifyDisconnect();
    scheduleReconnect();
  });

  const manifest = chrome.runtime.getManifest();
  sendSafe(activePort, {
    type: "hello",
    version: typeof manifest?.version === "string" ? manifest.version : "0.0.0",
    profileId,
    origin: chrome.runtime.getURL(""),
    activeGroup: readActiveGroup(),
  });
}

function ensureAlarm() {
  try {
    chrome.alarms.create(KEEPALIVE_ALARM, { periodInMinutes: 0.5 });
  } catch {
    // Ignore if alarms API is unavailable in a restricted context.
  }
}

chrome.runtime.onInstalled.addListener(() => {
  ensureAlarm();
  void connect();
});

chrome.runtime.onStartup.addListener(() => {
  ensureAlarm();
  void connect();
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm?.name === KEEPALIVE_ALARM) {
    if (!port) {
      void connect();
    } else {
      sendSafe(port, { type: "heartbeat", ts: Date.now(), activeGroup: readActiveGroup() });
    }
  }
});

ensureAlarm();
void connect();
