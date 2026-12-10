import { useCallback, useEffect, useRef, useState } from "react";

import type { ConsoleLocale } from "@fleet-console/i18n";
import { getConsoleAreaRect } from "@fleet-console/ui/console-area";

import { useConsoleLocale } from "../../../core/client/src/i18n/index.js";
import { useDeviceDisplaySettingsStore } from "../../settings/client/global-settings-store.js";
import { MongleAvatar } from "../../workspace/client/components/mongle-avatar.js";
import { openCommodoreConversation } from "../../commodore/client/commodore-conversation.js";
import {
  readCommodoreList,
  readZoneCommodore,
  useCommodoreList,
  useZoneCommodore,
} from "../../commodore/client/commodore-list.js";
import {
  OBJECTIVE_PANEL_DRAWER_PX,
  setObjectivePanelOpen,
} from "../../commodore/client/commodore-objective-panel-store.js";
import type { FeatureCardContentProps, FeatureCardLinkProps } from "./feature-cards.js";
import "./objective-panel-intro.css";

type PreviewGoalId = "o1" | "o2" | "o3";
type PreviewGoalStatus = "review" | "running" | "done";

interface PreviewGoalSpec {
  readonly id: PreviewGoalId;
  readonly status: PreviewGoalStatus;
  readonly progress: string;
  readonly time: string;
  readonly needsReview: boolean;
  readonly title: string;
  readonly update: string;
}

interface ObjectivePanelIntroCopy {
  readonly eyebrow: string;
  readonly title: string;
  readonly bodyPre: string;
  readonly bodyEm1: string;
  readonly bodyMid: string;
  readonly bodyEm2: string;
  readonly bodyPost: string;
  readonly link: string;
  readonly commodoreName: string;
  readonly humanPrompt: string;
  readonly commodoreReply: string;
  readonly decisionBadge: string;
  readonly viewInGoal: string;
  readonly composerHint: string;
  readonly railContext: string;
  readonly railGoals: string;
  readonly railGoalsAria: (open: boolean) => string;
  readonly railRoutines: string;
  readonly searchPlaceholder: string;
  readonly needsReviewBadge: string;
  readonly completedDivider: string;
  readonly inlinePlaceholder: string;
  readonly inlineSendAria: string;
  readonly alertAria: string;
  readonly goals: readonly PreviewGoalSpec[];
}

const copyKo: ObjectivePanelIntroCopy = {
  eyebrow: "새 기능",
  title: "목표 패널: 대화는 깔끔하게, 목표 진행은 오른쪽 한곳에서",
  bodyPre: "사령관 대화의 카드레일 ",
  bodyEm1: "‘목표’ 카드로 오른쪽 패널을 열고 닫을",
  bodyMid: " 수 있어요. 메인 대화는 사령관과의 이야기에만 집중하고, 목표별 진행·결정은 ",
  bodyEm2: "오른쪽 한곳에서 펼쳐 보고 바로 답",
  bodyPost: "하세요.",
  link: "목표 패널 열어 보기",
  commodoreName: "도리",
  humanPrompt: "이번 주 배포 일정 점검해 줘",
  commodoreReply: "세 목표 모두 순조롭게 돌고 있어요. 확인이 필요한 항목만 알려 드릴게요.",
  decisionBadge: "결정 필요",
  viewInGoal: "목표에서 보기",
  composerHint: "사령관에게 말하기",
  railContext: "컨텍스트",
  railGoals: "목표",
  railGoalsAria: (open) => (open ? "목표 패널 닫기" : "목표 패널 열기"),
  railRoutines: "루틴",
  searchPlaceholder: "목표 검색",
  needsReviewBadge: "확인 필요",
  completedDivider: "완료 · 1",
  inlinePlaceholder: "사령관에게 말하기",
  inlineSendAria: "보내기",
  alertAria: "결제 재시도 정책 정리 목표에서 보기",
  goals: [
    {
      id: "o1",
      status: "review",
      progress: "2/3",
      time: "14:18",
      needsReview: true,
      title: "결제 재시도 정책 정리",
      update: "최대 재시도 횟수를 3회와 5회 중 어느 쪽으로 정할까요?",
    },
    {
      id: "o2",
      status: "running",
      progress: "3/4",
      time: "14:05",
      needsReview: false,
      title: "문서 역링크 점검",
      update: "깨진 링크 6건을 고쳤고 남은 2개 문서를 확인하는 중이에요.",
    },
    {
      id: "o3",
      status: "done",
      progress: "✓",
      time: "13:40",
      needsReview: false,
      title: "다국어 누락 정리",
      update: "한·영 문구 14건을 모두 맞춰 마쳤어요.",
    },
  ],
};

const copyEn: ObjectivePanelIntroCopy = {
  eyebrow: "New",
  title: "Goals panel: Keep chat clean, track every goal side by side",
  bodyPre: "Toggle the panel right from the ",
  bodyEm1: "Goals card on the context rail",
  bodyMid: ". Keep the main conversation focused on talking with your Commodore, while you ",
  bodyEm2: "expand each goal’s updates and reply inline",
  bodyPost: " on the right.",
  link: "Open Goals panel",
  commodoreName: "Dori",
  humanPrompt: "Check this week’s release plan",
  commodoreReply: "All three goals are moving smoothly. I’ll flag anything that needs your call.",
  decisionBadge: "Decision needed",
  viewInGoal: "View in goal",
  composerHint: "Message Commodore",
  railContext: "Context",
  railGoals: "Goals",
  railGoalsAria: (open) => (open ? "Close Goals panel" : "Open Goals panel"),
  railRoutines: "Routines",
  searchPlaceholder: "Search goals",
  needsReviewBadge: "Needs review",
  completedDivider: "Completed · 1",
  inlinePlaceholder: "Message Commodore",
  inlineSendAria: "Send",
  alertAria: "View Payment retry policy in Goals panel",
  goals: [
    {
      id: "o1",
      status: "review",
      progress: "2/3",
      time: "14:18",
      needsReview: true,
      title: "Payment retry policy",
      update: "Should we cap automatic retries at 3 or 5 attempts?",
    },
    {
      id: "o2",
      status: "running",
      progress: "3/4",
      time: "14:05",
      needsReview: false,
      title: "Docs backlink check",
      update: "Fixed 6 broken links and checking the last 2 pages now.",
    },
    {
      id: "o3",
      status: "done",
      progress: "✓",
      time: "13:40",
      needsReview: false,
      title: "Fix missing translations",
      update: "Completed all 14 bilingual copy updates.",
    },
  ],
};

function panelIntroCopy(locale: ConsoleLocale): ObjectivePanelIntroCopy {
  return locale === "ko" ? copyKo : copyEn;
}

function useOsReducedMotion(): boolean {
  const [reduced, setReduced] = useState(
    () => typeof matchMedia !== "undefined" && matchMedia("(prefers-reduced-motion: reduce)").matches,
  );
  useEffect(() => {
    if (typeof matchMedia === "undefined") return;
    const query = matchMedia("(prefers-reduced-motion: reduce)");
    const update = (): void => setReduced(query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  return reduced;
}

function SearchGlyph(): React.JSX.Element {
  return (
    <svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="7.2" cy="7.2" r="4.6" />
      <path d="M10.8 10.8 14 14" />
    </svg>
  );
}

function GoalsGlyph(): React.JSX.Element {
  return (
    <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="8" cy="8" r="5.5" />
      <circle cx="8" cy="8" r="2.2" />
    </svg>
  );
}

function RoutineGlyph(): React.JSX.Element {
  return (
    <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="8" cy="8" r="5.5" />
      <path d="M8 5.2v3l2 1.2" />
    </svg>
  );
}

/** 사령관 목표 패널 소개 카드 본문 — 메인 대화·카드레일 ‘목표’ 토글·오른쪽 아코디언 패널을 축소 미리보기로 체험한다. */
export function ObjectivePanelIntroCard({ titleId }: FeatureCardContentProps): React.JSX.Element {
  const locale = useConsoleLocale();
  const copy = panelIntroCopy(locale);
  const osReduced = useOsReducedMotion();
  const settingReduced = useDeviceDisplaySettingsStore().state?.lightMotion === true;
  const reduced = osReduced || settingReduced;

  const [panelOpen, setPanelOpen] = useState(true);
  const [expandedId, setExpandedId] = useState<PreviewGoalId | null>("o1");
  const [unreadDecision, setUnreadDecision] = useState(true);
  const [unreadProgress, setUnreadProgress] = useState(true);
  const [highlightedId, setHighlightedId] = useState<PreviewGoalId | null>(null);
  const [drafts, setDrafts] = useState<Partial<Record<PreviewGoalId, string>>>({});
  const [replies, setReplies] = useState<Partial<Record<PreviewGoalId, readonly string[]>>>({});

  const highlightTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => () => {
    if (highlightTimerRef.current !== null) clearTimeout(highlightTimerRef.current);
  }, []);

  const flashHighlight = useCallback((id: PreviewGoalId): void => {
    setHighlightedId(id);
    if (highlightTimerRef.current !== null) clearTimeout(highlightTimerRef.current);
    highlightTimerRef.current = setTimeout(() => {
      highlightTimerRef.current = null;
      setHighlightedId(null);
    }, 1100);
  }, []);

  const openGoalFromAlert = useCallback((): void => {
    setPanelOpen(true);
    setExpandedId("o1");
    setUnreadDecision(false);
    flashHighlight("o1");
  }, [flashHighlight]);

  const toggleRow = useCallback((id: PreviewGoalId): void => {
    setExpandedId((current) => (current === id ? null : id));
    if (id === "o1") setUnreadDecision(false);
    if (id === "o2") setUnreadProgress(false);
  }, []);

  const submitReply = useCallback((id: PreviewGoalId): void => {
    const text = (drafts[id] ?? "").trim();
    if (!text) return;
    setReplies((prev) => ({ ...prev, [id]: [...(prev[id] ?? []), text] }));
    setDrafts((prev) => ({ ...prev, [id]: "" }));
    if (id === "o1") setUnreadDecision(false);
    if (id === "o2") setUnreadProgress(false);
  }, [drafts]);

  const openGoals = copy.goals.filter((goal) => goal.status !== "done");
  const completedGoals = copy.goals.filter((goal) => goal.status === "done");

  const renderGoalRow = (goal: PreviewGoalSpec): React.JSX.Element => {
    const isExpanded = expandedId === goal.id;
    const isHighlighted = highlightedId === goal.id;
    const showDecisionBadge = goal.id === "o1" && unreadDecision;
    const showProgressDot = goal.id === "o2" && unreadProgress;
    const goalReplies = replies[goal.id] ?? [];

    return (
      <div
        key={goal.id}
        className={[
          "opi-goal-item",
          isExpanded ? "is-open" : "",
          isHighlighted ? "is-highlight" : "",
        ].filter(Boolean).join(" ")}
      >
        <button
          type="button"
          className="opi-row-btn"
          aria-expanded={isExpanded}
          onClick={() => toggleRow(goal.id)}
        >
          <span className={`opi-status-dot is-${goal.status}`} aria-hidden="true" />
          <span className="opi-row-title">{goal.title}</span>
          <span className="opi-row-progress">{goal.progress}</span>
          {showDecisionBadge ? (
            <span className="opi-unread-badge" aria-hidden="true">1</span>
          ) : showProgressDot ? (
            <span className="opi-unread-dot" aria-hidden="true" />
          ) : null}
        </button>

        {isExpanded ? (
          <div className="opi-accordion">
            <div className="opi-time-row">
              <span className="opi-time-line" aria-hidden="true" />
              <span>{goal.time}</span>
              <span className="opi-time-line" aria-hidden="true" />
            </div>
            <div className="opi-update-block">
              {goal.needsReview ? (
                <span className="opi-need-badge">{copy.needsReviewBadge}</span>
              ) : null}
              <div className="opi-agent-bubble">{goal.update}</div>
            </div>
            {goalReplies.map((replyText, idx) => (
              <div key={`${goal.id}-r-${idx}`} className="opi-mini-human-row">
                <span className="opi-mini-human-bubble">{replyText}</span>
              </div>
            ))}
            {goal.status !== "done" ? (
              <form
                className="opi-inline-form"
                onSubmit={(event) => {
                  event.preventDefault();
                  submitReply(goal.id);
                }}
              >
                <input
                  type="text"
                  className="opi-inline-input"
                  value={drafts[goal.id] ?? ""}
                  placeholder={copy.inlinePlaceholder}
                  aria-label={copy.inlinePlaceholder}
                  onChange={(event) => setDrafts((prev) => ({ ...prev, [goal.id]: event.target.value }))}
                />
                <button
                  type="submit"
                  className="opi-inline-send"
                  aria-label={copy.inlineSendAria}
                  disabled={(drafts[goal.id] ?? "").trim().length === 0}
                >
                  ↑
                </button>
              </form>
            ) : null}
          </div>
        ) : null}
      </div>
    );
  };

  return (
    <>
      <div className="tfi-head">
        <span className="tfi-eyebrow">{copy.eyebrow}</span>
      </div>
      <h2 id={titleId} className="tfi-title">{copy.title}</h2>
      <div className={`opi-stage${reduced ? " is-reduced" : ""}${panelOpen ? " is-panel-open" : ""}`}>
        <div className="opi-shell">
          <div className="opi-main-area">
            <div className="opi-chat-rail-wrap">
              <div className="opi-chat">
                <div className="opi-chat-head">
                  <MongleAvatar base={16} role="commodore" state="idle" size={16} label={copy.commodoreName} decorative />
                  <span className="opi-chat-name">{copy.commodoreName}</span>
                </div>
                <div className="opi-chat-log">
                  <div className="opi-msg-human">
                    <span className="opi-msg-human-bubble">{copy.humanPrompt}</span>
                  </div>
                  <div className="opi-msg-agent">{copy.commodoreReply}</div>
                  <button
                    type="button"
                    className={`opi-alert${!unreadDecision ? " is-seen" : ""}`}
                    aria-label={copy.alertAria}
                    onClick={openGoalFromAlert}
                  >
                    <span className="opi-alert-badge">{copy.decisionBadge}</span>
                    <span className="opi-alert-title">{copy.goals[0]!.title}</span>
                    <span className="opi-alert-action">{copy.viewInGoal} ›</span>
                  </button>
                </div>
                <div className="opi-chat-composer" aria-hidden="true">
                  <span>{copy.composerHint}</span>
                </div>
              </div>

              <div className="opi-rail">
                <div className="opi-rail-chip is-static" aria-hidden="true">
                  <span className="opi-ring-icon" />
                  <span className="opi-rail-label">{copy.railContext}</span>
                </div>
                <button
                  type="button"
                  className="opi-rail-chip is-goals"
                  aria-pressed={panelOpen}
                  aria-label={copy.railGoalsAria(panelOpen)}
                  onClick={() => setPanelOpen((open) => !open)}
                >
                  <span className="opi-rail-icon"><GoalsGlyph /></span>
                  <span className="opi-rail-label">{copy.railGoals}</span>
                  {unreadDecision ? (
                    <span className="opi-rail-badge" aria-hidden="true">1</span>
                  ) : unreadProgress ? (
                    <span className="opi-rail-dot" aria-hidden="true" />
                  ) : null}
                </button>
                <div className="opi-rail-chip is-static" aria-hidden="true">
                  <span className="opi-rail-icon"><RoutineGlyph /></span>
                  <span className="opi-rail-label">{copy.railRoutines}</span>
                </div>
              </div>
            </div>
          </div>

          {panelOpen ? (
            <div className="opi-panel">
              <div className="opi-panel-search" aria-hidden="true">
                <SearchGlyph />
                <span>{copy.searchPlaceholder}</span>
              </div>
              <div className="opi-panel-list">
                {openGoals.map(renderGoalRow)}
                <div className="opi-divider" role="separator">
                  <span>{copy.completedDivider}</span>
                </div>
                {completedGoals.map(renderGoalRow)}
              </div>
            </div>
          ) : null}
        </div>
      </div>
      <p className="tfi-body">
        {copy.bodyPre}
        <strong>{copy.bodyEm1}</strong>
        {copy.bodyMid}
        <strong>{copy.bodyEm2}</strong>
        {copy.bodyPost}
      </p>
    </>
  );
}

/** 카드 아래 줄 왼쪽의 '목표 패널 열어 보기' — 선택된 사령관(없으면 첫 사령관) 대화로 이동해 목표 패널을 연다. */
export function ObjectivePanelIntroLink({ onLeave }: FeatureCardLinkProps): React.JSX.Element | null {
  const copy = panelIntroCopy(useConsoleLocale());
  const commodores = useCommodoreList();
  const zoneCommodoreId = useZoneCommodore();
  const targetId = (zoneCommodoreId && commodores.some((entry) => entry.commodoreId === zoneCommodoreId))
    ? zoneCommodoreId
    : (commodores[0]?.commodoreId ?? null);

  if (!targetId) return null;

  const goPanel = (): void => {
    const list = readCommodoreList();
    const currentZone = readZoneCommodore();
    const id = (currentZone && list.some((entry) => entry.commodoreId === currentZone))
      ? currentZone
      : (list[0]?.commodoreId ?? targetId);
    onLeave();
    openCommodoreConversation(id);
    const areaWidth = getConsoleAreaRect().width;
    setObjectivePanelOpen(id, true, areaWidth > 0 && areaWidth < OBJECTIVE_PANEL_DRAWER_PX);
  };

  return (
    <button type="button" className="tfi-link" onClick={goPanel}>
      {copy.link} <span aria-hidden="true">→</span>
    </button>
  );
}
