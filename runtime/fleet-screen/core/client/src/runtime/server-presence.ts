import { createPresenceClient, createPresenceSurfaces, type PresenceClient, type PresenceDeviceView } from "../../../../connection/index.js";
import { chromeEn, chromeKo } from "../i18n/messages/chrome.js";
import type { ServerStore } from "./server-store.js";

const SERVER_PRESENCE_RETAIN_KEY = "presence:v1";
const byClient = new WeakMap<PresenceClient, ReturnType<typeof createPresenceSurfaces>>();

/**
 * Return the single `PresenceClient` retained for `store`'s lifetime.
 * Subscribes once per connection (not per menu open) and disposes automatically
 * when the `ServerStore` is disposed.
 */
export function getServerStorePresence(store: ServerStore): PresenceClient {
  return store.retain<PresenceClient>(
    SERVER_PRESENCE_RETAIN_KEY,
    () => createPresenceClient({ ownsStream: false }),
    (client) => {
      byClient.get(client)?.dispose();
      client.dispose();
    },
  );
}

export function presenceDeviceName(device: PresenceDeviceView, kindLabel: string): string {
  return device.name.replace(/^(Browser|Desktop) (?=\d+$)/, () => kindLabel + " ");
}

/** The stream owner disposes the registry with its client. Panels only release their own registration. */
export function getClientPresenceSurfaces(client: PresenceClient) {
  let surfaces = byClient.get(client);
  if (!surfaces) {
    surfaces = createPresenceSurfaces(client, (device, owner) => {
      const messages = owner.documentElement.lang === "ko" ? chromeKo : chromeEn;
      return presenceDeviceName(device, messages[`chrome.presence.kind.${device.kind}`]);
    });
    byClient.set(client, surfaces);
  }
  return surfaces;
}

/** Share a single pointer overlay per server and document. Dispose only your own panel. */
export function getServerStorePresenceSurface(store: ServerStore, doc: Document) {
  return getClientPresenceSurfaces(getServerStorePresence(store)).get(doc);
}
