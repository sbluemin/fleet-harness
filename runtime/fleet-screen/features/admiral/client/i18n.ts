/**
 * Admiral 실험 기능 클라이언트 한/영 메시지 사전.
 */

export type AdmiralLanguage = "en" | "ko";

const EN = {
  "admiral.name": "Admiral",
  "admiral.sidebarSubtitle.idle": "Ready",
  "admiral.sidebarSubtitle.working": "Working",
  "admiral.sidebarSubtitle.complete": "Report ready",
  "admiral.sidebarSubtitle.attention": "Needs attention",
  "admiral.star.idle": "Idle",
  "admiral.star.working": "Understanding request",
  "admiral.star.workingDelegations": "Working with {n} Commodores",
  "admiral.star.workingSingle": "Working with 1 Commodore",
  "admiral.star.workingSynthesizing": "Synthesizing results",
  "admiral.star.complete": "Report ready",
  "admiral.star.attention": "Needs attention · {n}",
  "admiral.star.attentionError": "Attention needed",
  "admiral.star.openRail": "Open activity rail",
  "admiral.star.closeRail": "Collapse activity rail",
  "admiral.star.returnOverview": "Return to activity overview",
  "admiral.rail.title": "Activity",
  "admiral.rail.closeAria": "Collapse activity rail",
  "admiral.rail.backAria": "Back to activity overview",
  "admiral.rail.expandStrip": "Open activity ({attention} attention · {active} active)",
  "admiral.rail.section.attention": "Needs attention",
  "admiral.rail.section.active": "Active delegations",
  "admiral.rail.section.recent": "Recent results · Objectives",
  "admiral.rail.empty": "No active delegations. Ask Admiral in the conversation on the left, and progress or confirmations will gather here.",
  "admiral.rail.action.decide": "Decide in Admiral",
  "admiral.rail.action.steer": "Request adjustment in Admiral",
  "admiral.rail.action.openObjective": "Open Objective / Flow",
  "admiral.rail.action.openCommodore": "View Commodore",
  "admiral.rail.action.followup": "Follow up in Admiral",
  "admiral.rail.repeatCount": "×{n}",
  "admiral.rail.evidenceHeading": "Evidence & outputs",
  "admiral.rail.timelineHeading": "Activity timeline",
  "admiral.rail.timelineEmpty": "No recorded steps yet.",
  "admiral.status.queued": "Queued",
  "admiral.status.working": "In progress",
  "admiral.status.waiting_input": "Needs input",
  "admiral.status.completed": "Completed",
  "admiral.status.failed": "Failed",
  "admiral.status.cancelled": "Cancelled",
  "admiral.composer.placeholder": "Ask Admiral anything…",
  "admiral.composer.steerPlaceholder": "Describe the adjustment for this delegation…",
  "admiral.composer.send": "Send",
  "admiral.composer.stop": "Stop",
  "admiral.composer.clear": "Clear",
  "admiral.composer.clearAria": "Clear Admiral conversation",
  "admiral.composer.removeQuoteAria": "Remove reference",
  "admiral.composer.modelMenu": "Admiral model & effort",
  "admiral.composer.modelReset": "Use default",
  "admiral.composer.modelLoading": "Loading models…",
  "admiral.composer.modelEmpty": "No models available",
  "admiral.composer.effortLabel": "Effort",
  "admiral.composer.effortAuto": "Auto",
  "admiral.composer.speedFast": "Fast",
  "admiral.composer.speedUltrafast": "Ultrafast",
  "admiral.conversation.emptyTitle": "Admiral is ready",
  "admiral.conversation.emptyBody": "Send a request here and Admiral will route it to the right Commodore while tracking progress and confirmations in the activity rail.",
  "admiral.conversation.loadOlder": "Load earlier messages",
  "admiral.conversation.loadingOlder": "Loading…",
  "admiral.conversation.errorPrefix": "Error:",
  "admiral.conversation.delegationLabel": "Delegated to {alias}",
  "admiral.conversation.thinking": "Thinking…",
  "admiral.singleEntry.notice": "Admiral experiment is enabled. Send new requests and instructions through Admiral.",
  "admiral.singleEntry.return": "Return to Admiral",
  "admiral.singleEntry.compose": "Compose for this Commodore in Admiral",
  "admiral.singleEntry.quotePrefix": "Commodore · {name}",
  "admiral.returnChip": "Return to Admiral",
  "admiral.returnChipAria": "Return to Admiral conversation",
  "admiral.justNow": "Just now",
  "admiral.minutesAgo": "{n}m ago",
  "admiral.hoursAgo": "{n}h ago",
  "admiral.daysAgo": "{n}d ago",
} as const;

export type AdmiralMessageKey = keyof typeof EN;

const KO: Record<AdmiralMessageKey, string> = {
  "admiral.name": "Admiral",
  "admiral.sidebarSubtitle.idle": "대기 중",
  "admiral.sidebarSubtitle.working": "진행 중",
  "admiral.sidebarSubtitle.complete": "보고 완료",
  "admiral.sidebarSubtitle.attention": "확인 필요",
  "admiral.star.idle": "대기 중",
  "admiral.star.working": "요청 파악 중",
  "admiral.star.workingDelegations": "사령관 {n}명과 진행 중",
  "admiral.star.workingSingle": "사령관 1명과 진행 중",
  "admiral.star.workingSynthesizing": "결과 종합 중",
  "admiral.star.complete": "보고 완료",
  "admiral.star.attention": "확인 필요 · {n}건",
  "admiral.star.attentionError": "주의 필요",
  "admiral.star.openRail": "활동 레일 열기",
  "admiral.star.closeRail": "활동 레일 접기",
  "admiral.star.returnOverview": "활동 개요로 돌아가기",
  "admiral.rail.title": "활동",
  "admiral.rail.closeAria": "활동 레일 접기",
  "admiral.rail.backAria": "활동 개요로 돌아가기",
  "admiral.rail.expandStrip": "활동 열기 (확인 필요 {attention} · 진행 중 {active})",
  "admiral.rail.section.attention": "확인 필요",
  "admiral.rail.section.active": "진행 중 위임",
  "admiral.rail.section.recent": "최근 결과 · 목표",
  "admiral.rail.empty": "진행 중인 위임이 없습니다. 왼쪽 대화창에서 Admiral에게 업무를 맡기면 진행 상황과 확인 요청이 여기에 모입니다.",
  "admiral.rail.action.decide": "Admiral에서 결정",
  "admiral.rail.action.steer": "Admiral에게 조정 요청",
  "admiral.rail.action.openObjective": "목표·Flow 열기",
  "admiral.rail.action.openCommodore": "사령관 조회",
  "admiral.rail.action.followup": "후속 요청",
  "admiral.rail.repeatCount": "· {n}회",
  "admiral.rail.evidenceHeading": "증거 · 산출물",
  "admiral.rail.timelineHeading": "활동 타임라인",
  "admiral.rail.timelineEmpty": "아직 기록된 단계가 없습니다.",
  "admiral.status.queued": "대기",
  "admiral.status.working": "진행 중",
  "admiral.status.waiting_input": "확인 대기",
  "admiral.status.completed": "완료",
  "admiral.status.failed": "실패",
  "admiral.status.cancelled": "취소됨",
  "admiral.composer.placeholder": "Admiral에게 요청을 입력하세요…",
  "admiral.composer.steerPlaceholder": "위임 조정 내용을 입력하세요…",
  "admiral.composer.send": "보내기",
  "admiral.composer.stop": "중지",
  "admiral.composer.clear": "비우기",
  "admiral.composer.clearAria": "Admiral 대화 기록 비우기",
  "admiral.composer.removeQuoteAria": "인용 해제",
  "admiral.composer.modelMenu": "Admiral 모델 · 강도",
  "admiral.composer.modelReset": "기본값 사용",
  "admiral.composer.modelLoading": "모델 불러오는 중…",
  "admiral.composer.modelEmpty": "사용 가능한 모델이 없어요",
  "admiral.composer.effortLabel": "강도",
  "admiral.composer.effortAuto": "자동",
  "admiral.composer.speedFast": "Fast",
  "admiral.composer.speedUltrafast": "Ultrafast",
  "admiral.conversation.emptyTitle": "Admiral이 대기 중입니다",
  "admiral.conversation.emptyBody": "여기에 요청을 보내면 알맞은 사령관에게 위임하고, 진행 상황과 확인 요청을 우측 활동 레일에서 모아 보여 드려요.",
  "admiral.conversation.loadOlder": "이전 대화 불러오기",
  "admiral.conversation.loadingOlder": "불러오는 중…",
  "admiral.conversation.errorPrefix": "오류:",
  "admiral.conversation.delegationLabel": "{alias}에게 위임",
  "admiral.conversation.thinking": "생각하는 중…",
  "admiral.singleEntry.notice": "Admiral 실험이 켜져 있습니다. 새 요청과 지시는 Admiral 창구에서 전달하세요.",
  "admiral.singleEntry.return": "Admiral로 복귀",
  "admiral.singleEntry.compose": "이 사령관에게 보낼 요청을 Admiral에서 작성",
  "admiral.singleEntry.quotePrefix": "사령관 · {name}",
  "admiral.returnChip": "Admiral로 복귀",
  "admiral.returnChipAria": "Admiral 대화로 돌아가기",
  "admiral.justNow": "방금 전",
  "admiral.minutesAgo": "{n}분 전",
  "admiral.hoursAgo": "{n}시간 전",
  "admiral.daysAgo": "{n}일 전",
};

export function getAdmiralT(language: AdmiralLanguage) {
  const dict = language === "ko" ? KO : EN;
  return (key: AdmiralMessageKey, vars?: Readonly<Record<string, string | number>>): string => {
    let text: string = dict[key] ?? EN[key];
    if (vars) {
      for (const [k, v] of Object.entries(vars)) {
        text = text.replaceAll(`{${k}}`, String(v));
      }
    }
    return text;
  };
}

export function formatAdmiralRelativeTime(at: number, language: AdmiralLanguage, now = Date.now()): string {
  const t = getAdmiralT(language);
  const diffSec = Math.max(0, Math.floor((now - at) / 1000));
  if (diffSec < 45) return t("admiral.justNow");
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return t("admiral.minutesAgo", { n: diffMin });
  const diffHour = Math.floor(diffMin / 60);
  if (diffHour < 24) return t("admiral.hoursAgo", { n: diffHour });
  return t("admiral.daysAgo", { n: Math.floor(diffHour / 24) });
}
