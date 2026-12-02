import { useEffect, useSyncExternalStore } from "react";
import type { BrowserSuggestionSettings } from "@fleet-console/protocol/features/browser/shared/suggestions";

import { useOptionalActiveServerStore } from "../../../core/client/src/runtime/screen-context.js";
import { registerConnectionSwitchReset } from "../../../core/client/src/runtime/store-classification.js";
import { getTransitionalServer, serverRequest } from "../../../core/client/src/runtime/transitional/index.js";

const endpoint = "/api/v1/browser/suggestion-settings";
const listeners = new Set<() => void>();
let snapshot: { settings: BrowserSuggestionSettings | null; saving: boolean; failed: boolean } = { settings: null, saving: false, failed: false };
let snapshotServerId: string | null = null;
let generation = 0;
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
const getSnapshot = () => snapshot;
function publish(next: typeof snapshot) { snapshot = next; listeners.forEach((listener) => listener()); }

function resetSuggestionSettingsForSwitch(): void {
  snapshotServerId = getTransitionalServer()?.id ?? null;
  ++generation;
  if (snapshot.settings !== null || snapshot.saving || snapshot.failed) {
    publish({ settings: null, saving: false, failed: false });
  }
}

registerConnectionSwitchReset("browser:suggestion-settings", resetSuggestionSettingsForSwitch);

function syncServerScope(): string | null {
  const activeId = getTransitionalServer()?.id ?? null;
  if (activeId !== snapshotServerId) {
    resetSuggestionSettingsForSwitch();
  }
  return activeId;
}

async function readSettings(response: Response): Promise<BrowserSuggestionSettings> {
  if (!response.ok) throw new Error("suggestion_settings_failed");
  const data: unknown = await response.json();
  if (!data || typeof data !== "object" || !("enabled" in data) || typeof data.enabled !== "boolean" || !("prompted" in data) || typeof data.prompted !== "boolean") throw new Error("invalid_suggestion_settings");
  return { enabled: data.enabled, prompted: data.prompted };
}

export async function loadSuggestionSettings(): Promise<void> {
  const activeId = syncServerScope();
  if (activeId === null || snapshot.saving) return;
  const current = ++generation;
  try {
    const settings = await readSettings(await serverRequest(endpoint, { cache: "no-store" }));
    if (current === generation && getTransitionalServer()?.id === activeId) publish({ settings, saving: false, failed: false });
  } catch {
    if (current === generation && getTransitionalServer()?.id === activeId) publish({ settings: null, saving: false, failed: true });
  }
}

export async function saveSuggestionSettings(enabled: boolean): Promise<void> {
  const activeId = syncServerScope();
  if (activeId === null || snapshot.saving) return;
  const current = ++generation;
  publish({ ...snapshot, saving: true, failed: false });
  try {
    const settings = await readSettings(await serverRequest(endpoint, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ enabled }) }));
    if (current === generation && getTransitionalServer()?.id === activeId) publish({ settings, saving: false, failed: false });
  } catch {
    if (current === generation && getTransitionalServer()?.id === activeId) publish({ ...snapshot, saving: false, failed: true });
  }
}

export function useSuggestionSettings() {
  const state = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  const serverId = (useOptionalActiveServerStore() ?? getTransitionalServer())?.id ?? null;
  // 섹션에 들어오는 마운트, 창 포커스, 활성 서버가 바뀌는 순간마다 다시 읽는다.
  useEffect(() => {
    if (serverId === null) return;
    void loadSuggestionSettings();
    const refresh = () => { void loadSuggestionSettings(); };
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [serverId]);
  return state;
}
