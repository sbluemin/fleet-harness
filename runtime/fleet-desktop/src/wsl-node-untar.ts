/**
 * Unpacks the Node runtime inside a WSL distribution with that Node itself, never with the distribution's `tar`.
 *
 * A distribution's tar is not dependable there: Ubuntu 26.04's GNU tar opens every nested entry through
 * `openat2(RESOLVE_BENEATH)` and gives up on the ENOSYS a WSL 1 kernel returns. So every distribution takes the same
 * path: Windows `tar.exe` hands in `bin/node` alone, and that binary runs {@link WSL_NODE_UNTAR_SOURCE} over the plain
 * tar stream of the rest. The distribution needs nothing beyond the `sh`, `cat`, `chmod`, and `mkdir` Desktop already
 * uses.
 *
 * The script is CommonJS text, not a module of this bundle, because it runs on the Node it is installing. Usage:
 * `node <script> <destination>` with the stream on stdin. It drops each entry's first path component (the archive's
 * top directory, as `--strip-components=1`), creates directories, regular files with their mode, symbolic links, and
 * hard links, refuses absolute or `..` paths, and fails on a stream that ends before the end-of-archive block.
 */
export const WSL_NODE_UNTAR_SOURCE = String.raw`"use strict";
const fs = require("node:fs");
const path = require("node:path");
const destination = path.resolve(process.argv[2]);
const fail = (message) => { process.stderr.write("untar: " + message + "\n"); process.exit(1); };
const text = (block, offset, length) => { const field = block.subarray(offset, offset + length); const end = field.indexOf(0); return field.subarray(0, end < 0 ? length : end).toString("utf8"); };
const octal = (block, offset, length) => { const value = text(block, offset, length).trim(); return value ? parseInt(value, 8) : 0; };
const place = (name) => {
  if (name.startsWith("/")) fail("absolute path " + name);
  const parts = name.split("/").filter((part) => part !== "" && part !== ".");
  if (parts.includes("..")) fail("path escapes the destination " + name);
  parts.shift();
  return parts.length > 0 ? path.join(destination, ...parts) : null;
};
const replace = (target) => { fs.mkdirSync(path.dirname(target), { recursive: true }); fs.rmSync(target, { force: true }); };
let pending = Buffer.alloc(0);
let entry = null;
let pax = {};
let longName = null;
let longLink = null;
let ended = false;
let count = 0;
function begin(block) {
  if (block.every((byte) => byte === 0)) { ended = true; return; }
  if (ended) fail("data after the end-of-archive block");
  const type = block[156] === 0 ? "0" : String.fromCharCode(block[156]);
  const prefix = text(block, 257, 6).startsWith("ustar") ? text(block, 345, 155) : "";
  const name = pax.path ?? longName ?? (prefix ? prefix + "/" : "") + text(block, 0, 100);
  const link = pax.linkpath ?? longLink ?? text(block, 157, 100);
  const size = pax.size !== undefined ? Number(pax.size) : octal(block, 124, 12);
  const mode = octal(block, 100, 8) & 0o777;
  if (type === "x" || type === "g" || type === "L" || type === "K") { entry = { type, size, left: size, chunks: [] }; return; }
  pax = {}; longName = null; longLink = null;
  const target = place(name);
  entry = { type, size, left: size, fd: null };
  if (target === null) return;
  count++;
  if (type === "5") { fs.mkdirSync(target, { recursive: true }); fs.chmodSync(target, mode || 0o755); }
  else if (type === "2") { replace(target); fs.symlinkSync(link, target); }
  else if (type === "1") { const from = place(link); if (from === null) fail("hard link to the top directory " + name); replace(target); fs.linkSync(from, target); }
  else if (type === "0" || type === "7") { replace(target); entry.fd = fs.openSync(target, "w", mode || 0o644); fs.fchmodSync(entry.fd, mode || 0o644); }
}
function finish() {
  if (entry.fd !== null && entry.fd !== undefined) fs.closeSync(entry.fd);
  if (entry.chunks) {
    const data = Buffer.concat(entry.chunks);
    if (entry.type === "L") longName = text(data, 0, data.length);
    else if (entry.type === "K") longLink = text(data, 0, data.length);
    else if (entry.type === "x") {
      for (let offset = 0; offset < data.length;) {
        const space = data.indexOf(32, offset);
        const length = space < 0 ? 0 : parseInt(data.subarray(offset, space).toString("utf8"), 10);
        if (!(length > 0)) fail("malformed pax header");
        const record = data.subarray(space + 1, offset + length - 1).toString("utf8");
        const equals = record.indexOf("=");
        pax[record.slice(0, equals)] = record.slice(equals + 1);
        offset += length;
      }
    }
  }
  entry = { padding: (512 - (entry.size % 512)) % 512 };
}
function consume() {
  for (;;) {
    if (entry === null) {
      if (pending.length < 512) return;
      const block = pending.subarray(0, 512);
      pending = pending.subarray(512);
      begin(block);
      if (entry !== null && entry.left === 0) finish();
    } else if (entry.padding !== undefined) {
      if (pending.length < entry.padding) return;
      pending = pending.subarray(entry.padding);
      entry = null;
    } else {
      if (pending.length === 0) return;
      const piece = pending.subarray(0, Math.min(entry.left, pending.length));
      pending = pending.subarray(piece.length);
      entry.left -= piece.length;
      if (entry.fd !== null && entry.fd !== undefined) fs.writeSync(entry.fd, piece);
      else if (entry.chunks) entry.chunks.push(piece);
      if (entry.left === 0) finish();
    }
  }
}
fs.mkdirSync(destination, { recursive: true });
process.stdin.on("data", (chunk) => {
  try { pending = pending.length > 0 ? Buffer.concat([pending, chunk]) : chunk; consume(); } catch (error) { fail(String(error && error.message || error)); }
});
process.stdin.on("end", () => {
  if (!ended || entry !== null) fail("the archive stream ended early");
  process.stdout.write("untarred " + count + "\n");
});
`;
