import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";

import type { ClientMobileObjectiveCapability } from "../../../../../features/workspace/shared/mobile.js";
import type { ConsoleTheme } from "@fleet-console/protocol/features/settings/shared/theme";
import type { ObjectiveKindDescriptor, ObjectiveRuntimeState } from "../../../../../features/execution/shared/client-contract.js";

import { useConsoleLocale, useT } from "../../i18n/index.js";
import type { createHostCapabilities } from "../../integration/feature-capabilities.js";
import type { ObjectiveGeometry, ObjectiveRecord } from "../../integration/types.js";
import { commodoreSectionLabel, useCommodoreList } from "../../../../../features/commodore/client/commodore-list.js";
import { useObjectiveMobileRowValues } from "../../../../../features/objectives/client/mobile.js";
import { MobileIcon } from "./mobile-icons.js";
import { MOBILE_MOTION_MS, isMobileReducedMotion } from "./mobile-motion.js";
import { rememberArchivedTitle } from "./mobile-toast.js";
import { objectiveRecordHarnessLabel } from "./mobile-objective-label.js";
import { mobileObjectiveMenuItems } from "./mobile-objective-menu.js";
import { ConversationAvatar, conversationStateWord, useMobileConversationOf } from "./mobile-conversation-row.js";
import { useConsoleState } from "../../hooks/use-store.js";
import { closeMobileObjective } from "./mobile-objective-url.js";
import { useClaimMobileBar } from "./mobile-bar-context.js";
import { closeTopBackLayer } from "./mobile-back.js";
import { pushMobileSheet, setMobileDestination, setMobileObjectiveMenu, useMobileObjectiveMenu } from "./mobile-store.js";
import { ObjectiveBodySlot, type ObjectiveBodyConfig } from "./objective-body-pool.js";
import { ledgerObjectiveId, openLedger, subscribeLedger } from "../../../../../features/execution/client/agent/chat/group/index.js";
import { ConversationPillContext, useConversationPillHost } from "../../../../../features/workspace/client/conversation/pill-takeover.js";
import { useMobileContextRailScope } from "../../../../../features/workspace/client/conversation/context-rail/mobile.js";
import { openMobileCommanderSheet } from "./mobile-commander-sheet.js";
import "./mobile-conversation.css";

/**
 * An open objectiveRecord is its body under the top bar the shell draws: ‹ back to the conversation list, a pill with the
 * avatar, title and status line (it opens this conversation's info screen) and a commanders glyph that opens the
 * commander sheet. Rename, archive, and whatever the body adds through `mobileObjective.setMenuItems` stay on that info
 * screen. While a message conversation takes over the pill, the bar keeps the previous ⋮ menu.
 * When a commander has a member selected (`bodyObjective`), the body, title and avatar are that member's while rename and
 * archive stay with the screen's owner — the same split as the desktop commander panel, whose frame stays its own.
 */
export function MobileSessionView({ objectiveRecord, theme, language, active, runtimeState, objectiveRecordRuntime, objectiveRecordKinds, capabilities, onActivate, onClose, bodyObjective = null, covered = false }: {
  readonly objectiveRecord: ObjectiveRecord;
  readonly theme: ConsoleTheme;
  readonly language: "en" | "ko";
  readonly active: boolean;
  readonly runtimeState: ObjectiveRuntimeState | null;
  readonly objectiveRecordRuntime: Readonly<Record<string, ObjectiveRuntimeState>>;
  readonly objectiveRecordKinds: readonly ObjectiveKindDescriptor[];
  readonly capabilities: ReturnType<typeof createHostCapabilities>;
  readonly onActivate: () => void;
  readonly onClose: () => void;
  /** 이 화면이 보일 본문의 주인 — 없으면 자기 자신. 본문의 닫기는 지휘관 본문으로 돌아가는 것이다. */
  readonly bodyObjective?: { readonly objectiveRecord: ObjectiveRecord; readonly runtimeState: ObjectiveRuntimeState | null; readonly onClose: () => void } | null;
  /** 대화 정보 화면이 위를 덮고 있다 — 본문은 그대로 살려 두고(PTY·소켓·⋮ 항목) 막대와 눌림만 양보한다. */
  readonly covered?: boolean;
}) {
  const t = useT();
  const bodyOwner = bodyObjective?.objectiveRecord ?? objectiveRecord;
  const [geometry, setGeometry] = useState<ObjectiveGeometry>({ x: 0, y: 0, width: 390, height: 640, zIndex: 0 });
  const measure = useCallback((element: HTMLDivElement | null) => {
    if (!element) return;
    const update = () => setGeometry((current) => {
      const width = Math.max(1, element.clientWidth);
      const height = Math.max(1, element.clientHeight);
      if (current.width === width && current.height === height) return current;
      return { ...current, width, height };
    });
    update();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const [measureTarget, setMeasureTarget] = useState<HTMLDivElement | null>(null);
  useEffect(() => measure(measureTarget), [measure, measureTarget]);
  // `:has([data-mobile-surface])` 대신 속성으로 표식해 채팅 스트리밍 중 전체 서브트리 스타일 무효화를 막는다.
  useLayoutEffect(() => {
    if (!measureTarget) return;
    const sync = () => {
      const found = measureTarget.querySelector("[data-mobile-surface]") !== null;
      measureTarget.toggleAttribute("data-has-mobile-surface", found);
      return found;
    };
    if (sync() || typeof MutationObserver === "undefined") return;
    const observer = new MutationObserver(() => {
      if (sync()) observer.disconnect();
    });
    observer.observe(measureTarget, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [measureTarget, bodyOwner.id]);
  const memberBodyId = bodyObjective?.objectiveRecord?.id ?? null;
  const prevBodyOwnerRef = useRef<{ readonly rootId: string; readonly bodyId: string; readonly isMember: boolean }>({
    rootId: objectiveRecord.id,
    bodyId: bodyOwner.id,
    isMember: memberBodyId !== null,
  });
  useEffect(() => {
    const prev = prevBodyOwnerRef.current;
    const isMember = memberBodyId !== null;
    prevBodyOwnerRef.current = { rootId: objectiveRecord.id, bodyId: bodyOwner.id, isMember };
    if (prev.rootId !== objectiveRecord.id || prev.bodyId === bodyOwner.id || covered) return;
    if (!measureTarget || typeof measureTarget.animate !== "function") return;
    if (isMobileReducedMotion()) {
      measureTarget.animate([{ opacity: 0.4 }, { opacity: 1 }], { duration: MOBILE_MOTION_MS.reducedFade, easing: "linear" });
      return;
    }
    const entering = isMember && !prev.isMember;
    measureTarget.animate(
      [
        { transform: entering ? "translate3d(28px, 0, 0)" : "translate3d(-24px, 0, 0)", opacity: 0.55 },
        { transform: "translate3d(0, 0, 0)", opacity: 1 },
      ],
      { duration: entering ? MOBILE_MOTION_MS.push : MOBILE_MOTION_MS.pop, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
    );
  }, [bodyOwner.id, covered, measureTarget, memberBodyId, objectiveRecord.id]);
  useEffect(() => {
    if (memberBodyId === null || covered) return;
    // 폰의 구성원 원장은 틀 없이 본문을 바꾼다 — 풀의 본문 이동과 전언 pill 정리가 끝난 뒤 본문 시작이 포커스를 받는다.
    const frame = requestAnimationFrame(() => measureTarget?.focus({ preventScroll: true }));
    return () => cancelAnimationFrame(frame);
  }, [memberBodyId, covered, measureTarget]);

  // 세션 머리의 보관도 데스크톱과 같이 한 번에 끝난다 — 되돌리기는 같은 토스트가 맡는다.
  const archive = () => {
    rememberArchivedTitle(objectiveRecord.id, objectiveRecord.title);
    onClose();
  };

  // 본문이 ⋮에 끼운 항목(보기 전환·계속 허용 …)과 호스트 시트 문법의 확인 — 이 Objective 한 개 몫으로 정체를 고정한다.
  const bodyItems = useMobileObjectiveMenu(bodyOwner.id);
  const mobileObjective = useMemo<ClientMobileObjectiveCapability>(() => ({
    setMenuItems: (items) => setMobileObjectiveMenu(bodyOwner.id, items),
    confirm: (spec) => new Promise<boolean>((resolve) => pushMobileSheet({ kind: "confirm", spec, resolve })),
  }), [bodyOwner.id]);

  const effectiveRuntimeState = bodyObjective ? bodyObjective.runtimeState : runtimeState;
  const effectiveOnClose = bodyObjective ? bodyObjective.onClose : onClose;
  const config = useMemo<ObjectiveBodyConfig>(() => ({
    active,
    mobileObjective,
    geometry,
    objectiveRecord: bodyOwner,
    runtimeState: effectiveRuntimeState,
    bodyLive: true,
    theme,
    language,
    zoom: 1,
    onActivate,
    onClose: effectiveOnClose,
    onGeometryChange: setGeometry,
    // This layout gives the whole surface to the session, so it opens no companion panels. The
    // callbacks stay out rather than being no-ops: their absence is how a plugin reads a host
    // without companions, and a no-op would have it advertise a panel that never opens.
  }), [active, mobileObjective, geometry, bodyOwner, effectiveRuntimeState, theme, language, onActivate, effectiveOnClose]);

  const title = bodyOwner.title;
  const locale = useConsoleLocale();
  const commodores = useCommodoreList();
  const ownerRow = commodores.find((row) => row.commodoreId === objectiveRecord.commodoreId);
  const ownerName = ownerRow ? commodoreSectionLabel(ownerRow, t("sidebar.commodore.fallback")) : null;
  const rowValues = useObjectiveMobileRowValues(objectiveRecord.id, locale);
  const hasUnreadCrew = rowValues.crew?.tone === "awaiting";

  const harnessLabel = objectiveRecordHarnessLabel(bodyOwner, t);
  const conversation = useMobileConversationOf(useConsoleState())(bodyOwner);
  // 본문이 덮는 화면(그룹 대화의 전언 대화 화면)이 이 pill 을 잠깐 바꾼다 — 그룹 대화는 화면 주인(지휘관)의 본문에 선다.
  const pill = useConversationPillHost({ kind: "objective", id: objectiveRecord.id }, !covered);
  const pillTakeover = pill.takeover;
  const activeLedgerId = useSyncExternalStore(
    subscribeLedger,
    () => ledgerObjectiveId(objectiveRecord.id),
    () => ledgerObjectiveId(objectiveRecord.id),
  );
  const inLedger = bodyObjective !== null || activeLedgerId !== null;
  const stepBack = () => {
    if (ledgerObjectiveId(objectiveRecord.id) !== null) openLedger(objectiveRecord.id, null);
    else closeMobileObjective();
  };
  // 머리: 대화 최상위는 ≡(좌측 글래스 드로어), 원장·전언 상세에서는 ‹(대화 복귀) · 아바타와 제목·사령관/상태가 든 pill(누르면 세그먼트 대화 정보) · 지휘관 목록 글리프.
  const openCommanders = () => openMobileCommanderSheet(objectiveRecord.commodoreId);
  // 이 화면이 보이는 동안 대화 머리의 컨텍스트 칩이 읽을 대화 — 화면의 주인(지휘관)이 뿌리이고, 구성원 원장을 보면 그 구성원이 보는 세션이다.
  useMobileContextRailScope(covered ? null : { kind: "objective", objectiveId: objectiveRecord.parentObjectiveId ?? objectiveRecord.id, bodyObjectiveId: bodyOwner.id });
  const subtitleParts = [ownerName, rowValues.goal?.text].filter(Boolean).join(" · ");
  const stateWord = conversationStateWord(conversation.face, t);
  const summaryParts = [stateWord, subtitleParts || harnessLabel || null].filter(Boolean).join(" · ");
  const minisKey = conversation.minis.map((entry) => `${entry.objectiveRecord.id}:${entry.mark}`).join(",");
  const portraitLabel = summaryParts
    ? `${t("mobile.conv.infoAria", { title: bodyOwner.title })} · ${summaryParts}`
    : t("mobile.conv.infoAria", { title: bodyOwner.title });
  useClaimMobileBar(covered ? null : pillTakeover ? {
    variant: "conversation",
    title: bodyOwner.title,
    leading: "back",
    // 본문이 pill 을 바꾼 동안(전언 대화 화면) ‹ 는 그 화면부터 닫고, 원장(구성원·지휘관)을 보는 동안에는 그룹 대화로 돌아간다.
    onBack: () => { if (!closeTopBackLayer()) stepBack(); },
    pill: {
      key: `${bodyOwner.id}\u0001${bodyOwner.title}\u0001${conversation.face}\u0001${minisKey}\u0001${subtitleParts}\u0001${hasUnreadCrew ? 1 : 0}\u0001${pillTakeover.key}`,
      label: t("commanderTab.aria"),
      onPress: openCommanders,
      takeover: pillTakeover,
      node: (
        <>
          <span className="mobile-conv-pill-av"><ConversationAvatar conversation={conversation} size={36} /></span>
          <span className="mobile-conv-pill-copy">
            <strong>{bodyOwner.title}</strong>
            <small><span className={`mobile-conv-state is-${conversation.face}`}>{stateWord}</span>{subtitleParts ? ` · ${subtitleParts}` : harnessLabel ? ` · ${harnessLabel}` : ""}</small>
          </span>
          {hasUnreadCrew ? <span className="mobile-conv-pill-dot" aria-hidden="true" /> : null}
          <MobileIcon name="down" size={14} className="mobile-conv-pill-caret" />
        </>
      ),
    },
    menu: {
      label: t("mobile.bar.objectiveRecordMenu"),
      // 이름 변경·보관은 화면 주인의 것이다 — 구성원 본문을 보는 동안에도 메뉴 머리는 그 주인을 말한다.
      caption: objectiveRecord.title,
      items: [
        { id: "conversation-info", label: t("mobile.conv.infoAria", { title: bodyOwner.title }), run: () => setMobileDestination({ kind: "info" }) },
        ...mobileObjectiveMenuItems({ objectiveRecord, bodyItems, t, onArchive: archive }),
      ],
    },
  } : {
    variant: "portrait",
    title: bodyOwner.title,
    leading: inLedger ? "back" : "menu",
    onBack: stepBack,
    portrait: {
      key: `${bodyOwner.id}\u0001${bodyOwner.title}\u0001${conversation.face}\u0001${minisKey}\u0001${summaryParts}\u0001${hasUnreadCrew ? 1 : 0}`,
      label: portraitLabel,
      avatar: <ConversationAvatar conversation={conversation} size={72} />,
      unread: hasUnreadCrew,
      compactLandscape: true,
      onPress: () => setMobileDestination({ kind: "info" }),
    },
    actions: [{ id: "commanders", label: t("commanderTab.aria"), icon: <MobileIcon name="commanders" />, run: openCommanders }],
  });

  return (
    <section className={`mobile-session-view${covered ? " is-covered" : ""}`} aria-hidden={covered || undefined}>
      <div className="mobile-session-body" ref={setMeasureTarget} role="region" aria-label={title} tabIndex={-1}>
        <ConversationPillContext.Provider value={pill.port}><ObjectiveBodySlot key={bodyOwner.id} objectiveId={bodyOwner.id} config={config} className="mobile-objective-body-slot" /></ConversationPillContext.Provider>
      </div>
    </section>
  );
}
