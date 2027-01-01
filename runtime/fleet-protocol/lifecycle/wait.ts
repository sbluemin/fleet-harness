import { CONSOLE_START_TIMEOUT_MS, EXTERNAL_ESCALATION_MS } from "./budgets.js";
import { UPDATE_WORKER_PREFLIGHT_MS } from "./update.js";

/**
 * A wait a person can see (docs/console-lifecycle-contract.md, "Waits a person watches").
 * The actor that is in the wait names it. The sentence comes only from describeConsoleLifecycleWait.
 */
export type ConsoleLifecycleWait =
  | "update-preflight"
  | "owner-starting"
  | "owner-stopping"
  | "stop-ladder"
  | "spawned-starting";

const LIFECYCLE_WAITS: readonly ConsoleLifecycleWait[] = [
  "update-preflight",
  "owner-starting",
  "owner-stopping",
  "stop-ladder",
  "spawned-starting",
];

/** A recorded wait as a reader sees it. Null when nothing was recorded or the value is not one of these; never a guess. */
export function parseConsoleLifecycleWait(value: unknown): ConsoleLifecycleWait | null {
  if (typeof value !== "string") return null;
  return LIFECYCLE_WAITS.includes(value as ConsoleLifecycleWait) ? value as ConsoleLifecycleWait : null;
}

const isKoreanLocale = (locale?: string | null): boolean =>
  typeof locale === "string" && locale.trim().toLowerCase().startsWith("ko");

const seconds = (ms: number, ko: boolean): string => `${Math.round(ms / 1_000)}${ko ? "초" : "s"}`;

/** The shared, path-free sentence for a wait a person is sitting through. Budgets are read from the contract, not restated. */
export function describeConsoleLifecycleWait(wait: ConsoleLifecycleWait, locale?: string | null): string {
  const ko = isKoreanLocale(locale);
  switch (wait) {
    case "update-preflight":
      return ko
        ? `Fleet Console이 실행 중인 상태로 업데이트를 받아 확인하고 있습니다. 확인이 끝나기 전에는 멈추지 않으며, ${seconds(UPDATE_WORKER_PREFLIGHT_MS, true)}가 지나면 업데이트를 중단하고 아무것도 설치하지 않습니다.`
        : `Fleet Console is fetching and checking the update while it keeps running. Nothing is stopped until the update worker finishes its checks; if they take longer than ${seconds(UPDATE_WORKER_PREFLIGHT_MS, false)}, the update ends there and installs nothing.`;
    case "owner-starting":
      return ko
        ? `잠금을 쥔 Fleet Console이 아직 시작하고 있습니다. 시작하는 동안에는 신호를 보내지 않고 최대 ${seconds(CONSOLE_START_TIMEOUT_MS, true)}까지 기다립니다.`
        : `The Fleet Console holding the Console lock is still starting. It is not signalled while it starts; this waits up to ${seconds(CONSOLE_START_TIMEOUT_MS, false)} for it to finish.`;
    case "owner-stopping":
      return ko
        ? `이전 Fleet Console이 연결을 닫고 아직 종료 중입니다. 잠금을 놓을 때까지 최대 ${seconds(EXTERNAL_ESCALATION_MS, true)}까지 기다립니다.`
        : `The previous Fleet Console closed its listener and is still shutting down. Nothing starts beside it; this waits up to ${seconds(EXTERNAL_ESCALATION_MS, false)} for it to release the Console lock.`;
    case "stop-ladder":
      return ko
        ? `Fleet Console이 종료되기를 최대 ${seconds(EXTERNAL_ESCALATION_MS, true)}까지 기다리는 중입니다.`
        : `Waiting up to ${seconds(EXTERNAL_ESCALATION_MS, false)} for Fleet Console to finish shutting down.`;
    case "spawned-starting":
      return ko
        ? `Fleet Console을 시작하고 있습니다. 응답할 때까지 최대 ${seconds(CONSOLE_START_TIMEOUT_MS, true)}까지 기다립니다.`
        : `Fleet Console is starting. This waits up to ${seconds(CONSOLE_START_TIMEOUT_MS, false)} for it to answer.`;
  }
}
