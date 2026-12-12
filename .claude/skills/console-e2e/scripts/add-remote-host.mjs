#!/usr/bin/env node
/**
 * Store an owned remote Console's one-time link on another owned home Console.
 * Never prints the link or any token. Does not disable TLS checks.
 *
 *   node add-remote-host.mjs <remote-run-dir> <home-run-dir>
 */
import fs from "node:fs";
import { isolatedLock } from "./isolated-lock.mjs";
import path from "node:path";

function fail(message) {
  process.stderr.write(`add-remote-host: ${message}\n`);
  process.exit(1);
}

const dir = fs.realpathSync(process.argv[2]);
isolatedLock(path.join(dir, "console"));
const { port } = isolatedLock(path.join(process.argv[3], "console"));
const home = `http://127.0.0.1:${port}`;
const linkPath = path.join(dir, "link.txt");
let linkReal;
try {
  linkReal = fs.realpathSync(linkPath);
} catch {
  fail("link.txt is not readable");
}
if (linkReal !== dir && !linkReal.startsWith(dir + path.sep)) fail("refusing a link.txt outside the e2e dir");
let link;
try {
  link = fs.readFileSync(linkReal, "utf8").trim();
} catch {
  fail("link.txt is not readable");
}
if (!link) fail("link.txt is empty");

let res;
try {
  res = await fetch(`${home}/api/v1/remote-hosts`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: home },
    body: JSON.stringify({ link }),
  });
} catch {
  fail("home request failed");
}
const body = await res.json().catch(() => ({}));
const picked = body && typeof body === "object" ? body : {};
const host = picked.host && typeof picked.host === "object" ? picked.host : {};
const error = typeof picked.error === "string" && picked.error.length <= 80 && !picked.error.includes(link) ? picked.error : (picked.error == null ? null : "refused");
console.log(JSON.stringify({
  status: res.status,
  id: picked.id ?? host.id ?? null,
  label: picked.label ?? host.label ?? null,
  origin: picked.origin ?? host.origin ?? null,
  error,
}));
if (!res.ok) process.exitCode = 1;
