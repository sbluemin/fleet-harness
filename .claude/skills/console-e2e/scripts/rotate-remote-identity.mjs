#!/usr/bin/env node
/**
 * Rotate one owned isolated Console's remote identity so a stored fingerprint goes stale.
 * Never prints the lock token or a full fingerprint. Does not disable TLS checks.
 *
 *   node rotate-remote-identity.mjs <absolute-e2e-dir>
 *
 * Stdout is one JSON line {at,rotate,listenerBefore,listenerAfter,fingerprintBefore,
 * fingerprintAfter,devices}. `rotate` is the helper status, not an untrusted-row or
 * recovery proof. Exit 1 on refusal or a non-2xx.
 */
import { isolatedLock } from "./isolated-lock.mjs";
import path from "node:path";

function fail(message) {
  process.stderr.write(`rotate-remote-identity: ${message}\n`);
  process.exit(1);
}

const lock = isolatedLock(path.join(process.argv[2], "console"));
const { port } = lock;
const origin = `http://127.0.0.1:${port}`;

const call = async (url, init = {}) => {
  const headers = { Origin: origin, "Content-Type": "application/json", ...(init.headers ?? {}) };
  let res;
  try {
    res = await fetch(url, { ...init, headers });
  } catch {
    fail("request failed");
  }
  if (res.status === 401 || res.status === 403) {
    try {
      res = await fetch(url, { ...init, headers: { ...headers, Authorization: `Bearer ${lock.token}` } });
    } catch {
      fail("request failed");
    }
  }
  return res;
};

const readJson = async (res) => res.json().catch(() => ({}));
const before = await readJson(await call(`${origin}/api/v1/access-links`));
const rotated = await call(`${origin}/api/v1/remote-identity/rotations`, { method: "POST", body: "{}" });
const after = await readJson(await call(`${origin}/api/v1/access-links`));
const fp = (value) => {
  const fingerprint = value?.listener?.fingerprint ?? value?.fingerprint ?? value?.identity?.fingerprint ?? null;
  return typeof fingerprint === "string" && fingerprint.length > 0 ? `${fingerprint.slice(0, 8)}…` : null;
};
console.log(JSON.stringify({
  at: new Date().toISOString(),
  rotate: rotated.status,
  listenerBefore: before?.listener?.origin ?? null,
  listenerAfter: after?.listener?.origin ?? null,
  fingerprintBefore: fp(before),
  fingerprintAfter: fp(after),
  devices: Array.isArray(after?.devices) ? after.devices.length : 0,
}));
if (!rotated.ok) process.exitCode = 1;
