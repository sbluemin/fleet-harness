import { createPresenceClient, type PresenceClient } from "../../../../connection/index.js";
import type { ServerStore } from "./server-store.js";

const SERVER_PRESENCE_RETAIN_KEY = "presence:v1";

/**
 * Return the single `PresenceClient` retained for `store`'s lifetime.
 * Subscribes once per connection (not per menu open) and disposes automatically
 * when the `ServerStore` is disposed.
 */
export function getServerStorePresence(store: ServerStore): PresenceClient {
  return store.retain<PresenceClient>(
    SERVER_PRESENCE_RETAIN_KEY,
    () => createPresenceClient({ stream: store.events() }),
    (client) => client.dispose(),
  );
}
