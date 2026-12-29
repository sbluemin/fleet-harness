#!/usr/bin/env node
/**
 * Native Messaging stdio <-> authenticated local IPC relay for Fleet Chrome.
 * Zero external dependencies so Desktop's bundled Node can execute it directly.
 * Opens no TCP ports: connects only to the Desktop Unix socket or Windows named pipe.
 */
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";

const MAX_MESSAGE_BYTES = 8 * 1024 * 1024;
const MAX_LINE_BYTES = MAX_MESSAGE_BYTES + 1024;

function loadConfig() {
  const configPath = process.env.FLEET_CHROME_IPC_CONFIG
    || path.join(path.dirname(fileURLToPath(import.meta.url)), "ipc-config.json");
  const raw = fs.readFileSync(configPath, "utf8");
  const cfg = JSON.parse(raw);
  if (!cfg || typeof cfg.ipcPath !== "string" || typeof cfg.token !== "string" || !cfg.ipcPath || !cfg.token) {
    throw new Error("invalid_ipc_config");
  }
  return cfg;
}

function sendToChrome(obj) {
  const body = Buffer.from(JSON.stringify(obj), "utf8");
  if (body.length > MAX_MESSAGE_BYTES) return;
  const header = Buffer.alloc(4);
  header.writeUInt32LE(body.length, 0);
  process.stdout.write(header);
  process.stdout.write(body);
}

function main() {
  let cfg;
  try {
    cfg = loadConfig();
  } catch {
    process.exit(1);
  }

  const origin = process.argv.slice(2).find((a) => a.startsWith("chrome-extension://")) || "";
  const socket = net.createConnection(cfg.ipcPath);
  let sockReady = false;
  let sockBuf = "";
  const pendingFromChrome = [];

  socket.on("connect", () => {
    sockReady = true;
    socket.write(JSON.stringify({ type: "relay_auth", token: cfg.token, origin }) + "\n");
    while (pendingFromChrome.length > 0) {
      socket.write(pendingFromChrome.shift() + "\n");
    }
  });

  socket.setEncoding("utf8");
  socket.on("data", (chunk) => {
    sockBuf += chunk;
    if (sockBuf.length > MAX_LINE_BYTES * 2) {
      socket.destroy();
      process.exit(1);
    }
    let idx;
    while ((idx = sockBuf.indexOf("\n")) !== -1) {
      const line = sockBuf.slice(0, idx);
      sockBuf = sockBuf.slice(idx + 1);
      if (!line.trim()) continue;
      if (Buffer.byteLength(line, "utf8") > MAX_LINE_BYTES) continue;
      try {
        const msg = JSON.parse(line);
        sendToChrome(msg);
      } catch {
        // Ignore malformed frames from peer.
      }
    }
  });

  socket.on("close", () => {
    process.exit(0);
  });

  socket.on("error", () => {
    process.exit(0);
  });

  // Fill the header, then its bounded body, without copying earlier chunks again.
  const header = Buffer.alloc(4);
  let target = header;
  let filled = 0;
  process.stdin.on("data", (chunk) => {
    let offset = 0;
    while (offset < chunk.length) {
      const copied = chunk.copy(target, filled, offset);
      offset += copied;
      filled += copied;
      if (filled < target.length) return;
      filled = 0;
      if (target === header) {
        const len = header.readUInt32LE(0);
        if (len > MAX_MESSAGE_BYTES) {
          socket.destroy();
          process.exit(1);
        }
        target = Buffer.alloc(len);
        if (len > 0) continue;
      }
      const body = target.toString("utf8");
      target = header;
      if (sockReady && !socket.destroyed) {
        socket.write(body + "\n");
      } else if (pendingFromChrome.length < 64) {
        pendingFromChrome.push(body);
      }
    }
  });

  process.stdin.on("end", () => {
    socket.destroy();
    process.exit(0);
  });

  process.stdout.on("error", () => {
    socket.destroy();
    process.exit(0);
  });
}

main();
