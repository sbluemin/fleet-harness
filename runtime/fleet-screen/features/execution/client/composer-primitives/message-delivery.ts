import { useEffect, useSyncExternalStore } from "react";
import { composerQuoteValues, normalizeComposerQuotes, type ComposerQuote, type ComposerQuotes } from "@fleet-console/protocol/features/execution/client/composer-primitives/quotes";
import { isChromeSendFailure } from "../../../browser/client/fleet-chrome-recovery.js";
import type { ComposerAttachments } from "./attachment-store.js";
import { CLIENT_SEND_HEADER, SEND_RECEIPT_PATH, type SendReceipt, type SendReceiptQuery } from "@fleet-console/protocol/features/execution/shared/send-receipt";
import { keepActor } from "../../../../connection/actor.js";
import { useMachine } from "../../../../core/client/src/runtime/machine-scope.js";
import type { ServerStore } from "../../../../core/client/src/runtime/server-store.js";

const destinations = ["/admiral/message", "/admiral/plan-say", "/commodore/message", "/objectives/commander/message", "/objectives/conversation/broadcast"];
// Editor state is local to this tab. Never add it to the wire body.
export type DeliveryDraft = { text: string; data?: string; quotes?: readonly ComposerQuote[] };
export type DeliveryEditor = {
  read(): DeliveryDraft;
  write(value: DeliveryDraft): void;
  ready?(): Promise<void>;
  blocked?: boolean;
  attachments?: ComposerAttachments;
  quotes?: ComposerQuotes;
  hasReport?(): boolean;
};
type Rejection = { draft: DeliveryDraft; code: string; images: boolean };
type Editing = { item: Rejection; parked: DeliveryDraft };
type Attempt = {
  draft?: DeliveryDraft;
  path: string;
  body: Record<string, unknown>;
  id: string;
  key: string;
  prepared: boolean;
};
type Phase = "sending" | "checking" | "offline" | "unknown" | "missing" | "accepted" | "rejected" | "editing" | "saved";
type View = { phase: Phase; text: string; checking?: boolean; rejection?: Rejection; autoEdit?: boolean };
export class DeliveryDismissed extends Error {}
export class DeliveryReturned extends DeliveryDismissed {}
export class DeliveryRejected extends DeliveryDismissed {}

function restore(raw: string | null): { current: Attempt | null; saved: Attempt[]; rejected: Rejection[]; editing: Editing | null } {
  const draft = (value: DeliveryDraft) => typeof value?.text === "string" && (value.data === undefined || typeof value.data === "string")
    && normalizeComposerQuotes(value.quotes) !== null;
  const rejection = (item: Rejection) => draft(item?.draft) && typeof item.code === "string" && typeof item.images === "boolean";
  const valid = (item: Attempt) => destinations.includes(item?.path) && typeof item.body?.text === "string"
    && typeof item.id === "string" && typeof item.key === "string" && typeof item.prepared === "boolean" && (!item.draft || draft(item.draft));
  if (raw) {
    try {
      const data = JSON.parse(raw);
      return {
        current: valid(data.current) ? data.current : null,
        saved: Array.isArray(data.saved) ? data.saved.filter(valid) : [],
        rejected: Array.isArray(data.rejected) ? data.rejected.filter(rejection) : [],
        editing: rejection(data.editing?.item) && draft(data.editing.parked) ? data.editing : null,
      };
    } catch { /* A malformed tab entry is never sent. */ }
  }
  return { current: null, saved: [], rejected: [], editing: null };
}

/** One unresolved submission per server, tab and composer. The next draft is independent. */
function createDelivery(server: ServerStore, room: string) {
  const listeners = new Set<() => void>();
  let { current, saved, rejected, editing } = restore(server.conversations?.readDelivery(room) ?? null);
  const persist = () => server.conversations?.saveDelivery(room, current || saved.length || rejected.length || editing
    ? JSON.stringify({ current, saved, rejected, editing }) : null);
  const savedView = (): View | null => {
    if (editing) return { phase: "editing", text: "", rejection: editing.item };
    if (rejected[0]) return { phase: "rejected", text: rejected[0].draft.text, rejection: rejected[0] };
    return saved.length ? { phase: "saved", text: String(saved[0]!.body.text) } : null;
  };
  let outgoing: DeliveryDraft | undefined;
  /** 보내기를 누른 사람. 첨부와 확인을 기다린 뒤나 다시 시도할 때도 그 사람의 말이다. */
  let sender = keepActor();
  let view: View | null = current ? { phase: current.prepared ? "offline" : "missing", text: String(current.body.text) } : savedView();
  let deferred: { resolve(value: unknown): void; reject(error: Error): void } | undefined;
  let recovered: ((seq: number, at: number) => void) | undefined;
  let active = false;
  let interrupted = !!current;

  function show(phase: Phase | null, checking = false, autoEdit = false) {
    view = phase ? { phase, text: String(current?.body.text ?? ""), ...(checking && { checking }) } : savedView();
    if (autoEdit && view?.phase === "rejected") view.autoEdit = true;
    for (const notify of listeners) notify();
  }

  function finish(result: unknown, error?: Error, autoEdit = false) {
    const callback = deferred;
    deferred = undefined;
    current = null;
    persist();
    show(!error && interrupted ? "accepted" : null, false, autoEdit);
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
    const response = await server.request(`/api/v1/${feature}/${SEND_RECEIPT_PATH}`, sender({
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input),
      signal: AbortSignal.timeout(10000),
    }));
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
      const response = await server.request("/api/v1" + item.path, sender({
        method: "POST", headers: { "Content-Type": "application/json", [CLIENT_SEND_HEADER]: item.id },
        body: JSON.stringify(receipt ? { ...item.body, receiptKey: item.key } : item.body), signal: AbortSignal.timeout(30000),
      }));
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
        // A definite refusal ends this receipt, including manual retries after reload.
        // Only the editable draft survives. A correction must use fresh send and receipt IDs.
        const draft = item.draft ?? { text: String(item.body.text).replaceAll("\ufffc", "").trim() };
        const refs = item.body.references ?? item.body.contextReferences;
        const chrome = await isChromeSendFailure(code, Array.isArray(refs) ? refs : [], server);
        if (item !== current) return;
        const reason = chrome ? "chrome_disconnected" : response.status === 403 ? "forbidden" : code;
        rejected.unshift({ draft, code: reason,
          images: Array.isArray(item.body.attachmentIds) && item.body.attachmentIds.length > 0 });
        const hasChips = rejected[0]!.images || !!draft.quotes?.length;
        return finish(null, new DeliveryRejected(reason), !deferred || !hasChips);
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
    rejected = [];
    editing = null;
    outgoing = undefined;
    finish(null, new DeliveryDismissed());
  });
  return {
    read: () => view,
    onRecovered(listener: (seq: number, at: number) => void) { recovered = listener; },
    // Called synchronously before the composer hands off its text. Preset
    // actions send their own draft without consuming the active editor.
    begin(draft: DeliveryDraft, preset = false) {
      outgoing = draft;
      sender = keepActor();
      if (!editing || preset) return null;
      const { parked } = editing;
      editing = null;
      return parked;
    },
    keepRejected(draft: DeliveryDraft) {
      if (current) return;
      rejected.push({ draft, code: "invalid_request", images: false });
      persist();
      show(null);
    },
    // The live composer still owns the submitted chips. Keep them in place
    // only if they belong to the text being restored, never to the next draft.
    async recoverChips(editor: DeliveryEditor, imageKeys: readonly string[], quoteKeys: readonly string[] = []) {
      const item = rejected[0];
      if (!item || (!imageKeys.length && !quoteKeys.length)) return;
      if (editor.ready) await editor.ready();
      if (item !== rejected[0] || current || editing) return;
      const next = editor.read();
      const newImages = editor.attachments?.read().items.some(image => !imageKeys.includes(image.key));
      const newQuotes = editor.quotes?.read().some(quote => !quoteKeys.includes(quote.key));
      const occupied = next.text || editor.hasReport?.() || newImages || newQuotes || editor.blocked;
      if (occupied || item.code === "attachment_not_found") editor.attachments?.releaseSent(imageKeys, true);
      if (occupied) {
        editor.quotes?.releaseSent(quoteKeys);
        return;
      }
      editing = { item, parked: next };
      rejected.shift();
      editor.write(item.draft);
      persist();
      show(null);
    },
    bindQuotes(quotes: ComposerQuotes) {
      const edit = editing;
      if (!edit) return;
      if (!quotes.read().length) {
        for (const quote of normalizeComposerQuotes(edit.item.draft.quotes) ?? []) quotes.add(quote);
      }
      return quotes.subscribe(() => {
        if (editing !== edit) return;
        edit.item.draft.quotes = composerQuoteValues(quotes.read());
        persist();
      });
    },
    async edit(editor: DeliveryEditor, automatic = false) {
      const item = rejected[0];
      if (editor.ready) await editor.ready();
      if (!item || item !== rejected[0] || current || editing || editor.blocked ||
        editor.attachments?.read().items.length || editor.quotes?.read().length) return;
      const parked = editor.read();
      if (automatic && (parked.text || editor.hasReport?.() || !view?.autoEdit)) return;
      editing = { item, parked };
      rejected.shift();
      editor.write(item.draft);
      persist();
      show(null);
    },
    cancel(editor: DeliveryEditor) {
      if (!editing || current || editor.blocked) return;
      const { item, parked } = editing;
      const draft = editor.read();
      if (editor.quotes) draft.quotes = composerQuoteValues(editor.quotes.read());
      const images = item.images || !!editor.attachments?.read().items.length;
      rejected.push({ ...item, images, draft: draft.text.trim() || draft.quotes?.length ? draft : item.draft });
      editing = null;
      editor.quotes?.clear();
      editor.attachments?.discardAll();
      editor.write(parked);
      persist();
      show(null);
    },
    discardRejected() {
      if (view?.phase !== "rejected") return;
      rejected.shift();
      persist();
      show(null);
    },
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    get busy() { return current !== null; },
    post<T>(path: string, body: Record<string, unknown>, clientSendId?: string): Promise<T> {
      if (current || !destinations.includes(path)) return Promise.reject(new Error("send_in_progress"));
      interrupted = false;
      if (!outgoing) sender = keepActor();
      current = { ...(outgoing && { draft: outgoing }), path, body, id: clientSendId ?? crypto.randomUUID(), key: crypto.randomUUID(), prepared: false };
      outgoing = undefined;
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
      sender = keepActor();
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
export function useMessageDelivery(room: string | null, owner?: ServerStore | null) {
  const machine = useMachine();
  const server = owner ?? machine;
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
