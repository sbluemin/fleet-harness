import { readAdmiralTalk, readAdmiralTalkNotice, type AdmiralTalkEvent } from "@fleet-console/protocol/features/admiral/shared/admiral-talk";
import type { AdmiralWaysPlacement, CompanionBounds } from "@fleet-console/protocol/features/companion/shared/companion-chat-placement";
import type { CompanionChatHandle, CompanionChatTheme, ConnectionSlot, ScreenWindowHost } from "@fleet-console/screen/slots";
import type {
  CompanionChatReadyInput,
  CompanionChatSeatInput,
  CompanionChatTarget,
  CompanionDeckInput,
  CompanionDeckTarget,
  CompanionDeskPatch,
  CompanionDeskShape,
  CompanionFlowRequest,
  CompanionPickedImages,
  CompanionQuickSizeInput,
} from "../bridge/companion.js";
import { readCompanionCommodoreRef } from "../bridge/companion.js";
import { isValidConnectionId } from "../bridge/connections.js";
import { createQuickPortalSlot, type QuickPortalSlot } from "./slots/quick-portal.js";

/** Window events and geometry are independent of the document's connection and shell permissions. */
export interface DesktopWindowBridge {
  readonly getZoomFactor?: () => number;
  readonly bootstrap: CompanionChatTarget & {
    readonly platform: "darwin" | "win32" | "unknown";
    readonly theme: CompanionChatTheme;
    readonly locale: string;
  };
  readonly companion: {
    talk(args: { readonly event: AdmiralTalkEvent; readonly connectionId?: string; readonly surface?: "quick" }): Promise<unknown>;
    readonly setQuickSize?: (args: CompanionQuickSizeInput) => Promise<unknown>;
    readonly setDeck?: (args: CompanionDeckInput) => Promise<unknown>;
    readonly openDesk?: (args: CompanionDeskPatch) => Promise<unknown>;
    readonly setDesk?: (args: CompanionDeskShape) => Promise<unknown>;
    readonly chatSeat?: (args: CompanionChatSeatInput) => Promise<unknown>;
    readonly pickImages?: () => Promise<CompanionPickedImages>;
    readonly chatReady?: (args: CompanionChatReadyInput) => Promise<unknown>;
    readonly reportFlowOpen?: (args: { readonly open: boolean }) => Promise<unknown>;
  };
  readonly on: {
    companionChatTargetChanged(listener: (payload: CompanionChatTarget) => void): () => void;
    companionThemeChanged(listener: (payload: { readonly theme: CompanionChatTheme }) => void): () => void;
    companionLocaleChanged(listener: (payload: { readonly locale: string }) => void): () => void;
  };
}

function normalizeCard(raw: unknown): CompanionBounds {
  const rec = (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>;
  const read = (value: unknown): number => typeof value === "number" && Number.isFinite(value) ? value : 0;
  return { x: read(rec.x), y: read(rec.y), width: read(rec.width), height: read(rec.height) };
}

function normalizeFlowRequest(raw: unknown): CompanionFlowRequest | null {
  if (typeof raw !== "object" || raw === null) return null;
  const rec = raw as Record<string, unknown>;
  if (typeof rec.nonce !== "number" || !Number.isSafeInteger(rec.nonce) || rec.nonce < 0) return null;
  const action = rec.action === "leave" ? "leave" : "open";
  return {
    nonce: rec.nonce,
    action,
    ...(isValidConnectionId(rec.connectionId) ? { connectionId: rec.connectionId } : {}),
    ...(typeof rec.commodoreId === "string" && rec.commodoreId.length > 0 ? { commodoreId: rec.commodoreId } : {}),
    ...(typeof rec.taskforceId === "string" && rec.taskforceId.length > 0 ? { taskforceId: rec.taskforceId } : {}),
    ...(typeof rec.searchQuery === "string" ? { searchQuery: rec.searchQuery } : {}),
    ...(typeof rec.clearCommodoreFilter === "boolean" ? { clearCommodoreFilter: rec.clearCommodoreFilter } : {}),
    ...(typeof rec.whole === "boolean" ? { whole: rec.whole } : {}),
    ...(typeof rec.direct === "boolean" ? { direct: rec.direct } : {}),
  };
}

export function normalizeTargetPayload(raw: unknown): CompanionChatTarget {
  const rec = (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>;
  const ways = normalizeWays(rec.ways);
  const deck = normalizeDeck(rec.deck);
  const seat = normalizeSeat(rec.seat);
  const desk = normalizeDesk(rec.desk);
  const asked = rec.openSidePanel as Record<string, unknown> | null | undefined;
  const openSidePanel = asked && typeof asked === "object" && typeof asked.seq === "number" && Number.isSafeInteger(asked.seq)
    && (asked.commodoreId === null || typeof asked.commodoreId === "string") ? { seq: asked.seq, commodoreId: asked.commodoreId } : null;
  const flowRequest = normalizeFlowRequest(rec.flowRequest);
  const commodore = readCompanionCommodoreRef(rec.commodore);
  const quickSide = rec.quickSide === "left" || rec.quickSide === "right" || rec.quickSide === "center" ? rec.quickSide : undefined;
  const quickTalk = rec.quickTalk !== undefined && rec.quickTalk !== null ? readAdmiralTalk(rec.quickTalk) : undefined;
  return {
    talk: readAdmiralTalk(rec.talk),
    ...(quickTalk ? { quickTalk } : {}),
    connectionId: isValidConnectionId(rec.connectionId) ? rec.connectionId : null,
    ...(commodore ? { commodore } : {}),
    card: normalizeCard(rec.card),
    ...(quickSide ? { quickSide } : {}),
    ...(rec.quickClosing === true ? { quickClosing: true as const } : {}),
    ...(rec.measured === true ? { measured: true as const } : {}),
    ...(rec.folding === true ? { folding: true as const } : {}),
    ...(ways ? { ways } : {}),
    ...(deck ? { deck } : {}),
    ...(rec.chatClosing === true ? { chatClosing: true as const } : {}),
    ...(seat ? { seat } : {}),
    ...(flowRequest ? { flowRequest } : {}),
    ...(typeof rec.veil === "number" && Number.isSafeInteger(rec.veil) && rec.veil >= 0 ? { veil: rec.veil } : {}),
    ...(desk ? { desk } : {}),
    ...(rec.carried === true ? { carried: true as const } : {}),
    ...(openSidePanel ? { openSidePanel } : {}),
    ...(typeof rec.returned === "number" && Number.isSafeInteger(rec.returned) && rec.returned >= 0 ? { returned: rec.returned } : {}),
  };
}

function normalizeDesk(raw: unknown): CompanionChatTarget["desk"] | null {
  if (typeof raw !== "object" || raw === null) return null;
  const { left, center, from, pins: rawPins, ask: rawAsk, dismissed, outside } = raw as Record<string, unknown>;
  const pins = (typeof rawPins === "object" && rawPins !== null ? rawPins : {}) as Record<string, unknown>;
  const at = typeof from === "object" && from !== null ? from as Record<string, unknown> : null;
  const ask = normalizeDeskAsk(rawAsk);
  return {
    left: left === true,
    center: center === true,
    from: at && typeof at.x === "number" && typeof at.y === "number" ? { x: at.x, y: at.y } : null,
    pins: { left: pins.left === true, center: pins.center === true },
    ...(ask ? { ask } : {}),
    ...(dismissed === true ? { dismissed } : {}),
    ...(outside === true ? { outside } : {}),
  };
}

function normalizeDeskAsk(raw: unknown): NonNullable<CompanionChatTarget["desk"]>["ask"] | null {
  if (typeof raw !== "object" || raw === null) return null;
  const { seq, to, person: rawPerson, notice: rawNotice, ask, latest } = raw as Record<string, unknown>;
  if (typeof seq !== "number" || !Number.isSafeInteger(seq) || seq < 1 || (to !== "talk" && to !== "flow")) return null;
  const { connectionId, commodoreId } = (typeof rawPerson === "object" && rawPerson !== null ? rawPerson : {}) as Record<string, unknown>;
  const person = commodoreId === undefined ? { connectionId: isValidConnectionId(connectionId) ? connectionId : null } : readCompanionCommodoreRef(rawPerson);
  if (!person) return null;
  const notice = readAdmiralTalkNotice(rawNotice);
  return { seq, to, person, ...(notice ? { notice } : {}), ...(ask === true ? { ask } : {}), ...(latest === true ? { latest } : {}) };
}

function normalizeSeat(raw: unknown): CompanionChatTarget["seat"] | null {
  if (typeof raw !== "object" || raw === null) return null;
  const { seq, vacant, ask } = raw as Record<string, unknown>;
  if (typeof seq !== "number" || !Number.isSafeInteger(seq) || seq < 0) return null;
  return { seq, ...(vacant === true ? { vacant } : {}), ...(ask === true ? { ask } : {}) };
}

function normalizeDeck(raw: unknown): CompanionDeckTarget | null {
  if (typeof raw !== "object" || raw === null) return null;
  const { area, anchor, from } = raw as Partial<Record<keyof CompanionDeckTarget, unknown>>;
  const size = normalizeCard(area);
  if (size.width <= 0 || size.height <= 0) return null;
  const at = typeof anchor === "object" && anchor !== null ? anchor as Record<string, unknown> : null;
  return {
    area: size,
    anchor: at && typeof at.x === "number" && typeof at.y === "number"
      ? { x: at.x, y: at.y, ...(typeof at.actorSize === "number" ? { actorSize: at.actorSize } : {}) }
      : null,
    ...(from !== undefined ? { from: normalizeCard(from) } : {}),
  };
}

function normalizeWays(raw: unknown): AdmiralWaysPlacement | null {
  if (typeof raw !== "object" || raw === null) return null;
  const { side, x, y } = raw as Record<string, unknown>;
  return (side === "below" || side === "left" || side === "right") && typeof x === "number" && typeof y === "number" ? { side, x, y } : null;
}

/**
 * macOS는 창에 붙은 고르기 창을 띄우면 투명한 창 전체를 회색으로 덮는다. 입력칸이 부르는 고르기 창을 창에 붙지 않은 것으로 바꾼다.
 * 고른 뒤의 일은 입력칸이 원래 하던 그대로다.
 */
function replaceImagePicker(pick: () => Promise<CompanionPickedImages>, targetDoc: Document = document): () => void {
  const onClick = (event: MouseEvent): void => {
    const input = event.target as HTMLInputElement | null;
    if (!input || typeof input !== "object" || input.tagName !== "INPUT" || input.type !== "file") return;
    event.preventDefault();
    const doc = input.ownerDocument ?? targetDoc;
    const win = doc.defaultView ?? window;
    void pick().then(({ files }) => {
      if (files.length === 0) {
        input.dispatchEvent(new win.Event("cancel", { bubbles: true }));
        return;
      }
      const chosen = new win.DataTransfer();
      for (const { name, type, data } of files) chosen.items.add(new win.File([data as Uint8Array<ArrayBuffer>], name, { type }));
      input.files = chosen.files;
      input.dispatchEvent(new win.Event("change", { bubbles: true }));
    }).catch(() => undefined);
  };
  targetDoc.addEventListener("click", onClick, true);
  return () => targetDoc.removeEventListener("click", onClick, true);
}

function applyCompanionDocumentTheme(theme: CompanionChatTheme): void {
  if (typeof document === "undefined") return;
  const resolved: CompanionChatTheme = theme === "light" ? "light" : "dark";
  document.documentElement.dataset.theme = resolved;
  document.documentElement.style.colorScheme = resolved;
}

export function createDesktopWindowHost(
  bridge: DesktopWindowBridge,
  connections: ConnectionSlot,
  options?: { readonly quickPortal?: QuickPortalSlot | null },
) {
  const { bootstrap, companion, on } = bridge;
  const { setQuickSize, setDeck, openDesk, setDesk, chatSeat, pickImages, reportFlowOpen } = companion;
  const allowed = (id: string | null) =>
    isValidConnectionId(id) && connections.all.get().some((connection) => connection.id === id);
  const quickPortal = options?.quickPortal !== undefined
    ? options.quickPortal
    : createQuickPortalSlot({
        onDocumentReady: pickImages && bootstrap.platform === "darwin"
          ? (popupDoc) => replaceImagePicker(pickImages, popupDoc)
          : undefined,
      });

  // Use the live registry for each event, including after servers have been removed.
  const toTarget = (target: CompanionChatTarget): ScreenWindowHost["initialTarget"] => {
    const { connectionId, talk, quickTalk, flowRequest, commodore, ...placement } = target;
    const accepted = allowed(connectionId);
    const commodoreAccepted = commodore !== undefined && allowed(commodore.connectionId);
    return {
      ...placement,
      ...(commodore && (accepted || commodoreAccepted) ? { commodoreId: commodore.commodoreId } : {}),
      talk: accepted ? talk : { ...talk, notice: null },
      ...(quickTalk ? { quickTalk } : {}),
      connectionId: accepted ? connectionId : connections.home?.id ?? null,
      ...(accepted && flowRequest && (!flowRequest.connectionId || flowRequest.connectionId === connectionId)
        ? { flowRequest } : {}),
    };
  };

  applyCompanionDocumentTheme(bootstrap.theme);
  const host: ScreenWindowHost = {
    initialTarget: toTarget(normalizeTargetPayload(bootstrap)),
    getZoomFactor: bridge.getZoomFactor ?? (() => 1),
    initialTheme: bootstrap.theme,
    initialLocale: bootstrap.locale,
    onTalk: (event) => {
      void companion.talk({ event }).catch(() => undefined);
    },
    onQuickTalk: (event) => {
      void companion.talk({ event, surface: "quick" }).catch(() => undefined);
    },
    ...(quickPortal ? { quickPortalRoot: quickPortal.root } : {}),
    ...(setQuickSize ? { onQuickSize: (size: CompanionQuickSizeInput) => { void setQuickSize(size).catch(() => undefined); } } : {}),
    ...(setDeck ? { onDeck: (input: CompanionDeckInput) => { void setDeck(input).catch(() => undefined); } } : {}),
    ...(openDesk && setDesk ? {
      desk: {
        open: (patch: CompanionDeskPatch) => { void openDesk(patch).catch(() => undefined); },
        report: (shape: CompanionDeskShape) => { void setDesk(shape).catch(() => undefined); },
      },
    } : {}),
    ...(chatSeat ? { onChatSeat: (seat: CompanionChatSeatInput) => { void chatSeat(seat).catch(() => undefined); } } : {}),
    onDrawn: (drawn) => {
      void companion.chatReady?.({ drawn }).catch(() => undefined);
    },
    ...(reportFlowOpen ? {
      onFlowOpenChange: (open: boolean) => { void reportFlowOpen({ open }).catch(() => undefined); },
    } : {}),
    // 보던 화면 그대로 서버만 옮긴다. `chat`은 채팅을 새로 고르는 것이라 보던 사령관과 월드를 내린다.
    onSelectServer: (connectionId) => {
      if (allowed(connectionId)) void companion.talk({ event: { type: "server" }, connectionId }).catch(() => undefined);
    },
  };

  function bind(handle: CompanionChatHandle): () => void {
    const releasePicker = pickImages && bootstrap.platform === "darwin" ? replaceImagePicker(pickImages) : undefined;
    if (bootstrap.quickTalk) quickPortal?.ensure();
    else quickPortal?.warmUp();
    const unsubTarget = on.companionChatTargetChanged((rawPayload) => {
      const next = normalizeTargetPayload(rawPayload);
      if (next.quickTalk) quickPortal?.ensure();
      if (next.talk.form !== "away" && next.connectionId !== null && !allowed(next.connectionId)) return;
      handle.setTarget(toTarget(next));
    });
    const unsubTheme = on.companionThemeChanged((payload) => {
      if (payload && (payload.theme === "dark" || payload.theme === "light")) {
        applyCompanionDocumentTheme(payload.theme);
        handle.setTheme(payload.theme);
      }
    });
    const unsubLocale = on.companionLocaleChanged((payload) => {
      if (payload && typeof payload.locale === "string" && payload.locale.trim().length > 0) {
        handle.setLocale(payload.locale);
      }
    });
    return () => {
      unsubTarget();
      unsubTheme();
      unsubLocale();
      releasePicker?.();
      quickPortal?.dispose();
    };
  }

  return { host, bind };
}
