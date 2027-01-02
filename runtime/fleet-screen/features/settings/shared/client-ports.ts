import type { ServerStore } from "../../../core/client/src/runtime/server-store.js";




export interface ClientSettingsCapability {
  read(server: ServerStore | null): Promise<Record<string, unknown> | null>;
  write(server: ServerStore | null, value: Record<string, unknown>): Promise<void>;
}
