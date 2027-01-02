/**
 * What an SSH or WSL machine may use of the computer whose Desktop manages it. The person decides it for each machine in
 * Manage machines, and a machine nobody decided about uses nothing. Desktop enforces it: an engine is only opened to a
 * machine that may use it. It reports the choice to the machine's Core, so an agent there can tell "turned off" from
 * "disconnected" and knows that its browser runs on another computer.
 *
 * No Node built-ins: the screen imports this too.
 */
export const HOME_USES = ["browser", "chrome", "tunnel"] as const;
export type HomeUseKind = (typeof HOME_USES)[number];
export type HomeUse = { readonly [kind in HomeUseKind]: boolean };
export const HOME_USE_OFF: HomeUse = { browser: false, chrome: false, tunnel: false };

/** The managing Desktop reports to a machine's Core here with PUT. Loopback listener and lock token only. */
export const DESKTOP_HOME_USE_PATH = "/api/v1/desktop/home-use";

export interface HomeUseReport extends HomeUse {
  /** How this machine is reached. A WSL distribution has no tunnel: Windows itself usually forwards its localhost. */
  readonly via: "ssh" | "wsl";
  /** The name of the computer the browsers run on, where it has one. */
  readonly home: string | null;
  /** What the person calls this machine in Manage machines. */
  readonly machine: string | null;
}

/** A method of the browser channel and an action of the Chrome channel: reach `port` of this machine's localhost from the home computer. */
export const DESKTOP_HOME_TUNNEL = "Fleet.homeTunnel";
export const FLEET_CHROME_TUNNEL = "tunnel";
/** The port of the home computer's localhost that now leads there. It differs when the home computer already used the same one. */
export interface HomeTunnel {
  readonly port: number;
  /** The machine's port it leads to. Not the requested one when that was the home-side port of a tunnel, as in an address opened again. */
  readonly remote: number;
  /** This request opened it. */
  readonly fresh: boolean;
}

const MAX_NAME = 200;

export function isHomeUseKind(value: unknown): value is HomeUseKind {
  return HOME_USES.includes(value as HomeUseKind);
}

/** Reads a stored choice. Anything unreadable is off. */
export function readHomeUse(value: unknown): HomeUse {
  const entry = value && typeof value === "object" ? value as Record<string, unknown> : {};
  return { browser: entry.browser === true, chrome: entry.chrome === true, tunnel: entry.tunnel === true };
}

/** Copies the known fields and nothing else. Null when one is malformed. */
export function parseHomeUseReport(value: unknown): HomeUseReport | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const { via, home, machine, browser, chrome, tunnel } = value as Record<string, unknown>;
  if (via !== "ssh" && via !== "wsl") return null;
  if (!isName(home) || !isName(machine)) return null;
  if (typeof browser !== "boolean" || typeof chrome !== "boolean" || typeof tunnel !== "boolean") return null;
  return { via, home, machine, browser, chrome, tunnel };
}

function isName(value: unknown): value is string | null {
  return value === null || (typeof value === "string" && value.length > 0 && value.length <= MAX_NAME && !/[\u0000-\u001f\u007f]/u.test(value));
}

export function isTunnelPort(value: unknown): value is number {
  return Number.isInteger(value) && (value as number) >= 1 && (value as number) <= 65535;
}
