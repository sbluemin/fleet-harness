import type { BridgeActionSpec, BridgeEventAudience, BridgeEventSpec } from "./shell.js";

export function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isFiniteInRange(value: unknown, min: number, max: number): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= min && value <= max;
}

export function validateEmptyObject(raw: unknown): Record<string, never> | null {
  if (raw === undefined) return {};
  if (!isPlainRecord(raw)) return null;
  return Object.keys(raw).length === 0 ? {} : null;
}

export function defineAction<TName extends string, TArgs, TResult>(
  spec: Omit<BridgeActionSpec<TName, TArgs, TResult>, "_result">,
): BridgeActionSpec<TName, TArgs, TResult> {
  return spec;
}

export function defineEvent<TTopic extends string, TSubscribeMethod extends string, TPayload>(
  topic: TTopic,
  subscribeMethod: TSubscribeMethod,
  policy: {
    readonly audience?: BridgeEventAudience;
    readonly windowScoped?: boolean;
    readonly surfaceScoped?: boolean;
  } = {},
): BridgeEventSpec<TTopic, TSubscribeMethod, TPayload> {
  return {
    topic,
    subscribeMethod,
    ...(policy.audience !== undefined ? { audience: policy.audience } : {}),
    ...(policy.windowScoped !== undefined ? { windowScoped: policy.windowScoped } : {}),
    ...(policy.surfaceScoped !== undefined ? { surfaceScoped: policy.surfaceScoped } : {}),
  };
}
