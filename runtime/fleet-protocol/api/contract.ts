// Versioned API contract. See docs/arch-transition-contract.md, section 5.
// Within a major the contract only grows; removing a path or field, or changing its meaning, raises the major (section 5 names two exceptions).

/**
 * Version 2.0 requires the chat-only WebSocket.
 * Version 2.1 adds the unified console events WebSocket (`/api/v1/events/ticket`, `/api/v1/events/ws`).
 * Version 2.2 adds target-owned updates (`console-update-v1`).
 * Version 2.3 adds the fleet's one sidebar placement for paired devices (`/api/v1/fleet-sidebar`).
 * Discovery stays at the same URL across majors.
 */
export const API_CONTRACT_MAJOR = 2;
export const API_CONTRACT_MINOR = 3;
export const OBJECTIVE_DESCRIPTIONS_CAPABILITY = "objective-descriptions-v1" as const;
export const CONSOLE_UPDATE_CAPABILITY = "console-update-v1" as const;

/** Path of the endpoint that answers `ApiContractInfo`. */
export const API_CONTRACT_PATH = "/api/v1/contract";

export interface ApiContractInfo {
  readonly contract: { readonly major: number; readonly minor: number };
  /** `id` is stable across restarts and port changes. It is never a routing key. */
  readonly server: { readonly id: string; readonly version: string };
  readonly capabilities: readonly string[];
}

export type ApiContractCompatibility = "compatible" | "update-server" | "update-screen";

/** How a screen that needs at least `requiredMinor` of this major stands against what a server answered. A null answer means the server predates the endpoint. */
export function judgeApiContract(answer: ApiContractInfo | null, requiredMinor: number): ApiContractCompatibility {
  if (answer === null) return "update-server";
  if (answer.contract.major > API_CONTRACT_MAJOR) return "update-screen";
  if (answer.contract.major < API_CONTRACT_MAJOR) return "update-server";
  return answer.contract.minor >= requiredMinor ? "compatible" : "update-server";
}
