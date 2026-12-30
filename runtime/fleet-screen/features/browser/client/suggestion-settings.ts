import { useCallback, useEffect, useSyncExternalStore } from "react";
import type { BrowserSuggestionSettings } from "@fleet-console/protocol/features/browser/shared/suggestions";

import { useMachine } from "../../../core/client/src/runtime/machine-scope.js";
import { createServerBucket } from "../../../core/client/src/runtime/server-bucket.js";
import type { ServerStore } from "../../../core/client/src/runtime/server-store.js";

const endpoint = "/api/v1/browser/suggestion-settings";

interface SuggestionSettingsState {
  readonly settings: BrowserSuggestionSettings | null;
  readonly saving: boolean;
  readonly failed: boolean;
}

interface SuggestionSettingsBucket {
  snapshot: SuggestionSettingsState;
  generation: number;
  readonly listeners: Set<() => void>;
}

const buckets = createServerBucket<SuggestionSettingsBucket>({
  key: "browser:suggestion-settings",
  create: () => ({ snapshot: { settings: null, saving: false, failed: false }, generation: 0, listeners: new Set() }),
  dispose: (bucket) => bucket.listeners.clear(),
});

function publish(bucket: SuggestionSettingsBucket, next: SuggestionSettingsState): void {
  bucket.snapshot = next;
  for (const listener of [...bucket.listeners]) listener();
}

async function readSettings(response: Response): Promise<BrowserSuggestionSettings> {
  if (!response.ok) throw new Error("suggestion_settings_failed");
  const data: unknown = await response.json();
  if (!data || typeof data !== "object" || !("enabled" in data) || typeof data.enabled !== "boolean" || !("prompted" in data) || typeof data.prompted !== "boolean") throw new Error("invalid_suggestion_settings");
  return { enabled: data.enabled, prompted: data.prompted };
}

export async function loadSuggestionSettings(server: ServerStore | null): Promise<void> {
  const bucket = buckets.of(server);
  if (server === null || bucket.snapshot.saving) return;
  const current = ++bucket.generation;
  try {
    const settings = await readSettings(await server.request(endpoint, { cache: "no-store" }));
    if (current === bucket.generation) publish(bucket, { settings, saving: false, failed: false });
  } catch {
    if (current === bucket.generation) publish(bucket, { settings: null, saving: false, failed: true });
  }
}

export async function saveSuggestionSettings(server: ServerStore | null, enabled: boolean): Promise<void> {
  const bucket = buckets.of(server);
  if (server === null || bucket.snapshot.saving) return;
  bucket.generation += 1;
  publish(bucket, { ...bucket.snapshot, saving: true, failed: false });
  try {
    const settings = await readSettings(await server.request(endpoint, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ enabled }) }));
    publish(bucket, { settings, saving: false, failed: false });
  } catch {
    publish(bucket, { ...bucket.snapshot, saving: false, failed: true });
  }
}

export function useSuggestionSettings(): SuggestionSettingsState {
  const machine = useMachine();
  const subscribe = useCallback((listener: () => void) => {
    const { listeners } = buckets.of(machine);
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  }, [machine]);
  const read = useCallback(() => buckets.of(machine).snapshot, [machine]);
  // 섹션에 들어오는 마운트와 창 포커스마다 다시 읽는다.
  useEffect(() => {
    const refresh = () => { void loadSuggestionSettings(machine); };
    refresh();
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [machine]);
  return useSyncExternalStore(subscribe, read, read);
}
