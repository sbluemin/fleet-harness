import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { archiveArguments } from "../src/wsl-host.js";
import { WSL_NODE_UNTAR_SOURCE } from "../src/wsl-node-untar.js";
import { tarStream, type TarEntry } from "./tar-stream.js";

/**
 * The script a WSL distribution's freshly handed-in Node runs to unpack the rest of its own archive, in place of the
 * distribution's tar (WSL 1 cannot run Ubuntu 26.04's GNU tar). It is run here exactly as there: `node script dest`
 * with a plain tar stream on stdin.
 */
describe("WSL Node untar script", () => {
  const roots: string[] = [];
  afterEach(() => { for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true }); });

  function untar(stream: Buffer): { readonly status: number | null; readonly stdout: string; readonly stderr: string; readonly root: string; readonly destination: string } {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "fleet-untar-"));
    roots.push(root);
    const script = path.join(root, "untar.cjs");
    fs.writeFileSync(script, WSL_NODE_UNTAR_SOURCE);
    const destination = path.join(root, "out");
    const ran = spawnSync(process.execPath, [script, destination], { input: stream, encoding: "utf8" });
    return { status: ran.status, stdout: ran.stdout, stderr: ran.stderr, root, destination };
  }

  const top = "node-v22.0.0-linux-x64";
  const deep = `${top}/lib/node_modules/npm/node_modules/${"d".repeat(60)}/${"e".repeat(30)}/index.js`;
  const deeper = `${top}/lib/${"p".repeat(120)}/${"q".repeat(120)}/file.js`;
  const gnu = `${top}/share/${"g".repeat(110)}.md`;
  const posix = process.platform !== "win32";

  it("unpacks every entry spelling below the archive's top directory", () => {
    const entries: TarEntry[] = [
      { name: `${top}/`, type: "dir" },
      { name: `${top}/bin/`, type: "dir" },
      { name: `${top}/bin/node`, mode: 0o755, data: "binary" },
      { name: `${top}/README.md`, data: "readme" },
      { name: `${top}/empty`, data: "" },
      { name: deep, long: "prefix", data: "prefixed" },
      { name: deeper, long: "pax", data: "pax" },
      { name: gnu, long: "gnu", data: "gnu" },
      { name: `${top}/lib/hard.js`, type: "link", link: `${top}/README.md` },
      // Creating a symbolic link on Windows needs a privilege test machines lack; WSL is POSIX.
      ...(posix ? [{ name: `${top}/bin/npm`, type: "symlink" as const, link: "../lib/node_modules/npm/bin/npm-cli.js" }] : []),
    ];
    const result = untar(tarStream(entries, { globalPax: true }));
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
    expect(result.stdout).toBe(`untarred ${entries.length - 1}\n`);
    const at = (name: string) => path.join(result.destination, ...name.split("/").slice(1));
    expect(fs.readFileSync(at(`${top}/bin/node`), "utf8")).toBe("binary");
    expect(fs.readFileSync(at(`${top}/README.md`), "utf8")).toBe("readme");
    expect(fs.readFileSync(at(`${top}/empty`), "utf8")).toBe("");
    expect(fs.readFileSync(at(deep), "utf8")).toBe("prefixed");
    expect(fs.readFileSync(at(deeper), "utf8")).toBe("pax");
    expect(fs.readFileSync(at(gnu), "utf8")).toBe("gnu");
    expect(fs.readFileSync(at(`${top}/lib/hard.js`), "utf8")).toBe("readme");
    // Nothing lands outside the stripped destination, and the top directory itself is not recreated inside it.
    expect(fs.readdirSync(result.root).sort()).toEqual(["out", "untar.cjs"]);
    expect(fs.existsSync(path.join(result.destination, top))).toBe(false);
    if (posix) {
      expect(fs.statSync(at(`${top}/bin/node`)).mode & 0o777).toBe(0o755);
      expect(fs.statSync(at(`${top}/README.md`)).mode & 0o777).toBe(0o644);
      expect(fs.readlinkSync(at(`${top}/bin/npm`))).toBe("../lib/node_modules/npm/bin/npm-cli.js");
    }
  });

  it("refuses an entry that would leave the destination", () => {
    for (const name of [`${top}/../escaped`, "/absolute/file"]) {
      const result = untar(tarStream([{ name, data: "x" }]));
      expect(result.status).not.toBe(0);
      expect(result.stderr).toMatch(/^untar: /u);
      expect(fs.existsSync(path.join(result.root, "escaped"))).toBe(false);
    }
  });

  it("fails on a stream that ends before the end-of-archive block", () => {
    const whole = tarStream([{ name: `${top}/bin/node`, data: "x".repeat(2000) }], { end: false });
    expect(untar(whole).status).not.toBe(0);
    expect(untar(whole.subarray(0, 1024)).stderr).toBe("untar: the archive stream ended early\n");
  });

  it("asks Windows tar for one member's contents, or a plain stream without the excluded member", () => {
    expect(archiveArguments({ archive: "C:\cache\node.tar.xz", member: `${top}/bin/node` })).toEqual(["-xOf", "C:\cache\node.tar.xz", `${top}/bin/node`]);
    expect(archiveArguments({ archive: "C:\cache\node.tar.xz", exclude: `${top}/bin/node` })).toEqual(["-cf", "-", "--exclude", `${top}/bin/node`, "@C:\cache\node.tar.xz"]);
    expect(archiveArguments({ archive: "C:\cache\node.tar.xz" })).toEqual(["-cf", "-", "@C:\cache\node.tar.xz"]);
  });
});
