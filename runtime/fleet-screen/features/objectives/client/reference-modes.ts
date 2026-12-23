import { OBJECTIVE_MODES_LIMIT, OBJECTIVE_MODES_PATH, type ExecutionMode, type ObjectiveModesResponse } from "@fleet-console/protocol/features/objectives/shared/types";
import type { ServerStore } from "../../../core/client/src/runtime/server-store.js";

type Mode = ExecutionMode | null;
interface Entry {
  mode?: Mode;
  listeners: Set<() => void>;
}

// 같은 서버에서 현재 표시 중인 참조만 모은다. 마지막 구독과 함께 응답도 버린다.
class ReferenceModes {
  readonly entries = new Map<string, Entry>();
  private readonly pending = new Set<string>();
  constructor(private readonly server: ServerStore) {}

  subscribe(id: string, listener: () => void) {
    let entry = this.entries.get(id);
    if (!entry) {
      entry = { listeners: new Set() };
      this.entries.set(id, entry);
      this.enqueue(id);
    }
    entry.listeners.add(listener);
    return () => {
      entry.listeners.delete(listener);
      if (!entry.listeners.size) {
        this.entries.delete(id);
        this.pending.delete(id);
      }
    };
  }

  update(id: string, mode: Mode) {
    const entry = this.entries.get(id);
    if (!entry || entry.mode === mode) return;
    entry.mode = mode;
    this.pending.delete(id);
    for (const listener of entry.listeners) listener();
  }

  refresh() {
    for (const [id, entry] of this.entries) {
      this.entries.set(id, { listeners: entry.listeners });
      this.enqueue(id);
      for (const listener of entry.listeners) listener();
    }
  }

  private enqueue(id: string) {
    if (!this.pending.size) queueMicrotask(() => {
      const ids = [...this.pending];
      this.pending.clear();
      for (let i = 0; i < ids.length; i += OBJECTIVE_MODES_LIMIT) {
        void this.load(ids.slice(i, i + OBJECTIVE_MODES_LIMIT));
      }
    });
    this.pending.add(id);
  }

  private async load(ids: string[]) {
    const entries = ids.map(id => this.entries.get(id));
    const params = new URLSearchParams();
    for (const id of ids) params.append("objectiveId", id);
    try {
      const response = await this.server.request(`${OBJECTIVE_MODES_PATH}?${params}`);
      if (!response.ok) return;
      const { modes } = await response.json() as ObjectiveModesResponse;
      ids.forEach((id, index) => {
        const entry = entries[index];
        // 구독 교체·재연결·실시간 변경 뒤에 온 옛 응답은 반영하지 않는다.
        if (entry && this.entries.get(id) === entry && entry.mode === undefined) this.update(id, modes[id] ?? null);
      });
    } catch { /* 모드를 모르는 동안은 원래 제목만 표시한다. */ }
  }
}

const servers = new WeakMap<ServerStore, ReferenceModes>();
export function referenceModes(server: ServerStore) {
  let modes = servers.get(server);
  if (!modes) {
    modes = new ReferenceModes(server);
    servers.set(server, modes);
  }
  return modes;
}
