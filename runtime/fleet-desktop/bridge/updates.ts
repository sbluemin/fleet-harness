/**
 * `updates` 도메인 브리지 동작·푸시 주제 목록과 순수 인자 검증.
 *
 * - Node·DOM·Electron을 가져오지 않는다.
 * - 모든 동작은 화면 문서(`role: "main"`)에서만 허용되며, 떼어낸 브라우저 창에서는 거절된다.
 */

import type { BridgeEventSpec } from "./shell.js";
import { defineAction, validateEmptyObject } from "./definitions.js";

export type BridgeAppUpdateState =
  | { readonly phase: "idle" }
  | { readonly phase: "available"; readonly version: string }
  | { readonly phase: "downloading"; readonly version: string; readonly progress: number | null }
  | { readonly phase: "ready"; readonly version: string }
  | { readonly phase: "failed"; readonly reason: string };

export const UPDATES_BRIDGE_ACTIONS = {
  check: defineAction<"updates.check", Record<string, never>, { readonly ok: true }>({
    name: "updates.check",
    budget: { capacity: 4, refillPerSecond: 0.25 },
    detachedAllowed: false,
    validate: validateEmptyObject,
  }),
  download: defineAction<"updates.download", Record<string, never>, { readonly ok: true }>({
    name: "updates.download",
    budget: { capacity: 3, refillPerSecond: 0.2 },
    detachedAllowed: false,
    validate: validateEmptyObject,
  }),
  install: defineAction<"updates.install", Record<string, never>, { readonly ok: true }>({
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
