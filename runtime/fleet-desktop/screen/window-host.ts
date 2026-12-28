import { readAdmiralTalk, type AdmiralTalkEvent } from "@fleet-console/protocol/features/workspace/shared/admiral-talk";
import type { AdmiralWaysPlacement, CompanionBounds } from "@fleet-console/protocol/features/workspace/shared/companion-chat-placement";
import type { CompanionChatHandle, CompanionChatTheme, ConnectionSlot, ScreenWindowHost } from "@fleet-console/screen/slots";
import type {
  CompanionChatHopInput,
  CompanionChatHopTarget,
  CompanionChatReadyInput,
  CompanionChatSeatInput,
  CompanionChatTarget,
  CompanionDeckInput,
  CompanionDeckTarget,
  CompanionEnlargeChatInput,
  CompanionFlowRequest,
  CompanionMoveChatInput,
  CompanionPickedImages,
  CompanionQuickSizeInput,
  CompanionResizeChatInput,
} from "../bridge/companion.js";
import { isValidConnectionId } from "../bridge/connections.js";

/** Window events and geometry are independent of the document's connection and shell permissions. */
export interface DesktopWindowBridge {
  readonly getZoomFactor?: () => number;
  readonly bootstrap: CompanionChatTarget & {
    readonly platform: "darwin" | "win32" | "unknown";
    readonly theme: CompanionChatTheme;
    readonly locale: string;
  };
  readonly companion: {
    talk(args: { readonly event: AdmiralTalkEvent; readonly connectionId?: string }): Promise<unknown>;
    readonly setQuickSize?: (args: CompanionQuickSizeInput) => Promise<unknown>;
    readonly setDeck?: (args: CompanionDeckInput) => Promise<unknown>;
    readonly resizeChat?: (args: CompanionResizeChatInput) => Promise<unknown>;
    readonly moveChat?: (args: CompanionMoveChatInput) => Promise<unknown>;
    readonly enlargeChat?: (args: CompanionEnlargeChatInput) => Promise<unknown>;
    readonly chatHop?: (args: CompanionChatHopInput) => Promise<unknown>;
    readonly chatSeat?: (args: CompanionChatSeatInput) => Promise<unknown>;
    readonly pickImages?: () => Promise<CompanionPickedImages>;
    readonly chatReady?: (args?: CompanionChatReadyInput) => Promise<unknown>;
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
  const hop = normalizeHop(rec.hop);
  const seat = normalizeSeat(rec.seat);
  const flowRequest = normalizeFlowRequest(rec.flowRequest);
  const quickSide = rec.quickSide === "left" || rec.quickSide === "right" || rec.quickSide === "center" ? rec.quickSide : undefined;
  return {
    talk: readAdmiralTalk(rec.talk),
    connectionId: isValidConnectionId(rec.connectionId) ? rec.connectionId : null,
    card: normalizeCard(rec.card),
    ...(quickSide ? { quickSide } : {}),
    ...(rec.quickClosing === true ? { quickClosing: true as const } : {}),
    ...(rec.measured === true ? { measured: true as const } : {}),
    ...(rec.folding === true ? { folding: true as const } : {}),
    ...(ways ? { ways } : {}),
    ...(deck ? { deck } : {}),
    ...(hop ? { hop } : {}),
    ...(seat ? { seat } : {}),
    ...(rec.enlarge === "can" || rec.enlarge === "on" ? { enlarge: rec.enlarge } : {}),
    ...(flowRequest ? { flowRequest } : {}),
    ...(typeof rec.veil === "number" && Number.isSafeInteger(rec.veil) && rec.veil >= 0 ? { veil: rec.veil } : {}),
    ...(typeof rec.returned === "number" && Number.isSafeInteger(rec.returned) && rec.returned >= 0 ? { returned: rec.returned } : {}),
  };
}

function normalizeHop(raw: unknown): CompanionChatHopTarget | null {
  if (typeof raw !== "object" || raw === null) return null;
  const { phase, seq, area, anchor } = raw as Partial<Record<keyof CompanionChatHopTarget, unknown>>;
  if (phase !== "idle" && phase !== "open" && phase !== "close") return null;
  if (typeof seq !== "number" || !Number.isSafeInteger(seq) || seq < 0) return null;
  const size = normalizeCard(area);
  if (size.width <= 0 || size.height <= 0) return null;
  const at = typeof anchor === "object" && anchor !== null ? anchor as Record<string, unknown> : null;
  return {
    phase,
    seq,
    area: size,
    anchor: at && typeof at.x === "number" && typeof at.y === "number"
      ? { x: at.x, y: at.y, ...(typeof at.actorSize === "number" ? { actorSize: at.actorSize } : {}) }
      : null,
  };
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
function replaceImagePicker(pick: () => Promise<CompanionPickedImages>): () => void {
  const onClick = (event: MouseEvent): void => {
    const input = event.target;
    if (!(input instanceof HTMLInputElement) || input.type !== "file") return;
    event.preventDefault();
    void pick().then(({ files }) => {
      if (files.length === 0) {
        input.dispatchEvent(new Event("cancel", { bubbles: true }));
        return;
      }
      const chosen = new DataTransfer();
      for (const { name, type, data } of files) chosen.items.add(new File([data as Uint8Array<ArrayBuffer>], name, { type }));
      input.files = chosen.files;
      input.dispatchEvent(new Event("change", { bubbles: true }));
    }).catch(() => undefined);
  };
  document.addEventListener("click", onClick, true);
  return () => document.removeEventListener("click", onClick, true);
}

function applyCompanionDocumentTheme(theme: CompanionChatTheme): void {
  if (typeof document === "undefined") return;
  const resolved: CompanionChatTheme = theme === "light" ? "light" : "dark";
  document.documentElement.dataset.theme = resolved;
  document.documentElement.style.colorScheme = resolved;
}

/**
 * 앞 걸음이 처리된 뒤에 가장 새 자리만 보낸다. Windows에서 창을 옮기는 일은 화면 한 장에 가까운 시간이 들어, 걸음마다 보내면
 * 메인 프로세스에 밀린 걸음이 쌓이고 창과 카드가 따로 간다. 시작과 끝, 모니터를 넘으려는 걸음의 표시는 버리지 않는다.
 */
export function latestMove(send: (move: CompanionMoveChatInput) => Promise<unknown>): (move: CompanionMoveChatInput) => void {
  const waiting: CompanionMoveChatInput[] = [];
  let busy = false;
  const next = (): void => {
    const move = waiting.shift();
    busy = move !== undefined;
    if (move) void send(move).catch(() => undefined).then(next);
  };
  return (move) => {
    const last = waiting.at(-1);
    if (last?.phase === "move" && move.phase === "move") waiting[waiting.length - 1] = last.dragging ? { ...move, dragging: true } : move;
    else waiting.push(move);
    if (!busy) next();
  };
}

export function createDesktopWindowHost(bridge: DesktopWindowBridge, connections: ConnectionSlot) {
  const { bootstrap, companion, on } = bridge;
  const { setQuickSize, setDeck, resizeChat, moveChat, enlargeChat, chatHop, chatSeat, pickImages, reportFlowOpen } = companion;
  const allowed = (id: string | null) =>
    isValidConnectionId(id) && connections.all.get().some((connection) => connection.id === id);

  // Use the live registry for each event, including after servers have been removed.
  const toTarget = (target: CompanionChatTarget): CompanionChatTarget => {
    const { connectionId, talk, flowRequest, ...placement } = target;
    const accepted = allowed(connectionId);
    return {
      ...placement,
      talk: accepted ? talk : { ...talk, notice: null },
      connectionId: accepted ? connectionId : connections.home?.id ?? null,
      ...(accepted && flowRequest && (!flowRequest.connectionId || flowRequest.connectionId === connectionId)
        ? { flowRequest } : {}),
    };
  };

  applyCompanionDocumentTheme(bootstrap.theme);
  const host: ScreenWindowHost = {
    initialTarget: toTarget(normalizeTargetPayload(bootstrap)),
    // 창을 옮기거나 줄이는 동안 바깥 폭과 뷰포트는 서로 다른 프레임일 수 있다.
    getZoomFactor: bridge.getZoomFactor ?? (() => 1),
    initialTheme: bootstrap.theme,
    initialLocale: bootstrap.locale,
    onTalk: (event) => {
      void companion.talk({ event }).catch(() => undefined);
    },
    ...(setQuickSize ? { onQuickSize: (size: CompanionQuickSizeInput) => { void setQuickSize(size).catch(() => undefined); } } : {}),
    ...(setDeck ? { onDeck: (input: CompanionDeckInput) => { void setDeck(input).catch(() => undefined); } } : {}),
    ...(resizeChat ? { onResize: (resize: CompanionResizeChatInput) => { void resizeChat(resize).catch(() => undefined); } } : {}),
    ...(moveChat ? { onMove: bootstrap.platform === "win32" ? latestMove(moveChat) : (move: CompanionMoveChatInput) => { void moveChat(move).catch(() => undefined); } } : {}),
    ...(enlargeChat ? { onEnlarge: (on: boolean) => { void enlargeChat({ on }).catch(() => undefined); } } : {}),
    ...(chatHop ? { onChatHop: (hop: CompanionChatHopInput) => chatHop(hop).catch(() => undefined) } : {}),
    ...(chatSeat ? { onChatSeat: (seat: CompanionChatSeatInput) => { void chatSeat(seat).catch(() => undefined); } } : {}),
    onReady: () => {
      void companion.chatReady?.().catch(() => undefined);
    },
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
    const unsubTarget = on.companionChatTargetChanged((rawPayload) => {
      const next = normalizeTargetPayload(rawPayload);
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
    };
  }

  return { host, bind };
}
