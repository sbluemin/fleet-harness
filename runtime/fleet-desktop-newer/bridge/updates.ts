/**
 * `updates` 도메인 브리지 동작·푸시 주제 목록과 순수 인자 검증.
 *
 * - Node·DOM·Electron을 가져오지 않는다.
 * - 모든 동작은 화면 문서(`role: "main"`)에서만 허용되며, 떼어낸 브라우저 창에서는 거절된다.
 */

import type { BridgeActionSpec, BridgeEventSpec } from "./shell.js";

export type BridgeAppUpdateState =
  | { readonly phase: "idle" }
  | { readonly phase: "available"; readonly version: string }
  | { readonly phase: "downloading"; readonly version: string; readonly progress: number | null }
  | { readonly phase: "ready"; readonly version: string }
  | { readonly phase: "failed"; readonly reason: string };

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function validateEmptyObject(raw: unknown): Record<string, never> | null {
  if (raw === undefined) return {};
  if (!isPlainRecord(raw)) return null;
  return Object.keys(raw).length === 0 ? {} : null;
}

function defineUpdatesAction<TName extends string, TArgs, TResult>(
  spec: Omit<BridgeActionSpec<TName, TArgs, TResult>, "_result">,
): BridgeActionSpec<TName, TArgs, TResult> {
  return spec;
}

export const UPDATES_BRIDGE_ACTIONS = {
  check: defineUpdatesAction<"updates.check", Record<string, never>, { readonly ok: true }>({
    name: "updates.check",
    budget: { capacity: 4, refillPerSecond: 0.25 },
    detachedAllowed: false,
    validate: validateEmptyObject,
  }),
  download: defineUpdatesAction<"updates.download", Record<string, never>, { readonly ok: true }>({
    name: "updates.download",
    budget: { capacity: 3, refillPerSecond: 0.2 },
    detachedAllowed: false,
    validate: validateEmptyObject,
  }),
  install: defineUpdatesAction<"updates.install", Record<string, never>, { readonly ok: true }>({
    name: "updates.install",
    budget: { capacity: 2, refillPerSecond: 0.2 },
    detachedAllowed: false,
    validate: validateEmptyObject,
  }),
} as const;

export const UPDATES_BRIDGE_EVENTS: {
  readonly "updates.stateChanged": BridgeEventSpec<"updates.stateChanged", "updatesStateChanged", BridgeAppUpdateState>;
} = {
  "updates.stateChanged": {
    topic: "updates.stateChanged",
    subscribeMethod: "updatesStateChanged",
    audience: "main",
  },
} as const;
