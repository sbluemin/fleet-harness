import { createContext, useContext, useCallback, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import type { ManagedConsoleControls } from "../../../slots/index.js";
import { useT } from "../../../core/client/src/i18n/index.js";
import { getState, setObjectiveUseRequestIds, subscribe as subscribeStore } from "../../../core/client/src/integration/store.js";
import { subscribeConsoleChannel } from "../../../core/client/src/integration/objective-records-sse.js";
import { useOptionalActiveServerStore, useOptionalScreenSlots, useOptionalSlotValue } from "../../../core/client/src/runtime/screen-context.js";
import { getActiveServer, requestServer, subscribeActiveServer } from "../../../core/client/src/runtime/server-bucket.js";
import type { ServerStore } from "../../../core/client/src/runtime/server-store.js";
import { COMPUTER_USE_STOP_OPERATOR_PATH, type ComputerUseOperator } from "@fleet-console/protocol/features/computer-use/shared/status";
import {
  DESKTOP_OFFSCREEN_PREVIEW_STILL_PATH,
  DESKTOP_REMOTE_PREVIEW_FRAME_PATH,
  REMOTE_PREVIEW_INTERVAL_MS,
  REMOTE_PREVIEW_JPEG_QUALITY,
  REMOTE_PREVIEW_MAX_WIDTH,
  REMOTE_PREVIEW_STALE_MS,
  REMOTE_PREVIEW_TARGET_PARAM,
  REMOTE_PREVIEW_VIEWERS_EVENT,
} from "@fleet-console/protocol/features/computer-use/shared/remote-preview";
import type { Capture, CaptureFailure, CaptureTarget, RemoteFrame } from "./capture-types.js";
import { useRemoteCaptures } from "./use-remote-captures.js";
import "../../execution/client/agent/computer-screen-share.css";

export type { Capture, CaptureFailure, CaptureTarget, RemoteFrame };

function targetCommodoreId(target: CaptureTarget): string | null {
  return typeof target.commodoreId === "string" && target.commodoreId.length > 0 ? target.commodoreId : null;
}

/**
 * 이 화면의 주인이 그 목표/사령관인가.
 * - 사령관 채팅(`owner.commodoreId`): 사령관 자신(`ownerKind === "commodore"`)과 그 사령관 소속 목표(`target.commodoreId === owner.commodoreId`)의 창을 모두 받는다.
 * - 목표 채팅(`owner.objectiveId`): 사령관이 없는 목표(`target.commodoreId` 없음)와 구서버 호환 프레임만 받는다. 사령관 소속 목표 창은 중복 표시하지 않는다.
 */
export function targetOwnedBy(target: CaptureTarget, owner: { readonly objectiveId?: string; readonly commodoreId?: string }): boolean {
  const commodoreId = targetCommodoreId(target);
  if (owner.commodoreId !== undefined) {
    return owner.commodoreId.length > 0 && commodoreId === owner.commodoreId;
  }
  if (owner.objectiveId === undefined || owner.objectiveId.length === 0) return false;
  return target.ownerKind !== "commodore" && commodoreId === null && target.objectiveId === owner.objectiveId;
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
type PermissionKind = "screen-recording" | "accessibility";
const PermissionRequesterContext = createContext<(kind: PermissionKind) => void>(() => undefined);
/** 지금 이 창 캡처를 원격 기기가 받아 가는가(서버가 센 시청 세션 수). 호스트 카드의 공유 칩이 읽는다. */
const RemoteViewersContext = createContext(0);

type FrameGrabber = { grabFrame(): Promise<ImageBitmap> };
/**
 * 이미 받은 창 캡처 트랙에서 한 장을 뽑아 가로 480px 이하 JPEG로 만든다. 새 캡처를 열지 않는다 — 원격에 나가는 것은
 * 호스트 카드가 보여 주는 바로 그 창(에이전트가 고른 창 1개)뿐이다.
 */
async function grabRemotePreviewJpeg(track: MediaStreamTrack): Promise<Blob | null> {
  const ImageCaptureCtor = (globalThis as { ImageCapture?: new (track: MediaStreamTrack) => FrameGrabber }).ImageCapture;
  if (!ImageCaptureCtor || typeof OffscreenCanvas === "undefined") return null;
  const bitmap = await new ImageCaptureCtor(track).grabFrame();
  try {
    const scale = Math.min(1, REMOTE_PREVIEW_MAX_WIDTH / Math.max(1, bitmap.width));
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = new OffscreenCanvas(width, height);
    const context = canvas.getContext("2d");
    if (!context) return null;
    context.drawImage(bitmap, 0, 0, width, height);
    return await canvas.convertToBlob({ type: "image/jpeg", quality: REMOTE_PREVIEW_JPEG_QUALITY });
  } finally {
    bitmap.close();
  }
}

const EMPTY_CAPTURES: readonly Capture[] = [];
const CaptureContext = createContext<readonly Capture[]>(EMPTY_CAPTURES);
const VisibleStillCardContext = createContext<(targetId: string, visible: boolean) => void>(() => undefined);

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

function uploadPreviewStill(targetId: string, jpeg: Blob, signal: AbortSignal, targetStore?: ServerStore | null) {
  return requestServer(previewTargetUrl(DESKTOP_REMOTE_PREVIEW_FRAME_PATH, targetId), {
    method: "POST", headers: { "Content-Type": "image/jpeg" }, body: jpeg, signal,
  }, targetStore);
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
export type { ComputerUseOperator };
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
  requests: ObjectiveUseRequest[];
};
const EMPTY_ACTIVITY: ObjectiveUseActivity = { computer: [], computerActor: null, computerCommodores: [], computerOperators: [], browser: [], browserCommodores: [], requests: [] };
const ObjectiveUseContext = createContext<ObjectiveUseActivity>(EMPTY_ACTIVITY);
const StopComputerOperatorContext = createContext<(id: string) => Promise<void>>(async () => undefined);
export function useStopComputerUseOperator(): (id: string) => Promise<void> {
  return useContext(StopComputerOperatorContext);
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
  const activity = useContext(ObjectiveUseContext);
  return matchObjectiveOperators(activity.computerOperators, objectiveIds);
}
export function useCommodoreComputerOperators(commodoreId: string | null): readonly ComputerUseOperator[] {
  const activity = useContext(ObjectiveUseContext);
  return matchCommodoreOperators(activity.computerOperators, commodoreId);
}
export function useObjectiveUse(objectiveId: string) {
  const activity = useContext(ObjectiveUseContext);
  return {
    computer: activity.computer.includes(objectiveId) || activity.computerOperators.some((op) => op.objectiveId === objectiveId || op.actor === objectiveId),
    browser: activity.browser.includes(objectiveId),
  };
}
/** 그 사령관 자신의 세션이 지금 사람의 컴퓨터를 조작하는가 — 사이드바의 사령관 줄이 읽는다. */
export function useCommodoreComputerUse(commodoreId: string | null): boolean {
  const activity = useContext(ObjectiveUseContext);
  return commodoreId !== null && (activity.computerCommodores.includes(commodoreId) || activity.computerOperators.some((op) => op.commodoreId === commodoreId));
}
/** 그 사령관 자신의 세션이 지금 플릿 브라우저를 쓰는가 — 사이드바의 사령관 줄과 사령관 대화의 지구본이 읽는다. */
export function useCommodoreBrowserUse(commodoreId: string | null): boolean {
  const activity = useContext(ObjectiveUseContext);
  return commodoreId !== null && activity.browserCommodores.includes(commodoreId);
}
export type ObjectiveUseTool = "computer" | "browser";
/**
 * 여러 Objective(지휘관 목록 줄의 뿌리와 구성원) 가운데 지금 도구를 쓰는 하나. 한 줄에 여럿이면 컴퓨터 → 브라우저 순으로 하나만 말한다.
 * `actor` 는 쓰는 참가자 — 컴퓨터는 조작자(공유 컨텍스트면 루트와 다르다), 나머지는 걸린 id 다.
 */
export function useObjectivesToolUse(objectiveIds: readonly string[]): { readonly tool: ObjectiveUseTool; readonly actor: string | null; readonly operators?: readonly ComputerUseOperator[] } | null {
  const activity = useContext(ObjectiveUseContext);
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
  const activity = useContext(ObjectiveUseContext);
  const represented = new Set([objectiveId, ...childSessionIds]);
  return activity.requests.filter((request) => represented.has(request.objectiveId));
}
/** 이 Objective(공유 컨텍스트면 루트)의 컴퓨터를 지금 조작하는 참가자. 쓰지 않으면 null. */
export function useComputerActor(objectiveId: string): string | null {
  const activity = useContext(ObjectiveUseContext);
  const matched = activity.computerOperators.find((op) => op.objectiveId === objectiveId || op.actor === objectiveId);
  if (matched) return matched.actor;
  if (!activity.computer.includes(objectiveId)) return null;
  return activity.computer.length === 1 ? activity.computerActor ?? objectiveId : objectiveId;
}
/** 이 Console 이 답을 기다리는 허용 요청 전부 — Map 우하단 더미가 Objective 을 가리지 않고 모은다. */
export function useAllObjectiveUseRequests(): readonly ObjectiveUseRequest[] {
  return useContext(ObjectiveUseContext).requests;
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

/** objective-use 스냅샷(SSE 프레임과 /api/v1/objective-use 응답이 같은 모양)을 읽는다. */
function readActivity(value: unknown): ObjectiveUseActivity {
  if (!value || typeof value !== "object") return EMPTY_ACTIVITY;
  const record = value as Record<string, unknown>;
  const ids = (v: unknown) => Array.isArray(v) ? v.filter((id): id is string => typeof id === "string") : [];
  const requests = readRequests(record.requests);
  const computerOperators = readOperators(record.computerOperators);
  return { computer: ids(record.computer), computerActor: typeof record.computerActor === "string" ? record.computerActor : null, computerCommodores: ids(record.computerCommodores), computerOperators, browser: ids(record.browser), browserCommodores: ids(record.browserCommodores), requests };
}

/**
 * 시간 제한(선택적으로 부모 중단 신호와 결합) `AbortSignal`을 만든다.
 * `AbortSignal.any`(iOS 17.4 미만)·`AbortSignal.timeout`(iOS 16.4 미만)이 없는 WebView에서도
 * 둘 중 먼저 끝나는 쪽에서 중단하고 `dispose()`로 타이머·리스너를 정리한다.
 */
function createRequestSignal(
  timeoutMs: number,
  parent?: AbortSignal,
): { readonly signal: AbortSignal; readonly dispose: () => void } {
  const hasTimeout = typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function";
  const hasAny = typeof AbortSignal !== "undefined" && typeof AbortSignal.any === "function";
  if (!parent && hasTimeout) {
    return { signal: AbortSignal.timeout(timeoutMs), dispose: () => undefined };
  }
  if (parent && hasTimeout && hasAny) {
    return { signal: AbortSignal.any([parent, AbortSignal.timeout(timeoutMs)]), dispose: () => undefined };
  }
  const controller = new AbortController();
  if (parent?.aborted) {
    controller.abort(parent.reason);
    return { signal: controller.signal, dispose: () => undefined };
  }
  let timer: ReturnType<typeof setTimeout> | null = null;
  const onParentAbort = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    if (!controller.signal.aborted) {
      controller.abort(parent?.reason);
    }
  };
  timer = setTimeout(() => {
    timer = null;
    parent?.removeEventListener("abort", onParentAbort);
    if (!controller.signal.aborted) {
      controller.abort(new DOMException("The operation timed out.", "TimeoutError"));
    }
  }, timeoutMs);
  parent?.addEventListener("abort", onParentAbort, { once: true });
  return {
    signal: controller.signal,
    dispose: () => {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      parent?.removeEventListener("abort", onParentAbort);
    },
  };
}

function subscribeActiveServerChanges(listener: () => void): () => void {
  return subscribeActiveServer(() => {
    listener();
  }, { immediate: false });
}

/** 영상 수명은 Console가, 표시 위치는 해당 Objective이 소유한다. */
export function ComputerScreenShareProvider({
  children,
  managed,
  connectionId,
}: {
  readonly children: ReactNode;
  /** `slots.shell.managed`. 생략 시 바인딩된 슬롯에서 읽는다. */
  readonly managed?: ManagedConsoleControls | null;
  /** 지금 보이는 서버 연결 id(`ServerConnection.id`). 생략 시 바인딩된 활성 서버에서 읽는다. */
  readonly connectionId?: string | null;
}) {
  const contextServer = useOptionalActiveServerStore();
  const fallbackServer = useSyncExternalStore(subscribeActiveServerChanges, getActiveServer, getActiveServer);
  const activeServer = contextServer ?? fallbackServer;
  const activeServerStatus = useOptionalSlotValue(activeServer?.connection.status ?? null, null);
  const serverCanFetch = activeServer === null || activeServerStatus === "open" || activeServerStatus === "reconnecting";
  const screenSlots = useOptionalScreenSlots();
  const resolvedManaged = managed !== undefined ? managed : (screenSlots?.shell.managed ?? null);
  const resolvedConnectionId = connectionId !== undefined ? connectionId : (activeServer?.id ?? null);
  const managedTargets = useSyncExternalStore(
    useCallback(
      (listener: () => void) => (resolvedManaged ? resolvedManaged.targets.subscribe(listener) : NOOP_UNSUBSCRIBE),
      [resolvedManaged],
    ),
    useCallback(() => (resolvedManaged ? resolvedManaged.targets.get() : EMPTY_MANAGED_TARGETS), [resolvedManaged]),
    () => EMPTY_MANAGED_TARGETS,
  );
  const localCaptureEnabled = canCaptureManagedTarget(resolvedManaged, resolvedConnectionId, managedTargets);
  const requestPermission = useCallback((kind: PermissionKind) => {
    void requestManagedPermission(resolvedManaged, resolvedConnectionId, kind).catch(() => undefined);
  }, [resolvedManaged, resolvedConnectionId]);
  const [localCaptures, setLocalCaptures] = useState<readonly Capture[]>(EMPTY_CAPTURES);
  const [visibleStillCards, setVisibleStillCards] = useState<ReadonlyMap<string, number>>(() => new Map());
  const reportStillCardVisibility = useCallback((id: string, visible: boolean) => {
    setVisibleStillCards((previous) => {
      const next = new Map(previous);
      const count = (next.get(id) ?? 0) + (visible ? 1 : -1);
      if (count > 0) next.set(id, count);
      else next.delete(id);
      return next;
    });
  }, []);
  const [localStills, setLocalStills] = useState<ReadonlyMap<string, string>>(() => new Map());
  const [remoteViewers, setRemoteViewers] = useState(0);
  const remoteCaptures = useRemoteCaptures(activeServer, resolvedConnectionId, serverCanFetch);
  const [activity, setActivity] = useState<ObjectiveUseActivity>(EMPTY_ACTIVITY);
  const refreshActivityRef = useRef<() => Promise<void>>(async () => undefined);
  useEffect(() => {
    setActivity(EMPTY_ACTIVITY);
    setObjectiveUseRequestIds([]);
    if (!serverCanFetch) {
      refreshActivityRef.current = async () => undefined;
      return undefined;
    }
    let disposed = false;
    // SSE 프레임이 도착할 때마다 세대를 올린다. mount 1회 조회·404 재조회가 그 사이 도착한 최신 SSE 상태를 덮지 않게 한다.
    let streamGeneration = 0;
    const apply = (value: unknown) => {
      if (disposed) return;
      const next = readActivity(value);
      setActivity(next);
      setObjectiveUseRequestIds(next.requests.map((request) => request.objectiveId));
    };
    const unsubscribe = subscribeConsoleChannel("objective-use:state", (payload) => {
      streamGeneration += 1;
      apply(payload);
    });
    // 최초 mount·서버 전환 직후는 connectObjectiveRecordsSse 가 연 스트림의 핸드셰이크 스냅샷보다 늦게 붙을 수 있다 — 1회 조회로 그 틈을 메운다.
    // 이후 변화는 스트림이, 재연결은 서버가 다시 보내는 핸드셰이크 스냅샷이 채운다.
    const originServer = activeServer;
    const initial = new AbortController();
    const fetchActivity = async () => {
      const generationBefore = streamGeneration;
      const req = createRequestSignal(3000, initial.signal);
      try {
        const response = await requestServer("/api/v1/objective-use", { signal: req.signal }, originServer);
        if (!response.ok) throw new Error("objectiveRecord_use_unavailable");
        const body = await response.json();
        if (streamGeneration === generationBefore) apply(body);
      } catch { /* 재조회 실패는 다음 스트림 프레임에 맡긴다. */ }
      finally { req.dispose(); }
    };
    refreshActivityRef.current = fetchActivity;
    void fetchActivity();
    return () => { disposed = true; refreshActivityRef.current = async () => undefined; initial.abort(); unsubscribe(); setActivity(EMPTY_ACTIVITY); setObjectiveUseRequestIds([]); };
  }, [activeServer, resolvedConnectionId, serverCanFetch]);
  const stopComputerOperator = useCallback(async (id: string) => {
    if (!id || !serverCanFetch) return;
    const originServer = activeServer;
    const req = createRequestSignal(5000);
    try {
      const response = await requestServer(COMPUTER_USE_STOP_OPERATOR_PATH, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id }),
        signal: req.signal,
      }, originServer);
      // stale(404)이면 전체 중지로 폴백하지 않고 현재 점유 상태만 재조회한다.
      if (response.status === 404) await refreshActivityRef.current();
    } catch { /* 네트워크 오류 시 화면을 깨지 않는다. */ }
    finally { req.dispose(); }
  }, [activeServer, serverCanFetch]);
  useEffect(() => {
    if (!serverCanFetch || !localCaptureEnabled || resolvedManaged === null || resolvedConnectionId === null) return;
    const originServer = activeServer;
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
    // 원격 미리보기 송신 — 서버가 센 원격 시청 세션이 있고 살아 있는 창 캡처가 있을 때만 각 대상별로 1초마다 한 장을 올린다.
    let viewers = 0;
    let sender: ReturnType<typeof setInterval> | null = null;
    const sendingFrames = new Set<string>();
    const stopSlotStream = (slot: LocalCaptureSlot) => {
      slot.stream?.getTracks().forEach((track) => track.stop());
      slot.stream = null;
    };
    const hasLiveStream = () => {
      for (const slot of slots.values()) if (slot.stream !== null) return true;
      return false;
    };
    const sendFrameFor = (targetId: string, slot: LocalCaptureSlot) => {
      const owner = slot.stream;
      const track = owner?.getVideoTracks()[0];
      if (sendingFrames.has(targetId) || !owner || !track || track.readyState !== "live") return;
      sendingFrames.add(targetId);
      void (async () => {
        try {
          const jpeg = await grabRemotePreviewJpeg(track);
          if (!jpeg || disposed || slots.get(targetId) !== slot || slot.stream !== owner || viewers === 0) return;
          const uploadRequest = createRequestSignal(3000, controller.signal);
          try {
            await uploadPreviewStill(targetId, jpeg, uploadRequest.signal, originServer);
          } finally {
            uploadRequest.dispose();
          }
        } catch { /* 한 장을 놓쳐도 다음 장이 따라온다. 원격은 갱신 멈춤으로 안다. */ }
        finally { sendingFrames.delete(targetId); }
      })();
    };
    const sendFrames = () => {
      for (const [targetId, slot] of slots) sendFrameFor(targetId, slot);
    };
    const syncSender = () => {
      const wanted = !disposed && viewers > 0 && hasLiveStream();
      if (wanted && sender === null) { sender = setInterval(() => sendFrames(), REMOTE_PREVIEW_INTERVAL_MS); sendFrames(); }
      if (!wanted && sender !== null) { clearInterval(sender); sender = null; }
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
        const acquired = await captureManagedWindow(resolvedManaged, resolvedConnectionId, targetId);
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
        const wasRunning = sender !== null;
        syncSender();
        if (wasRunning && viewers > 0) sendFrameFor(targetId, slot);
        next.getVideoTracks()[0]?.addEventListener("ended", () => {
          if (slots.get(targetId) !== slot || slot.stream !== next) return;
          stopSlotStream(slot);
          syncSender();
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
              syncSender();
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
      syncSender();
      publishLocalCaptures();
      // 같은 실패 대상은 자동으로 재시도하지 않는다. 새 대상이나 명시적 재시도만 획득을 재개한다.
      pumpAcquire();
    };
    const unsubscribe = subscribeConsoleChannel("computer-capture:state", (payload) => {
      streamed = true;
      apply(payload);
      syncSender();
    });
    // 서버는 이 이벤트를 이 Console을 띄운 로컬 Desktop에만 보낸다.
    const unsubscribeViewers = subscribeConsoleChannel(REMOTE_PREVIEW_VIEWERS_EVENT, (payload) => {
      const count = payload && typeof payload === "object" ? (payload as { count?: unknown }).count : 0;
      viewers = typeof count === "number" && Number.isFinite(count) && count > 0 ? count : 0;
      setRemoteViewers(viewers);
      syncSender();
    });
    const releaseOfflineCapture = () => {
      if (getState().connection !== "offline") return;
      // 마지막 해제 프레임 없이 끊겨도 로컬 캡처는 멈춘다. 늦은 GET·획득 결과도 되살리지 못한다.
      streamed = true;
      for (const slot of slots.values()) {
        slot.generation++;
        stopSlotStream(slot);
      }
      slots.clear();
      unavailableCaptures = [];
      syncSender();
      setLocalCaptures(EMPTY_CAPTURES);
    };
    const unsubscribeConnection = subscribeStore(releaseOfflineCapture);
    releaseOfflineCapture();
    // mount가 핸드셰이크보다 늦으면 한 번만 보정한다. 재연결과 이후 변화는 SSE가 맡는다.
    const initialCapture = createRequestSignal(3000, controller.signal);
    void requestServer("/api/v1/desktop/computer-capture", { signal: initialCapture.signal }, originServer)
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
      if (sender !== null) { clearInterval(sender); sender = null; }
      setLocalCaptures(EMPTY_CAPTURES);
      setRemoteViewers(0);
    };
  }, [activeServer, serverCanFetch, localCaptureEnabled, resolvedManaged, resolvedConnectionId]);
  const hasRemoteViewers = remoteViewers > 0;
  const wantedStillIds = localCaptures
    .filter((entry) => entry.target.offscreen === true && (visibleStillCards.has(entry.target.id) || hasRemoteViewers))
    .map((entry) => entry.target.id);
  const wantedStillKey = wantedStillIds.join("\0");
  const visibleStillCardsRef = useRef(visibleStillCards);
  visibleStillCardsRef.current = visibleStillCards;
  const hasRemoteViewersRef = useRef(hasRemoteViewers);
  hasRemoteViewersRef.current = hasRemoteViewers;
  const stillPollersRef = useRef<Map<string, { readonly stop: () => void }>>(new Map());
  useEffect(() => {
    const pollers = stillPollersRef.current;
    return () => {
      for (const poller of pollers.values()) poller.stop();
      pollers.clear();
      setLocalStills(new Map());
    };
  }, [activeServer]);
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
      const originServer = activeServer;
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
        const remoteWatching = hasRemoteViewersRef.current;
        if (!visible && !remoteWatching) return;
        fetching = true;
        try {
          let jpeg: Blob;
          const fetchRequest = createRequestSignal(5000, controller.signal);
          try {
            const response = await requestServer(previewTargetUrl(DESKTOP_OFFSCREEN_PREVIEW_STILL_PATH, id), {
              method: "POST", cache: "no-store", signal: fetchRequest.signal,
            }, originServer);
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
          if (hasRemoteViewersRef.current) {
            const uploadRequest = createRequestSignal(3000, controller.signal);
            try {
              await uploadPreviewStill(id, jpeg, uploadRequest.signal, originServer);
            } finally {
              uploadRequest.dispose();
            }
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
  }, [activeServer, wantedStillKey]);
  const visibleLocalCaptures: readonly Capture[] = localCaptures.length > 0
    ? localCaptures.map((entry) => (
      entry.target.offscreen
        ? { ...entry, localStillUrl: visibleStillCards.has(entry.target.id) ? (localStills.get(entry.target.id) ?? null) : null }
        : entry
    ))
    : EMPTY_CAPTURES;
  const visibleCaptures: readonly Capture[] = visibleLocalCaptures.length > 0 ? visibleLocalCaptures : remoteCaptures;
  return <ObjectiveUseContext.Provider value={activity}><StopComputerOperatorContext.Provider value={stopComputerOperator}><RemoteViewersContext.Provider value={remoteViewers}><PermissionRequesterContext.Provider value={requestPermission}><VisibleStillCardContext.Provider value={reportStillCardVisibility}><CaptureContext.Provider value={visibleCaptures}>{children}</CaptureContext.Provider></VisibleStillCardContext.Provider></PermissionRequesterContext.Provider></RemoteViewersContext.Provider></StopComputerOperatorContext.Provider></ObjectiveUseContext.Provider>;
}

/** Desktop 담당의 다중 캡처(`readonly Capture[]`) 통합 전후를 모두 수용한다. */
function isCaptureList(value: Capture | readonly Capture[]): value is readonly Capture[] {
  return Array.isArray(value);
}

function normalizeCaptures(value: Capture | readonly Capture[] | null): readonly Capture[] {
  if (value === null) return [];
  return isCaptureList(value) ? value : [value];
}

/** 이 Objective(공유 컨텍스트면 루트)의 화면을 지금 공유하는 중인가 — 영상 수명은 Desktop 셸만 가진다. */
export function useComputerShareActive(objectiveId: string): boolean {
  const captures = normalizeCaptures(useContext(CaptureContext));
  return captures.some((capture) => targetOwnedBy(capture.target, { objectiveId }));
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

/**
 * 폰 배치에서 본문 위에 떠 있는 상단 막대의 몫(px) — 셸이 `--m-chrome-top`으로 물려준다. 데스크톱에는 그 속성이 없어 0이다.
 * 카드를 끌거나 키울 때 이 몫 위로는 올라가지 않는다(막대에 가리면 카드를 다시 잡을 수 없다).
 */
function chromeTopInset(element: Element): number {
  return Number.parseFloat(getComputedStyle(element).getPropertyValue("--m-chrome-top")) || 0;
}

const CARD_DEFAULT_WIDTH = 256;
const CARD_DEFAULT_HEIGHT = 160;
const CARD_GAP = 12;
const CARD_EDGE_MARGIN = 12;

type ParentLayoutMetrics = {
  readonly width: number;
  readonly height: number;
  readonly inset: number;
  readonly baseBottom: number;
};

const EMPTY_PARENT_METRICS: ParentLayoutMetrics = { width: 0, height: 0, inset: 0, baseBottom: CARD_EDGE_MARGIN };

/** 여러 창이 동시에 뜰 때 겹치지 않도록 카드별 초기 오프셋(우·하 기준 px)을 계산한다. */
function computeCardOffsets(
  targets: readonly CaptureTarget[],
  metrics: ParentLayoutMetrics,
  cardHeights: Readonly<Record<string, number>>,
): readonly { readonly x: number; readonly y: number }[] {
  if (targets.length <= 1) return targets.map(() => ({ x: 0, y: 0 }));
  const availableWidth = metrics.width > 0 ? Math.max(CARD_DEFAULT_WIDTH, metrics.width - CARD_EDGE_MARGIN * 2) : 0;
  const columns = availableWidth > 0 ? Math.max(1, Math.floor((availableWidth + CARD_GAP) / (CARD_DEFAULT_WIDTH + CARD_GAP))) : 1;
  const rowHeights: number[] = [];
  for (let index = 0; index < targets.length; index++) {
    const row = Math.floor(index / columns);
    const height = cardHeights[targets[index]!.id] ?? CARD_DEFAULT_HEIGHT;
    rowHeights[row] = Math.max(rowHeights[row] ?? 0, height);
  }
  const rowOffsets: number[] = [0];
  for (let row = 1; row < rowHeights.length; row++) {
    rowOffsets[row] = rowOffsets[row - 1]! + rowHeights[row - 1]! + CARD_GAP;
  }
  return targets.map((target, index) => {
    const col = index % columns;
    const row = Math.floor(index / columns);
    const x = col * (CARD_DEFAULT_WIDTH + CARD_GAP);
    let y = rowOffsets[row] ?? 0;
    if (row > 0 && metrics.height > 0) {
      const cardHeight = cardHeights[target.id] ?? CARD_DEFAULT_HEIGHT;
      const maxY = Math.max(28 * row, metrics.height - metrics.baseBottom - metrics.inset - cardHeight - CARD_EDGE_MARGIN);
      y = Math.min(y, maxY);
    }
    return { x, y };
  });
}

function ComputerScreenShareCard({
  own,
  commodoreId,
  actor,
  className,
  index,
  total,
  offsetX,
  offsetY,
  onReportMetrics,
  onReportHeight,
}: {
  readonly own: Capture;
  readonly commodoreId?: string;
  readonly actor?: (participantId: string, target: ComputerScreenShareActorTarget) => ReactNode;
  readonly className?: string;
  readonly index: number;
  readonly total: number;
  readonly offsetX: number;
  readonly offsetY: number;
  readonly onReportMetrics: (metrics: ParentLayoutMetrics) => void;
  readonly onReportHeight: (targetId: string, height: number) => void;
}) {
  const t = useT();
  const activity = useContext(ObjectiveUseContext);
  const remoteViewers = useContext(RemoteViewersContext);
  const requestPermission = useContext(PermissionRequesterContext);
  const reportStillCardVisibility = useContext(VisibleStillCardContext);
  const video = useRef<HTMLVideoElement | null>(null);
  const visibleOperators = matchOperatorsForTarget(activity.computerOperators, own.target);
  const cardActorId = own.target.actor
    ?? (own.target.ownerKind === "commodore" || own.target.objectiveId === null
      ? targetCommodoreId(own.target) ?? commodoreId ?? null
      : own.target.objectiveId);
  const card = useRef<HTMLElement | null>(null);
  const [position, setPosition] = useState<{ x: number; y: number } | null>(null);
  const positionRef = useRef(position);
  positionRef.current = position;
  const lastBaseBottomRef = useRef(CARD_EDGE_MARGIN);
  const [size, setSize] = useState({ width: CARD_DEFAULT_WIDTH, height: 144 });
  const [dragging, setDragging] = useState(false);
  const [maximized, setMaximized] = useState(false);
  /** 이 실패에 대해 권한 요청을 보냈는가. 다른 실패(새 대상·다른 사유)가 오면 버튼을 되살린다. */
  const [accessibilityRequested, setAccessibilityRequested] = useState<string | null>(null);
  /** 이 실패에 대해 화면 기록 설정을 열었는가. 다른 대상이 오면 버튼을 되살린다. */
  const [screenSettingsOpened, setScreenSettingsOpened] = useState<string | null>(null);
  const preferredSize = useRef<{ width: number; height: number } | null>(null);
  /** 원격 정지 화면의 가로세로비 — 이미지가 처음 읽힐 때 정한다. 영상은 트랙 설정에서 읽는다. */
  const [remoteRatio, setRemoteRatio] = useState<number | null>(null);
  /**
   * 영상 프레임의 가로세로비. 트랙 설정은 획득 순간의 값이라, 최소화에서 막 복원되는 창처럼 그 순간의 크기가
   * 실제 프레임과 다를 수 있다. 그 스트림의 프레임 크기를 알면 그것을 따른다.
   */
  const [videoFrame, setVideoFrame] = useState<{ stream: MediaStream; ratio: number } | null>(null);
  const videoRatio = videoFrame && videoFrame.stream === own.stream ? videoFrame.ratio : null;
  const stillId = own.target.offscreen ? own.target.id : null;
  useEffect(() => {
    const element = card.current;
    if (!stillId || !element) return;
    let intersects = false;
    let visible = false;
    const update = () => {
      const next = intersects && document.visibilityState === "visible" &&
        (element.checkVisibility?.({ visibilityProperty: true }) ?? true);
      if (next !== visible) { visible = next; reportStillCardVisibility(stillId, visible); }
    };
    const observer = new IntersectionObserver(([entry]) => { intersects = entry?.isIntersecting === true; update(); });
    observer.observe(element);
    document.addEventListener("visibilitychange", update);
    return () => {
      observer.disconnect();
      document.removeEventListener("visibilitychange", update);
      if (visible) reportStillCardVisibility(stillId, false);
    };
  }, [stillId, reportStillCardVisibility]);
  const remote = own.remote;
  const remoteLive = remote !== undefined && !remote.off;
  /** 미리보기 자리(영상 또는 원격 정지 화면)가 있는가 — 크기·최대화·끌기 규칙은 둘이 같다. */
  const media = Boolean(own.stream) || remoteLive || stillId !== null;
  const stillUrl = remote?.url ?? own.localStillUrl;
  /** 최소화된 창은 정지 화면이 없다 — 호스트 카드와 원격 full 카드가 같은 사유 문구를 쓴다. */
  const minimizedStill = own.target.minimized === true && (remote ? remoteLive : stillId !== null);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!remoteLive) return;
    // 5초를 넘긴 직후 보이도록 반 초마다 본다. 초수는 화면에만 바뀌고 스크린리더에는 한 번만 알린다.
    const timer = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(timer);
  }, [remoteLive]);
  // 첫 장 전이면 기다리기 시작한 때부터, 이후엔 마지막 새 이미지부터 센다.
  const remoteSince = remote ? remote.lastFrameAt ?? remote.waitingSince : null;
  const staleSeconds = remoteLive && !minimizedStill && remoteSince !== null && now - remoteSince > REMOTE_PREVIEW_STALE_MS ? Math.floor((now - remoteSince) / 1000) : null;
  const stale = staleSeconds !== null;
  /** 스크린리더에는 지연이 시작될 때 한 번만 알린다. 초수는 매초 읽히지 않는다. */
  const [announcement, setAnnouncement] = useState("");
  const staleSecondsRef = useRef<number | null>(null);
  staleSecondsRef.current = staleSeconds;
  useEffect(() => {
    setAnnouncement(stale ? t("settings.computerUse.remotePreviewStale", { seconds: String(staleSecondsRef.current ?? 0) }) : "");
  }, [stale, t]);
  const drag = useRef<{ id: number; x: number; y: number; left: number; top: number; scaleX: number; scaleY: number; resizing: boolean; width: number; height: number } | null>(null);
  useEffect(() => {
    const element = card.current;
    const parent = element?.parentElement;
    if (!element || !parent) return;
    const resize = () => {
      const settings = own.stream?.getVideoTracks()[0]?.getSettings();
      const ratio = own.stream ? videoRatio ?? (settings?.width || 16) / (settings?.height || 9) : remoteRatio ?? 16 / 10;
      const preferred = preferredSize.current;
      const inset = chromeTopInset(element);
      if (index === 0 && positionRef.current === null) {
        const rawBottom = Number.parseFloat(getComputedStyle(element).bottom);
        if (Number.isFinite(rawBottom) && rawBottom > 0) lastBaseBottomRef.current = rawBottom;
      }
      const baseBottom = lastBaseBottomRef.current;
      if (index === 0) {
        onReportMetrics({ width: parent.clientWidth, height: parent.clientHeight, inset, baseBottom });
      }
      const availableWidth = Math.max(1, parent.clientWidth - 24);
      let width = Math.max(1, Math.min(preferred?.width ?? Math.min(CARD_DEFAULT_WIDTH, CARD_DEFAULT_WIDTH * ratio), availableWidth));
      let height = Math.max(1, Math.min(preferred?.height ?? width / ratio, parent.clientHeight - 24 - inset));
      // 좁은 화면(모바일 등)에서 여러 장이 세로로 쌓일 때는 기본 높이를 화면 안에 맞춰 서로 가리지 않게 한다.
      const singleColumn = parent.clientWidth > 0 && parent.clientWidth - CARD_EDGE_MARGIN * 2 < CARD_DEFAULT_WIDTH * 2 + CARD_GAP;
      if (total > 1 && singleColumn && !preferred && parent.clientHeight > 0) {
        const availableStackHeight = parent.clientHeight - baseBottom - inset - CARD_GAP * (total - 1) - CARD_EDGE_MARGIN;
        const maxPerCardHeight = Math.max(112, Math.floor(availableStackHeight / total));
        if (height > maxPerCardHeight) {
          height = maxPerCardHeight;
          width = Math.max(1, Math.min(Math.round(height * ratio), availableWidth));
        }
      }
      setSize({ width, height });
      if (total > 1) {
        onReportHeight(own.target.id, Math.round(media ? height : (element.offsetHeight || CARD_DEFAULT_HEIGHT)));
      }
      setPosition((previous) => previous ? {
        x: Math.max(0, Math.min(previous.x, parent.clientWidth - width)),
        y: Math.max(inset, Math.min(previous.y, parent.clientHeight - height)),
      } : null);
    };
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(parent);
    return () => observer.disconnect();
  }, [own.stream, own.target.id, remoteRatio, videoRatio, index, total, media, onReportMetrics, onReportHeight]);
  useEffect(() => {
    const element = video.current;
    const stream = own.stream;
    if (!element || !stream) return;
    element.srcObject = stream;
    // 첫 프레임의 크기와 이후 바뀐 크기(대상 창 크기 조절 포함)를 카드 비율에 반영한다.
    const measure = () => {
      if (element.videoWidth > 0 && element.videoHeight > 0) setVideoFrame({ stream, ratio: element.videoWidth / element.videoHeight });
    };
    element.addEventListener("loadedmetadata", measure);
    element.addEventListener("resize", measure);
    void element.play().catch(() => undefined);
    return () => {
      element.removeEventListener("loadedmetadata", measure);
      element.removeEventListener("resize", measure);
      element.srcObject = null;
    };
  }, [own.stream]);
  // 칩은 영상 위에는 겹쳐도 되지만 문구(실패·권한 안내) 위에는 겹치면 안 된다 — 영상이 없을 때는 CSS 가 칩을 본문 위 한 줄로 내린다.
  const chip = visibleOperators.length === 0 && actor && cardActorId ? actor(cardActorId, own.target) : null;
  const hasActorChips = visibleOperators.length > 0 || Boolean(chip);
  return <aside ref={card} data-capture-target-id={own.target.id} data-capture-index={index} className={`computer-screen-share${className ? ` ${className}` : ""}${hasActorChips ? " has-actor" : ""}${media ? " is-streaming" : ""}${remote ? " is-remote" : ""}${dragging ? " is-dragging" : ""}${maximized && media ? " is-maximized" : ""}`} aria-label={t(remote ? "settings.computerUse.remotePreviewLabel" : "settings.computerUse.sharePreview")}
    // 최대화는 폰 배치의 떠 있는 상단 막대 아래에서 멈춘다(데스크톱은 막대 몫이 없어 틀 전체).
    style={maximized && media ? { inset: "var(--m-chrome-top, 0px) 0 0 0", width: "100%", height: "calc(100% - var(--m-chrome-top, 0px))", maxWidth: "100%", maxHeight: "calc(100% - var(--m-chrome-top, 0px))" } : {
      width: media ? size.width : CARD_DEFAULT_WIDTH,
      height: media ? size.height : undefined,
      ...(position
        ? { left: position.x, top: position.y, right: "auto", bottom: "auto" }
        : {
          ...(offsetX > 0 ? { right: `calc(var(--computer-share-right, .75rem) + ${offsetX}px)` } : {}),
          ...(offsetY > 0 ? { bottom: `calc(var(--computer-share-bottom, .75rem) + ${offsetY}px)` } : {}),
        }),
    }}
    onPointerDown={(event) => {
      const resizing = event.target instanceof Element && Boolean(event.target.closest(".computer-screen-share-resize"));
      if (event.button !== 0 || (maximized && media) || (!resizing && event.target instanceof Element && event.target.closest("button"))) return;
      const element = event.currentTarget;
      const parent = element.parentElement;
      if (!parent) return;
      event.preventDefault();
      event.stopPropagation();
      const bounds = parent.getBoundingClientRect();
      const rect = element.getBoundingClientRect();
      const scaleX = bounds.width / parent.offsetWidth || 1;
      const scaleY = bounds.height / parent.offsetHeight || 1;
      drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY, left: (rect.left - bounds.left) / scaleX, top: (rect.top - bounds.top) / scaleY, scaleX, scaleY, resizing, width: element.offsetWidth, height: element.offsetHeight };
      if (resizing) setPosition({ x: drag.current.left, y: drag.current.top });
      element.setPointerCapture(event.pointerId);
      setDragging(true);
    }}
    onPointerMove={(event) => {
      const start = drag.current;
      const element = event.currentTarget;
      const parent = element.parentElement;
      if (!start || start.id !== event.pointerId || !parent) return;
      event.stopPropagation();
      if (start.resizing) {
        const next = {
          width: Math.min(parent.clientWidth - start.left, Math.max(96, start.width + (event.clientX - start.x) / start.scaleX)),
          height: Math.min(parent.clientHeight - start.top, Math.max(72, start.height + (event.clientY - start.y) / start.scaleY)),
        };
        preferredSize.current = next;
        setSize(next);
        return;
      }
      setPosition({
        x: Math.max(0, Math.min(start.left + (event.clientX - start.x) / start.scaleX, parent.clientWidth - element.offsetWidth)),
        y: Math.max(chromeTopInset(element), Math.min(start.top + (event.clientY - start.y) / start.scaleY, parent.clientHeight - element.offsetHeight)),
      });
    }}
    onPointerUp={(event) => {
      if (drag.current?.id !== event.pointerId) return;
      event.stopPropagation();
      drag.current = null;
      setDragging(false);
      event.currentTarget.releasePointerCapture(event.pointerId);
    }}
    onLostPointerCapture={() => { drag.current = null; setDragging(false); }}
    onClick={(event) => event.stopPropagation()}>
    {visibleOperators.length > 0 ? (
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
    ) : chip ? <span className="computer-screen-share-actor">{chip}</span> : null}
    {(own.stream || own.localStillUrl) && remoteViewers > 0 ? <span className="computer-screen-share-remote" data-remote-viewers={remoteViewers}>{t("settings.computerUse.shareRemote")}</span> : null}
    {remoteLive || stillId !== null ? (minimizedStill
      // 최소화된 창은 정지 화면을 만들 수 없다(Windows DWM). 빈 자리 대신 사유와 되돌리는 방법을 말한다.
      ? <p className="computer-screen-share-still is-empty is-minimized" role="status">{t("settings.computerUse.shareMinimized")}</p>
      : stillUrl
      ? <img className="computer-screen-share-still" src={stillUrl} alt="" draggable={false} onLoad={(event) => { const image = event.currentTarget; if (image.naturalWidth > 0 && image.naturalHeight > 0) setRemoteRatio(image.naturalWidth / image.naturalHeight); }} />
      : <span className="computer-screen-share-still is-empty" />) : null}
    {remote ? <>
      {!remoteLive ? <p>{t("settings.computerUse.remotePreviewOff")}</p> : null}
      {staleSeconds !== null ? <p className="computer-screen-share-stale" aria-hidden="true">{t("settings.computerUse.remotePreviewStale", { seconds: String(staleSeconds) })}</p> : null}
      <span className="computer-screen-share-announce" role="status">{announcement}</span>
    </> : null}
    {media ? <>{own.stream ? <video ref={video} muted playsInline aria-label={t("settings.computerUse.sharePreview")} /> : null}
      <button type="button" className="computer-screen-share-maximize" aria-label={t(maximized ? "settings.computerUse.shareRestore" : "settings.computerUse.shareMaximize")} title={t(maximized ? "settings.computerUse.shareRestore" : "settings.computerUse.shareMaximize")} onClick={() => setMaximized((value) => !value)}>
        <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true">{maximized ? <><path d="M5 5V2h9v9h-3" /><rect x="2" y="5" width="9" height="9" rx="1" /></> : <path d="M6 2H2v4m8-4h4v4M2 10v4h4m8-4v4h-4" />}</svg>
      </button>
      {!maximized ? <button type="button" className="computer-screen-share-resize" aria-label={t("settings.computerUse.shareResize")} onKeyDown={(event) => {
        const direction = { ArrowRight: [16, 0], ArrowLeft: [-16, 0], ArrowDown: [0, 16], ArrowUp: [0, -16] }[event.key];
        const parent = card.current?.parentElement;
        if (!direction || !parent) return;
        event.preventDefault(); event.stopPropagation();
        const next = { width: Math.min(parent.clientWidth - (position?.x ?? 12), Math.max(96, size.width + direction[0]!)), height: Math.min(parent.clientHeight - (position?.y ?? 12), Math.max(72, size.height + direction[1]!)) };
        preferredSize.current = next; setSize(next);
      }}><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true"><path d="m5 13 8-8m-3 8 3-3" /></svg></button> : null}
    </> : remote ? null : <><p role="status">{t("settings.computerUse.shareError")}</p>{own.failure === "screen_recording_permission_required" ? <>
        <p>{t("settings.computerUse.shareScreenRecording")}</p>
        <p>{t("settings.computerUse.shareScreenRecordingRestart")}</p>
        {screenSettingsOpened === own.target.id ? <p>{t("settings.computerUse.shareScreenRecordingOpened")}</p>
          : <button type="button" className="computer-screen-share-retry" onClick={() => {
            setScreenSettingsOpened(own.target.id);
            requestPermission("screen-recording");
          }}>{t("settings.computerUse.shareScreenRecordingOpen")}</button>}
        {own.retry ? <button type="button" className="computer-screen-share-retry" onClick={own.retry}>{t("settings.computerUse.shareRetry")}</button> : null}
      </> : own.retry ? <button type="button" className="computer-screen-share-retry" onClick={own.retry}>{t("settings.computerUse.shareRetry")}</button>
      : own.failure === "accessibility_permission_required" ? <>
        <p>{t("settings.computerUse.shareAccessibility")}</p>
        {accessibilityRequested === own.target.id ? <p>{t("settings.computerUse.shareAccessibilityRequested")}</p>
          : <button type="button" className="computer-screen-share-retry" onClick={() => {
            setAccessibilityRequested(own.target.id);
            requestPermission("accessibility");
          }}>{t("settings.computerUse.shareAccessibilityRequest")}</button>}
      </> : <p>{t("settings.computerUse.sharePermission")}</p>}</>}
  </aside>;
}

/** 소유 범위로 걸러낸 창 목록을 카드별로 그린다 — 다중 캡처 통합 테스트와 본체(`ComputerScreenShare`)가 같은 경로를 쓴다. */
export function ComputerScreenShareCards({ captures, objectiveId, commodoreId, actor, className }: {
  readonly captures: readonly Capture[];
  readonly objectiveId?: string;
  readonly commodoreId?: string;
  readonly actor?: (participantId: string, target: ComputerScreenShareActorTarget) => ReactNode;
  readonly className?: string;
}) {
  const [parentMetrics, setParentMetrics] = useState<ParentLayoutMetrics>(EMPTY_PARENT_METRICS);
  const [cardHeights, setCardHeights] = useState<Readonly<Record<string, number>>>({});
  const handleReportMetrics = useCallback((next: ParentLayoutMetrics) => {
    setParentMetrics((previous) => (
      previous.width === next.width
      && previous.height === next.height
      && previous.inset === next.inset
      && previous.baseBottom === next.baseBottom
        ? previous
        : next
    ));
  }, []);
  const handleReportHeight = useCallback((targetId: string, height: number) => {
    setCardHeights((previous) => (previous[targetId] === height ? previous : { ...previous, [targetId]: height }));
  }, []);
  const owner = commodoreId !== undefined
    ? { commodoreId }
    : objectiveId !== undefined
      ? { objectiveId }
      : {};
  const owned = captures.filter((capture) => targetOwnedBy(capture.target, owner));
  if (owned.length === 0) return null;
  const offsets = computeCardOffsets(owned.map((capture) => capture.target), parentMetrics, cardHeights);
  return (
    <>
      {owned.map((capture, index) => (
        <ComputerScreenShareCard
          key={capture.target.id}
          own={capture}
          {...(commodoreId !== undefined ? { commodoreId } : {})}
          {...(actor !== undefined ? { actor } : {})}
          {...(className !== undefined ? { className } : {})}
          index={index}
          total={owned.length}
          offsetX={offsets[index]!.x}
          offsetY={offsets[index]!.y}
          onReportMetrics={handleReportMetrics}
          onReportHeight={handleReportHeight}
        />
      ))}
    </>
  );
}

/**
 * 떠 있는 화면공유 미리보기. `actor` 를 주면 미리보기 왼쪽 위에 조작자 칩을 그린다(사령관 채팅·공유 컨텍스트의 그룹채팅 —
 * 누가 조작하는지는 그 화면이 안다). `className` 은 놓이는 자리의 배치 손잡이다.
 */
export function ComputerScreenShare({ objectiveId, commodoreId, actor, className }: { objectiveId?: string; commodoreId?: string; actor?: (participantId: string, target: ComputerScreenShareActorTarget) => ReactNode; className?: string }) {
  const captures = normalizeCaptures(useContext(CaptureContext));
  return (
    <ComputerScreenShareCards
      captures={captures}
      {...(objectiveId !== undefined ? { objectiveId } : {})}
      {...(commodoreId !== undefined ? { commodoreId } : {})}
      {...(actor !== undefined ? { actor } : {})}
      {...(className !== undefined ? { className } : {})}
    />
  );
}
