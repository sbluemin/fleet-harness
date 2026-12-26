import { useEffect, useSyncExternalStore } from "react";
import { CLIENT_SEND_HEADER, SEND_RECEIPT_PATH, type SendReceipt, type SendReceiptQuery } from "@fleet-console/protocol/features/execution/shared/send-receipt";
import { getActiveServer } from "../../../../core/client/src/runtime/server-bucket.js";
import { useOptionalActiveServerStore } from "../../../../core/client/src/runtime/screen-context.js";
import type { ServerStore } from "../../../../core/client/src/runtime/server-store.js";

const destinations = ["/admiral/message", "/admiral/plan-say", "/commodore/message", "/objectives/commander/message", "/objectives/conversation/broadcast"];
type Attempt = {
  path: string;
  body: Record<string, unknown>;
  id: string;
  key: string;
  prepared: boolean;
};
type Phase = "sending" | "checking" | "offline" | "unknown" | "missing" | "accepted" | "rejected" | "saved";
type View = { phase: Phase; text: string; checking?: boolean };
export class DeliveryDismissed extends Error {}
export class DeliveryReturned extends DeliveryDismissed {}

function restore(raw: string | null): { current: Attempt | null; saved: Attempt[] } {
  const valid = (item: Attempt) => destinations.includes(item?.path) && typeof item.body?.text === "string"
    && typeof item.id === "string" && typeof item.key === "string" && typeof item.prepared === "boolean";
  if (raw) {
    try {
      const data = JSON.parse(raw);
      return { current: valid(data.current) ? data.current : null, saved: Array.isArray(data.saved) ? data.saved.filter(valid) : [] };
    } catch { /* A malformed tab entry is never sent. */ }
  }
  return { current: null, saved: [] };
}

/** One unresolved submission per server, tab and composer. The next draft is independent. */
function createDelivery(server: ServerStore, room: string) {
  const storageKey = "delivery:" + room;
  const listeners = new Set<() => void>();
  let { current, saved } = restore(server.conversations?.readDraft(storageKey) ?? null);
  const persist = () => server.conversations?.saveDraft(storageKey, current || saved.length ? JSON.stringify({ current, saved }) : null);
  const savedView = (): View | null => saved.length ? { phase: "saved", text: String(saved[0]!.body.text) } : null;
  let view: View | null = current ? { phase: current.prepared ? "offline" : "missing", text: String(current.body.text) } : savedView();
  let deferred: { resolve(value: unknown): void; reject(error: Error): void } | undefined;
  let recovered: ((seq: number, at: number) => void) | undefined;
  let active = false;
  let interrupted = !!current;

  function show(phase: Phase | null, checking = false) {
    view = phase ? { phase, text: String(current?.body.text ?? ""), ...(checking && { checking }) } : savedView();
    for (const notify of listeners) notify();
  }

  function finish(result: unknown, error?: Error) {
    const callback = deferred;
    deferred = undefined;
    current = null;
    persist();
    show(!error && interrupted ? "accepted" : null);
    if (error) callback?.reject(error);
    else if (callback) callback.resolve(result);
    else if (recovered) {
      // After a reload the original caller is gone. Restore its message link
      // from the replayed receipt or the response to a successful retry.
      const data = result as { position?: { seq: number; at: number }; entry?: { seq: number; at: number } };
      const entry = data?.position ?? data?.entry;
      if (entry && Number.isSafeInteger(entry.seq) && entry.seq > 0 && Number.isSafeInteger(entry.at) && entry.at >= 0) {
        recovered(entry.seq, entry.at);
      }
    }
  }

  async function query(item: Attempt): Promise<SendReceipt | null> {
    const feature = item.path.split("/")[1];
    const input: SendReceiptQuery = { clientSendId: item.id, receiptKey: item.key, ...(!item.prepared && { prepare: true }) };
    const response = await server.request(`/api/v1/${feature}/${SEND_RECEIPT_PATH}`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input),
      signal: AbortSignal.timeout(10000),
    });
    // Older Consoles do not know the receipt route. Only the first submission
    // may use their original wire format. A lost reply stays unconfirmed.
    if (response.status === 404) return item.prepared ? { status: "unknown" } : null;
    if (!response.ok) throw new Error("receipt_unavailable");
    return await response.json() as SendReceipt;
  }

  async function attempt(send: boolean, background = false) {
    const item = current;
    if (!item || active) return;
    active = true;
    // A background probe keeps the same controls. Removing them even for a
    // single layout can clamp a short drawer's scroll position.
    if (!send && view?.phase === "offline") {
      if (!background) show("offline", true);
    } else show(send ? "sending" : "checking");
    const slow = send ? setTimeout(() => { if (current === item) show("checking"); }, 800) : undefined;
    try {
      const receipt = await query(item);
      if (item !== current) return;
      if (receipt?.status === "accepted") return finish(receipt.result ?? { accepted: true });
      if (receipt && receipt.status !== "missing") return show(receipt.status === "pending" ? "offline" : "unknown");
      if (!send) return show("missing");
      item.prepared = true;
      persist();
      const response = await server.request("/api/v1" + item.path, {
        method: "POST", headers: { "Content-Type": "application/json", [CLIENT_SEND_HEADER]: item.id },
        body: JSON.stringify(receipt ? { ...item.body, receiptKey: item.key } : item.body), signal: AbortSignal.timeout(30000),
      });
      const value = await response.json();
      if (item !== current) return;
      if (response.ok && value) {
        if (Array.isArray(value.targets) && !value.targets.some((entry: { outcome: string }) => entry.outcome === "sent")) {
          if (!deferred) return show("missing");
          interrupted = false;
        }
        return finish(value);
      }
      if (response.status >= 400 && response.status < 500 && ![401, 408, 429].includes(response.status)
        && value?.error !== "send_in_progress" && value?.error !== "send_id_conflict") {
        const code = typeof value?.error === "string" && /^[a-z_]+$/.test(value.error) ? value.error : "invalid_request";
        if (!deferred) return show("rejected");
        return finish(null, Object.assign(new Error(code), { status: response.status, details: value?.details }));
      }
      throw new Error("receipt_unconfirmed");
    } catch {
      if (item !== current) return;
      interrupted = true;
      // A failed reservation cannot have delivered the message. After the write
      // starts only an explicit missing receipt enables a manual resend.
      show(item.prepared ? "offline" : "missing");
    } finally {
      clearTimeout(slow);
      active = false;
    }
  }

  const unsubscribe = server.conversations?.onReset(() => {
    saved = [];
    finish(null, new DeliveryDismissed());
  });
  return {
    read: () => view,
    onRecovered(listener: (seq: number, at: number) => void) { recovered = listener; },
    keepRejected(text: string) {
      if (current) return;
      view = { phase: "rejected", text };
      for (const notify of listeners) notify();
    },
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    get busy() { return current !== null; },
    post<T>(path: string, body: Record<string, unknown>, clientSendId?: string): Promise<T> {
      if (current || !destinations.includes(path)) return Promise.reject(new Error("send_in_progress"));
      interrupted = false;
      current = { path, body, id: clientSendId ?? crypto.randomUUID(), key: crypto.randomUUID(), prepared: false };
      persist();
      return new Promise<T>((resolve, reject) => {
        deferred = { resolve: value => resolve(value as T), reject };
        void attempt(true);
      });
    },
    check: () => attempt(false),
    poll: () => attempt(false, true),
    get canReturn() { return !!deferred; },
    putAside(restoreDraft: boolean) {
      if (active || !current || view?.phase !== "missing") return;
      if (restoreDraft && deferred) return finish(null, new DeliveryReturned());
      saved.push(current);
      finish(null, new DeliveryDismissed());
    },
    retry() {
      if (active) return;
      if (view?.phase === "saved" && !current) {
        current = saved.shift() ?? null;
        interrupted = true;
        persist();
      } else if (view?.phase !== "missing") return;
      void attempt(true);
    },
    dismiss: () => { if (!active) finish(null, new DeliveryDismissed()); },
    dispose() {
      unsubscribe?.();
      recovered = undefined;
      current = null;
      deferred?.reject(new DeliveryDismissed());
      listeners.clear();
    },
  };
}

export type MessageDelivery = ReturnType<typeof createDelivery>;
export function messageDelivery(server: ServerStore | null, room: string): MessageDelivery | undefined {
  if (!server?.conversations) return undefined;
  const rooms = server.retain("composer:delivery", () => new Map<string, MessageDelivery>(), items => {
    for (const item of items.values()) item.dispose();
    items.clear();
  });
  let delivery = rooms.get(room);
  if (!delivery) {
    delivery = createDelivery(server, room);
    rooms.set(room, delivery);
  }
  return delivery;
}

const noop = () => () => {};
const empty = () => null;
export function useMessageDelivery(room: string | null) {
  const server = useOptionalActiveServerStore() ?? getActiveServer();
  const delivery = room ? messageDelivery(server, room) : undefined;
  const view = useSyncExternalStore(delivery?.subscribe ?? noop, delivery?.read ?? empty, empty);
  useEffect(() => {
    if (!delivery || !server || !view) return;
    if (view.phase === "accepted") {
      const timer = setTimeout(delivery.dismiss, 3500);
      return () => clearTimeout(timer);
    }
    if (view.phase !== "offline") return;
    const check = () => { void delivery.poll(); };
    const timer = setTimeout(check, 2500);
    const off = server.subscribeStatus(status => { if (status === "open") check(); });
    window.addEventListener("online", check);
    return () => { clearTimeout(timer); off(); window.removeEventListener("online", check); };
  }, [delivery, server, view]);
  return delivery;
}
