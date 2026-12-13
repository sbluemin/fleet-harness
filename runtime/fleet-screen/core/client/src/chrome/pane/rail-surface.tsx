import { usePaneOverlay } from "./use-pane-overlay.js";
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";

import type { ClientApiCapability } from "@fleet-console/protocol/foundation/infra/src/http/client-ports";
import type { ClientExpandedSurfacesCapability } from "../../../../../features/workspace/shared/navigation-ports.js";
import type { ConsoleLocale } from "@fleet-console/i18n";
import type { OpenLinkHandler } from "@fleet-console/link/core";
import { resolveLocalizedText } from "@fleet-console/i18n/translate";
import type { ObjectiveLaunchKind } from "@fleet-console/protocol/features/objectives/shared/records/types";
import type { ConversationToolScope, PaneDescriptor, PaneOpenRequest } from "../../../../../features/workspace/shared/pane.js";
import type { ConsoleTheme } from "@fleet-console/protocol/features/settings/shared/theme";

import { createHostCapabilities } from "../../integration/feature-capabilities.js";
import { useOptionalActiveServerStore, useOptionalServerRegistry } from "../../runtime/screen-context.js";
import { isPaneExpanded, openExpandedPane } from "./expanded-pane-surface.js";
import { EXPANDED_PANE_SURFACE_ID } from "./pane-target.js";
import { PaneBody, usePaneContext } from "./pane-body.js";
import { PaneCaption } from "./pane-caption.js";
import { PaneDivider } from "./pane-divider.js";
import { clampPrimaryWidth, maxPrimaryWidth, MIN_PANE_PX, type PaneSplitLimits } from "./pane-geometry.js";
import { resolvePaneDefaultWidth } from "../rail/pane-width.js";
import { requestRailPanelSoloWidth, useRailPanelWidthReset } from "../rail/rail-store.js";
import { setPaneWidth, usePaneWidths } from "./pane-width-store.js";
import { usePaneIndex, type HostPaneContext, type RailEntryBinding } from "./pane-registry.js";
import { closePane, focusPane, getPaneStoreSnapshot, openPane, replacePaneParams, resetSurfacePanes, useFocusedPaneId, useRailPanes } from "./pane-store.js";
import "../mobile/mobile-overlay-motion.css";

/**
 * 레일 표면 — 활성 엔트리가 세우는 페인들을 담는 그릇.
 *
 * 표면이 소유하는 것: 열의 배치, 분할선, 캡션, 포커스. 페인이 소유하는 것: 캡션 아래 전부.
 * 이 경계가 계약의 실행부다.
 *
 * primary는 엔트리가 열리면 자동으로 선다. detail은 `panes.open`이 부를 때 선다 — 그래서
 * 등록은 독립이고 전이는 호출이라는 계약이 여기서 실제로 성립한다.
 */

// 능력 객체를 렌더마다 새로 만들면 컨텍스트가 매번 바뀌어 본문이 재마운트된다 —
// keepAlive가 지키려는 것을 정작 호스트가 깨뜨리는 자리다.
const HOST_CAPABILITIES = createHostCapabilities();

// 렌더마다 새 `{}`를 만들면 ctx의 useMemo가 매번 깨져 본문이 다시 그려진다.
const EMPTY_PARAMS: Readonly<Record<string, string>> = Object.freeze({});

export interface RailSurfaceProps {
  readonly binding: RailEntryBinding;
  readonly overlayDetails?: boolean;
  /** 모바일 시트는 같은 페인을 한 번에 한 장씩 보여 준다. */
  readonly singlePane?: boolean;
  readonly theaterId: string | null;
  readonly commodoreId?: string | null | undefined;
  readonly api: ClientApiCapability;
  readonly language: ConsoleLocale;
  readonly theme?: ConsoleTheme;
  readonly surfaces?: ClientExpandedSurfacesCapability;
  readonly onRequestExtraWidth?: (px: number | null) => void;
  readonly onLaunchObjective?: (pluginId: string | null, kind: ObjectiveLaunchKind) => void;
  readonly openLink?: OpenLinkHandler;
  /** 이 표면이 놓인 대화 — 데스크톱 대화의 도구 칸에서만 싣는다. 페인 컨텍스트로 그대로 흐른다. */
  readonly conversation?: ConversationToolScope;
}

export const RailSurface = memo(function RailSurface({
  binding,
  overlayDetails = false,
  singlePane = false,
  theaterId,
  commodoreId,
  api,
  language,
  theme,
  surfaces,
  onRequestExtraWidth,
  onLaunchObjective,
  openLink,
  conversation,
}: RailSurfaceProps) {
  const openInstances = useRailPanes();
  const focusedPaneId = useFocusedPaneId();
  const paneWidths = usePaneWidths();
  const surfaceRef = useRef<HTMLDivElement>(null);
  const [surfaceWidth, setSurfaceWidth] = useState(0);
  const [isDragging, setIsDragging] = useState(false);
  const focusOriginRef = useRef<{ node: HTMLElement; paneId?: string; tag: string; label: string | null; title: string | null; text: string } | null>(null);
  const rememberFocusOrigin = (target: EventTarget | null) => {
    if (!(target instanceof HTMLElement) || target.closest(".rail-pane.is-overlay")) return;
    const node = target.closest<HTMLElement>('button, a, input, textarea, select, [tabindex]');
    if (!node) return;
    focusOriginRef.current = { node, paneId: node.closest<HTMLElement>("[data-pane]")?.dataset.pane, tag: node.tagName.toLowerCase(), label: node.getAttribute("aria-label"), title: node.getAttribute("title"), text: node.textContent?.trim() ?? "" };
  };
  const returnFocus = useCallback(() => {
    const origin = focusOriginRef.current;
    if (!origin) return null;
    if (origin.node.isConnected) return origin.node;
    const scope = [...(surfaceRef.current?.querySelectorAll<HTMLElement>("[data-pane]") ?? [])].find((node) => node.dataset.pane === origin.paneId) ?? surfaceRef.current;
    return [...(scope?.querySelectorAll<HTMLElement>(origin.tag) ?? [])].find((node) => origin.label !== null
      ? node.getAttribute("aria-label") === origin.label
      : origin.title !== null ? node.getAttribute("title") === origin.title : node.textContent?.trim() === origin.text) ?? null;
  }, []);


  // 엔트리를 갈아타면 이전 표면의 열은 사라져야 한다. 비우지 않으면 돌아왔을 때 옛 detail이
  // 옛 params 그대로 되살아나고, keepAlive를 선언하지 않은 페인까지 스토어에 남는다.
  //
  // 남길 것은 **각 페인 자신의 서술자**가 정한다. 새로 선 엔트리의 목록으로 판단하면 떠나는
  // 엔트리가 지키던 터미널·초안이 그 자리에서 사라진다 — keepAlive가 약속한 바로 그것이.
  //
  // **엔트리가 실제로 바뀔 때만** 돈다. 서술자 색인은 판단의 근거일 뿐 계기가 아니다 —
  // 그 정체는 플러그인 레지스트리가 채워지며 부팅 중에 한두 번 바뀌고, 그것을 계기로 삼으면
  // 방금 복원한 열을 그 순간 치운다(실측: 새로고침 뒤 읽던 문서 열이 주차된 채로 남았다).
  //
  // 처음 서는 표면도 치울 것이 없다. 다른 엔트리가 두고 간 페인은 `owned`가 이미 걸러 낸다.
  const entryId = binding.entry.id;
  const paneIndexForReset = usePaneIndex();
  // 이 엔트리 소유의 페인 id — 정리에서 면제된다. 팔레트·딥링크는 표면을 열기 직전에
  // openPane으로 착지 params를 심는데, 그 씨앗이 이 마운트 정리에 쓸려 나가면 안 된다.
  const ownedIds = useMemo(() => new Set(binding.panes.map((pane) => pane.id)), [binding.panes]);
  const paneIndexRef = useRef(paneIndexForReset);
  paneIndexRef.current = paneIndexForReset;
  const ownedIdsRef = useRef(ownedIds);
  ownedIdsRef.current = ownedIds;
  const previousEntryRef = useRef<string | null>(null);
  // 확장 폭 소유권 — 아래 폭 효과와 나눠 쓴다. 엔트리가 바뀌면 소유권도 떠나는 표면의 것이라
  // 여기서 함께 걷는다: 남겨 두면 도착 렌더에서 standing 0을 본 폭 효과가 이미 도착 패널의
  // 것이 된 창구로 null을 쏘고, 자식(도착 본문) 마운트 효과가 부모 효과보다 먼저 돌아 그
  // 본문이 막 요청한 폭을 덮는다(Codex P2). 떠난 표면 몫의 정리는 창구 소유자(호스트)의
  // 계약이므로 여기서 창구를 부르지는 않는다.
  const ownsExtraRef = useRef(false);
  useEffect(() => {
    const previous = previousEntryRef.current;
    previousEntryRef.current = entryId;
    if (previous === null || previous === entryId) return;
    ownsExtraRef.current = false;
    resetSurfacePanes(paneIndexRef.current, ownedIdsRef.current);
  }, [entryId]);

  // 떠나는 표면의 잔재 정리(departing sweep) — 독점 레일에서 패널 교체·닫기는 이 표면의
  // 언마운트로 온다. 자기 소유 중 **비-keepAlive detail만** 닫는다: primary 인스턴스는 주소
  // 기억으로 남고(재열림 연속성 계약), keepAlive는 세워 둔 채 떠나야 돌아왔을 때 그 자리가
  // 다시 선다(구 unpin 계약 승계). 남기면 keepAlive 없이 닫힌 detail이 재열림에서 옛 params째
  // 되살아난다(닫기=언마운트 계약). React는 물러나는 트리의 passive cleanup을 도착 트리의
  // mount effect보다 먼저 돌리므로 도착 본문이 마운트에서 여는 detail은 여기 걸리지 않고,
  // StrictMode 예행에서도 효과가 세운 열은 재설치가 다시 세운다.
  const originServer = useOptionalActiveServerStore();
  const serverRegistry = useOptionalServerRegistry();
  const originServerRef = useRef(originServer);
  const panesRef = useRef(binding.panes);
  panesRef.current = binding.panes;
  useEffect(() => () => {
    // 서버 전환으로 언마운트되는 경우는 떠나는 서버의 `core:pane` 버킷을 보존해야 하며
    // 도착 서버의 버킷에서 페인을 닫아서는 안 된다.
    const mountedServer = originServerRef.current;
    if (mountedServer !== null && serverRegistry !== null && serverRegistry.activeId.get() !== mountedServer.id) {
      return;
    }
    for (const pane of panesRef.current) {
      if (pane.role === "primary" || pane.keepAlive === true) continue;
      // 호스트가 닫는 모든 경로는 onClose를 통보한다(Workspace pane 계약) — 캡션 닫기와 같은 문.
      // 빼먹으면 플러그인은 그 문서가 여전히 열려 있다 믿고 다음 상태 발행에서 되살린다.
      closePane(pane.id, pane.onClose ? { onClose: pane.onClose } : {});
    }
  }, [serverRegistry]);

  const primary = useMemo(
    () => binding.panes.find((pane) => pane.role === "primary") ?? binding.panes[0],
    [binding.panes],
  );

  // 이 엔트리에 속한 페인만 세운다. 다른 엔트리의 페인이 열려 있어도 그것은 그 표면의 일이다.
  const owned = useMemo(() => new Map(binding.panes.map((pane) => [pane.id, pane])), [binding.panes]);
  const extras = useMemo(
    () => openInstances
      .filter((instance) => instance.paneId !== primary?.id && owned.has(instance.paneId))
      .map((instance) => ({ instance, descriptor: owned.get(instance.paneId)! })),
    [openInstances, owned, primary?.id],
  );
  // 주차된 페인은 `display: none`이라 자리를 차지하지 않는다 — 기하 계산에서도 빠져야 한다.
  const visibleExtras = useMemo(() => extras.filter(({ instance }) => instance.visible), [extras]);
  const selectedExtra = singlePane ? (visibleExtras.find(({ instance }) => instance.paneId === focusedPaneId) ?? visibleExtras.at(-1)) : undefined;
  const standing = useMemo(() => overlayDetails || singlePane ? [] : visibleExtras, [overlayDetails, singlePane, visibleExtras]);

  // 모바일 단일 페인(singlePane) 전용 primary ↔ detail 방향성 전환 — 데스크톱 멀티페인은 건드리지 않는다.
  const singlePaneKey = singlePane ? (selectedExtra ? `detail:${selectedExtra.instance.instanceId}` : "primary") : "";
  const prevSinglePaneRef = useRef<{ key: string; isDetail: boolean }>({ key: singlePaneKey, isDetail: Boolean(selectedExtra) });
  const singlePaneMotionRef = useRef<"" | "push" | "pop">("");
  if (singlePane && prevSinglePaneRef.current.key !== singlePaneKey) {
    const nextIsDetail = Boolean(selectedExtra);
    singlePaneMotionRef.current = nextIsDetail ? "push" : "pop";
    prevSinglePaneRef.current = { key: singlePaneKey, isDetail: nextIsDetail };
  }
  const singlePaneMotion = singlePane ? singlePaneMotionRef.current : "";

  // 표면 폭 실측. 이 숫자는 **호스트 안에서만** 산다 — ctx로 흘리면 렌더마다 컨텍스트가
  // 새로 만들어져 본문이 다시 그려진다(계약이 `ctx.width`를 힌트로만 두는 이유).
  useLayoutEffect(() => {
    const node = surfaceRef.current;
    if (!node || typeof ResizeObserver === "undefined") return;
    const measure = () => {
      const next = Math.round(node.getBoundingClientRect().width);
      setSurfaceWidth((current) => (current === next ? current : next));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  // 갈라지기 직전의 폭. 첫 분할에서 primary를 이 값으로 세우면 사용자가 정해 둔 열 폭이
  // 그대로 남고 detail이 옆에 붙는다 — 기억된 폭이 없다고 기본값으로 되돌리면, 폭을 넓혀
  // 두었던 사용자는 문서를 열 때마다 트리가 좁아지는 것을 본다.
  const soloWidthRef = useRef(0);
  if (standing.length === 0 && surfaceWidth > 0) soloWidthRef.current = surfaceWidth;

  const limits: PaneSplitLimits = useMemo(() => ({
    surfaceWidth,
    minPrimary: primary?.minWidth ?? MIN_PANE_PX,
    minDetail: standing.reduce(
      (widest, { descriptor }) => Math.max(widest, descriptor.minWidth ?? MIN_PANE_PX),
      MIN_PANE_PX,
    ),
  }), [primary?.minWidth, standing, surfaceWidth]);

  // 첫 분할의 기준은 이 표면이 기억한다. detail을 확대하면 solo 실측이 전체 카드 폭으로
  // 바뀌므로, 복귀 때 그 값을 다시 채택하면 목록이 넓어지고 문서는 좁아진다. 화면 제약으로
  // 잘린 실측이 아니라 원하는 폭을 남겨, 좁은 창을 거쳐 돌아와도 원래 분할로 복원한다.
  const splitWidthRef = useRef<number | undefined>(undefined);
  const splitMaxWidthRef = useRef<number | null>(null);
  if (overlayDetails) splitMaxWidthRef.current = null;
  const widthReset = useRailPanelWidthReset();
  const previousWidthResetRef = useRef(widthReset);
  if (previousWidthResetRef.current !== widthReset) {
    previousWidthResetRef.current = widthReset;
    splitWidthRef.current = resolvePaneDefaultWidth(primary) - 2;
    soloWidthRef.current = 0;
  }
  if (standing.length > 0 && surfaceWidth > 0) splitMaxWidthRef.current = maxPrimaryWidth(limits);
  const desiredPrimaryWidth = paneWidths[primary?.id ?? ""]
    ?? splitWidthRef.current
    ?? (soloWidthRef.current > 0 ? soloWidthRef.current : undefined)
    ?? (primary === undefined ? undefined : resolvePaneDefaultWidth(primary))
    ?? MIN_PANE_PX;
  if (standing.length > 0) splitWidthRef.current = desiredPrimaryWidth;
  const primaryWidth = clampPrimaryWidth(desiredPrimaryWidth, limits);
  const soloWidth = standing.length === 0 && splitWidthRef.current !== undefined
    ? Math.min(Math.max(primary?.minWidth ?? MIN_PANE_PX, desiredPrimaryWidth), splitMaxWidthRef.current ?? Infinity)
    : null;
  const soloMaxWidth = soloWidth === null ? null : splitMaxWidthRef.current;
  useLayoutEffect(() => {
    if (!singlePane) requestRailPanelSoloWidth(entryId, soloWidth, soloMaxWidth);
  }, [entryId, singlePane, soloWidth, soloMaxWidth]);

  // detail이 서면 표면 전체가 그만큼 넓어져야 한다 — 그러지 않으면 새 열은 primary를 잘라
  // 먹는다. 예전에 플러그인이 `requestExtraWidth`로 하던 일이며, 이제 표면이 자기가 세운
  // 열을 보고 스스로 요구한다.
  //
  // **서 있는 detail이 없을 때는 값을 건드리지 않는다.** 아직 한 본문 안에서 두 열을 그리는
  // 플러그인이 같은 창구로 폭을 요구하고 있어서, 0을 써 버리면 그 요구를 덮는다.
  const desiredExtra = visibleExtras.reduce(
    (sum, { descriptor }) => sum + (paneWidths[descriptor.id] ?? resolvePaneDefaultWidth(descriptor)),
    0,
  );
  useEffect(() => {
    if (visibleExtras.length > 0) {
      ownsExtraRef.current = true;
      onRequestExtraWidth?.(desiredExtra);
      return;
    }
    if (!ownsExtraRef.current) return;
    ownsExtraRef.current = false;
    onRequestExtraWidth?.(null);
  }, [desiredExtra, onRequestExtraWidth, visibleExtras.length]);

  const handlePrimaryWidthChange = useCallback((width: number) => {
    if (!primary) return;
    setPaneWidth(primary.id, width);
  }, [primary]);

  if (!primary) return null;

  const primaryInstance = openInstances.find((instance) => instance.paneId === primary.id);
  const split = standing.length > 0;
  const primaryTitle = resolveLocalizedText(binding.entry.title, language);

  const primaryHost = (
    <PaneHost
      key={`${primary.id}:${commodoreId ?? ""}:${theaterId ?? ""}`}
      descriptor={primary}
      instanceId={primaryInstance?.instanceId ?? `pane-primary-${primary.id}`}
      params={primaryInstance?.params ?? EMPTY_PARAMS}
      visible={!singlePane || !selectedExtra}
      singlePane={singlePane}
      singlePaneMotion={singlePane && !selectedExtra ? singlePaneMotion : ""}
      focused={focusedPaneId === primary.id}
      theaterId={theaterId}
      commodoreId={commodoreId}
      api={api}
      language={language}
      theme={theme}
      surfaces={surfaces}
      onRequestExtraWidth={onRequestExtraWidth}
      onLaunchObjective={onLaunchObjective}
      openLink={openLink}
      conversation={conversation}
      {...(split ? { width: primaryWidth } : {})}
    />
  );

  // detail은 primary **왼쪽**에 선다. 레일은 오른쪽 가장자리에 정박해 왼쪽으로 자라므로,
  // 목록 열이 아이콘 띠에 붙어 있어야 폭이 변해도 손이 가는 자리가 움직이지 않는다.
  // DOM 순서도 같게 두어 탭 이동이 눈에 보이는 순서를 따른다.
  return (
    <div
      ref={surfaceRef}
      className={`rail-surface${split ? " is-split" : ""}${isDragging ? " is-dragging" : ""}`}
      data-pane-count={standing.length + 1}
      onPointerDownCapture={(event) => rememberFocusOrigin(event.target)}
      onFocusCapture={(event) => rememberFocusOrigin(event.target)}
    >
      {extras.map(({ instance, descriptor }) => (
        <PaneHost
          key={`${instance.instanceId}:${commodoreId ?? ""}:${theaterId ?? ""}`}
          descriptor={descriptor}
          instanceId={instance.instanceId}
          params={instance.params}
          visible={instance.visible && (!singlePane || instance.instanceId === selectedExtra?.instance.instanceId)}
          singlePane={singlePane}
          singlePaneMotion={singlePane && instance.instanceId === selectedExtra?.instance.instanceId ? singlePaneMotion : ""}
          overlay={overlayDetails && instance.visible}
          returnFocus={returnFocus}
          focused={focusedPaneId === descriptor.id}
          theaterId={theaterId}
          commodoreId={commodoreId}
          api={api}
          language={language}
          theme={theme}
          surfaces={surfaces}
          onRequestExtraWidth={onRequestExtraWidth}
          onLaunchObjective={onLaunchObjective}
          openLink={openLink}
          conversation={conversation}
        />
      ))}
      {split ? (
        <PaneDivider
          primaryPaneId={primary.id}
          primaryTitle={primaryTitle}
          width={primaryWidth}
          limits={limits}
          onWidthChange={handlePrimaryWidthChange}
          onDragStateChange={setIsDragging}
        />
      ) : null}
      {primaryHost}
    </div>
  );
});

interface PaneHostProps {
  readonly descriptor: PaneDescriptor;
  readonly instanceId: string;
  readonly params: Readonly<Record<string, string>>;
  readonly visible: boolean;
  readonly focused: boolean;
  readonly theaterId: string | null;
  readonly commodoreId?: string | null | undefined;
  readonly api: ClientApiCapability;
  readonly language: ConsoleLocale;
  readonly theme?: ConsoleTheme;
  readonly surfaces?: ClientExpandedSurfacesCapability;
  readonly onRequestExtraWidth?: (px: number | null) => void;
  readonly onLaunchObjective?: (pluginId: string | null, kind: ObjectiveLaunchKind) => void;
  readonly openLink?: OpenLinkHandler;
  readonly conversation?: ConversationToolScope | undefined;
  /** 표면이 정한 이 열의 폭(px). 생략하면 남는 자리를 채운다. */
  readonly width?: number;
  readonly overlay?: boolean;
  readonly singlePane?: boolean;
  readonly singlePaneMotion?: "" | "push" | "pop";
  readonly returnFocus?: () => HTMLElement | null;
}

/**
 * 페인 한 칸 — 캡션과 본문.
 *
 * **캡션은 detail 페인에만 선다.** primary는 표면과 수명을 같이하므로 닫을 것도 확대할 것도
 * 없고, 무엇인지는 레일 아이콘이 이미 말한다 — 거기에 이름 한 줄을 더 세우면 30px을 낭비하고
 * 같은 말을 두 번 하게 된다. aside도 본문에 종속된 부속 열이라 같은 이유로 캡션이 없다.
 *
 * 보이지 않는 keepAlive 페인도 렌더는 계속된다. 대신 `inert`와 `aria-hidden`으로 포커스와
 * 보조기술에서 빼고, 본문은 `ctx.visible`로 그 사실을 알아 폴링을 스스로 멈춘다.
 */
function PaneHost({
  descriptor,
  instanceId,
  params,
  visible,
  focused,
  theaterId,
  commodoreId,
  api,
  language,
  theme,
  surfaces,
  onRequestExtraWidth,
  onLaunchObjective,
  openLink,
  conversation,
  width,
  overlay = false,
  singlePane = false,
  singlePaneMotion = "",
  returnFocus,
}: PaneHostProps) {
  const bodyRef = useRef<HTMLDivElement>(null);
  const paneRef = useRef<HTMLDivElement>(null);
  // ctx.panes는 params가 바뀌어도 안정적이라 비동기 작업이 오래 쥘 수 있다. 호스트가 헐린 뒤
  // 도착한 콜백까지 받으면 닫힌 primary의 주소가 다음 열림에 되살아나므로 수명을 함께 확인한다.
  const mountedRef = useRef(true);
  useLayoutEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);
  const paneIndex = usePaneIndex();

  // 요청받은 마운트가 확대면 확대 표면으로 보낸다. 스토어는 레일 열만 알고 있어서, 여기서
  // 갈라 주지 않으면 확대 요청이 조용히 사라진다.
  // 마운트를 생략한 요청은 **그 페인이 이미 서 있는 자리로** 간다. 확대해 둔 문서를 목록에서
  // 갈아탈 때 이 규칙이 없으면 같은 페인이 레일에도 함께 서고, 두 사본이 서로 다른 주소를 들고
  // 각자 자기 주소로 스토어를 되돌리려 들어 갱신이 멈추지 않는다.
  const handleOpen = useCallback((request: PaneOpenRequest) => {
    const target = paneIndex.get(request.paneId);
    const standing = isPaneExpanded(request.paneId) ? "expanded" : undefined;
    const mount = singlePane && target?.mounts.includes("rail") ? "rail" : request.mount ?? standing ?? target?.mounts[0] ?? "rail";
    if (mount === "expanded") {
      // 확대 표면은 호스트 내장 기여다 — 능력 객체를 거치면 그것이 없는 조립에서 요청이
      // 조용히 사라진다. 여기서는 호스트가 자기 스토어를 직접 부른다.
      if (singlePane && surfaces) surfaces.open({ surfaceId: EXPANDED_PANE_SURFACE_ID, params: { ...request.params, paneId: request.paneId } });
      else openExpandedPane(request.paneId, request.params);
      return;
    }
    openPane(singlePane ? { ...request, mount: "rail" } : request);
  }, [paneIndex, singlePane, surfaces]);

  // 남의 페인을 닫을 때도 그 페인의 keepAlive를 따른다. 자기를 닫을 때만 지켜 주면
  // 형제가 닫는 순간 터미널과 초안이 사라진다.
  const handleCloseOther = useCallback((paneId: string) => {
    const target = paneIndex.get(paneId);
    closePane(paneId, {
      keepAlive: target?.keepAlive === true,
      ...(target?.onClose ? { onClose: target.onClose } : {}),
    });
  }, [paneIndex]);

  const handleClose = useCallback(() => {
    closePane(descriptor.id, {
      keepAlive: descriptor.keepAlive === true,
      ...(descriptor.onClose ? { onClose: descriptor.onClose } : {}),
    });
  }, [descriptor]);

  usePaneOverlay(overlay, paneRef, handleClose, returnFocus);

  const handleReplaceParams = useCallback((next: Readonly<Record<string, string>>) => {
    if (!mountedRef.current) return;
    replacePaneParams(descriptor.id, next, descriptor.role);
  }, [descriptor.id, descriptor.role]);

  // 확대는 페인마다 만드는 기능이 아니라 표면 계약의 공통 동작이다 — 호스트 내장 표면이
  // paneId를 받아 같은 본문을 대화 칸 위에 세운다. 그래서 이 버튼은 어떤 detail 페인에도
  // 같은 방식으로 선다.
  const canExpand = !singlePane && descriptor.mounts.includes("expanded");
  // 확대는 닫힘이 아니다 — 같은 본문이 자리를 옮기는 것이므로 닫힘 통보를 보내지 않는다.
  // 보내면 무엇을 읽고 있다는 사실을 플러그인이 스스로 지워, 옮겨 간 자리가 곧 비어 버린다.
  const handleExpand = useCallback(() => {
    openExpandedPane(descriptor.id, params);
    closePane(descriptor.id, { keepAlive: descriptor.keepAlive === true });
  }, [descriptor.id, descriptor.keepAlive, params]);

  // 레일 페인이 "옆 detail이 지금 열려 있는가"를 물을 수 있어야 한다 — 자기 자신만 아는 폴백은
  // primary가 띄운 문서 창을 늘 닫힌 것으로 읽게 만든다. 스토어 스냅샷을 호출 시점에 읽어 창구가
  // 렌더마다 새로 태어나지 않게 한다. 확대로 자리를 옮긴 페인도 열린 것으로 본다.
  const visibleRef = useRef(visible);
  visibleRef.current = visible;
  const isPaneOpen = useCallback((paneId: string) => {
    if (paneId === descriptor.id) return visibleRef.current;
    return getPaneStoreSnapshot().rail.some((pane) => pane.paneId === paneId && pane.visible) || isPaneExpanded(paneId);
  }, [descriptor.id]);

  const ctx = usePaneContext({
    descriptor,
    mount: "rail",
    isOpen: isPaneOpen,
    instanceId,
    params,
    visible,
    focused,
    // 폭은 표면이 정한다. 본문은 컨테이너 쿼리로 스스로 열화하므로, 측정값을 렌더마다 흘리면
    // 컨텍스트가 매번 새로 만들어져 본문이 다시 그려진다.
    width: width ?? (descriptor.defaultWidth ?? (descriptor.widthClass === undefined ? 0 : resolvePaneDefaultWidth(descriptor))),
    theaterId,
    commodoreId,
    api,
    lifecycle: HOST_CAPABILITIES.lifecycle,
    preferences: HOST_CAPABILITIES.preferences,
    language,
    theme,
    onClose: handleClose,
    onReplaceParams: handleReplaceParams,
    onOpen: handleOpen,
    onCloseOther: handleCloseOther,
    ...(onRequestExtraWidth === undefined ? {} : { requestExtraWidth: onRequestExtraWidth }),
    legacySurfaces: surfaces,
    legacyLaunchObjective: onLaunchObjective,
    ...(openLink === undefined ? {} : { openLink }),
    ...(conversation === undefined ? {} : { conversation }),
  });

  const hasCaption = descriptor.role === "detail" && descriptor.hideCaption !== true;
  const title = resolveLocalizedText(descriptor.title(ctx), language);

  return (
    <div
      ref={paneRef}
      id={`rail-pane-${descriptor.id}`}
      className={`rail-pane role-${descriptor.role}${focused ? " is-focused" : ""}${visible ? "" : " is-parked"}${width === undefined ? "" : " is-sized"}${overlay ? " is-overlay" : ""}${singlePane && visible && singlePaneMotion ? (singlePaneMotion === "push" ? " mobile-ov-push" : " mobile-ov-pop") : ""}`}
      data-pane={descriptor.id}
      hidden={!visible}
      aria-hidden={visible ? undefined : true}
      inert={visible ? undefined : true}
      style={{ ...(width === undefined ? {} : { ["--pane-width" as string]: `${width}px` }), ...(overlay ? { ["--pane-overlay-width" as string]: `${resolvePaneDefaultWidth(descriptor)}px` } : {}) }}
      onFocusCapture={() => { if (visible) focusPane(descriptor.id); }}
    >
      {hasCaption ? (
        <PaneCaption
          title={title}
          paneId={descriptor.id}
          focused={focused}
          actions={descriptor.captionActions?.(ctx) as ReactNode}
          {...(canExpand ? { onExpand: handleExpand } : {})}
          {...(!singlePane ? { onClose: handleClose } : {})}
        />
      ) : null}
      <div className="rail-pane-body" ref={bodyRef} aria-labelledby={hasCaption ? `pane-caption-${descriptor.id}` : undefined}>
        <PaneBody descriptor={descriptor} ctx={ctx} />
      </div>
    </div>
  );
}
