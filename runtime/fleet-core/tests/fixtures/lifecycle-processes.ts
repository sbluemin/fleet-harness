import { spawnSync } from "node:child_process";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import { REAPER_DRAIN_MAX_MS } from "@fleet-console/lifecycle";

export function processStartTime(pid: number): string | null {
  if (process.platform === "win32") return windowsProcesses().get(pid)?.startedAt ?? null;
  // The C locale keeps lstart in the one format Date.parse reads.
  const result = spawnSync("ps", ["-o", "lstart=", "-p", String(pid)], { encoding: "utf8", env: { ...process.env, LC_ALL: "C" } });
  return result.status === 0 && result.stdout.trim() ? result.stdout.trim() : null;
}

/**
 * One CIM snapshot, reused for the synchronous lookups in a single survivors pass. The next pass is a fresh read, so a
 * process that exits between polls is not still "the same start time".
 */
let windowsProcessSnapshot: { readonly at: number; readonly rows: Map<number, { readonly ppid: number; readonly startedAt: string; readonly name: string }> } | null = null;

function windowsProcesses(): Map<number, { readonly ppid: number; readonly startedAt: string; readonly name: string }> {
  const now = Date.now();
  if (windowsProcessSnapshot && now - windowsProcessSnapshot.at < 50) return windowsProcessSnapshot.rows;
  const script = [
    "Get-CimInstance Win32_Process | ForEach-Object {",
    "  if ($null -eq $_.CreationDate) { return }",
    "  '{0}|{1}|{2}|{3}' -f $_.ProcessId, $_.ParentProcessId, $_.CreationDate.ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ss.fffZ'), ($_.Name -replace '[|]', '_')",
    "}",
  ].join(" ");
  const result = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], { encoding: "utf8", windowsHide: true, timeout: 20_000 });
  const rows = new Map<number, { readonly ppid: number; readonly startedAt: string; readonly name: string }>();
  if (result.status === 0) {
    for (const line of result.stdout.split(/\r?\n/)) {
      const [pid, ppid, startedAt, name] = line.split("|");
      if (!pid || !ppid || !startedAt) continue;
      rows.set(Number(pid), { ppid: Number(ppid), startedAt, name: name ?? "" });
    }
  }
  windowsProcessSnapshot = { at: now, rows };
  return rows;
}

/** Every live descendant of `pid` now, whatever started it (agents, their MCP children, PTYs, helpers). */
export function listDescendants(pid: number, observe?: (pid: number) => void): Array<{ readonly pid: number; readonly startedAt: string; readonly command: string }> {
  if (process.platform === "win32") {
    const table = windowsProcesses();
    const found: number[] = [];
    const queue = [pid];
    while (queue.length > 0) {
      const parent = queue.shift()!;
      for (const [child, row] of table) {
        if (row.ppid === parent && !found.includes(child)) {
          found.push(child);
          queue.push(child);
        }
      }
    }
    const rootStarted = table.get(pid)?.startedAt;
    return found.flatMap((child) => {
      const row = table.get(child);
      // A process that started before this one cannot be a child we created. This drops system processes whose
      // parent id collides with something in the walk.
      if (!row || (rootStarted !== undefined && row.startedAt < rootStarted)) return [];
      observe?.(child);
      return [{ pid: child, startedAt: row.startedAt, command: row.name }];
    });
  }
  const table = spawnSync("ps", ["-A", "-o", "pid=,ppid="], { encoding: "utf8" }).stdout.trim().split("\n").map((line) => line.trim().split(/\s+/).map(Number));
  const found: number[] = [];
  const queue = [pid];
  while (queue.length > 0) {
    const parent = queue.shift()!;
    for (const [child, ppid] of table) {
      if (child !== undefined && ppid === parent && !found.includes(child)) {
        found.push(child);
        queue.push(child);
      }
    }
  }
  return found.flatMap((child) => {
    const startedAt = processStartTime(child);
    if (startedAt === null) return [];
    observe?.(child);
    return [{ pid: child, startedAt, command: path.basename(commandOf(child).trim().split(/\s+/)[0] ?? "") }];
  });
}

export function commandOf(pid: number): string {
  if (process.platform === "win32") return windowsProcesses().get(pid)?.name ?? "";
  const result = spawnSync("ps", ["-o", "command=", "-p", String(pid)], { encoding: "utf8" });
  return result.status === 0 ? result.stdout : "";
}

// The detached reaper checks the exit record after serve exits. Capture it before it loses
// its parent so removing that record cannot make it publish an external ending during rmSync.
export class ConsoleHelpers {
  private readonly helpers = new Map<number, string>();

  capture(consolePid: number): number {
    const children = listDescendants(consolePid);
    for (const { pid, startedAt } of children) this.helpers.set(pid, startedAt);
    return children.length;
  }

  async drain(): Promise<void> {
    const deadline = Date.now() + REAPER_DRAIN_MAX_MS + 1_000;
    for (const [pid, startedAt] of this.helpers) {
      while (processStartTime(pid) === startedAt) {
        if (Date.now() >= deadline) throw new Error(`Console helper ${pid} still running after shutdown`);
        await delay(25);
      }
    }
    this.helpers.clear();
  }
}
