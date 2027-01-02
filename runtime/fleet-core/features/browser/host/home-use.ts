import fs from "node:fs";
import type http from "node:http";
import os from "node:os";

import { writeAtomicSync } from "@fleet-console/infra";
import type { FleetChromeResult } from "@fleet-console/protocol/desktop";
import { isTunnelPort, parseHomeUseReport, type HomeTunnel, type HomeUseReport } from "@fleet-console/protocol/desktop/home-use";

import { runWithTabReuse } from "./chrome-tab-reuse.js";
import { BrowserPolicyError } from "./service.js";
import { remoteBrowserCopy, SSH_DEV_SERVER, type RemoteBrowserServer, type RemoteMachine, type RemoteNote } from "./remote-copy.js";

export interface HomeUseDeps {
  /** Kept on disk: after a restart without its Desktop, this Console still has to tell "turned off" from "disconnected". */
  readonly file: string;
  /** How its Desktop reaches this Console, as the Desktop said when it started it. Null on the home computer. */
  readonly via: HomeUseReport["via"] | null;
  readonly isManagingDesktop: (req: http.IncomingMessage) => boolean;
  readonly readJsonBody: <T>(req: http.IncomingMessage) => Promise<T | null>;
  readonly writeJson: (res: http.ServerResponse, status: number, body: unknown) => void;
  readonly onChange: () => void;
  readonly log: (message: string) => void;
}

/** What this Console may use of the home computer, as its Desktop last said. */
export function createHomeUse(deps: HomeUseDeps) {
  let report: HomeUseReport | null = null;
  try { report = parseHomeUseReport(JSON.parse(fs.readFileSync(deps.file, "utf8"))); } catch { /* Never reported, or unreadable. The Desktop says it again when it connects. */ }
  const name = os.hostname().replace(/\.local$/iu, "").replace(/[\u0000-\u001f\u007f]/gu, "").trim().slice(0, 200) || null;

  return {
    /** Null on the home computer. Before the first report only the place is known; an older Desktop never reports and opens its browsers all the same. */
    machine: (): RemoteMachine | null => report ? { use: report, name, reported: true }
      : deps.via && { use: { via: deps.via, home: null, machine: null, browser: true, chrome: true, tunnel: false }, name, reported: false },
    async handleReport(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
      if (!deps.isManagingDesktop(req)) return deps.writeJson(res, 404, { error: "not_found" });
      if (req.method !== "PUT") return deps.writeJson(res, 405, { error: "method_not_allowed" });
      const next = parseHomeUseReport(await deps.readJsonBody<unknown>(req));
      if (!next) return deps.writeJson(res, 400, { error: "invalid_request" });
      const text = JSON.stringify(next);
      if (text !== JSON.stringify(report)) {
        report = next;
        try { writeAtomicSync(deps.file, `${text}\n`); } catch (error) { deps.log(`home use could not be saved: ${error instanceof Error ? error.message : String(error)}`); }
        deps.onChange();
      }
      deps.writeJson(res, 200, { ok: true });
    },
  };
}

/** The refusal to answer with before a browser of the home computer is touched, or null when the call may go on. */
export function remoteRefusal(server: RemoteBrowserServer, machine: RemoteMachine | null, connected: boolean): (Required<RemoteNote> & { readonly error: string }) | null {
  if (!machine) return null;
  const chrome = server === "fleet-chrome";
  if (!(chrome ? machine.use.chrome : machine.use.browser)) {
    return { error: chrome ? "chrome_disabled_for_machine" : "browser_disabled_for_machine", ...remoteBrowserCopy(server, machine).disabled };
  }
  return connected ? null : { error: "home_desktop_disconnected", ...remoteBrowserCopy(server, machine).disconnected };
}

export function remoteInstructions(server: RemoteBrowserServer, base: string, machine: RemoteMachine | null): string {
  return machine ? `${base}\n${remoteBrowserCopy(server, machine).suffix}` : base;
}

/** What `tabs_context` adds on an SSH machine, so an agent knows where localhost leads before it opens a server. */
export function tunnelNote(machine: RemoteMachine | null): RemoteNote | null {
  return machine?.use.via === "ssh" ? SSH_DEV_SERVER[machine.use.tunnel ? "on" : "off"] : null;
}

export class TunnelFailedError extends BrowserPolicyError {
  constructor(readonly port: number) { super("ssh_tunnel_failed", SSH_DEV_SERVER.failed(port).message.en); }
}

/** An address as the home computer has to open it. `tunnel`: whether it leads here through one, and whether that is new, so that a page already open there is another server's. */
export interface OpenedAddress { readonly url: string; readonly note: RemoteNote | null; readonly tunnel: "new" | "open" | null; }

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]", "0.0.0.0"]);

/**
 * Turns an address an SSH machine asks for into the one to open. With the tunnel on, localhost means this machine: its
 * port is forwarded first, and when that fails nothing is opened, because the home computer's own server would answer.
 */
export async function openDevServer(raw: string, machine: RemoteMachine | null, open: (port: number) => Promise<unknown>): Promise<OpenedAddress> {
  const url = machine?.use.via === "ssh" && /^\s*https?:\/\//iu.test(raw) ? URL.parse(raw.trim()) : null;
  if (!machine || !url || !LOOPBACK.has(url.hostname)) return { url: raw, note: null, tunnel: null };
  if (!machine.use.tunnel) return { url: raw, note: SSH_DEV_SERVER.homeLocal, tunnel: null };
  const port = Number(url.port) || (url.protocol === "https:" ? 443 : 80);
  const tunnel = await open(port).catch(() => null) as Partial<HomeTunnel> | null;
  if (!isTunnelPort(tunnel?.port) || !isTunnelPort(tunnel.remote)) throw new TunnelFailedError(port);
  if (url.hostname === "0.0.0.0") url.hostname = "localhost";
  url.port = String(tunnel.port);
  return { url: url.href, note: tunnel.port === tunnel.remote ? SSH_DEV_SERVER.forwarded : SSH_DEV_SERVER.remapped(tunnel.remote, url.href), tunnel: tunnel.fresh === true ? "new" : "open" };
}

type ChromeInput = Record<string, unknown>;
type ChromeRun = (action: string, input: ChromeInput) => Promise<FleetChromeResult>;
interface ChromeStep { readonly name: string; readonly input: ChromeInput }
const record = (value: unknown): Record<string, unknown> | null => value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;

/** {@link openDevServer} for a Chrome command, where a batch can open several addresses. `explain` adds each note to the answer of its step. */
export async function openDevServers(machine: RemoteMachine | null, action: string, input: ChromeInput, open: (port: number) => Promise<unknown>) {
  const batch = action === "browser_batch";
  const steps: ChromeStep[] = batch ? [...input.actions as readonly ChromeStep[]] : [{ name: action, input }];
  const notes: (RemoteNote | null)[] = [];
  /** The tunnelled addresses this command opens. */
  const tunnelled: { readonly url: string; readonly fresh: boolean }[] = [];
  if (machine) for (const [index, step] of steps.entries()) {
    const opening = (step.name === "navigate" || step.name === "tabs_create") && typeof step.input.url === "string";
    const opened = opening ? await openDevServer(step.input.url as string, machine, open) : null;
    if (opened) steps[index] = { ...step, input: { ...step.input, url: opened.url } };
    notes[index] = opened ? opened.note : step.name === "tabs_context" ? tunnelNote(machine) : null;
    if (opened?.tunnel) tunnelled.push({ url: opened.url, fresh: opened.tunnel === "new" });
  }
  const noted = (value: unknown, note: RemoteNote | null | undefined, language: "en" | "ko"): unknown => {
    const answer = note ? record(value) : null;
    return answer && note ? { ...answer, ...spoken(note, language) } : value;
  };
  return {
    input: batch ? { ...input, actions: steps } : steps[0]!.input,
    tunnelled,
    explain(value: unknown, language: "en" | "ko"): unknown {
      if (!batch) return noted(value, notes[0], language);
      const answer = record(value);
      if (!answer || !Array.isArray(answer.results)) return value;
      return { ...answer, results: (answer.results as readonly unknown[]).map((entry, index) => {
        const result = record(entry);
        return result && !result.error ? { ...result, value: noted(result.value, notes[index], language) } : entry;
      }) };
    },
  };
}

/** A batch would continue a tab whose page may be from before the tunnel. */
export const STALE_TUNNEL_TAB: Required<RemoteNote> & { readonly error: string } = {
  error: "tunnel_tab_stale",
  agentInstruction: "A tab at this address may still show the home server. No batch action ran. Open the remote URL in a new tab with tabs_create, or navigate there outside browser_batch, before acting.",
  message: {
    en: "A tab already open at this address may still show the home machine's server, so nothing was done in it.",
    ko: "이 주소로 이미 열린 탭이 홈 머신의 서버를 보여 주고 있을 수 있어 아무 작업도 하지 않았습니다.",
  },
};

/**
 * Chrome continues a tab that is already at an address instead of loading it again. A tab from before the tunnel still
 * shows the home computer's own server there. Navigating such a tab loads it again, and no other tab is touched: what a
 * person typed in one stays, and the selection stays where it is. Tabs are forgotten when this Console restarts.
 */
export function createTunnelTabs() {
  /** Tabs known to show this machine's server, by origin. */
  const loaded = new Map<string, Set<string>>();
  const trust = (url: string, value: unknown, tab: unknown = null): void => {
    const answer = record(value);
    const id = answer?.tabId ?? tab;
    // A page dialog holds the load back, and Chrome answers without an error.
    if (typeof id !== "string" || !answer || answer.dialog !== undefined) return;
    const { origin } = new URL(url);
    loaded.set(origin, (loaded.get(origin) ?? new Set()).add(id));
  };
  return async (run: ChromeRun, action: string, input: ChromeInput, tunnelled: readonly { readonly url: string; readonly fresh: boolean }[]): Promise<FleetChromeResult> => {
    for (const { url, fresh } of tunnelled) if (fresh) loaded.delete(new URL(url).origin);
    const batch = action === "browser_batch";
    const steps = batch ? input.actions as readonly ChromeStep[] : [{ name: action, input }];
    const leadsHere = (url: unknown): url is string => tunnelled.some((entry) => entry.url === url);
    const navigates = steps.filter((step) => step.name === "navigate" && leadsHere(step.input.url));
    let target: unknown = null;
    if (navigates.length > 0) {
      const listing = await run("tabs_context", {});
      if (listing.error) return listing;
      const { tabs, currentTabId } = record(listing.value) ?? {};
      target = input.tabId ?? currentTabId ?? null;
      const stale = new Map<unknown, string>();
      for (const tab of (Array.isArray(tabs) ? tabs : []).map(record)) {
        const url = typeof tab?.url === "string" ? URL.parse(tab.url) : null;
        if (url && navigates.some((step) => step.input.url === url.href) && !loaded.get(url.origin)?.has(String(tab!.id))) stale.set(tab!.id, url.href);
      }
      // Without a tabId, what an earlier step selects decides which tab the navigation continues.
      if (batch && navigates.some(({ input: { tabId, url } }) => tabId ? stale.has(tabId) : [...stale.values()].includes(url as string))) return { error: STALE_TUNNEL_TAB.error };
      if (!batch && (stale.has(target) || (target === null && stale.size > 0))) {
        const { url, tabId: _tab, ...rest } = input;
        const result = target === null ? await run("tabs_create", { url, ...rest }) : await run("navigate", { tabId: target, url: "reload", ...rest });
        if (!result.error) trust(url as string, result.value, target);
        return result;
      }
    }
    const result = await runWithTabReuse(run, action, input);
    if (result.error) return result;
    if (!batch) { if (leadsHere(input.url)) trust(input.url, result.value, target); return result; }
    const results = record(result.value)?.results;
    for (const [index, entry] of (Array.isArray(results) ? results : []).entries()) {
      const url = steps[index]?.input.url;
      if (leadsHere(url)) trust(url, record(entry)?.value, steps[index]!.input.tabId);
    }
    return result;
  };
}

export function tunnelRefusal({ port }: TunnelFailedError): Required<RemoteNote> & { readonly error: string } {
  return { error: "ssh_tunnel_failed", ...SSH_DEV_SERVER.failed(port) };
}

/** The note as it stands in a tool's answer. */
export function spoken(note: RemoteNote | null, language: "en" | "ko"): Readonly<Record<string, string>> {
  return note ? { agentInstruction: note.agentInstruction, ...(note.message ? { message: note.message[language] } : {}) } : {};
}

/** A refusal in the shape both servers answer with. */
export function remoteRefusalResult(refusal: Required<RemoteNote> & { readonly error: string }, language: "en" | "ko") {
  const { error } = refusal;
  return { content: [{ type: "text" as const, text: JSON.stringify({ error, reason: error, retryable: false, ...spoken(refusal, language) }) }], isError: true };
}
