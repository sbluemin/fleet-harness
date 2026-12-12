import { createHash, randomBytes } from "node:crypto";

/**
 * 호스트가 실행 자식(사령관·지휘관·구성원·격리 세션)에 `ANTHROPIC_CUSTOM_HEADERS`로
 * 1회 주입하는 불투명 상관 슬롯 토큰 헤더.
 *
 * 클라이언트는 계정 ID를 지정할 수 없고, 호스트가 발급한 이 난수 슬롯 토큰만 보낸다.
 * 라우터는 이 토큰을 호스트 인메모리 표에서만 조회하며, 미등록·폐기·변조 값은 전역 폴백 없이
 * 즉시 거절한다.
 *
 * [단일 선택 불변식]
 * 한 슬롯(한 자식 프로세스)은 수명 내내 최대 1개의 `CodexPinnedSelection`(미선택 포함)만
 * 고정한다. 다음 논리 턴에서 선택(계정 id·connectionKey·미선택 여부)이 바뀌면 호스트는
 * 진행 중인 이전 작업이 끝난 뒤 구 슬롯을 `revoke()`하고 구 자식을 닫은 다음 새 슬롯 토큰의
 * 새 자식으로 같은 대화를 재개한다. 따라서 네트워크상 뒤늦게 도착한 이전 턴 요청은 폐기된
 * 구 슬롯 토큰만 들고 오므로 다음 턴의 계정으로 귀속될 수 없다.
 */
export const FLEET_EXECUTION_SLOT_HEADER = "x-fleet-execution-slot";

const CUSTOM_HEADERS_ENV = "ANTHROPIC_CUSTOM_HEADERS";
const SLOT_TOKEN_PATTERN = /^[A-Za-z0-9_-]{32,128}$/u;

const INVALID_SLOT_MESSAGE = "Codex execution slot is invalid or no longer active.";
const TURN_DRAINING_MESSAGE = "Codex turn has already ended and cannot accept delayed requests.";
const SELECTION_CHANGED_MESSAGE = "Codex account selection changed; start a new turn on a refreshed session.";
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
  | "selection_changed"
  | "unselected"
  | "pin_unavailable"
  | "signed_out";

export interface CodexTurnAuthRequest {
  /** 요청 헤더에 `x-fleet-execution-slot`이 실려 왔는지 여부(빈 값·다중 값 포함). */
  readonly slotHeaderPresent: boolean;
  /** 정규화된 슬롯 토큰. 헤더가 있었는데 형식이 잘못됐거나 중복되면 `undefined`다. */
  readonly slotToken?: string;
  /** Claude Code 서브에이전트 식별자(`x-claude-code-agent-id`). 메인 에이전트 요청은 `undefined`다. */
  readonly subagentId?: string;
}

export type CodexTurnAuthResolution =
  | {
      readonly status: "ok";
      readonly auth: CodexTurnSubscriptionAuth;
      /** Codex 캐시(`session_id`·`prompt_cache_key`)와 압축 경계 분리용 불투명 SHA-256 해시 키. */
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

export interface CodexExecutionSlotOptions {
  /**
   * 자식이 호스트의 명시적 `dispatch` 없이 스스로 깨어나 새 논리 턴을 열 수 있는지 여부.
   * - `chat-session`: `true` (단, `implicitWakeAllowed`가 참이고 슬롯의 불변 선택이 바뀐 적 없을 때만 허용;
   *   유휴 상태의 일반·압축 요청은 모두 거절한다).
   * - `agent-session`: `false` (모든 턴은 `send()` 경계에서만 열린다).
   */
  readonly allowImplicitTurn?: boolean;
  /** 슬롯 발급 시점에 확정하는 불변 Codex 선택. 지정하면 이 슬롯은 수명 내내 이 선택만 허용한다. */
  readonly selection?: CodexPinnedSelection;
}

export interface CodexExecutionSlot {
  readonly token: string;
  /** 슬롯이 폐기되었는지 여부. */
  isRevoked(): boolean;
  /** 이 슬롯에 영구 고정된 선택. 아직 고정 전이면 `null`. */
  pinnedSelection(): CodexPinnedSelection | null;
  /** 이 슬롯이 주어진 선택으로 다음 턴을 받을 수 있는지(아직 미고정이거나 동일 선택). */
  matchesSelection(selection: CodexPinnedSelection): boolean;
  /**
   * 논리 턴을 연다. 슬롯에 이미 다른 선택이 고정돼 있으면 턴을 열지 않고 `null`을 돌려준다 —
   * 호출자는 이전 작업 종료 뒤 구 슬롯을 `revoke()`하고 새 자식으로 교체해야 한다.
   */
  beginTurn(options?: {
    readonly selection?: CodexPinnedSelection;
    readonly ifAbsent?: boolean;
  }): Promise<CodexPinnedSelection | null>;
  currentSelection(): CodexPinnedSelection | null;
  cancelTurn(options?: { readonly draining?: boolean }): CodexPinnedSelection | null;
  endTurn(options?: { readonly draining?: boolean }): CodexPinnedSelection | null;
  settleDraining(): void;
  setImplicitWakeAllowed(allowed: boolean): void;
  setBackgroundTasksActive(active: boolean): void;
  revoke(): void;
}

export interface CodexTurnBinder {
  /** 현재 Console 전역 Codex 선택을 논리 턴 경계에서 1회 스냅숏한다(미선택 포함). */
  snapshotSelection(): Promise<CodexPinnedSelection>;
  issueSlot(options?: CodexExecutionSlotOptions): CodexExecutionSlot;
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
  readonly allowImplicitTurn: boolean;
  /** 슬롯 수명 동안 `null -> selection` 단 한 번만 고정되는 단일 선택. */
  pinnedSelection: CodexPinnedSelection | null;
  implicitWakeAllowed: boolean;
  hasBackgroundTasks: boolean;
  revoked: boolean;
  draining: boolean;
  turnSeq: number;
  activeTurn: TurnState | null;
  openingTurn: Promise<TurnState | null> | null;
  readonly slotController: AbortController;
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

export function sameCodexPinnedSelection(
  a: CodexPinnedSelection | null | undefined,
  b: CodexPinnedSelection | null | undefined,
): boolean {
  if (a == null || b == null) return a == null && b == null;
  if (a.kind !== b.kind) return false;
  if (a.kind === "unselected") return true;
  return b.kind === "pinned" && a.pin.id === b.pin.id && a.pin.connectionKey === b.pin.connectionKey;
}

/**
 * 계정·연결 단위로 캐시와 압축 경계를 가르는 불투명 SHA-256 해시 키.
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
  ): Promise<{ readonly status: "ok"; readonly turn: TurnState } | { readonly status: "selection_changed" | "unavailable" }> => {
    if (disposed || slot.revoked) return { status: "unavailable" };
    if (options.ifAbsent) {
      if (slot.draining) return { status: "unavailable" };
      if (slot.activeTurn) return { status: "ok", turn: slot.activeTurn };
      if (slot.openingTurn) {
        const awaited = await slot.openingTurn;
        return awaited ? { status: "ok", turn: awaited } : { status: "unavailable" };
      }
    } else {
      slot.draining = false;
      if (slot.activeTurn) {
        slot.activeTurn.controller.abort(new Error("codex_turn_replaced"));
        slot.activeTurn = null;
      }
    }
    const epoch = ++slot.turnSeq;
    let mismatch = false;
    const opening = (async (): Promise<TurnState | null> => {
      const selection = options.selection !== undefined
        ? cloneSelection(options.selection)
        : await snapshotSelection();
      if (disposed || slot.revoked || slot.draining || slot.turnSeq !== epoch) return null;
      // 단일 슬롯 불변식: 이미 다른 선택에 고정된 슬롯은 새 선택으로 재사용할 수 없다.
      if (slot.pinnedSelection !== null && !sameCodexPinnedSelection(slot.pinnedSelection, selection)) {
        mismatch = true;
        return null;
      }
      if (slot.pinnedSelection === null) {
        slot.pinnedSelection = cloneSelection(selection);
      }
      const turn: TurnState = {
        id: epoch,
        selection: cloneSelection(slot.pinnedSelection),
        controller: new AbortController(),
      };
      slot.activeTurn = turn;
      return turn;
    })();
    slot.openingTurn = opening;
    try {
      const turn = await opening;
      if (turn) return { status: "ok", turn };
      return { status: mismatch ? "selection_changed" : "unavailable" };
    } finally {
      if (slot.openingTurn === opening) slot.openingTurn = null;
    }
  };

  const revokeSlot = (slot: SlotState): void => {
    if (slot.revoked) return;
    slot.revoked = true;
    slot.draining = true;
    slot.hasBackgroundTasks = false;
    slot.turnSeq += 1;
    slot.openingTurn = null;
    slots.delete(slot.token);
    slot.activeTurn?.controller.abort(new Error("codex_slot_revoked"));
    slot.activeTurn = null;
    slot.slotController.abort(new Error("codex_slot_revoked"));
  };

  const issueSlot = (options: CodexExecutionSlotOptions = {}): CodexExecutionSlot => {
    const token = randomBytes(32).toString("base64url");
    const slot: SlotState = {
      token,
      allowImplicitTurn: options.allowImplicitTurn === true,
      pinnedSelection: options.selection ? cloneSelection(options.selection) : null,
      implicitWakeAllowed: false,
      hasBackgroundTasks: false,
      revoked: disposed,
      draining: disposed,
      turnSeq: 0,
      activeTurn: null,
      openingTurn: null,
      slotController: new AbortController(),
    };
    if (!disposed) slots.set(token, slot);
    return {
      token,
      isRevoked() {
        return slot.revoked;
      },
      pinnedSelection() {
        return slot.pinnedSelection ? cloneSelection(slot.pinnedSelection) : null;
      },
      matchesSelection(selection) {
        if (slot.revoked) return false;
        return slot.pinnedSelection === null || sameCodexPinnedSelection(slot.pinnedSelection, selection);
      },
      async beginTurn(turnOptions) {
        const opened = await openTurnState(slot, turnOptions);
        return opened.status === "ok" ? cloneSelection(opened.turn.selection) : null;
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
      setImplicitWakeAllowed(allowed) {
        slot.implicitWakeAllowed = allowed;
      },
      setBackgroundTasksActive(active) {
        if (slot.revoked) return;
        slot.hasBackgroundTasks = active;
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

    if (request.subagentId !== undefined && request.subagentId.trim().length > 0) {
      if (slot.openingTurn) {
        await slot.openingTurn;
        if (disposed || slot.revoked) return refused("invalid_slot", INVALID_SLOT_MESSAGE);
      }
      // 슬롯 수명당 단일 선택이 보장되므로 열린 턴 또는 살아 있는 백그라운드 작업이 있는 동안
      // 서브에이전트는 항상 이 슬롯의 유일한 고정 선택만 따른다. 유휴·미고정 상태에서는 거절한다.
      const selection = slot.pinnedSelection;
      if (selection === null || (slot.activeTurn === null && !slot.hasBackgroundTasks)) {
        return refused("turn_draining", TURN_DRAINING_MESSAGE);
      }
      if (selection.kind === "unselected") {
        return refused("unselected", UNSELECTED_MESSAGE);
      }
      const auth = normalizeAuth(await deps.readSubscription(selection.pin));
      if (disposed || slot.revoked || slot.slotController.signal.aborted) {
        return refused("invalid_slot", INVALID_SLOT_MESSAGE);
      }
      if (!auth) return refused("pin_unavailable", PIN_UNAVAILABLE_MESSAGE);
      return {
        status: "ok",
        auth,
        accountScopeKey: codexAccountScopeKey(selection.pin, auth.accountId),
        turnSignal: slot.slotController.signal,
      };
    }

    if (slot.draining) return refused("turn_draining", TURN_DRAINING_MESSAGE);

    let turn = slot.activeTurn;
    if (!turn && slot.openingTurn) {
      turn = await slot.openingTurn;
    }
    if (!turn) {
      // 유휴 슬롯에서는 일반 요청은 물론 압축 요청도 임의로 새 선택을 열지 못한다.
      // 호스트가 명시적으로 열어 둔 자발 깨움(handover·완료된 백그라운드 보고·예약 깨움)만 허용한다.
      const canImplicitOpen = slot.allowImplicitTurn
        && slot.implicitWakeAllowed
        && !slot.draining
        && !slot.revoked;
      if (!canImplicitOpen) return refused("turn_draining", TURN_DRAINING_MESSAGE);
      const opened = await openTurnState(slot, { ifAbsent: true });
      if (opened.status === "selection_changed") {
        return refused("selection_changed", SELECTION_CHANGED_MESSAGE);
      }
      turn = opened.status === "ok" ? opened.turn : null;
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
    snapshotSelection,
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
