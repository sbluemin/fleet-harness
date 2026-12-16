import { useCallback, useEffect, useSyncExternalStore } from "react";
import { CLI_AUTH_CHANGED_CHANNEL, type CliAuthProvider, type CliAuthState } from "@fleet-console/protocol/features/models/shared/oauth";
import type { ClientApiCapability } from "@fleet-console/protocol/foundation/infra/src/http/client-ports";
import { subscribeConsoleChannel, subscribeConsoleReconnect } from "../../../core/client/src/integration/objective-records-sse.js";
import { useOptionalActiveServerStore } from "../../../core/client/src/runtime/screen-context.js";
import { registerConnectionSwitchReset } from "../../../core/client/src/runtime/store-classification.js";
import { getLoginStates, resetLogin, subscribeLogins } from "./provider-login.js";
import { refreshAfterCliChange } from "./summary-store.js";

interface Snapshot {
  readonly auth: CliAuthState | null;
  readonly restricted: boolean;
  readonly working: boolean;
  readonly error: "logout" | "changed" | "usage" | "migration" | null;
}

const EMPTY: Snapshot = { auth: null, restricted: false, working: false, error: null };

// 두 화면은 작업 중 표시와 판정을 공유한다. 마지막 화면이 닫히면 이메일을 남기지 않는다.
function createSlot() {
  const listeners = new Set<() => void>();
  const slot = {
    revision: 0,
    snapshot: EMPTY,
    read: () => slot.snapshot,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
        if (!listeners.size && !slot.snapshot.working) slot.clear();
      };
    },
    publish(next: Snapshot) {
      slot.snapshot = listeners.size || next.working ? next : EMPTY;
      for (const listener of listeners) listener();
    },
    clear() {
      slot.revision++;
      slot.publish(EMPTY);
    },
  };
  return slot;
}

const slots = { claude: createSlot(), antigravity: createSlot() };
let serverGeneration = 0;
registerConnectionSwitchReset("quota:cli-auth", () => {
  serverGeneration++;
  for (const slot of Object.values(slots)) slot.clear();
});

function normalizeCliAuth(provider: CliAuthProvider, data: CliAuthState): CliAuthState {
  const email = data.status === "signed_in" && typeof data.email === "string" ? data.email.trim() : "";
  const { email: _ignored, ...rest } = data;
  return email ? { ...rest, provider, email } : { ...rest, provider };
}

async function readAuth(api: ClientApiCapability, provider: CliAuthProvider) {
  const slot = slots[provider];
  if (slot.snapshot.working) return;
  const generation = serverGeneration;
  const revision = ++slot.revision;
  const login = getLoginStates()[provider];
  let auth: CliAuthState = { provider, status: "unknown" };
  let restricted = false;
  try {
    const response = await api.fetch(`quota/${provider}/auth`);
    if (response.ok) {
      const data = await response.json() as CliAuthState;
      if (data?.provider === provider) auth = normalizeCliAuth(provider, data);
    } else restricted = response.status === 403 || response.status === 404;
  } catch (error) {
    // 원격 연결과 이 선택적 경로가 없는 이전 Console은 기존 Claude 로그인만 지원한다.
    const status = (error as { status?: unknown } | null)?.status;
    restricted = status === 403 || status === 404;
  }
  if (generation !== serverGeneration || revision !== slot.revision || login !== getLoginStates()[provider]) return;
  slot.publish({ ...slot.snapshot, auth: restricted ? null : auth, restricted });
  // 수집을 꺼 둔 Claude는 로그인한 뒤에도 한도 상태가 not_connected이다.
  if (login.phase === "signed_in") resetLogin(provider);
}

export function useCliAuth(provider: CliAuthProvider, api: ClientApiCapability | null, selectedId: string | null) {
  const activeServer = useOptionalActiveServerStore();
  const generation = serverGeneration;
  const slot = slots[provider];
  const snapshot = useSyncExternalStore(slot.subscribe, slot.read, slot.read);
  const phase = useSyncExternalStore(subscribeLogins, getLoginStates, getLoginStates)[provider].phase;
  const refresh = useCallback(() => {
    if (api && generation === serverGeneration) void readAuth(api, provider);
  }, [api, generation, provider]);

  useEffect(() => {
    if (!api) return;
    const whenVisible = () => { if (document.visibilityState === "visible") refresh(); };
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", whenVisible);
    const offChange = subscribeConsoleChannel(CLI_AUTH_CHANGED_CHANNEL, refresh);
    const offReconnect = subscribeConsoleReconnect(refresh);
    const timer = setInterval(whenVisible, 60_000);
    return () => {
      clearInterval(timer);
      offReconnect();
      offChange();
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", whenVisible);
    };
  }, [api, refresh]);
  useEffect(() => {
    if (phase !== "starting" && phase !== "pending") refresh();
  }, [activeServer, phase, refresh, selectedId]);

  async function change(action: "logout" | "usage", connected?: boolean) {
    if (!api || generation !== serverGeneration || slot.snapshot.working || slot.snapshot.auth?.busy) return;
    const phase = getLoginStates()[provider].phase;
    if (phase === "starting" || phase === "pending") return;
    const authRevision = snapshot.auth?.authRevision;
    if (action === "logout") {
      if (!authRevision || slot.snapshot.auth?.status !== "signed_in" || authRevision !== slot.snapshot.auth.authRevision) return;
    } else if (provider !== "claude" || !selectedId || (!slot.snapshot.restricted
      && (slot.snapshot.auth?.accountId !== selectedId || slot.snapshot.auth.status !== "signed_in"))) return;
    const revision = ++slot.revision;
    slot.publish({ ...slot.snapshot, working: true, error: null });
    let error: Snapshot["error"] = action;
    function failureKind(status: unknown, code: unknown): Snapshot["error"] {
      if (status === 409 && action === "logout" && code === "status_changed") return "changed";
      if (status === 409 && action === "usage" && code === "quota_migration_pending") return "migration";
      return action;
    }
    try {
      const response = await api.fetch(action === "logout" ? `quota/${provider}/logout` : "quota/connect", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(action === "logout" ? { confirmed: true, authRevision } : { provider, connected, id: selectedId }),
      });
      const result = await response.json();
      if (response.ok && (action === "logout" ? result?.provider === provider && result.status === "signed_out" : result?.providers?.claude)) error = null;
      else error = failureKind(response.status, result?.error);
    } catch (cause) {
      const failure = cause as { status?: unknown; body?: { error?: unknown } } | null;
      error = failureKind(failure?.status, failure?.body?.error);
    }
    if (generation !== serverGeneration || revision !== slot.revision) return;
    slot.publish({ ...slot.snapshot, auth: null, working: false, error });
    // 명령의 결과가 불확실해도 CLI가 이미 바뀌었을 수 있다. 이전 계정의 조회는 받지 않는다.
    const cleared = error ? undefined : action === "logout" ? "signed_out" : connected ? undefined : "not_connected";
    refreshAfterCliChange(api, cleared && { provider, status: cleared, accountId: selectedId });
    await readAuth(api, provider);
  }

  return {
    ...snapshot,
    refresh,
    logout: () => change("logout"),
    setUsageConnected: (connected: boolean) => change("usage", connected),
  };
}
