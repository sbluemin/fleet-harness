import { createRequestSignal } from "./capture-request-signal.js";
import { createContext, useContext, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import type { ManagedComputerStreamTarget, ManagedConsoleControls } from "../../../slots/index.js";
import { useConsoleLocale, useT } from "../../../core/client/src/i18n/index.js";
import { getServerConsoleState, setObjectiveUseRequestIds, subscribeServerConsoleState } from "../../../core/client/src/integration/store.js";
import { subscribeServerConsoleChannel } from "../../../core/client/src/integration/objective-records-sse.js";
import { getFleetMachines, onEveryMachine, useFleetMachines } from "../../../core/client/src/runtime/fleet.js";
import { useMachine } from "../../../core/client/src/runtime/machine-scope.js";
import { useOptionalScreenSlots, useSlotValue } from "../../../core/client/src/runtime/screen-context.js";
import { createServerBucket } from "../../../core/client/src/runtime/server-bucket.js";
import type { ServerStore } from "../../../core/client/src/runtime/server-store.js";
import { commodoreBrowserSpaceId, commodoreOfBrowserSpace } from "@fleet-console/protocol/desktop/browser-chrome";
import type { BrowserChatPreview } from "@fleet-console/protocol/features/browser/shared/chat-preview";
import { COMPUTER_USE_STOP_OPERATOR_PATH, type ComputerUseOperator } from "@fleet-console/protocol/features/computer-use/shared/status";
import {
  DESKTOP_OFFSCREEN_PREVIEW_STILL_PATH,
  REMOTE_PREVIEW_INTERVAL_MS,
  REMOTE_PREVIEW_STALE_MS,
  REMOTE_PREVIEW_TARGET_PARAM,
  REMOTE_PREVIEW_VIEWERS_EVENT,
} from "@fleet-console/protocol/features/computer-use/shared/remote-preview";
import { RemoteStreamCanvas } from "../../../foundation/remote-stream/index.js";
import {
  FloatingShareCard,
  ShareStackHost,
  useHasShareStack,
  type ShareCardStatus,
  type ShareStackLanguage,
} from "../../../foundation/share-card/index.js";
import type { Capture, CaptureFailure, CaptureTarget, RemoteFrame } from "./capture-types.js";
import { useRemoteCaptures } from "./use-remote-captures.js";
import "../../execution/client/agent/computer-screen-share.css";
import { drainResponse } from "../../../connection/response-body.js";

export type { Capture, CaptureFailure, CaptureTarget, RemoteFrame };

function targetCommodoreId(target: CaptureTarget): string | null {
  return typeof target.commodoreId === "string" && target.commodoreId.length > 0 ? target.commodoreId : null;
}

const SCREEN_RECORDING_PERMISSION_REASON = "screen_recording_permission_required" as const;

export type ComputerCaptureResult =
  | { readonly ok: true; readonly stream: MediaStream }
  | { readonly ok: false; readonly failure?: CaptureFailure };

/** `shell.managed`가 이 연결의 창을 캡처할 수 있는가(계약 6.2). */
export function canCaptureManagedTarget(
  managed: ManagedConsoleControls | null,
  connectionId: string | null,
  targets: readonly string[] = managed?.targets.get() ?? [],
): boolean {
  if (managed === null || managed.captureWindow === null || connectionId === null) return false;
  return targets.includes(connectionId);
}

/** `shell.managed.captureWindow(target, windowId)`를 호출해 실패 사유를 화면 코드로 변환한다. */
export async function captureManagedWindow(
  managed: ManagedConsoleControls,
  target: string,
  windowId: string,
): Promise<ComputerCaptureResult> {
  if (managed.captureWindow === null) return { ok: false };
  try {
    const result = await managed.captureWindow(target, windowId);
    if (result.ok) return { ok: true, stream: result.stream };
    return result.reason === "screen-recording-permission"
      ? { ok: false, failure: SCREEN_RECORDING_PERMISSION_REASON }
      : { ok: false };
  } catch {
    return { ok: false };
  }
}

/** `shell.managed.requestPermission(target, kind)`로 OS 권한 요청·설정 열기를 위임한다. */
export async function requestManagedPermission(
  managed: ManagedConsoleControls | null,
  target: string | null,
  kind: "screen-recording" | "accessibility",
): Promise<void> {
  if (managed === null || managed.requestPermission === null || target === null) return;
  await managed.requestPermission(target, kind);
}

const EMPTY_MANAGED_TARGETS: readonly string[] = [];
const NOOP_UNSUBSCRIBE = () => undefined;
const EMPTY_CAPTURES: readonly Capture[] = [];
/** 이 화면을 띄운 Desktop의 관리 자리(`slots.shell.managed`). */
const ManagedControlsContext = createContext<ManagedConsoleControls | null>(null);

function readCaptureTarget(raw: unknown): CaptureTarget | null {
  if (!raw || typeof raw !== "object") return null;
  const record = raw as Record<string, unknown>;
  if (typeof record.id !== "string" || record.id.length === 0) return null;
  const ownerKind = record.ownerKind === "commodore" ? "commodore" : record.ownerKind === "objective" ? "objective" : undefined;
  const objectiveId = typeof record.objectiveId === "string" && record.objectiveId.length > 0 ? record.objectiveId : null;
  const commodoreId = typeof record.commodoreId === "string" && record.commodoreId.length > 0 ? record.commodoreId : null;
  const actor = typeof record.actor === "string" && record.actor.length > 0 ? record.actor : null;
  const title = typeof record.title === "string" ? record.title : "";
  return {
    id: record.id,
    ...(ownerKind ? { ownerKind } : {}),
    objectiveId,
    commodoreId,
    actor,
    title,
    ...(typeof record.offscreen === "boolean" ? { offscreen: record.offscreen } : {}),
    ...(record.minimized === true ? { minimized: true } : {}),
  };
}

interface ParsedLocalCaptureSnapshot {
  readonly targets: readonly CaptureTarget[];
  readonly unavailabilities: readonly { readonly target: CaptureTarget; readonly failure?: CaptureFailure }[];
}

function readLocalCaptureSnapshot(value: unknown): ParsedLocalCaptureSnapshot | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Record<string, unknown>;
  const targets: CaptureTarget[] = [];
  if (Array.isArray(raw.targets)) {
    const seen = new Set<string>();
    for (const item of raw.targets) {
      const parsed = readCaptureTarget(item);
      if (parsed && !seen.has(parsed.id)) {
        seen.add(parsed.id);
        targets.push(parsed);
      }
    }
  } else {
    const single = readCaptureTarget(raw.target);
    if (single) targets.push(single);
  }
  const unavailabilities: { readonly target: CaptureTarget; readonly failure?: CaptureFailure }[] = [];
  if (Array.isArray(raw.unavailabilities)) {
    const seen = new Set<string>();
    for (const item of raw.unavailabilities) {
      if (!item || typeof item !== "object") continue;
      const rec = item as Record<string, unknown>;
      const ownerKind = rec.ownerKind === "commodore" ? "commodore" : "objective";
      const objectiveId = typeof rec.objectiveId === "string" && rec.objectiveId.length > 0 ? rec.objectiveId : null;
      const commodoreId = typeof rec.commodoreId === "string" && rec.commodoreId.length > 0 ? rec.commodoreId : null;
      const actor = typeof rec.actor === "string" && rec.actor.length > 0 ? rec.actor : null;
      if (!objectiveId && !commodoreId) continue;
      const id = typeof rec.id === "string" && rec.id.length > 0
        ? rec.id
        : `unavailable:${ownerKind}:${objectiveId ?? commodoreId ?? ""}:${actor ?? ""}`;
      if (seen.has(id)) continue;
      seen.add(id);
      const failure: CaptureFailure | undefined = rec.reason === "accessibility_permission_required" ? rec.reason : undefined;
      unavailabilities.push({
        target: { id, ownerKind, objectiveId, commodoreId, actor, title: "" },
        ...(failure ? { failure } : {}),
      });
    }
  } else if (targets.length === 0) {
    const unavailableObjectiveId = typeof raw.unavailableObjectiveId === "string" && raw.unavailableObjectiveId.length > 0 ? raw.unavailableObjectiveId : null;
    const unavailableCommodoreId = typeof raw.unavailableCommodoreId === "string" && raw.unavailableCommodoreId.length > 0 ? raw.unavailableCommodoreId : null;
    if (unavailableObjectiveId || unavailableCommodoreId) {
      const failure: CaptureFailure | undefined = raw.unavailableReason === "accessibility_permission_required" ? raw.unavailableReason : undefined;
      const target: CaptureTarget = unavailableObjectiveId
        ? { id: `unavailable:${unavailableObjectiveId}`, ownerKind: "objective", objectiveId: unavailableObjectiveId, commodoreId: null, actor: null, title: "" }
        : { id: `unavailable:${unavailableCommodoreId}`, ownerKind: "commodore", objectiveId: null, commodoreId: unavailableCommodoreId, actor: null, title: "" };
      unavailabilities.push({ target, ...(failure ? { failure } : {}) });
    }
  }
  return { targets, unavailabilities };
}

function previewTargetUrl(path: string, targetId: string): string {
  return `${path}?${REMOTE_PREVIEW_TARGET_PARAM}=${encodeURIComponent(targetId)}`;
}
/** 패널 안 허용 요청 — 서버가 붙잡아 둔 호출 하나(합쳐진 도구 이름·시한). 인자·내용은 없다. */
export interface ObjectiveUseRequest {
  readonly id: string;
  readonly objectiveId: string;
  readonly capability: "computer";
  readonly tools: readonly string[];
  /** 이 요청을 기다리는 참가자(호출한 세션). 공유 컨텍스트에서는 루트(objectiveId)와 다를 수 있다. */
  readonly requestedBy: readonly string[];
  readonly expiresAt: number;
}
export type { BrowserChatPreview, ComputerUseOperator };
type ObjectiveUseActivity = {
  computer: string[];
  /** 컴퓨터를 지금 조작하는 참가자 — 공유 컨텍스트에서는 기기의 주인(computer, 루트)과 다르다. */
  computerActor: string | null;
  /** 자기 세션으로 컴퓨터를 쓰는 사령관들 — 그 사령관의 Objective 가 쓰는 것은 `computer` 가 말한다. */
  computerCommodores: string[];
  /** 로컬 전용 — 원격 응답에는 필드 자체가 없다. */
  computerOperators: readonly ComputerUseOperator[];
  browser: string[];
  /** 자기 세션으로 플릿 브라우저를 쓰는 사령관들 — 그 사령관의 Objective 가 쓰는 것은 `browser` 가 말한다. */
  browserCommodores: string[];
  /** 관리 Desktop 전용 — 같은 사령관 스페이스에서도 참가자별로 한 개씩 유지한다. */
  browserPreviews: readonly BrowserChatPreview[];
  requests: ObjectiveUseRequest[];
};
const EMPTY_ACTIVITY: ObjectiveUseActivity = { computer: [], computerActor: null, computerCommodores: [], computerOperators: [], browser: [], browserCommodores: [], browserPreviews: [], requests: [] };

/** 머신마다 하나인 도구 사용과 창 공유. 사건이 온 머신의 것에만 쓴다. */
interface ShareState {
  readonly activity: ObjectiveUseActivity;
  readonly captures: readonly Capture[];
  /** 지금 이 머신의 창 캡처를 원격 기기가 받아 가는가(서버가 센 시청 세션 수). 호스트 카드의 공유 칩이 읽는다. */
  readonly remoteViewers: number;
  /** 이 머신의 창 카드 자리를 보고 있는 대화 수. 아무도 보지 않으면 원격 영상을 받지 않는다. */
  readonly watchers: number;
  /** 화면에 보이는 정지 화면 카드. */
  readonly visibleStills: ReadonlyMap<string, number>;
}
interface ShareBucket {
  state: ShareState;
  readonly listeners: Set<() => void>;
}
const buckets = createServerBucket<ShareBucket>({
  key: "computer-use:share",
  create: () => ({ state: { activity: EMPTY_ACTIVITY, captures: EMPTY_CAPTURES, remoteViewers: 0, watchers: 0, visibleStills: new Map() }, listeners: new Set() }),
  dispose: (bucket) => bucket.listeners.clear(),
});
function patchShare(machine: ServerStore | null, next: Partial<ShareState>): void {
  const bucket = buckets.of(machine);
  bucket.state = { ...bucket.state, ...next };
  for (const listener of [...bucket.listeners]) listener();
}
function subscribeShare(machine: ServerStore | null, listener: () => void): () => void {
  const { listeners } = buckets.of(machine);
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
function useShare<K extends keyof ShareState>(machine: ServerStore | null, key: K): ShareState[K] {
  const subscribe = useCallback((listener: () => void) => subscribeShare(machine, listener), [machine]);
  const read = useCallback(() => buckets.of(machine).state[key], [machine, key]);
  return useSyncExternalStore(subscribe, read, read);
}
const useActivity = (): ObjectiveUseActivity => useShare(useMachine(), "activity");

async function refreshActivity(machine: ServerStore, signal?: AbortSignal): Promise<void> {
  const before = buckets.of(machine).state.activity;
  const request = createRequestSignal(3000, signal);
  try {
    const response = await machine.request("/api/v1/objective-use", { signal: request.signal });
    if (!response.ok) return;
    const body: unknown = await response.json();
    // 그 사이 도착한 최신 SSE 상태를 덮지 않는다.
    if (!signal?.aborted && buckets.of(machine).state.activity === before) publishActivity(machine, readActivity(body));
  } catch { /* 재조회 실패는 다음 스트림 프레임에 맡긴다. */ }
  finally { request.dispose(); }
}
function publishActivity(machine: ServerStore, activity: ObjectiveUseActivity): void {
  patchShare(machine, { activity });
  setObjectiveUseRequestIds(activity.requests.map((request) => request.objectiveId), machine);
}

export function useStopComputerUseOperator(): (id: string) => Promise<void> {
  const machine = useMachine();
  return useCallback(async (id: string) => {
    if (!id || !machine) return;
    const request = createRequestSignal(5000);
    try {
      const response = await machine.request(COMPUTER_USE_STOP_OPERATOR_PATH, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id }),
        signal: request.signal,
      });
      drainResponse(response);
      // stale(404)이면 전체 중지로 폴백하지 않고 현재 점유 상태만 재조회한다.
      if (response.status === 404) await refreshActivity(machine);
    } catch { /* 네트워크 오류 시 화면을 깨지 않는다. */ }
    finally { request.dispose(); }
  }, [machine]);
}
/** 공용 개별 중지 인라인 버튼 — 기존 조작자 칩·행에만 얹어 쓴다. */
export function ComputerUseStopButton({ operatorId, target, prefix, className }: {
  readonly operatorId: string;
  readonly target: string;
  readonly prefix?: string;
  readonly className?: string;
}) {
  const t = useT();
  const stopOperator = useStopComputerUseOperator();
  const [stopping, setStopping] = useState(false);
  const aliveRef = useRef(true);
  useEffect(() => {
    aliveRef.current = true;
    return () => { aliveRef.current = false; };
  }, []);
  const stopText = t("settings.computerUse.stopOperator");
  const stopAria = t("settings.computerUse.stopOperatorAria", { target });
  return (
    <button
      type="button"
      className={className ? `computer-use-stop-button ${className}` : "computer-use-stop-button"}
      data-computer-stop-id={operatorId}
      disabled={stopping}
      aria-label={stopAria}
      title={stopAria}
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => {
        event.stopPropagation();
        if (stopping) return;
        setStopping(true);
        void stopOperator(operatorId).finally(() => {
          if (aliveRef.current) setStopping(false);
        });
      }}
      onKeyDown={(event) => { if (event.code === "Space") event.stopPropagation(); }}
    >
      {prefix ? `${prefix} · ${stopText}` : stopText}
    </button>
  );
}
function matchObjectiveOperators(operators: readonly ComputerUseOperator[], objectiveIds: readonly string[]): readonly ComputerUseOperator[] {
  if (operators.length === 0 || objectiveIds.length === 0) return [];
  const ids = new Set(objectiveIds);
  return operators.filter((operator) => (operator.objectiveId !== null && ids.has(operator.objectiveId)) || ids.has(operator.actor));
}
function matchCommodoreOperators(operators: readonly ComputerUseOperator[], commodoreId: string | null): readonly ComputerUseOperator[] {
  if (commodoreId === null || operators.length === 0) return [];
  return operators.filter((operator) => operator.commodoreId === commodoreId);
}
export function useObjectiveComputerOperators(objectiveIds: readonly string[]): readonly ComputerUseOperator[] {
  const activity = useActivity();
  return matchObjectiveOperators(activity.computerOperators, objectiveIds);
}
export function useCommodoreComputerOperators(commodoreId: string | null): readonly ComputerUseOperator[] {
  const activity = useActivity();
  return matchCommodoreOperators(activity.computerOperators, commodoreId);
}
export function useObjectiveUse(objectiveId: string) {
  const activity = useActivity();
  return {
    computer: activity.computer.includes(objectiveId) || activity.computerOperators.some((op) => op.objectiveId === objectiveId || op.actor === objectiveId),
    browser: activity.browser.includes(objectiveId),
  };
}
/** 그 사령관 자신의 세션이 지금 사람의 컴퓨터를 조작하는가 — 사이드바의 사령관 줄이 읽는다. */
export function useCommodoreComputerUse(commodoreId: string | null): boolean {
  const activity = useActivity();
  return commodoreId !== null && (activity.computerCommodores.includes(commodoreId) || activity.computerOperators.some((op) => op.commodoreId === commodoreId));
}
/** 그 사령관 자신의 세션이 지금 플릿 브라우저를 쓰는가 — 사이드바의 사령관 줄과 사령관 대화의 지구본이 읽는다. */
export function useCommodoreBrowserUse(commodoreId: string | null): boolean {
  const activity = useActivity();
  return commodoreId !== null && activity.browserCommodores.includes(commodoreId);
}
/** 이 사령관과 소속 목표의 세션들. 목표 채팅에는 프레임 구독을 만들지 않는다. */
export function useCommodoreBrowserPreviews(commodoreId: string | null): readonly BrowserChatPreview[] {
  const { browserPreviews } = useActivity();
  return useMemo(() => {
    if (!commodoreId) return [];
    const spaceId = commodoreBrowserSpaceId(commodoreId);
    return browserPreviews.filter((item) => item.spaceId === spaceId);
  }, [browserPreviews, commodoreId]);
}
/** 가장 가까운 `MachineScope`의 머신이 이 로컬 관리 Desktop 이 직접 관리하는 연결인가(웹·원격은 false). */
export function useManagedDesktopConnection(): boolean {
  const machine = useMachine();
  return useManagedTargets(useContext(ManagedControlsContext)).includes(machine?.id ?? "");
}
function useManagedTargets(managed: ManagedConsoleControls | null): readonly string[] {
  const subscribe = useCallback((listener: () => void) => managed ? managed.targets.subscribe(listener) : NOOP_UNSUBSCRIBE, [managed]);
  const read = useCallback(() => managed ? managed.targets.get() : EMPTY_MANAGED_TARGETS, [managed]);
  return useSyncExternalStore(subscribe, read, read);
}
export type ObjectiveUseTool = "computer" | "browser";
/**
 * 여러 Objective(지휘관 목록 줄의 뿌리와 구성원) 가운데 지금 도구를 쓰는 하나. 한 줄에 여럿이면 컴퓨터 → 브라우저 순으로 하나만 말한다.
 * `actor` 는 쓰는 참가자 — 컴퓨터는 조작자(공유 컨텍스트면 루트와 다르다), 나머지는 걸린 id 다.
 */
export function useObjectivesToolUse(objectiveIds: readonly string[]): { readonly tool: ObjectiveUseTool; readonly actor: string | null; readonly operators?: readonly ComputerUseOperator[] } | null {
  const activity = useActivity();
  const matchedOperators = matchObjectiveOperators(activity.computerOperators, objectiveIds);
  if (matchedOperators.length > 0) {
    return { tool: "computer", actor: matchedOperators[0]!.actor, operators: matchedOperators };
  }
  const first = (ids: readonly string[]) => objectiveIds.find((id) => ids.includes(id)) ?? null;
  const computerOwner = first(activity.computer);
  if (computerOwner !== null) {
    const actor = activity.computer.length === 1 && activity.computerActor !== null && objectiveIds.includes(activity.computerActor)
      ? activity.computerActor
      : computerOwner;
    return { tool: "computer", actor };
  }
  const browser = first(activity.browser);
  return browser !== null ? { tool: "browser", actor: browser } : null;
}
/** 이 Objective 이 답을 기다리는 허용 요청(도구군마다 하나). */
export function useObjectiveUseRequests(objectiveId: string, childSessionIds: readonly string[] = []): readonly ObjectiveUseRequest[] {
  const activity = useActivity();
  const represented = new Set([objectiveId, ...childSessionIds]);
  return activity.requests.filter((request) => represented.has(request.objectiveId));
}
const subscribeFleetShare = (listener: () => void): (() => void) => onEveryMachine((machine) => subscribeShare(machine, listener));
let fleetRequests: { readonly parts: readonly (readonly ObjectiveUseRequest[])[]; readonly all: readonly ObjectiveUseRequest[] } = { parts: [], all: [] };
function readFleetRequests(): readonly ObjectiveUseRequest[] {
  const parts = getFleetMachines().map((machine) => buckets.of(machine).state.activity.requests);
  if (parts.length !== fleetRequests.parts.length || parts.some((part, index) => part !== fleetRequests.parts[index])) {
    fleetRequests = { parts, all: parts.flat() };
  }
  return fleetRequests.all;
}
/** 함대의 모든 머신이 답을 기다리는 허용 요청 전부. 목표 id로 가려 쓴다. */
export function useAllObjectiveUseRequests(): readonly ObjectiveUseRequest[] {
  return useSyncExternalStore(subscribeFleetShare, readFleetRequests, readFleetRequests);
}

function readRequests(value: unknown): ObjectiveUseRequest[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item): ObjectiveUseRequest[] => {
    if (!item || typeof item !== "object") return [];
    const record = item as Record<string, unknown>;
    if (typeof record.id !== "string" || typeof record.objectiveId !== "string" || record.capability !== "computer" || typeof record.expiresAt !== "number") return [];
    const tools = Array.isArray(record.tools) ? record.tools.filter((tool): tool is string => typeof tool === "string") : [];
    const requestedBy = Array.isArray(record.requestedBy) ? record.requestedBy.filter((id): id is string => typeof id === "string") : [];
    return [{ id: record.id, objectiveId: record.objectiveId, capability: record.capability, tools, requestedBy: requestedBy.length > 0 ? requestedBy : [record.objectiveId], expiresAt: record.expiresAt }];
  });
}

function readOperators(value: unknown): ComputerUseOperator[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item): ComputerUseOperator[] => {
    if (!item || typeof item !== "object") return [];
    const record = item as Record<string, unknown>;
    if (typeof record.id !== "string" || record.id.length === 0 || typeof record.actor !== "string" || record.actor.length === 0) return [];
    const objectiveId = typeof record.objectiveId === "string" && record.objectiveId.length > 0 ? record.objectiveId : null;
    const commodoreId = typeof record.commodoreId === "string" && record.commodoreId.length > 0 ? record.commodoreId : null;
    const apps = Array.isArray(record.apps) ? record.apps.filter((app): app is string => typeof app === "string" && app.length > 0) : [];
    return [{ id: record.id, objectiveId, commodoreId, actor: record.actor, apps }];
  });
}

function readBrowserPreviews(value: unknown): BrowserChatPreview[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const out: BrowserChatPreview[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object") continue;
    const record = item as Record<string, unknown>;
    if (
      typeof record.ownerId !== "string" || record.ownerId.length === 0 ||
      typeof record.participantId !== "string" || record.participantId.length === 0 ||
      typeof record.spaceId !== "string" || !commodoreOfBrowserSpace(record.spaceId) ||
      typeof record.tabId !== "string" || record.tabId.length === 0 ||
      typeof record.title !== "string" ||
      typeof record.url !== "string"
    ) continue;
    if (record.source !== undefined && record.source !== "chrome") continue;
    const identity = `${record.source ?? "browser"}:${record.participantId}`;
    if (seen.has(identity)) continue;
    seen.add(identity);
    const actor = {
      ownerId: record.ownerId,
      participantId: record.participantId,
      actorLabel: typeof record.actorLabel === "string" ? record.actorLabel : "",
      spaceId: record.spaceId,
      tabId: record.tabId,
    };
    if (record.source === "chrome") {
      // External Chrome has no built-in browser return action, reason, URL or deadline.
      const paused = record.action === "handoff";
      const activity = paused ? undefined : record.chromeActivity;
      const name = record.chromeActivityLabel;
      const named = activity === "input" || activity === "button" || activity === "link";
      const label = named && typeof name === "string" && /^[\p{L}\p{M} '’()-]{1,20}$/u.test(name) ? name.trim() : "";
      out.push({
        ...actor, source: "chrome", title: "Chrome", url: "", action: paused ? "handoff" : null,
        ...(named || activity === "click" || activity === "scroll" || activity === "read" || activity === "capture"
          ? { chromeActivity: activity } : {}),
        ...(label && { chromeActivityLabel: label }),
      });
      continue;
    }
    const action = typeof record.action === "string" && record.action.trim().length > 0 ? record.action.trim() : null;
    const handoffExpiresAt = typeof record.handoffExpiresAt === "number" && Number.isFinite(record.handoffExpiresAt)
      ? record.handoffExpiresAt
      : record.handoffExpiresAt === null
        ? null
        : undefined;
    const handoffReason = typeof record.handoffReason === "string" && record.handoffReason.trim().length > 0
      ? record.handoffReason.trim()
      : record.handoffReason === null
        ? null
        : undefined;
    out.push({
      ...actor,
      title: record.title,
      url: record.url,
      action,
      ...(handoffExpiresAt !== undefined ? { handoffExpiresAt } : {}),
      ...(handoffReason !== undefined ? { handoffReason } : {}),
    });
  }
  return out;
}

/** objective-use 스냅샷(SSE 프레임과 /api/v1/objective-use 응답이 같은 모양)을 읽는다. */
function readActivity(value: unknown): ObjectiveUseActivity {
  if (!value || typeof value !== "object") return EMPTY_ACTIVITY;
  const record = value as Record<string, unknown>;
  const ids = (v: unknown) => Array.isArray(v) ? v.filter((id): id is string => typeof id === "string") : [];
  const requests = readRequests(record.requests);
  const computerOperators = readOperators(record.computerOperators);
  const browserPreviews = readBrowserPreviews(record.browserPreviews);
  return { computer: ids(record.computer), computerActor: typeof record.computerActor === "string" ? record.computerActor : null, computerCommodores: ids(record.computerCommodores), computerOperators, browser: ids(record.browser), browserCommodores: ids(record.browserCommodores), browserPreviews, requests };
}

/** 함대의 머신마다 도구 사용과 창 공유를 받는다. 채팅은 자기 머신의 창만 표시한다. */
export function ComputerScreenShareProvider({
  children,
  managed,
}: {
  readonly children: ReactNode;
  /** `slots.shell.managed`. 생략 시 바인딩된 슬롯에서 읽는다. */
  readonly managed?: ManagedConsoleControls | null;
}) {
  const machines = useFleetMachines();
  const screenSlots = useOptionalScreenSlots();
  const controls = managed !== undefined ? managed : (screenSlots?.shell.managed ?? null);
  return <ManagedControlsContext.Provider value={controls}>
    {machines.map((machine) => <MachineShare key={machine.id} machine={machine} managed={controls} />)}
    {children}
  </ManagedControlsContext.Provider>;
}

/** 머신 하나의 도구 사용과 영상 수명. 화면에는 아무것도 그리지 않는다. */
function MachineShare({ machine, managed }: { readonly machine: ServerStore; readonly managed: ManagedConsoleControls | null }) {
  const machineStatus = useSlotValue(machine.connection.status);
  const serverCanFetch = machineStatus === "open" || machineStatus === "reconnecting";
  const localCaptureEnabled = canCaptureManagedTarget(managed, machine.id, useManagedTargets(managed));
  const watched = useShare(machine, "watchers") > 0;
  const visibleStillCards = useShare(machine, "visibleStills");
  const [localCaptures, setLocalCaptures] = useState<readonly Capture[]>(EMPTY_CAPTURES);
  const [localStills, setLocalStills] = useState<ReadonlyMap<string, string>>(() => new Map());
  const remoteCaptures = useRemoteCaptures(machine, serverCanFetch && watched);
  useEffect(() => {
    if (!serverCanFetch) return undefined;
    const unsubscribe = subscribeServerConsoleChannel(machine, "objective-use:state", (payload) => publishActivity(machine, readActivity(payload)));
    // 스트림의 핸드셰이크 스냅샷보다 늦게 붙을 수 있다 — 1회 조회로 그 틈을 메운다.
    // 이후 변화는 스트림이, 재연결은 서버가 다시 보내는 핸드셰이크 스냅샷이 채운다.
    const initial = new AbortController();
    void refreshActivity(machine, initial.signal);
    return () => { initial.abort(); unsubscribe(); publishActivity(machine, EMPTY_ACTIVITY); };
  }, [machine, serverCanFetch]);
  useEffect(() => {
    if (!serverCanFetch || !localCaptureEnabled || managed === null) return;
    let disposed = false;
    let acquiring = false;
    let streamed = false;
    const controller = new AbortController();
    interface LocalCaptureSlot {
      target: CaptureTarget;
      stream: MediaStream | null;
      failed: boolean;
      failure?: CaptureFailure;
      attempted: boolean;
      generation: number;
      readonly retry: () => void;
    }
    const slots = new Map<string, LocalCaptureSlot>();
    let unavailableCaptures: Capture[] = [];
    const stopSlotStream = (slot: LocalCaptureSlot) => {
      slot.stream?.getTracks().forEach((track) => track.stop());
      slot.stream = null;
    };
    // 관리 Desktop 공용 송신 포트로 기존 승인된 라이브 MediaStream과 오프스크린 대상 목록만 동기화한다.
    const syncRemoteSender = () => {
      const senderPort = managed.remoteStreamSender;
      if (!senderPort) return;
      const nextTargets: ManagedComputerStreamTarget[] = [];
      for (const slot of slots.values()) {
        if (slot.target.offscreen || slot.stream !== null) {
          nextTargets.push({
            targetId: slot.target.id,
            stream: slot.target.offscreen ? null : slot.stream,
            offscreen: slot.target.offscreen === true,
            ...(slot.target.minimized === true ? { minimized: true } : {}),
          });
        }
      }
      senderPort.syncComputerTargets(machine.id, nextTargets);
    };
    const publishLocalCaptures = () => {
      if (disposed) return;
      const next: Capture[] = [];
      for (const slot of slots.values()) {
        if (slot.target.offscreen) {
          next.push({ target: slot.target, stream: null, failed: false });
        } else if (slot.stream) {
          next.push({ target: slot.target, stream: slot.stream, failed: false });
        } else if (slot.failed) {
          next.push({
            target: slot.target,
            stream: null,
            failed: true,
            retry: slot.retry,
            ...(slot.failure ? { failure: slot.failure } : {}),
          });
        }
      }
      if (unavailableCaptures.length > 0) next.push(...unavailableCaptures);
      setLocalCaptures(next.length > 0 ? next : EMPTY_CAPTURES);
    };
    const nextAcquireSlot = (): LocalCaptureSlot | null => {
      for (const slot of slots.values()) {
        if (!slot.target.offscreen && !slot.stream && !slot.attempted) return slot;
      }
      return null;
    };
    const pumpAcquire = () => {
      if (disposed || acquiring) return;
      const slot = nextAcquireSlot();
      if (!slot) return;
      slot.attempted = true;
      void acquireSlot(slot);
    };
    const acquireSlot = async (slot: LocalCaptureSlot) => {
      const targetId = slot.target.id;
      const generation = slot.generation;
      acquiring = true;
      try {
        const acquired = await captureManagedWindow(managed, machine.id, targetId);
        const liveSlot = slots.get(targetId);
        if (disposed || liveSlot !== slot || slot.generation !== generation || slot.target.offscreen) {
          if (acquired.ok) acquired.stream.getTracks().forEach((track) => track.stop());
          return;
        }
        if (!acquired.ok) {
          slot.stream = null;
          slot.failed = true;
          slot.failure = acquired.failure;
          publishLocalCaptures();
          return;
        }
        const next = acquired.stream;
        slot.stream = next;
        slot.failed = false;
        slot.failure = undefined;
        syncRemoteSender();
        next.getVideoTracks()[0]?.addEventListener("ended", () => {
          if (slots.get(targetId) !== slot || slot.stream !== next) return;
          stopSlotStream(slot);
          syncRemoteSender();
          if (!disposed) {
            slot.failed = true;
            slot.failure = undefined;
            publishLocalCaptures();
          }
        }, { once: true });
        publishLocalCaptures();
      } finally {
        acquiring = false;
        pumpAcquire();
      }
    };
    const apply = (value: unknown) => {
      if (disposed) return;
      const parsed = readLocalCaptureSnapshot(value);
      if (!parsed) return;
      const nextIds = new Set(parsed.targets.map((target) => target.id));
      for (const [id, slot] of [...slots]) {
        if (!nextIds.has(id)) {
          slot.generation++;
          stopSlotStream(slot);
          slots.delete(id);
        }
      }
      const ordered = new Map<string, LocalCaptureSlot>();
      for (const target of parsed.targets) {
        const existing = slots.get(target.id);
        if (existing) {
          const modeChanged = (target.offscreen === true) !== (existing.target.offscreen === true);
          existing.target = target;
          if (modeChanged) {
            existing.generation++;
            stopSlotStream(existing);
            existing.attempted = false;
            existing.failed = false;
            existing.failure = undefined;
          }
          ordered.set(target.id, existing);
        } else {
          const slot: LocalCaptureSlot = {
            target,
            stream: null,
            failed: false,
            attempted: false,
            generation: 0,
            retry: () => {
              if (disposed || slots.get(target.id) !== slot || slot.target.offscreen) return;
              slot.generation++;
              stopSlotStream(slot);
              slot.attempted = false;
              slot.failed = false;
              slot.failure = undefined;
              syncRemoteSender();
              publishLocalCaptures();
              pumpAcquire();
            },
          };
          ordered.set(target.id, slot);
        }
      }
      slots.clear();
      for (const [id, slot] of ordered) slots.set(id, slot);
      unavailableCaptures = parsed.unavailabilities.map(({ target, failure }) => ({
        target,
        stream: null,
        failed: true,
        ...(failure ? { failure } : {}),
      }));
      syncRemoteSender();
      publishLocalCaptures();
      // 같은 실패 대상은 자동으로 재시도하지 않는다. 새 대상이나 명시적 재시도만 획득을 재개한다.
      pumpAcquire();
    };
    const unsubscribe = subscribeServerConsoleChannel(machine, "computer-capture:state", (payload) => {
      streamed = true;
      apply(payload);
    });
    // 서버는 이 이벤트를 이 Console을 띄운 로컬 Desktop에만 보낸다(호스트 카드의 원격 공유 칩 표시 전용).
    const unsubscribeViewers = subscribeServerConsoleChannel(machine, REMOTE_PREVIEW_VIEWERS_EVENT, (payload) => {
      const count = payload && typeof payload === "object" ? (payload as { count?: unknown }).count : 0;
      const viewers = typeof count === "number" && Number.isFinite(count) && count > 0 ? count : 0;
      patchShare(machine, { remoteViewers: viewers });
    });
    const releaseOfflineCapture = () => {
      if (getServerConsoleState(machine).connection !== "offline") return;
      // 마지막 해제 프레임 없이 끊겨도 로컬 캡처는 멈춘다. 늦은 GET·획득 결과도 되살리지 못한다.
      streamed = true;
      for (const slot of slots.values()) {
        slot.generation++;
        stopSlotStream(slot);
      }
      slots.clear();
      unavailableCaptures = [];
      syncRemoteSender();
      setLocalCaptures(EMPTY_CAPTURES);
    };
    const unsubscribeConnection = subscribeServerConsoleState(machine, releaseOfflineCapture);
    releaseOfflineCapture();
    // mount가 핸드셰이크보다 늦으면 한 번만 보정한다. 재연결과 이후 변화는 SSE가 맡는다.
    const initialCapture = createRequestSignal(3000, controller.signal);
    void machine.request("/api/v1/desktop/computer-capture", { signal: initialCapture.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error("capture_target_unavailable");
        const body: unknown = await response.json();
        if (!streamed) apply(body);
      })
      .catch(() => undefined)
      .finally(initialCapture.dispose);
    return () => {
      disposed = true;
      controller.abort();
      unsubscribe();
      unsubscribeViewers();
      unsubscribeConnection();
      for (const slot of slots.values()) {
        slot.generation++;
        stopSlotStream(slot);
      }
      slots.clear();
      unavailableCaptures = [];
      managed.remoteStreamSender?.syncComputerTargets(machine.id, []);
      setLocalCaptures(EMPTY_CAPTURES);
      patchShare(machine, { remoteViewers: 0 });
    };
  }, [machine, serverCanFetch, localCaptureEnabled, managed]);
  const wantedStillIds = localCaptures
    .filter((entry) => entry.target.offscreen === true && visibleStillCards.has(entry.target.id))
    .map((entry) => entry.target.id);
  const wantedStillKey = wantedStillIds.join("\0");
  const visibleStillCardsRef = useRef(visibleStillCards);
  visibleStillCardsRef.current = visibleStillCards;
  const stillPollersRef = useRef<Map<string, { readonly stop: () => void }>>(new Map());
  useEffect(() => {
    const pollers = stillPollersRef.current;
    return () => {
      for (const poller of pollers.values()) poller.stop();
      pollers.clear();
      setLocalStills(new Map());
    };
  }, [machine]);
  useEffect(() => {
    const pollers = stillPollersRef.current;
    const wantedIds = wantedStillKey ? wantedStillKey.split("\0") : [];
    const wantedSet = new Set(wantedIds);
    for (const [id, poller] of [...pollers]) {
      if (!wantedSet.has(id)) {
        poller.stop();
        pollers.delete(id);
      }
    }
    for (const id of wantedIds) {
      if (pollers.has(id)) continue;
      const controller = new AbortController();
      let url: string | null = null;
      let fetching = false;
      const clearUrl = () => {
        if (url) { URL.revokeObjectURL(url); url = null; }
        setLocalStills((previous) => {
          if (!previous.has(id)) return previous;
          const next = new Map(previous);
          next.delete(id);
          return next;
        });
      };
      const read = async () => {
        if (fetching || controller.signal.aborted) return;
        const visible = visibleStillCardsRef.current.has(id);
        if (!visible) return;
        fetching = true;
        try {
          let jpeg: Blob;
          const fetchRequest = createRequestSignal(5000, controller.signal);
          try {
            const response = await machine.request(previewTargetUrl(DESKTOP_OFFSCREEN_PREVIEW_STILL_PATH, id), {
              method: "POST", cache: "no-store", signal: fetchRequest.signal,
            });
            if (controller.signal.aborted) return;
            if (response.status !== 200) return;
            jpeg = await response.blob();
          } finally {
            fetchRequest.dispose();
          }
          if (controller.signal.aborted) return;
          if (visibleStillCardsRef.current.has(id)) {
            if (url) URL.revokeObjectURL(url);
            url = URL.createObjectURL(jpeg);
            const nextUrl = url;
            setLocalStills((previous) => {
              const next = new Map(previous);
              next.set(id, nextUrl);
              return next;
            });
          } else if (url) {
            clearUrl();
          }
        } catch { /* 실패한 장은 다음 간격에 다시 시도한다. */ }
        finally { fetching = false; }
      };
      void read();
      const timer = setInterval(() => void read(), REMOTE_PREVIEW_INTERVAL_MS);
      pollers.set(id, {
        stop: () => {
          controller.abort();
          clearInterval(timer);
          clearUrl();
        },
      });
    }
  }, [machine, wantedStillKey]);
  const captures = useMemo<readonly Capture[]>(() => localCaptures.length === 0 ? remoteCaptures : localCaptures.map((entry) => (
    entry.target.offscreen
      ? { ...entry, localStillUrl: visibleStillCards.has(entry.target.id) ? (localStills.get(entry.target.id) ?? null) : null }
      : entry
  )), [localCaptures, localStills, remoteCaptures, visibleStillCards]);
  useEffect(() => { patchShare(machine, { captures }); }, [captures, machine]);
  useEffect(() => () => patchShare(machine, { captures: EMPTY_CAPTURES }), [machine]);
  return null;
}

function reportStillCardVisibility(machine: ServerStore | null, id: string, visible: boolean): void {
  const next = new Map(buckets.of(machine).state.visibleStills);
  const count = (next.get(id) ?? 0) + (visible ? 1 : -1);
  if (count > 0) next.set(id, count);
  else next.delete(id);
  patchShare(machine, { visibleStills: next });
}

/** `actor` 콜백이 사령관 자기 자신·지휘관·구성원을 구분할 때 읽는 창 식별자. */
export type ComputerScreenShareActorTarget = Pick<CaptureTarget, "id" | "ownerKind" | "objectiveId" | "commodoreId" | "actor">;

/**
 * 카드 하나(`target`)에 대응하는 로컬 조작자 목록만 고른다.
 * 사령관 채팅에서는 사령관 자신(`objectiveId === null`)과 소속 목표 조작자(`objectiveId !== null`)가 함께 서므로,
 * 다른 조작자의 중지 버튼이 잘못 붙지 않게 소유 범위와 `actor`가 일치하는 항목만 돌려준다.
 */
function matchOperatorsForTarget(
  operators: readonly ComputerUseOperator[],
  target: CaptureTarget,
): readonly ComputerUseOperator[] {
  if (operators.length === 0) return [];
  const commodoreId = targetCommodoreId(target);
  const byOwner = target.ownerKind === "commodore" || target.objectiveId === null
    ? (commodoreId !== null
      ? operators.filter((op) => op.objectiveId === null && op.commodoreId === commodoreId)
      : [])
    : operators.filter((op) => op.objectiveId === target.objectiveId);
  if (byOwner.length === 0) return [];
  if (target.actor !== null) {
    return byOwner.filter((op) => op.actor === target.actor);
  }
  return byOwner.length === 1 ? byOwner : [];
}

function ComputerScreenShareCard({
  own,
  commodoreId,
  actor,
  className,
  index,
  language,
}: {
  readonly own: Capture;
  readonly commodoreId: string;
  readonly actor?: (participantId: string, target: ComputerScreenShareActorTarget) => ReactNode;
  readonly className?: string;
  readonly index: number;
  readonly language: ShareStackLanguage;
}) {
  const t = useT();
  const activity = useActivity();
  const machine = useMachine();
  const remoteViewers = useShare(machine, "remoteViewers");
  const managed = useContext(ManagedControlsContext);
  const requestPermission = (kind: "screen-recording" | "accessibility"): void => {
    void requestManagedPermission(managed, machine?.id ?? null, kind).catch(() => undefined);
  };
  const [videoEl, setVideoEl] = useState<HTMLVideoElement | null>(null);
  const [cardElement, setCardElement] = useState<HTMLElement | null>(null);
  const visibleOperators = matchOperatorsForTarget(activity.computerOperators, own.target);
  const cardActorId = own.target.actor
    ?? (own.target.ownerKind === "commodore" || own.target.objectiveId === null
      ? commodoreId
      : own.target.objectiveId);
  /** 이 실패에 대해 권한 요청을 보냈는가. 다른 실패(새 대상·다른 사유)가 오면 버튼을 되살린다. */
  const [accessibilityRequested, setAccessibilityRequested] = useState<string | null>(null);
  /** 이 실패에 대해 화면 기록 설정을 열었는가. 다른 대상이 오면 버튼을 되살린다. */
  const [screenSettingsOpened, setScreenSettingsOpened] = useState<string | null>(null);
  const stillId = own.target.offscreen ? own.target.id : null;
  useEffect(() => {
    if (!stillId || !cardElement) return;
    let intersects = false;
    let visible = false;
    const update = () => {
      const next = intersects && document.visibilityState === "visible" &&
        (cardElement.checkVisibility?.({ visibilityProperty: true }) ?? true);
      if (next !== visible) { visible = next; reportStillCardVisibility(machine, stillId, visible); }
    };
    const observer = new IntersectionObserver(([entry]) => { intersects = entry?.isIntersecting === true; update(); });
    observer.observe(cardElement);
    document.addEventListener("visibilitychange", update);
    return () => {
      observer.disconnect();
      document.removeEventListener("visibilitychange", update);
      if (visible) reportStillCardVisibility(machine, stillId, false);
    };
  }, [stillId, cardElement, machine]);

  const remote = own.remote;
  const remoteLive = remote !== undefined && !remote.off;
  /** 미리보기 자리(영상 또는 원격 스트림/로컬 정지 화면)가 있는가 — 크기·최대화·끌기 규칙은 둘이 같다. */
  const media = Boolean(own.stream) || remoteLive || stillId !== null;
  const localStillUrl = own.localStillUrl ?? null;
  /** 최소화된 창은 정지 화면이 없다 — 호스트 카드와 원격 full 카드가 같은 사유 문구를 쓴다. */
  const minimizedStill = own.target.minimized === true && (remote ? remoteLive : stillId !== null);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!remoteLive) return;
    // 5초를 넘긴 직후 보이도록 반 초마다 본다. 초수는 화면에만 바뀌고 스크린리더에는 한 번만 알린다.
    const timer = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(timer);
  }, [remoteLive]);
  // 첫 장 전이면 기다리기 시작한 때부터, 이후엔 마지막 새 프레임부터 센다(정상 재생 중 React 재렌더 없이 최신 시각 읽기).
  const remoteLastFrameAt = remote ? (remote.getLastFrameAt ? remote.getLastFrameAt() : remote.lastFrameAt) : null;
  const remoteSince = remote ? remoteLastFrameAt ?? remote.waitingSince : null;
  const staleSeconds = remoteLive && !minimizedStill && remoteSince !== null && now - remoteSince > REMOTE_PREVIEW_STALE_MS ? Math.floor((now - remoteSince) / 1000) : null;
  const stale = staleSeconds !== null;
  /** 스크린리더에는 지연이 시작될 때 한 번만 알린다. 초수는 매초 읽히지 않는다. */
  const [announcement, setAnnouncement] = useState("");
  const staleSecondsRef = useRef<number | null>(null);
  staleSecondsRef.current = staleSeconds;
  useEffect(() => {
    setAnnouncement(stale ? t("settings.computerUse.remotePreviewStale", { seconds: String(staleSecondsRef.current ?? 0) }) : "");
  }, [stale, t]);

  useEffect(() => {
    const stream = own.stream;
    if (!videoEl || !stream) return;
    videoEl.srcObject = stream;
    void videoEl.play().catch(() => undefined);
    return () => {
      videoEl.srcObject = null;
    };
  }, [videoEl, own.stream]);

  const chip = visibleOperators.length === 0 && actor && cardActorId ? actor(cardActorId, own.target) : null;
  const hasActorChips = visibleOperators.length > 0 || Boolean(chip);
  const singleOperator = visibleOperators.length === 1 ? visibleOperators[0]! : null;
  const singleOperatorApps = singleOperator ? singleOperator.apps.join(", ") : "";
  const singleOperatorTargetLabel = singleOperator ? (singleOperatorApps || t("settings.computerUse.title")) : "";
  const singleOperatorActorNode = singleOperator && actor ? actor(singleOperator.actor, own.target) : null;

  const actorContent = singleOperator ? (
    <span className="computer-screen-share-actor">
      <span className="computer-screen-share-actor-row" data-computer-operator-id={singleOperator.id}>
        {singleOperatorActorNode ?? <span className="computer-screen-share-apps">{singleOperatorTargetLabel}</span>}
      </span>
    </span>
  ) : visibleOperators.length > 1 ? (
    <span className="computer-screen-share-actor">
      {visibleOperators.map((operator) => {
        const appsText = operator.apps.join(", ");
        const targetLabel = appsText || t("settings.computerUse.title");
        const actorNode = actor ? actor(operator.actor, own.target) : null;
        return (
          <span key={operator.id} className="computer-screen-share-actor-row" data-computer-operator-id={operator.id}>
            {actorNode ?? <span className="computer-screen-share-apps">{targetLabel}</span>}
            {actorNode && appsText ? <span className="computer-screen-share-apps">{appsText}</span> : null}
            <ComputerUseStopButton operatorId={operator.id} target={targetLabel} className="computer-screen-share-stop" />
          </span>
        );
      })}
    </span>
  ) : chip ? <span className="computer-screen-share-actor">{chip}</span> : null;

  const trailingControl = singleOperator ? (
    <ComputerUseStopButton
      operatorId={singleOperator.id}
      target={singleOperatorTargetLabel}
      className="computer-screen-share-stop"
    />
  ) : null;

  const rawWindowTitle = own.target.title.trim();
  const windowTitle = rawWindowTitle || (singleOperatorActorNode ? singleOperatorApps : "") || null;

  // 공용 확장 상태 칩 인터페이스로 꼭 필요한 상태(프레임 지연·원격 기기 시청)만 은은하게 전달한다.
  const status: ShareCardStatus | null = staleSeconds !== null
    ? {
        label: t("settings.computerUse.remotePreviewStale", { seconds: String(staleSeconds) }),
        tone: "warn",
        className: "computer-screen-share-stale",
      }
    : (own.stream || own.localStillUrl) && remoteViewers > 0
      ? {
          label: t("settings.computerUse.shareRemote"),
          tone: "warn",
          pulse: true,
          className: "computer-screen-share-remote",
          dataAttributes: { "data-remote-viewers": remoteViewers },
        }
      : null;

  const cardClasses = [
    "computer-screen-share",
    className ?? "",
    hasActorChips ? "has-actor" : "",
    media ? "is-streaming" : "",
    remote ? "is-remote" : "",
  ].filter(Boolean).join(" ");

  return (
    <FloatingShareCard
      cardId={`computer:${own.target.id}`}
      cardRef={setCardElement}
      className={cardClasses}
      maximizeClassName="computer-screen-share-maximize"
      dataAttributes={{
        "data-capture-target-id": own.target.id,
        "data-capture-index": index,
      }}
      ariaLabel={t(remote ? "settings.computerUse.remotePreviewLabel" : "settings.computerUse.sharePreview")}
      actor={actorContent}
      caption={t("settings.computerUse.title")}
      captionDetail={windowTitle}
      trailingControl={trailingControl}
      title={windowTitle}
      titleTooltip={windowTitle}
      showMaximize={media}
      maximizeLabel={t("settings.computerUse.shareMaximize")}
      restoreLabel={t("settings.computerUse.shareRestore")}
      hasMedia={media}
      status={status}
      stageOverlay={remote ? <span className="computer-screen-share-announce" role="status">{announcement}</span> : null}
      language={language}
    >
      {media ? (
        <>
          {remoteLive || stillId !== null ? (minimizedStill
            // 최소화된 창은 정지 화면을 만들 수 없다(Windows DWM). 빈 자리 대신 사유와 되돌리는 방법을 말한다.
            ? <p className="computer-screen-share-still is-empty is-minimized" role="status">{t("settings.computerUse.shareMinimized")}</p>
            : remoteLive
              ? (
                <RemoteStreamCanvas
                  className={remote.hasFrame ? "computer-screen-share-still" : "computer-screen-share-still is-empty"}
                  session={remote.session}
                />
              )
              : localStillUrl
                ? <img className="computer-screen-share-still" src={localStillUrl} alt="" draggable={false} />
                : <span className="computer-screen-share-still is-empty" />) : null}
          {own.stream ? <video ref={setVideoEl} muted playsInline aria-label={t("settings.computerUse.sharePreview")} /> : null}
        </>
      ) : remote ? (
        <p>{t("settings.computerUse.remotePreviewOff")}</p>
      ) : (
        <>
          <p role="status">{t("settings.computerUse.shareError")}</p>
          {own.failure === "screen_recording_permission_required" ? (
            <>
              <p>{t("settings.computerUse.shareScreenRecording")}</p>
              <p>{t("settings.computerUse.shareScreenRecordingRestart")}</p>
              {screenSettingsOpened === own.target.id ? <p>{t("settings.computerUse.shareScreenRecordingOpened")}</p>
                : <button type="button" className="computer-screen-share-retry" onClick={() => {
                  setScreenSettingsOpened(own.target.id);
                  requestPermission("screen-recording");
                }}>{t("settings.computerUse.shareScreenRecordingOpen")}</button>}
              {own.retry ? <button type="button" className="computer-screen-share-retry" onClick={own.retry}>{t("settings.computerUse.shareRetry")}</button> : null}
            </>
          ) : own.retry ? (
            <button type="button" className="computer-screen-share-retry" onClick={own.retry}>{t("settings.computerUse.shareRetry")}</button>
          ) : own.failure === "accessibility_permission_required" ? (
            <>
              <p>{t("settings.computerUse.shareAccessibility")}</p>
              {accessibilityRequested === own.target.id ? <p>{t("settings.computerUse.shareAccessibilityRequested")}</p>
                : <button type="button" className="computer-screen-share-retry" onClick={() => {
                  setAccessibilityRequested(own.target.id);
                  requestPermission("accessibility");
                }}>{t("settings.computerUse.shareAccessibilityRequest")}</button>}
            </>
          ) : (
            <p>{t("settings.computerUse.sharePermission")}</p>
          )}
        </>
      )}
    </FloatingShareCard>
  );
}

/** 소유 범위로 걸러낸 창 목록을 카드별로 그린다 — 다중 캡처 통합 테스트와 본체(`ComputerScreenShare`)가 같은 경로를 쓴다. */
export function ComputerScreenShareCards({ captures, commodoreId, actor, className }: {
  readonly captures: readonly Capture[];
  readonly commodoreId: string;
  readonly actor?: (participantId: string, target: ComputerScreenShareActorTarget) => ReactNode;
  readonly className?: string;
}) {
  const locale = useConsoleLocale();
  const hasShareStack = useHasShareStack();
  if (!commodoreId) return null;
  const owned = captures.filter(({ target }) => target.commodoreId === commodoreId);
  if (owned.length === 0) return null;
  const cards = owned.map((capture, index) => (
    <ComputerScreenShareCard
      key={capture.target.id}
      own={capture}
      commodoreId={commodoreId}
      {...(actor !== undefined ? { actor } : {})}
      {...(className !== undefined ? { className } : {})}
      index={index}
      language={locale}
    />
  ));
  if (hasShareStack) {
    return <>{cards}</>;
  }
  return (
    <ShareStackHost language={locale} className={className}>
      {cards}
    </ShareStackHost>
  );
}

export function ComputerScreenShare({ commodoreId, actor, className }: { commodoreId: string; actor?: (participantId: string, target: ComputerScreenShareActorTarget) => ReactNode; className?: string }) {
  const machine = useMachine();
  const captures = useShare(machine, "captures");
  useEffect(() => {
    patchShare(machine, { watchers: buckets.of(machine).state.watchers + 1 });
    return () => patchShare(machine, { watchers: buckets.of(machine).state.watchers - 1 });
  }, [machine]);
  return (
    <ComputerScreenShareCards
      captures={captures}
      commodoreId={commodoreId}
      {...(actor !== undefined ? { actor } : {})}
      {...(className !== undefined ? { className } : {})}
    />
  );
}
