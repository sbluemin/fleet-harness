import { createHash, randomBytes } from "node:crypto";

/**
 * 호스트가 실행 자식(사령관·지휘관·구성원·격리 세션)에 `ANTHROPIC_CUSTOM_HEADERS`로
 * 1회 주입하는 불투명 상관 슬롯 토큰 헤더.
 *
 * 클라이언트는 계정 ID를 지정할 수 없고, 호스트가 발급한 이 난수 슬롯 토큰만 보낸다.
 * 라우터는 이 토큰을 호스트 인메모리 표에서만 조회해 그 세션의 현재 논리 턴 핀을 찾고,
 * 미등록·폐기·변조 값은 전역 폴백 없이 즉시 거절한다.
 */
export const FLEET_EXECUTION_SLOT_HEADER = "x-fleet-execution-slot";

const CUSTOM_HEADERS_ENV = "ANTHROPIC_CUSTOM_HEADERS";
const SLOT_TOKEN_PATTERN = /^[A-Za-z0-9_-]{32,128}$/u;

const INVALID_SLOT_MESSAGE = "Codex execution slot is invalid or no longer active.";
const TURN_DRAINING_MESSAGE = "Codex turn has already ended and cannot accept delayed requests.";
const UNSELECTED_MESSAGE = "No Codex account is selected for this turn. Select a Codex account in Console first.";
const PIN_UNAVAILABLE_MESSAGE = "The Codex account pinned to this turn is no longer available. Start a new turn with a connected Codex account.";
const SIGNED_OUT_MESSAGE = "No Codex sign-in was found. Sign in to Codex in Console first.";

/** OAuth 저장소가 턴 시작 시 발급하는 Codex 계정+연결 핀. */
export interface CodexTurnPin {
  readonly id: string;
  readonly connectionKey: string;
}

/**
 * 한 논리 턴이 시작 시점에 고정한 Codex 선택 상태.
 * 시작 시 미선택(`null`)도 `unselected`로 고정해, 턴 도중 계정이 선택돼도 해당 턴에서는 쓰지 않는다.
 */
export type CodexPinnedSelection =
  | { readonly kind: "pinned"; readonly pin: CodexTurnPin }
  | { readonly kind: "unselected" };

export interface CodexTurnSubscriptionAuth {
  readonly accessToken: string;
  readonly accountId: string;
}

export type CodexTurnAuthRefusalReason =
  | "invalid_slot"
  | "turn_draining"
  | "unselected"
  | "pin_unavailable"
  | "signed_out";

export interface CodexTurnAuthRequest {
  /** 요청 헤더에 `x-fleet-execution-slot`이 실려 왔는지 여부(빈 값·다중 값 포함). */
  readonly slotHeaderPresent: boolean;
  /** 정규화된 슬롯 토큰. 헤더가 있었는데 형식이 잘못됐거나 중복되면 `undefined`다. */
  readonly slotToken?: string;
}

export type CodexTurnAuthResolution =
  | {
      readonly status: "ok";
      readonly auth: CodexTurnSubscriptionAuth;
      /** Codex 캐시(`session_id`·`prompt_cache_key`)·압축·추론 재생 경계 분리용 불투명 SHA-256 해시 키. */
      readonly accountScopeKey: string;
      /** 소속 턴이 취소·종료되거나 슬롯이 폐기되면 중단되는 신호. */
      readonly turnSignal?: AbortSignal;
    }
  | {
      readonly status: "refused";
      readonly reason: CodexTurnAuthRefusalReason;
      readonly message: string;
    };

export interface CodexTurnBinderDeps {
  readonly readSelectedPin: () => CodexTurnPin | null | Promise<CodexTurnPin | null>;
  readonly readSubscription: (
    pin?: CodexTurnPin,
  ) => CodexTurnSubscriptionAuth | null | Promise<CodexTurnSubscriptionAuth | null>;
}

export interface CodexExecutionSlot {
  readonly token: string;
  /** 새 논리 턴을 연다. `selection`을 주면(재시도 승계) 그대로 쓰고, 없으면 현재 선택을 1회 스냅숏한다. */
  beginTurn(options?: { readonly selection?: CodexPinnedSelection }): Promise<CodexPinnedSelection | null>;
  currentSelection(): CodexPinnedSelection | null;
  cancelTurn(options?: { readonly draining?: boolean }): CodexPinnedSelection | null;
  endTurn(options?: { readonly draining?: boolean }): CodexPinnedSelection | null;
  settleDraining(): void;
  revoke(): void;
}

export interface CodexTurnBinder {
  issueSlot(): CodexExecutionSlot;
  resolveAuth(request: CodexTurnAuthRequest): Promise<CodexTurnAuthResolution>;
  dispose(): void;
}

interface TurnState {
  readonly id: number;
  readonly selection: CodexPinnedSelection;
  readonly controller: AbortController;
}

interface SlotState {
  readonly token: string;
  revoked: boolean;
  draining: boolean;
  turnSeq: number;
  activeTurn: TurnState | null;
  openingTurn: Promise<TurnState | null> | null;
}

/**
 * `ANTHROPIC_CUSTOM_HEADERS` 문자열에서 상속된 `x-fleet-execution-slot` 줄을 모두 제거한다.
 * 다른 커스텀 헤더(`x-fleet-model-speed` 등)는 그대로 보존한다.
 */
export function stripCodexExecutionSlotHeader(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const kept = raw
    .split(/\r?\n/u)
    .filter((line) => line.trim() !== "" && (line.split(":", 1)[0] ?? "").trim().toLowerCase() !== FLEET_EXECUTION_SLOT_HEADER);
  return kept.length > 0 ? kept.join("\n") : undefined;
}

/**
 * 자식 env에 호스트가 발급한 슬롯 토큰만 싣는다.
 * `slotToken`이 없더라도 상속된 슬롯 헤더 줄은 반드시 걷어 다른 세션의 슬롯이 새지 않게 막는다.
 */
export function withCodexExecutionSlotEnv(
  inherited: Readonly<Record<string, string | undefined>>,
  slotToken: string | undefined,
): NodeJS.ProcessEnv {
  const next: NodeJS.ProcessEnv = { ...inherited };
  const kept = stripCodexExecutionSlotHeader(next[CUSTOM_HEADERS_ENV]);
  const trimmedToken = slotToken?.trim();
  if (trimmedToken) {
    next[CUSTOM_HEADERS_ENV] = kept
      ? `${kept}\n${FLEET_EXECUTION_SLOT_HEADER}: ${trimmedToken}`
      : `${FLEET_EXECUTION_SLOT_HEADER}: ${trimmedToken}`;
  } else if (kept) {
    next[CUSTOM_HEADERS_ENV] = kept;
  } else {
    delete next[CUSTOM_HEADERS_ENV];
  }
  return next;
}

/**
 * 요청 헤더의 실행 슬롯 토큰을 읽는다.
 * 중복 헤더(배열 길이 !== 1)나 허용 형식을 벗어난 값은 fail-closed로 `null`을 돌려준다.
 */
export function readExecutionSlotHeader(value: string | readonly string[] | undefined): string | null {
  if (Array.isArray(value)) {
    if (value.length !== 1) return null;
    const only = value[0];
    if (typeof only !== "string") return null;
    const trimmed = only.trim();
    return SLOT_TOKEN_PATTERN.test(trimmed) ? trimmed : null;
  }
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return SLOT_TOKEN_PATTERN.test(trimmed) ? trimmed : null;
}

/**
 * 계정·연결 단위로 캐시·압축·추론 재생 경계를 가르는 불투명 SHA-256 해시 키.
 * 원문 `accountId`·`id`·`connectionKey`를 노출하지 않으며 정상 OAuth 토큰 갱신에서는 불변이다.
 */
export function codexAccountScopeKey(pin: CodexTurnPin, accountId: string): string {
  return createHash("sha256")
    .update(JSON.stringify(["fleet:codex:account-scope:v1", pin.id, pin.connectionKey, accountId]))
    .digest("hex");
}

function normalizePin(pin: CodexTurnPin | null | undefined): CodexTurnPin | null {
  if (!pin) return null;
  const id = typeof pin.id === "string" ? pin.id.trim() : "";
  const connectionKey = typeof pin.connectionKey === "string" ? pin.connectionKey.trim() : "";
  return id.length > 0 && connectionKey.length > 0 ? { id, connectionKey } : null;
}

function normalizeAuth(auth: CodexTurnSubscriptionAuth | null | undefined): CodexTurnSubscriptionAuth | null {
  if (!auth) return null;
  const accessToken = typeof auth.accessToken === "string" ? auth.accessToken.trim() : "";
  const accountId = typeof auth.accountId === "string" ? auth.accountId.trim() : "";
  return accessToken.length > 0 && accountId.length > 0 ? { accessToken, accountId } : null;
}

function cloneSelection(selection: CodexPinnedSelection): CodexPinnedSelection {
  if (selection.kind === "unselected") return { kind: "unselected" };
  return { kind: "pinned", pin: { id: selection.pin.id, connectionKey: selection.pin.connectionKey } };
}

function refused(reason: CodexTurnAuthRefusalReason, message: string): CodexTurnAuthResolution {
  return { status: "refused", reason, message };
}

export function createCodexTurnBinder(deps: CodexTurnBinderDeps): CodexTurnBinder {
  const slots = new Map<string, SlotState>();
  let disposed = false;

  const snapshotSelection = async (): Promise<CodexPinnedSelection> => {
    const selected = normalizePin(await deps.readSelectedPin());
    return selected ? { kind: "pinned", pin: selected } : { kind: "unselected" };
  };

  const openTurnState = async (
    slot: SlotState,
    options: { readonly selection?: CodexPinnedSelection; readonly ifAbsent?: boolean } = {},
  ): Promise<TurnState | null> => {
    if (disposed || slot.revoked) return null;
    if (options.ifAbsent) {
      if (slot.draining) return null;
      if (slot.activeTurn) return slot.activeTurn;
      if (slot.openingTurn) return slot.openingTurn;
    } else {
      slot.draining = false;
      if (slot.activeTurn) {
        slot.activeTurn.controller.abort(new Error("codex_turn_replaced"));
        slot.activeTurn = null;
      }
    }
    const epoch = ++slot.turnSeq;
    const opening = (async (): Promise<TurnState | null> => {
      const selection = options.selection !== undefined
        ? cloneSelection(options.selection)
        : await snapshotSelection();
      if (disposed || slot.revoked || slot.draining || slot.turnSeq !== epoch) return null;
      const turn: TurnState = {
        id: epoch,
        selection,
        controller: new AbortController(),
      };
      slot.activeTurn = turn;
      return turn;
    })();
    slot.openingTurn = opening;
    try {
      return await opening;
    } finally {
      if (slot.openingTurn === opening) slot.openingTurn = null;
    }
  };

  const revokeSlot = (slot: SlotState): void => {
    if (slot.revoked) return;
    slot.revoked = true;
    slot.draining = true;
    slot.turnSeq += 1;
    slot.openingTurn = null;
    slots.delete(slot.token);
    slot.activeTurn?.controller.abort(new Error("codex_slot_revoked"));
    slot.activeTurn = null;
  };

  const issueSlot = (): CodexExecutionSlot => {
    const token = randomBytes(32).toString("base64url");
    const slot: SlotState = {
      token,
      revoked: disposed,
      draining: disposed,
      turnSeq: 0,
      activeTurn: null,
      openingTurn: null,
    };
    if (!disposed) slots.set(token, slot);
    return {
      token,
      async beginTurn(turnOptions) {
        const turn = await openTurnState(slot, turnOptions);
        return turn ? cloneSelection(turn.selection) : null;
      },
      currentSelection() {
        return slot.activeTurn ? cloneSelection(slot.activeTurn.selection) : null;
      },
      cancelTurn(cancelOptions) {
        slot.turnSeq += 1;
        slot.openingTurn = null;
        const previous = slot.activeTurn;
        slot.activeTurn = null;
        slot.draining = cancelOptions?.draining !== false;
        previous?.controller.abort(new Error("codex_turn_cancelled"));
        return previous ? cloneSelection(previous.selection) : null;
      },
      endTurn(endOptions) {
        slot.turnSeq += 1;
        slot.openingTurn = null;
        const previous = slot.activeTurn;
        slot.activeTurn = null;
        slot.draining = endOptions?.draining === true;
        previous?.controller.abort(new Error("codex_turn_ended"));
        return previous ? cloneSelection(previous.selection) : null;
      },
      settleDraining() {
        if (slot.revoked) return;
        slot.draining = false;
      },
      revoke() {
        revokeSlot(slot);
      },
    };
  };

  const resolveAuth = async (request: CodexTurnAuthRequest): Promise<CodexTurnAuthResolution> => {
    if (disposed) return refused("invalid_slot", INVALID_SLOT_MESSAGE);

    if (!request.slotHeaderPresent) {
      const pin = normalizePin(await deps.readSelectedPin());
      if (!pin) return refused("unselected", UNSELECTED_MESSAGE);
      const auth = normalizeAuth(await deps.readSubscription(pin));
      if (!auth) return refused("signed_out", SIGNED_OUT_MESSAGE);
      return {
        status: "ok",
        auth,
        accountScopeKey: codexAccountScopeKey(pin, auth.accountId),
      };
    }

    const slot = request.slotToken ? slots.get(request.slotToken) : undefined;
    if (!slot || slot.revoked) return refused("invalid_slot", INVALID_SLOT_MESSAGE);
    if (slot.draining) return refused("turn_draining", TURN_DRAINING_MESSAGE);

    let turn = slot.activeTurn;
    if (!turn && slot.openingTurn) {
      turn = await slot.openingTurn;
    }
    // 명시적 dispatch 없이 자발 깨움·정상 백그라운드 후속 요청이 오면 현재 선택으로 논리 턴을 연다.
    if (!turn) {
      turn = await openTurnState(slot, { ifAbsent: true });
    }
    if (disposed || slot.revoked) return refused("invalid_slot", INVALID_SLOT_MESSAGE);
    if (!turn || slot.draining || turn.controller.signal.aborted || slot.activeTurn !== turn) {
      return refused("turn_draining", TURN_DRAINING_MESSAGE);
    }
    if (turn.selection.kind === "unselected") {
      return refused("unselected", UNSELECTED_MESSAGE);
    }
    const pin = turn.selection.pin;
    const auth = normalizeAuth(await deps.readSubscription(pin));
    if (disposed || slot.revoked) return refused("invalid_slot", INVALID_SLOT_MESSAGE);
    if (slot.draining || turn.controller.signal.aborted || slot.activeTurn !== turn) {
      return refused("turn_draining", TURN_DRAINING_MESSAGE);
    }
    if (!auth) return refused("pin_unavailable", PIN_UNAVAILABLE_MESSAGE);

    return {
      status: "ok",
      auth,
      accountScopeKey: codexAccountScopeKey(pin, auth.accountId),
      turnSignal: turn.controller.signal,
    };
  };

  return {
    issueSlot,
    resolveAuth,
    dispose() {
      if (disposed) return;
      disposed = true;
      for (const slot of [...slots.values()]) revokeSlot(slot);
      slots.clear();
    },
  };
}
