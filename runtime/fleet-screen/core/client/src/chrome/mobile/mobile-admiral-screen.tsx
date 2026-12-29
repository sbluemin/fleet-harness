import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { AdmiralTalkEvent } from "@fleet-console/protocol/features/workspace/shared/admiral-talk";
import type { AdmiralStarState } from "@fleet-console/protocol/features/admiral/shared/contracts";

import { AdmiralAvatar } from "../../../../../features/admiral/client/admiral-avatar.js";
import { AdmiralConversationBody } from "../../../../../features/admiral/client/admiral-conversation.js";
import { AdmiralNavigationContext, type AdmiralNavigationOverrides } from "../../../../../features/admiral/client/admiral-nav-context.js";
import { enterAdmiralPlanning, useAdmiralSettled } from "../../../../../features/admiral/client/admiral-state.js";
import { AdmiralDeck } from "../../../../../features/admiral/client/deck/admiral-deck.js";
import { getAdmiralT } from "../../../../../features/admiral/client/i18n.js";
import { openCommanderOnPhone, openOwnedObjectiveOnPhone } from "../../../../../features/commodore/client/board.js";
import { openCommodoreMobile } from "../../../../../features/commodore/client/commodore-state.js";
import { openTaskforce } from "../../../../../features/commodore/client/taskforce/nav.js";
import { requestCommodoreCreate } from "../../../../../features/commodore/client/commodore-create-modal.js";

import { useConsoleState } from "../../hooks/use-store.js";
import { useConsoleLocale, useT } from "../../i18n/index.js";
import { goToFleetLead, useFleetLead } from "../../runtime/fleet-lead.js";
import { useOptionalActiveServerStore } from "../../runtime/screen-context.js";
import { pushBackLayer } from "./mobile-back.js";
import { useClaimMobileBar } from "./mobile-bar-context.js";
import { MobileIcon } from "./mobile-icons.js";
import { closeMobileObjective, readMobileObjectiveId } from "./mobile-objective-url.js";
import { setMobileDestination, setMobileReturnDestination } from "./mobile-store.js";
import "./mobile-admiral.css";

function admiralStarState(snap: ReturnType<typeof useAdmiralSettled>): AdmiralStarState {
  return snap.state?.star.state ?? "idle";
}

function admiralStatusText(
  snap: ReturnType<typeof useAdmiralSettled>,
  t: ReturnType<typeof getAdmiralT>,
): string {
  const star = admiralStarState(snap);
  if (snap.state?.planning) return t("admiral.star.working");
  if (star === "working") return t("admiral.statusLine.working");
  if (star === "attention") return t("admiral.statusLine.attention");
  if (star === "complete") return t("admiral.statusLine.complete");
  return t("admiral.star.idle");
}

export function openMobileAdmiral(): void {
  setMobileReturnDestination(null);
  if (readMobileObjectiveId() !== null) closeMobileObjective(false);
  setMobileDestination({ kind: "admiral" });
}

/** 홈·2분할 레일 맨 위에 서는 제독 행 — 0.31.0 사령관 행 문법 그대로. */
export function MobileAdmiralRosterRow({
  selected = false,
  compact = false,
  onSelect = openMobileAdmiral,
}: {
  readonly selected?: boolean;
  readonly compact?: boolean;
  readonly onSelect?: () => void;
}) {
  const language = useConsoleLocale() === "ko" ? "ko" : "en";
  const t = getAdmiralT(language);
  const snap = useAdmiralSettled();
  const star = admiralStarState(snap);
  const lastEntry = snap.transcript.at(-1);
  const preview = lastEntry && "text" in lastEntry && typeof lastEntry.text === "string" && lastEntry.text.trim()
    ? lastEntry.text.trim()
    : admiralStatusText(snap, t);
  const avatarSize = compact ? 38 : 48;

  const button = (
    <button
      type="button"
      data-press="r1"
      className={`mobile-conv-row mobile-admiral-row${compact ? " mobile-fold-list-person" : " is-commodore"}`}
      data-admiral-row=""
      aria-current={selected ? "true" : undefined}
      onClick={onSelect}
    >
      <span className="mobile-conv-row-av">
        <AdmiralAvatar state={star} size={avatarSize} decorative />
      </span>
      <span className="mobile-conv-row-copy">
        <span className="mobile-conv-row-top">
          <span className="mobile-conv-row-title">{t("admiral.name")}</span>
          {selected && compact ? <span className="mobile-fold-list-active-dot" aria-hidden="true" /> : null}
          {snap.state?.planning ? (
            <span className="mobile-admiral-plan-dot" aria-hidden="true" />
          ) : null}
        </span>
        <span className="mobile-conv-row-sub">{preview}</span>
      </span>
      {!compact ? <MobileIcon name="right" size={16} className="mobile-home-chip-caret" /> : null}
    </button>
  );
  if (compact) return button;
  return (
    <article className={`mobile-home-commodore${selected ? " is-selected" : ""}`}>
      {button}
    </article>
  );
}

/**
 * 0.31.0 모바일 대화 문법(떠 있는 초상 머리 · 풀블리드 스크롤 · 상하 페이드)에 맞춘 제독 화면.
 * 작전 입안 갑판은 대화 위에 겹쳐 서고 뒤로가기로 대화에 돌아온다.
 */
export function MobileAdmiralScreen({ active }: { readonly active: boolean }) {
  const language = useConsoleLocale() === "ko" ? "ko" : "en";
  const t = getAdmiralT(language);
  const coreT = useT();
  const { activeTheme } = useConsoleState();
  const snap = useAdmiralSettled();
  const star = admiralStarState(snap);

  // 제독은 함대에 하나다. 다른 머신의 사령관을 보다 열면 화면도 대표로 옮긴다.
  const lead = useFleetLead();
  const server = useOptionalActiveServerStore();
  useLayoutEffect(() => {
    if (!active || !lead || !server || lead === server) return;
    setMobileDestination({ kind: "home" });
    if (goToFleetLead()) openMobileAdmiral();
  }, [active, lead, server]);

  const [planning, setPlanning] = useState(false);
  const [decked, setDecked] = useState(false);
  if (planning && !decked) setDecked(true);

  const hostRef = useRef<HTMLDivElement | null>(null);
  const [area, setArea] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const element = hostRef.current;
    if (!element) return undefined;
    const measure = () => setArea({ width: element.offsetWidth, height: element.offsetHeight });
    measure();
    if (typeof ResizeObserver === "undefined") return undefined;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const onTalk = useCallback((event: AdmiralTalkEvent) => {
    setPlanning(event.type === "planning" && event.on);
  }, []);

  // 진행 중인 입안이 닫히면 빈 갑판을 접는다.
  const checkedRef = useRef(false);
  useEffect(() => {
    if (checkedRef.current || !snap.state) return;
    checkedRef.current = true;
    if (planning && !snap.state.planning && snap.planWaitingSince === null) setPlanning(false);
  }, [planning, snap.planWaitingSince, snap.state]);

  // 작전 입안 모드에서 메시지를 보내면 갑판을 바로 연다.
  const prevPlanWaitingRef = useRef<number | null>(snap.planWaitingSince);
  useEffect(() => {
    const prev = prevPlanWaitingRef.current;
    prevPlanWaitingRef.current = snap.planWaitingSince;
    if (prev === null && snap.planWaitingSince !== null) setPlanning(true);
  }, [snap.planWaitingSince]);

  // 뒤로가기가 갑판부터 닫도록 뒤로 층에 올린다.
  useEffect(() => (planning ? pushBackLayer(() => setPlanning(false)) : undefined), [planning]);

  const openPlanningDeck = useCallback(() => {
    if (!snap.state?.planning) void enterAdmiralPlanning();
    setPlanning(true);
  }, [snap.state?.planning]);

  const navigation = useMemo<AdmiralNavigationOverrides>(() => ({
    createFirstCommodore: {
      label: coreT("sidebar.commodore.createTitle"),
      open: () => requestCommodoreCreate(),
    },
    openCommodore: (commodoreId, options) => {
      if (options?.objectiveId) {
        setMobileReturnDestination({ kind: "admiral" });
        openOwnedObjectiveOnPhone(commodoreId, options.objectiveId);
        return;
      }
      openCommodoreMobile("log", commodoreId);
    },
    openObjective: (objectiveId, commodoreId) => {
      setMobileReturnDestination({ kind: "admiral" });
      if (commodoreId) openCommanderOnPhone(commodoreId, objectiveId);
      else setMobileDestination({ kind: "plugin", entryId: "objectives", params: { objectiveId } });
    },
    openTaskforce: (taskforceId) => openTaskforce(taskforceId),
    openPlanning: openPlanningDeck,
  }), [coreT, openPlanningDeck]);

  const planningActive = Boolean(snap.state?.planning);
  const planActionLabel = language === "ko" ? "작전 입안" : "Plan operation";

  useClaimMobileBar(active ? {
    variant: "portrait",
    title: t("admiral.name"),
    leading: planning ? "back" : "menu",
    ...(planning ? { onBack: () => setPlanning(false) } : {}),
    portrait: {
      key: `admiral:${star}:${planningActive ? 1 : 0}`,
      label: `${t("admiral.name")} · ${admiralStatusText(snap, t)}`,
      avatar: <AdmiralAvatar state={star} size={72} decorative />,
      compactLandscape: true,
      onPress: openPlanningDeck,
    },
    actions: planning ? [] : [{
      id: "admiral-plan",
      label: planActionLabel,
      icon: <MobileIcon name="spark" />,
      run: openPlanningDeck,
    }],
  } : null);

  return (
    <div
      ref={hostRef}
      className="objectives-cm objectives-cm-fill objectives-cm-conversation mobile-admiral-screen"
      data-mobile-chrome="flow"
      data-planning={planning || undefined}
    >
      <AdmiralNavigationContext.Provider value={navigation}>
        <div className="mobile-admiral-chat" inert={planning || undefined}>
          <AdmiralConversationBody language={language} compact />
        </div>
      </AdmiralNavigationContext.Provider>
      {decked && area.width > 0 ? (
        <AdmiralDeck
          language={language}
          tone={activeTheme === "light" ? "light" : "dark"}
          open={planning}
          area={area}
          anchor={null}
          onTalk={onTalk}
          onGone={() => setDecked(false)}
        />
      ) : null}
    </div>
  );
}
