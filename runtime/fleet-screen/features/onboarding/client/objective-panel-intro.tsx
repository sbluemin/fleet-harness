import { useCallback, useState } from "react";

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
type PreviewGoalStatus = "running" | "done";

interface PreviewGoalSpec {
  readonly id: PreviewGoalId;
  readonly status: PreviewGoalStatus;
  readonly progress: string;
  readonly time: string;
  readonly title: string;
  readonly consultAsk: string;
  readonly consultReply: string;
}

interface PreviewMainMention {
  readonly goalTitle: string;
  readonly text: string;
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
  readonly commanderLabel: string;
  readonly humanPrompt: string;
  readonly commodoreReply: string;
  readonly composerHint: string;
  readonly railContext: string;
  readonly railGoals: string;
  readonly railGoalsAria: (open: boolean) => string;
  readonly railRoutines: string;
  readonly searchPlaceholder: string;
  readonly completedDivider: string;
  readonly inlinePlaceholder: string;
  readonly inlineSendAria: string;
  readonly mainMentionNote: (text: string) => string;
  readonly goals: readonly PreviewGoalSpec[];
}

const copyKo: ObjectivePanelIntroCopy = {
  eyebrow: "새 기능",
  title: "목표 패널: 대화는 메인에, 자문과 목표 흐름은 오른쪽에",
  bodyPre: "사령관 대화의 카드레일 ",
  bodyEm1: "‘목표’ 카드로 오른쪽 패널을 열고 닫을",
  bodyMid: " 수 있어요. 사령관의 답변과 결정 요청은 메인 대화에 그대로 남고, 목표별 자문·진행 흐름은 ",
  bodyEm2: "오른쪽 패널에서 화자별로 살펴보고 바로 전달",
  bodyPost: "하세요.",
  link: "목표 패널 열어 보기",
  commodoreName: "도리",
  commanderLabel: "지휘관",
  humanPrompt: "이번 주 배포 일정 점검해 줘",
  commodoreReply: "세 목표 모두 순조롭게 돌고 있어요. 변경 사항이 생기면 메인 대화로 바로 알려 드릴게요.",
  composerHint: "사령관에게 말하기",
  railContext: "컨텍스트",
  railGoals: "목표",
  railGoalsAria: (open) => (open ? "목표 패널 닫기" : "목표 패널 열기"),
  railRoutines: "루틴",
  searchPlaceholder: "목표 검색",
  completedDivider: "완료 · 1",
  inlinePlaceholder: "사령관에게 말하기",
  inlineSendAria: "보내기",
  mainMentionNote: (text) => `메인 대화에서 언급 · “${text}”`,
  goals: [
    {
      id: "o1",
      status: "running",
      progress: "2/3",
      time: "14:18",
      title: "결제 재시도 정책 정리",
      consultAsk: "최대 재시도 횟수를 3회와 5회 중 어느 쪽으로 맞출까요?",
      consultReply: "결제 타임아웃 기준에 맞춰 3회로 정리해 주세요.",
    },
    {
      id: "o2",
      status: "running",
      progress: "3/4",
      time: "14:05",
      title: "문서 역링크 점검",
      consultAsk: "깨진 링크 6건을 고쳤는데 보관 문서도 같이 손볼까요?",
      consultReply: "보관 문서는 그대로 두고 활성 문서 2건만 마무리해 주세요.",
    },
    {
      id: "o3",
      status: "done",
      progress: "✓",
      time: "13:40",
      title: "다국어 누락 정리",
      consultAsk: "한·영 문구 14건 정리 결과를 최종 점검할까요?",
      consultReply: "검토 완료됐어요. 그대로 마무리하면 돼요.",
    },
  ],
};

const copyEn: ObjectivePanelIntroCopy = {
  eyebrow: "New",
  title: "Goals panel: Keep chat in main, track consults and goal flow on the right",
  bodyPre: "Toggle the panel right from the ",
  bodyEm1: "Goals card on the context rail",
  bodyMid: ". Commodore replies and decisions stay in the main conversation, while each goal’s consultations and progress ",
  bodyEm2: "stay organized on the right with quick goal-tagged messaging",
  bodyPost: ".",
  link: "Open Goals panel",
  commodoreName: "Dori",
  commanderLabel: "Commander",
  humanPrompt: "Check this week’s release plan",
  commodoreReply: "All three goals are moving smoothly. I’ll keep updates and decisions right here in main chat.",
  composerHint: "Message Commodore",
  railContext: "Context",
  railGoals: "Goals",
  railGoalsAria: (open) => (open ? "Close Goals panel" : "Open Goals panel"),
  railRoutines: "Routines",
  searchPlaceholder: "Search goals",
  completedDivider: "Completed · 1",
  inlinePlaceholder: "Message Commodore",
  inlineSendAria: "Send",
  mainMentionNote: (text) => `Mentioned in main chat · “${text}”`,
  goals: [
    {
      id: "o1",
      status: "running",
      progress: "2/3",
      time: "14:18",
      title: "Payment retry policy",
      consultAsk: "Should we cap automatic retries at 3 or 5 attempts?",
      consultReply: "Go with 3 attempts to stay within checkout timeout limits.",
    },
    {
      id: "o2",
      status: "running",
      progress: "3/4",
      time: "14:05",
      title: "Docs backlink check",
      consultAsk: "Fixed 6 broken links — should we touch archived pages too?",
      consultReply: "Leave archived pages as-is and finish the last 2 active docs.",
    },
    {
      id: "o3",
      status: "done",
      progress: "✓",
      time: "13:40",
      title: "Fix missing translations",
      consultAsk: "Ready for final check on the 14 bilingual updates?",
      consultReply: "Looks good — wrap it up as planned.",
    },
  ],
};

function panelIntroCopy(locale: ConsoleLocale): ObjectivePanelIntroCopy {
  return locale === "ko" ? copyKo : copyEn;
}

function useOsReducedMotion(): boolean {
  return typeof matchMedia !== "undefined" && matchMedia("(prefers-reduced-motion: reduce)").matches;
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

/** 사령관 목표 패널 소개 카드 본문 — 메인 대화·카드레일 ‘목표’ 토글·오른쪽 아코디언 패널의 자문 화자 분리와 메인 전달을 체험한다. */
export function ObjectivePanelIntroCard({ titleId }: FeatureCardContentProps): React.JSX.Element {
  const locale = useConsoleLocale();
  const copy = panelIntroCopy(locale);
  const osReduced = useOsReducedMotion();
  const settingReduced = useDeviceDisplaySettingsStore().state?.lightMotion === true;
  const reduced = osReduced || settingReduced;

  const [panelOpen, setPanelOpen] = useState(true);
  const [expandedId, setExpandedId] = useState<PreviewGoalId | null>("o1");
  const [unreadProgress, setUnreadProgress] = useState(true);
  const [drafts, setDrafts] = useState<Partial<Record<PreviewGoalId, string>>>({});
  const [sentMentions, setSentMentions] = useState<readonly PreviewMainMention[]>([]);
  const [goalRefs, setGoalRefs] = useState<Partial<Record<PreviewGoalId, readonly string[]>>>({});

  const toggleRow = useCallback((id: PreviewGoalId): void => {
    setExpandedId((current) => (current === id ? null : id));
    if (id === "o2") setUnreadProgress(false);
  }, []);

  const submitToMain = useCallback((goal: PreviewGoalSpec): void => {
    const text = (drafts[goal.id] ?? "").trim();
    if (!text) return;
    setSentMentions((prev) => [...prev.slice(-1), { goalTitle: goal.title, text }]);
    setGoalRefs((prev) => ({ ...prev, [goal.id]: [...(prev[goal.id] ?? []).slice(-1), text] }));
    setDrafts((prev) => ({ ...prev, [goal.id]: "" }));
    if (goal.id === "o2") setUnreadProgress(false);
  }, [drafts]);

  const openGoals = copy.goals.filter((goal) => goal.status !== "done");
  const completedGoals = copy.goals.filter((goal) => goal.status === "done");

  const renderGoalRow = (goal: PreviewGoalSpec): React.JSX.Element => {
    const isExpanded = expandedId === goal.id;
    const showProgressDot = goal.id === "o2" && unreadProgress;
    const refs = goalRefs[goal.id] ?? [];

    return (
      <div
        key={goal.id}
        className={[
          "opi-goal-item",
          isExpanded ? "is-open" : "",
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
          {showProgressDot ? (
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
            <div className="opi-consult is-ask">
              <div className="opi-consult-head">
                <MongleAvatar base={4} role="commander" state="idle" size={14} label={copy.commanderLabel} decorative />
                <span className="opi-consult-speaker">{copy.commanderLabel}</span>
              </div>
              <div className="opi-consult-bubble">{goal.consultAsk}</div>
            </div>
            <div className="opi-consult is-reply">
              <div className="opi-consult-head">
                <span className="opi-consult-speaker">{copy.commodoreName}</span>
                <MongleAvatar base={16} role="commodore" state="idle" size={14} label={copy.commodoreName} decorative />
              </div>
              <div className="opi-consult-bubble">{goal.consultReply}</div>
            </div>
            {refs.map((refText, idx) => (
              <div key={`${goal.id}-ref-${idx}`} className="opi-mainref">
                {copy.mainMentionNote(refText)}
              </div>
            ))}
            {goal.status !== "done" ? (
              <form
                className="opi-inline-form"
                onSubmit={(event) => {
                  event.preventDefault();
                  submitToMain(goal);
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
                  {sentMentions.map((item, idx) => (
                    <div key={`sent-${idx}`} className="opi-msg-human">
                      <span className="opi-msg-human-bubble">
                        <span className="opi-msg-mention">@{item.goalTitle}</span> {item.text}
                      </span>
                    </div>
                  ))}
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
                  {unreadProgress ? (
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
