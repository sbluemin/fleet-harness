import { commodoreEn, getT as getCommodoreT, type CommodoreMessageKey } from "../../commodore/client/i18n/index.js";

/**
 * 제독(Admiral) 클라이언트 한/영 메시지 사전.
 */

export type AdmiralLanguage = "en" | "ko";

const EN = {
  "admiral.name": "Admiral",
  "admiral.statusLine.working": "Working",
  "admiral.statusLine.complete": "Report ready",
  "admiral.statusLine.attention": "Needs attention",
  "admiral.popover.aria": "Admiral chat",
  "admiral.quick.aria": "Quick message to Admiral",
  "admiral.quick.expand": "Show all",
  "admiral.quick.collapse": "Show less",
  "admiral.star.idle": "Idle",
  "admiral.star.working": "Understanding request",
  "admiral.star.workingTasks": "{n} operations in progress",
  "admiral.star.workingSingle": "1 operation in progress",
  "admiral.star.workingSynthesizing": "Synthesizing results",
  "admiral.star.complete": "Report ready",
  "admiral.star.attention": "Needs attention · {n}",
  "admiral.star.attentionError": "Attention needed",
  "admiral.star.openRail": "Open operations panel",
  "admiral.star.closeRail": "Close operations panel",
  "admiral.rail.title": "Operations",
  "admiral.rail.acknowledgeAll": "Mark all as read",
  "admiral.rail.tabsAria": "Admiral operations panel",
  "admiral.rail.openToggle": "Open operations panel",
  "admiral.rail.closeToggle": "Close operations panel",
  "admiral.rail.closeAria": "Close operations panel",
  "admiral.rail.backAria": "Back to operations list",
  "admiral.rail.searchPlaceholder": "Search operations…",
  "admiral.rail.filterAria": "Filter operations",
  "admiral.rail.filterAll": "All",
  "admiral.rail.filterAttention": "Needs attention",
  "admiral.rail.filterActive": "Active",
  "admiral.rail.filterRecent": "Recent",
  "admiral.rail.clearFilter": "Clear filter",
  "admiral.rail.activeFilterSummary": "{filter} ({shown}/{total})",
  "admiral.rail.emptyFiltered": "No operations match the current search or filter.",
  "admiral.rail.section.attention": "Needs attention",
  "admiral.rail.section.active": "In progress",
  "admiral.rail.section.recent": "Recent",
  "admiral.rail.finished": "Finished operations",
  "admiral.rail.status.needsAnswer": "Needs answer",
  "admiral.rail.status.paused": "Paused",
  "admiral.rail.status.closed": "Closed",
  "admiral.rail.moreAsks": "{n} more",
  "admiral.rail.ownersHeading": "Commodores and objectives",
  "admiral.rail.match.owner": "Commodore · {name}",
  "admiral.rail.match.objective": "Objective · {title}",
  "admiral.rail.match.request": "Found in the original request",
  "admiral.rail.upcomingHeading": "Upcoming waves",
  "admiral.rail.upcomingWave": "Wave {wave}",
  "admiral.rail.upcomingBadge": "{n} upcoming",
  "admiral.rail.holdTitle": "Next wave paused",
  "admiral.rail.holdAdvance": "Send next wave",
  "admiral.rail.holdNotHeld": "This operation is no longer paused.",
  "admiral.rail.holdAdvanceFailed": "Could not send the next wave.",
  "admiral.rail.recallOperation": "Recall operation",
  "admiral.rail.commodoreUnavailable": "Commodore unavailable",
  "admiral.error.machineDisconnected": "Not sent: that machine is disconnected.",
  "admiral.rail.taskforceUnavailable": "TaskForce unavailable",
  "admiral.rail.taskforceChainPaused": "Discussion turn limit reached",
  "admiral.rail.taskforceDeliveryFailed": "TaskForce delivery failed",
  "admiral.rail.objectiveUnavailable": "Objective unavailable",
  "admiral.rail.objectiveArchived": "Objective archived",
  "admiral.rail.turnFailed": "Commodore could not finish",
  "admiral.rail.undelivered": "Message undelivered",
  "admiral.rail.empty": "No active operations. Ask Admiral on the left, and delegated operations with their Commodores and objectives will appear here.",
  "admiral.rail.action.decide": "Decide in Admiral",
  "admiral.rail.action.decideShort": "Decide",
  "admiral.rail.action.replyInChat": "Reply in chat",
  "admiral.rail.action.viewReport": "View report in chat · {time}",
  "admiral.rail.action.openObjective": "Open Objective / Flow",
  "admiral.rail.action.openCommodore": "Open Commodore",
  "admiral.rail.action.openTaskforce": "Open TaskForce",
  "admiral.rail.delegationsHeading": "Delegated Commodores & objectives",
  "admiral.rail.objectiveCount": "{n} objectives",
  "admiral.rail.archivedTag": "Archived",
  "admiral.rail.olderHint": "{n} older or archived operations hidden — search above to find them",
  "admiral.rail.searchingHistory": "Searching past records…",
  "admiral.rail.loadMore": "Load more",
  "admiral.rail.loadingMore": "Loading…",
  "admiral.rail.missionProgress": "{done}/{total} missions",
  "admiral.rail.taskStatus.completed": "Completed",
  "admiral.edge.activity": "Operations",
  "admiral.reports.chip": "Report settings",
  "admiral.reports.reply": "Ask about this report",
  "admiral.reports.unlink": "Remove report reference",
  "admiral.reports.missing": "This report is no longer available. Remove the reference or choose another report.",
  "admiral.reports.title": "Automatic reports",
  "admiral.reports.attention_only": "Decisions and failures",
  "admiral.reports.attention_only.detail": "Questions, blockers, reviews and failed or stopped work",
  "admiral.reports.outcomes": "Outcomes and decisions",
  "admiral.reports.outcomes.detail": "Also report completions and cancellations",
  "admiral.reports.milestones": "Milestones",
  "admiral.reports.milestones.detail": "Also report Commodore updates, results, met criteria and completion of all missions",
  "admiral.reports.detailed": "Detailed progress",
  "admiral.reports.detailed.detail": "Also report each mission completed and each Objective created or started",
  "admiral.reports.failed": "Could not save the report level. Try again.",
  "admiral.edge.activityCount": "Operations · {n}",
  "admiral.edge.activityAttention": "{n} need attention",
  "admiral.edge.activityWorking": "{n} in progress",
  "admiral.edge.activityEmpty": "No active delegations",
  "admiral.composer.mention": "Mention an operation or Commodore",
  "admiral.composer.placeholder": "Ask Admiral anything…",
  "admiral.composer.placeholderFull": "Describe what to delegate — Admiral will act right away…",
  "admiral.composer.placeholderPlan": "One line on what you want to achieve is enough…",
  "admiral.composer.aria": "Message Admiral",
  "admiral.composer.modesAria": "Command mode",
  "admiral.composer.modeAsk": "Chat",
  "admiral.composer.modeFull": "Full command",
  "admiral.composer.modePlan": "Plan operation",
  "admiral.composer.modeNoteAsk": "Always asks before delegating",
  "admiral.composer.modeNoteFull": "Plans and delegates without asking first",
  "admiral.composer.modeNotePlan": "One line and Admiral drafts the fleet first",
  "admiral.plan.resume": "Resume planning",
  "admiral.plan.answer": "Answer plan question",
  "admiral.composer.mobileAsk": "Delegation needs your approval.",
  "admiral.composer.mobileFull": "Can delegate without approval.",
  "admiral.composer.mobilePlan": "Review the plan before launch.",
  "admiral.composer.mobilePlaceholderAsk": "Asks before delegating…",
  "admiral.composer.mobilePlaceholderFull": "Delegates without asking…",
  "admiral.composer.mobilePlaceholderPlan": "Plans before launch…",
  "admiral.approval.pending": "Pending approvals · {n}",
  "admiral.approval.review": "Review",
  "admiral.conversation.cancelRequest": "Request cancellation",
  "admiral.conversation.cancelSent": "Cancellation requested",
  "admiral.conversation.cancelBubble": "Please cancel {title}.",
  "admiral.conversation.cancelMessage": "Please cancel only this delegation to {alias} (ID: {id}).",
  "admiral.approval.close": "Close",
  "admiral.approval.next": "Next",
  "admiral.approval.previous": "Previous",
  "admiral.conversation.request": "View request",
  "admiral.approval.regionAria": "Pending delegation approvals",
  "admiral.approval.badge": "Awaiting approval",
  "admiral.approval.approve": "Approve & send",
  "admiral.approval.reject": "Reject",
  "admiral.approval.error.approval_limit": "Pending approvals reached the limit of 20. Approve or reject an existing one first.",
  "admiral.approval.error.target_missing": "One of the targets is no longer available, so nothing was sent.",
  "admiral.approval.error.settled": "This approval request was already handled.",
  "admiral.approval.error.failed": "Could not process the approval request.",
  "admiral.recall.title": "Operation recalled",
  "admiral.recall.summaryBoth": "Cancelled {cancelled} queued, stopped {stopped} active turns.",
  "admiral.recall.summaryCancelled": "Cancelled {cancelled} queued delegations.",
  "admiral.recall.summaryStopped": "Stopped {stopped} active turns.",
  "admiral.recall.summaryNone": "Closed the operation. No queued messages or active turns remained to stop.",
  "admiral.recall.posted": "Already posted in TaskForce rooms (cannot retract; excluded from operation): {names}",
  "admiral.recall.disconnected": "Disconnected machines stop their work when they reconnect: {names}",
  "admiral.recall.objectivesHeading": "Already-created objectives left open:",
  "admiral.recall.dismissAria": "Dismiss recall summary",
  "admiral.recall.failed": "Could not recall the operation.",
  "admiral.rail.deliveryPaused": "This request was not sent because Admiral was off. Ask Admiral to send it again.",
  "admiral.rail.wavePaused": "Admiral was off. Send the next wave when you’re ready.",
  "admiral.routines.paused": "Admiral was off, so these routines were paused. Turn on only the ones you want to resume.",
  "admiral.rail.delegationCancelled": "Previous wave was cancelled",
  "admiral.composer.send": "Send",
  "admiral.composer.stop": "Stop",
  "admiral.composer.clear": "Clear",
  "admiral.composer.clearConfirm": "Clear?",
  "admiral.composer.clearAria": "Clear Admiral conversation",
  "admiral.composer.removeQuoteAria": "Remove reference",
  "admiral.composer.modelMenu": "Admiral model",
  "admiral.composer.modelScope": "Applies to Admiral only",
  "admiral.composer.modelReset": "Use default",
  "admiral.composer.modelLoading": "Loading models…",
  "admiral.composer.modelEmpty": "No models available",
  "admiral.composer.effortLabel": "Effort",
  "admiral.composer.effortAuto": "Auto",
  "admiral.composer.speedFast": "Fast",
  "admiral.composer.speedUltrafast": "Ultrafast",
  "admiral.routines.empty": "No routines scheduled yet. Ask Admiral to do something repeatedly or once at a set time.",
  "admiral.routines.example": "e.g. “Check fleet status every weekday at 9am”",
  "admiral.context.foot": "When the conversation reaches {percent}% of the window, Admiral requests a summary in the same session. Values are from the last turn.",
  "admiral.conversation.emptyTitle": "Admiral is ready",
  "admiral.conversation.emptyBody": "Send a request here and Admiral will route it to the right Commodore while tracking progress and confirmations in the operations panel.",
  "admiral.welcome.title": "Meet your Admiral",
  "admiral.welcome.body": "Route requests to the right Commodore,\nand track progress and decisions in one place.",
  "admiral.welcome.thoughtHint": "Click to try this in the input box",
  "admiral.welcome.choose": "How should we add this example?",
  "admiral.welcome.draft": "Current draft",
  "admiral.welcome.example": "Example",
  "admiral.welcome.prepend": "Insert before draft",
  "admiral.welcome.replace": "Replace draft",
  "admiral.welcome.cancel": "Cancel",
  "admiral.welcome.thought.1": "I can route requests to the right Commodore for you",
  "admiral.welcome.prompt.1": "Delegate this to the right Commodore and keep me updated: ",
  "admiral.welcome.thought.2": "I can coordinate multi-Commodore work in a TaskForce",
  "admiral.welcome.prompt.2": "Coordinate a TaskForce across Commodores for this: ",
  "admiral.welcome.thought.3": "I gather questions so you can decide in one place",
  "admiral.welcome.prompt.3": "Summarize any pending questions or decisions waiting on me",
  "admiral.welcome.thought.4": "I track ongoing work and bring back clear summaries",
  "admiral.welcome.prompt.4": "Give me a quick overview of everything currently in progress",
  "admiral.welcome.thought.5": "I can run recurring checks on a schedule as routines",
  "admiral.welcome.prompt.5": "Set up a weekday 9am routine to check fleet progress",
  "admiral.conversation.loadOlder": "Load earlier messages",
  "admiral.conversation.loadingOlder": "Loading…",
  "admiral.conversation.errorPrefix": "Error:",
  "admiral.conversation.reconnecting": "Disconnected · reconnecting…",
  "admiral.conversation.turnError": "Admiral ran into an error while responding.",
  "admiral.conversation.turnRetrying": "{reason} · Trying your message again shortly",
  "admiral.conversation.turnSkipped": "{reason} · Skipped the message marked “Not processed”",
  "admiral.ask.waiting": "Asked {name}",
  "admiral.ask.again": "Asked {name} again",
  "admiral.ask.answered": "{name} answered",
  "admiral.ask.failed": "No answer from {name}",
  "admiral.ask.joined": "Asked together · {question}",
  "admiral.ask.first": "First reply",
  "admiral.ask.showFirst": "Show the first reply",
  "admiral.ask.hideFirst": "Hide the first reply",
  "admiral.ask.fixed": "Corrected from the first reply",
  "admiral.ask.fixedOne": "Corrected one thing from the first reply",
  "admiral.ask.fixedMany": "Corrected {n} things from the first reply",
  "admiral.ask.retry": "Ask again",
  "admiral.ask.retryFailed": "Couldn’t ask again. Try again shortly.",
  "admiral.conversation.delegationLabel": "Delegated to {alias}",
  "admiral.conversation.reportBadge": "Auto report",
  "admiral.conversation.reportDelegations": "Linked delegations",
  "admiral.conversation.noteLabel": "Conditions or notes",
  "admiral.conversation.directAsk": "{name} (asked directly)",
  "admiral.conversation.askEnded": "This question was already answered or withdrawn.",
  "admiral.conversation.thinking": "Thinking…",
  "admiral.conversation.turnCancelled": "Turn stopped.",
  "admiral.line.queued": "Queued",
  "admiral.line.running": "In progress",
  "admiral.line.stopped": "Stopped",
  "admiral.line.failed": "Failed",
  "admiral.line.waiting": "Needs input",
  "admiral.line.done": "Completed",
  "admiral.line.archived": "Archived",
  "admiral.line.cancelled": "Cancelled",
  "admiral.line.goal": "1 objective",
  "admiral.line.goals": "{n} objectives",
  "admiral.line.more": "Show {n} more",
  "admiral.line.less": "Show fewer",
  "admiral.line.decide": "Decide",
  "admiral.status.queued": "Queued",
  "admiral.status.working": "In progress",
  "admiral.status.waiting_input": "Needs input",
  "admiral.status.completed": "Completed",
  "admiral.status.failed": "Failed",
  "admiral.status.recovered": "Retry succeeded",
  "admiral.status.superseded": "Superseded",
  "admiral.status.excluded": "Excluded from scope",
  "admiral.status.cancelled": "Cancelled",
  "admiral.justNow": "Just now",
  "admiral.minutesAgo": "{n}m ago",
  "admiral.hoursAgo": "{n}h ago",
  "admiral.daysAgo": "{n}d ago",
} as const;

export type AdmiralMessageKey = keyof typeof EN;

const KO: Record<AdmiralMessageKey, string> = {
  "admiral.name": "제독",
  "admiral.statusLine.working": "진행 중",
  "admiral.statusLine.complete": "보고 완료",
  "admiral.statusLine.attention": "확인 필요",
  "admiral.popover.aria": "제독 대화창",
  "admiral.quick.aria": "제독 퀵 입력",
  "admiral.quick.expand": "전문 보기",
  "admiral.quick.collapse": "접기",
  "admiral.star.idle": "대기 중",
  "admiral.star.working": "요청 파악 중",
  "admiral.star.workingTasks": "작전 {n}건 진행 중",
  "admiral.star.workingSingle": "작전 1건 진행 중",
  "admiral.star.workingSynthesizing": "결과 종합 중",
  "admiral.star.complete": "보고 완료",
  "admiral.star.attention": "확인 필요 · {n}건",
  "admiral.star.attentionError": "주의 필요",
  "admiral.star.openRail": "작전 패널 열기",
  "admiral.star.closeRail": "작전 패널 닫기",
  "admiral.rail.title": "작전",
  "admiral.rail.acknowledgeAll": "모두 확인",
  "admiral.rail.tabsAria": "제독 작전 패널",
  "admiral.rail.openToggle": "작전 패널 열기",
  "admiral.rail.closeToggle": "작전 패널 닫기",
  "admiral.rail.closeAria": "작전 패널 닫기",
  "admiral.rail.backAria": "작전 목록으로 돌아가기",
  "admiral.rail.searchPlaceholder": "작전 검색…",
  "admiral.rail.filterAria": "작전 필터",
  "admiral.rail.filterAll": "전체",
  "admiral.rail.filterAttention": "확인 필요",
  "admiral.rail.filterActive": "진행 중",
  "admiral.rail.filterRecent": "최근",
  "admiral.rail.clearFilter": "필터 지우기",
  "admiral.rail.activeFilterSummary": "{filter} ({shown}/{total})",
  "admiral.rail.emptyFiltered": "검색 또는 필터에 맞는 작전이 없어요.",
  "admiral.rail.section.attention": "확인 필요",
  "admiral.rail.section.active": "진행 중",
  "admiral.rail.section.recent": "최근 완료",
  "admiral.rail.finished": "종료된 작전",
  "admiral.rail.status.needsAnswer": "답 필요",
  "admiral.rail.status.paused": "멈춤",
  "admiral.rail.status.closed": "종료",
  "admiral.rail.moreAsks": "외 {n}건",
  "admiral.rail.ownersHeading": "담당 사령관과 목표",
  "admiral.rail.match.owner": "담당 · {name}",
  "admiral.rail.match.objective": "목표 · {title}",
  "admiral.rail.match.request": "처음 요청에 있어요",
  "admiral.rail.upcomingHeading": "다음 진 대기",
  "admiral.rail.upcomingWave": "{wave}진",
  "admiral.rail.upcomingBadge": "다음 진 {n}척",
  "admiral.rail.holdTitle": "다음 진이 멈춰 있어요",
  "admiral.rail.holdAdvance": "다음 진 보내기",
  "admiral.rail.holdNotHeld": "이미 멈춤이 풀렸거나 보낼 다음 진이 없어요.",
  "admiral.rail.holdAdvanceFailed": "다음 진을 보내지 못했어요.",
  "admiral.rail.recallOperation": "작전 거둬들이기",
  "admiral.rail.commodoreUnavailable": "사령관 연결 불가",
  "admiral.error.machineDisconnected": "그 머신과 연결이 끊겨 보내지 못했어요.",
  "admiral.rail.taskforceUnavailable": "태스크포스를 찾을 수 없음",
  "admiral.rail.taskforceChainPaused": "태스크포스 논의 턴 상한 도달",
  "admiral.rail.taskforceDeliveryFailed": "태스크포스 전달 실패",
  "admiral.rail.objectiveUnavailable": "목표를 찾을 수 없음",
  "admiral.rail.objectiveArchived": "보관된 목표",
  "admiral.rail.turnFailed": "사령관 작업 실패",
  "admiral.rail.undelivered": "위임 메시지 미전달",
  "admiral.rail.empty": "진행 중인 작전이 없어요. 왼쪽 대화창에서 제독에게 일을 맡기면 사령관 위임과 목표 진행 상황이 여기에 모여요.",
  "admiral.rail.action.decide": "제독에서 결정",
  "admiral.rail.action.decideShort": "결정",
  "admiral.rail.action.replyInChat": "채팅에서 답하기",
  "admiral.rail.action.viewReport": "채팅에서 보고 보기 · {time}",
  "admiral.rail.action.openObjective": "목표·Flow 열기",
  "admiral.rail.action.openCommodore": "사령관 열기",
  "admiral.rail.action.openTaskforce": "태스크포스 열기",
  "admiral.rail.delegationsHeading": "위임된 사령관 · 목표",
  "admiral.rail.objectiveCount": "목표 {n}건",
  "admiral.rail.archivedTag": "정리됨",
  "admiral.rail.olderHint": "24시간 지난 기록 · 정리된 작전 {n}건은 위 검색창에서 찾을 수 있어요",
  "admiral.rail.searchingHistory": "과거 기록 검색 중…",
  "admiral.rail.loadMore": "더보기",
  "admiral.rail.loadingMore": "불러오는 중…",
  "admiral.rail.missionProgress": "임무 {done}/{total}",
  "admiral.rail.taskStatus.completed": "완료",
  "admiral.edge.activity": "작전",
  "admiral.reports.chip": "보고 설정",
  "admiral.reports.reply": "이 보고로 묻기",
  "admiral.reports.unlink": "보고 연결 해제",
  "admiral.reports.missing": "이 보고를 찾을 수 없어요. 연결을 해제하거나 다른 보고를 골라 주세요.",
  "admiral.reports.title": "자동 보고 수준",
  "admiral.reports.attention_only": "결정·실패만",
  "admiral.reports.attention_only.detail": "질문, 차단, 검토 대기, 실패와 멈춤을 알려요",
  "admiral.reports.outcomes": "완료·결정",
  "admiral.reports.outcomes.detail": "위임이나 목표의 완료와 취소도 알려요",
  "admiral.reports.milestones": "주요 진행",
  "admiral.reports.milestones.detail": "사령관 응답, 결과물, 기준 달성, 전체 미션 완료도 알려요",
  "admiral.reports.detailed": "세부 진행",
  "admiral.reports.detailed.detail": "개별 미션 완료와 목표 생성·착수도 알려요",
  "admiral.reports.failed": "보고 수준을 저장하지 못했어요. 다시 시도해 주세요.",
  "admiral.edge.activityCount": "작전 · {n}건",
  "admiral.edge.activityAttention": "확인 필요 {n}건",
  "admiral.edge.activityWorking": "진행 중 {n}건",
  "admiral.edge.activityEmpty": "진행 중인 위임이 없어요",
  "admiral.composer.mention": "작전·사령관 멘션",
  "admiral.composer.placeholder": "제독에게 요청을 입력하세요…",
  "admiral.composer.placeholderFull": "맡길 일을 적으면 바로 움직여요…",
  "admiral.composer.placeholderPlan": "이루고 싶은 것 한 줄이면 돼요…",
  "admiral.composer.aria": "제독에게 메시지 보내기",
  "admiral.composer.modesAria": "명령 방식",
  "admiral.composer.modeAsk": "대화",
  "admiral.composer.modeFull": "전권 위임",
  "admiral.composer.modePlan": "작전 입안",
  "admiral.composer.modeNoteAsk": "맡기기 전에는 늘 허락을 구해요",
  "admiral.composer.modeNoteFull": "작전을 세우고 맡기는 일을 묻지 않고 처리해요",
  "admiral.composer.modeNotePlan": "한 줄만 적으면 제독이 첫 계획을 그려 와요",
  "admiral.plan.resume": "이어서 입안하기",
  "admiral.plan.answer": "입안 질문에 답하기",
  "admiral.composer.mobileAsk": "위임 전에 승인을 받아요.",
  "admiral.composer.mobileFull": "추가 승인 없이 맡길 수 있어요.",
  "admiral.composer.mobilePlan": "계획을 검토한 뒤 시작해요.",
  "admiral.composer.mobilePlaceholderAsk": "위임 전 승인받고 맡겨요…",
  "admiral.composer.mobilePlaceholderFull": "묻지 않고 바로 맡겨요…",
  "admiral.composer.mobilePlaceholderPlan": "계획을 먼저 보고 시작해요…",
  "admiral.approval.pending": "승인 대기 {n}건",
  "admiral.approval.review": "검토",
  "admiral.conversation.cancelRequest": "취소 요청",
  "admiral.conversation.cancelSent": "취소 요청함",
  "admiral.conversation.cancelBubble": "{title} 취소해 주세요.",
  "admiral.conversation.cancelMessage": "{alias}에게 맡긴 이 위임만 취소해 주세요. (위임 ID: {id})",
  "admiral.approval.close": "닫기",
  "admiral.approval.next": "다음",
  "admiral.approval.previous": "이전",
  "admiral.conversation.request": "요청 보기",
  "admiral.approval.regionAria": "승인 대기 중인 위임",
  "admiral.approval.badge": "승인 대기",
  "admiral.approval.approve": "승인하고 보내기",
  "admiral.approval.reject": "거절",
  "admiral.approval.error.approval_limit": "승인 대기가 20건에 찼어요. 먼저 승인하거나 거절해 주세요.",
  "admiral.approval.error.target_missing": "대상이 사라져 위임을 보내지 못했어요. 카드를 확인해 주세요.",
  "admiral.approval.error.settled": "이미 처리된 승인 요청이에요.",
  "admiral.approval.error.failed": "승인 요청을 처리하지 못했어요.",
  "admiral.recall.title": "작전을 거둬들였어요",
  "admiral.recall.summaryBoth": "대기 중이던 위임 {cancelled}건을 취소하고 진행 중이던 턴 {stopped}건을 멈췄어요.",
  "admiral.recall.summaryCancelled": "대기 중이던 위임 {cancelled}건을 취소했어요.",
  "admiral.recall.summaryStopped": "진행 중이던 턴 {stopped}건을 멈췄어요.",
  "admiral.recall.summaryNone": "남아 있던 대기열이나 진행 중인 턴은 없었어요. 작전을 정리했어요.",
  "admiral.recall.posted": "태스크포스 방에 이미 올라가 되물릴 수 없는 말(범위에서 제외됨): {names}",
  "admiral.recall.disconnected": "연결이 끊긴 머신의 일은 다시 연결되면 멈춰요: {names}",
  "admiral.recall.objectivesHeading": "이미 만들어져 열려 있는 목표:",
  "admiral.recall.dismissAria": "거둬들이기 결과 닫기",
  "admiral.recall.failed": "작전을 거둬들이지 못했어요.",
  "admiral.rail.deliveryPaused": "제독이 꺼져 있어 보내지 못한 위임이에요. 다시 보내려면 제독에게 말해 주세요.",
  "admiral.rail.wavePaused": "제독이 꺼져 있어 멈춰 두었어요. 준비되면 다음 진을 보내세요.",
  "admiral.routines.paused": "제독이 꺼져 있어 루틴을 멈춰 두었어요. 재개할 루틴만 다시 켜세요.",
  "admiral.rail.delegationCancelled": "앞 진 위임이 취소됨",
  "admiral.composer.send": "보내기",
  "admiral.composer.stop": "중지",
  "admiral.composer.clear": "기록 지우기",
  "admiral.composer.clearConfirm": "지울까요?",
  "admiral.composer.clearAria": "제독 대화 기록 지우기",
  "admiral.composer.removeQuoteAria": "인용 해제",
  "admiral.composer.modelMenu": "제독 모델",
  "admiral.composer.modelScope": "제독에만 적용",
  "admiral.composer.modelReset": "기본값 사용",
  "admiral.composer.modelLoading": "모델 불러오는 중…",
  "admiral.composer.modelEmpty": "사용 가능한 모델이 없어요",
  "admiral.composer.effortLabel": "강도",
  "admiral.composer.effortAuto": "자동",
  "admiral.composer.speedFast": "Fast",
  "admiral.composer.speedUltrafast": "Ultrafast",
  "admiral.routines.empty": "등록된 루틴이 없어요. 제독에게 반복하거나 한 번 할 일을 요청해 주세요.",
  "admiral.routines.example": "예: “평일 오전 9시마다 함대 상태를 점검해 줘”",
  "admiral.context.foot": "대화가 창의 {percent}%에 닿으면 제독이 같은 세션에서 대화 요약을 요청해요. 값은 마지막 턴 기준이에요.",
  "admiral.conversation.emptyTitle": "제독이 대기 중이에요",
  "admiral.conversation.emptyBody": "여기에 요청을 보내면 알맞은 사령관에게 위임하고, 진행 상황과 확인 요청을 우측 작전 패널에서 모아 보여 드려요.",
  "admiral.welcome.title": "제독을 만나보세요",
  "admiral.welcome.body": "한곳에서 요청을 받아 알맞은 사령관에게 맡기고,\n진행 상황과 확인 요청을 한눈에 챙겨 드려요.",
  "admiral.welcome.thoughtHint": "누르면 입력창에 예시 문구가 채워져요",
  "admiral.welcome.choose": "예시를 어떻게 넣을까요?",
  "admiral.welcome.draft": "작성 중인 초안",
  "admiral.welcome.example": "선택한 예시",
  "admiral.welcome.prepend": "초안 앞에 예시 넣기",
  "admiral.welcome.replace": "예시로 바꾸기",
  "admiral.welcome.cancel": "취소",
  "admiral.welcome.thought.1": "알맞은 사령관을 찾아 일을 나눠 맡겨 드려요",
  "admiral.welcome.prompt.1": "알맞은 사령관에게 이 작업을 위임하고 진행 상황을 알려 줘: ",
  "admiral.welcome.thought.2": "여럿이 필요한 일은 태스크포스로 함께 조율해요",
  "admiral.welcome.prompt.2": "여러 사령관이 함께 다뤄야 하는 일이라 태스크포스로 조율해 줘: ",
  "admiral.welcome.thought.3": "확인이 필요한 질문은 한곳에 모아 결정하게 해드려요",
  "admiral.welcome.prompt.3": "지금 확인이나 결정이 필요한 사령관 요청이 있는지 정리해 줘",
  "admiral.welcome.thought.4": "진행 중인 일과 완료 보고를 한눈에 챙겨 드려요",
  "admiral.welcome.prompt.4": "지금 진행 중인 위임과 목표 상태를 한눈에 요약해 줘",
  "admiral.welcome.thought.5": "주기적으로 챙길 일은 루틴으로 자동 실행해 드려요",
  "admiral.welcome.prompt.5": "평일 오전 9시마다 함대 진행 상황을 점검하는 루틴을 만들어 줘",
  "admiral.conversation.loadOlder": "이전 대화 불러오기",
  "admiral.conversation.loadingOlder": "불러오는 중…",
  "admiral.conversation.errorPrefix": "오류:",
  "admiral.conversation.reconnecting": "연결이 끊겼어요 · 다시 연결하는 중…",
  "admiral.conversation.turnError": "제독이 응답하는 중 오류가 발생했어요.",
  "admiral.conversation.turnRetrying": "{reason} · 잠시 뒤 메시지를 다시 보낼게요",
  "admiral.conversation.turnSkipped": "{reason} · “처리 불가”로 표시한 메시지는 건너뛰었어요",
  "admiral.ask.waiting": "{name}에게 물었어요",
  "admiral.ask.again": "{name}에게 다시 물었어요",
  "admiral.ask.answered": "{name}의 답이 왔어요",
  "admiral.ask.failed": "{name}의 답을 받지 못했어요",
  "admiral.ask.joined": "함께 물었어요 · {question}",
  "admiral.ask.first": "첫 답",
  "admiral.ask.showFirst": "첫 답 보기",
  "admiral.ask.hideFirst": "첫 답 접기",
  "admiral.ask.fixed": "첫 답에서 바로잡은 말",
  "admiral.ask.fixedOne": "첫 답에서 한 가지를 바로잡았어요",
  "admiral.ask.fixedMany": "첫 답에서 {n}가지를 바로잡았어요",
  "admiral.ask.retry": "다시 묻기",
  "admiral.ask.retryFailed": "다시 묻지 못했어요. 잠시 뒤 다시 눌러 주세요.",
  "admiral.conversation.delegationLabel": "{alias}에게 위임",
  "admiral.conversation.reportBadge": "자동 보고",
  "admiral.conversation.reportDelegations": "연결된 위임",
  "admiral.conversation.noteLabel": "조건이나 덧붙일 말",
  "admiral.conversation.directAsk": "{name}(직접 시킨 일)",
  "admiral.conversation.askEnded": "이미 답변했거나 철회된 질문이에요.",
  "admiral.conversation.thinking": "생각하는 중…",
  "admiral.conversation.turnCancelled": "응답을 중지했어요.",
  "admiral.line.queued": "대기",
  "admiral.line.running": "진행 중",
  "admiral.line.stopped": "멈춤",
  "admiral.line.failed": "실패",
  "admiral.line.waiting": "확인 필요",
  "admiral.line.done": "완료",
  "admiral.line.archived": "보관",
  "admiral.line.cancelled": "취소",
  "admiral.line.goal": "목표 1개",
  "admiral.line.goals": "목표 {n}개",
  "admiral.line.more": "목표 {n}개 더 보기",
  "admiral.line.less": "접기",
  "admiral.line.decide": "결정하기",
  "admiral.status.queued": "대기",
  "admiral.status.working": "진행 중",
  "admiral.status.waiting_input": "확인 대기",
  "admiral.status.completed": "완료",
  "admiral.status.failed": "실패",
  "admiral.status.recovered": "재시도 성공",
  "admiral.status.superseded": "대체됨",
  "admiral.status.excluded": "범위에서 제외",
  "admiral.status.cancelled": "취소됨",
  "admiral.justNow": "방금 전",
  "admiral.minutesAgo": "{n}분 전",
  "admiral.hoursAgo": "{n}시간 전",
  "admiral.daysAgo": "{n}일 전",
};

function createAdmiralT(dict: Readonly<Record<AdmiralMessageKey, string>>) {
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

// 부를 때마다 새 함수를 주면 이 함수를 쓰는 계산이 그릴 때마다 모두 다시 돈다.
const translators = { en: createAdmiralT(EN), ko: createAdmiralT(KO) };

export function getAdmiralT(language: AdmiralLanguage) {
  return translators[language === "ko" ? "ko" : "en"];
}

/** 사람 말로 바꿔 둔 오류 이름이면 그 문구. 모르는 이름이면 null. */
function knownAdmiralReason(trimmed: string, language: AdmiralLanguage): string | null {
  const t = getAdmiralT(language);
  const ct = getCommodoreT(language);
  switch (trimmed) {
    case "commodore_unavailable": return t("admiral.rail.commodoreUnavailable");
    case "machine_disconnected": return t("admiral.error.machineDisconnected");
    case "taskforce_unavailable": return t("admiral.rail.taskforceUnavailable");
    case "taskforce_chain_paused": return t("admiral.rail.taskforceChainPaused");
    case "taskforce_delivery_failed": return t("admiral.rail.taskforceDeliveryFailed");
    case "objective_unavailable": return t("admiral.rail.objectiveUnavailable");
    case "objective_archived": return t("admiral.rail.objectiveArchived");
    case "commodore_turn_failed":
    case "turn_failed": return t("admiral.rail.turnFailed");
    case "admiral_turn_failed":
    case "admiral_turn_error": return t("admiral.conversation.turnError");
    case "authentication-required":
    case "authentication_required":
    case "authentication_failed":
    case "chat_cli_signed_out": return ct("commodore.errorCode.agent_signed_out");
    case "chat_cli_unavailable": return ct("commodore.errorCode.agent_cli_unavailable");
    case "commodore_undelivered": return t("admiral.rail.undelivered");
    case "admiral_delivery_paused": return t("admiral.rail.deliveryPaused");
    case "admiral_wave_paused": return t("admiral.rail.wavePaused");
    case "delegation_cancelled": return t("admiral.rail.delegationCancelled");
    case "approval_limit": return t("admiral.approval.error.approval_limit");
    case "failed": return t("admiral.status.failed");
    case "stopped": return ct("commodore.status.stopped");
  }
  const errorKey = `commodore.errorCode.${trimmed}`;
  if (Object.hasOwn(commodoreEn, errorKey)) {
    return ct(errorKey as CommodoreMessageKey);
  }
  if (trimmed.endsWith(" · failed")) {
    return `${trimmed.slice(0, -" · failed".length)} · ${t("admiral.status.failed")}`;
  }
  if (trimmed.endsWith(" · stopped")) {
    return `${trimmed.slice(0, -" · stopped".length)} · ${ct("commodore.status.stopped")}`;
  }
  return null;
}

// 온전한 식별자와, 모델이나 길이 제한이 `…`로 줄인 식별자.
const INTERNAL_ID = "(?:[a-z]{1,12}_)?[0-9a-f]{8}-(?:[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f-]{0,27}(?:…|\\.{3}))";
const INTERNAL_TOKEN_RE = new RegExp(
  `https?://\\S+|(?<asked>\`?\\bask\\(\\s*${INTERNAL_ID}\\s*\\)\`?)|(?<id>\`?(?:\\b[a-z]*id\\s*[:=]\\s*)?(?<![\\w/-])${INTERNAL_ID}(?![\\w-])\`?)|\`?\\b(?<code>[a-z]+(?:_[a-z]+)+)\\b\`?`,
  "giu",
);
const REMOVED = "\u0000";

/**
 * 사령관의 글에 섞인 내부 글자를 화면에서만 걷어 낸다. 식별자는 빼고, 알려진 오류 이름은 그 문구로 바꾼다.
 * 링크와 모르는 이름은 사람이 쓴 말일 수 있어 그대로 둔다. 원문은 원장과 제독에게 그대로 남는다.
 */
export function plainAdmiralText(text: string, language: AdmiralLanguage): string {
  let removed = false;
  const plain = text.replace(INTERNAL_TOKEN_RE, (token: string, ...rest: unknown[]) => {
    const { asked, id, code } = rest.at(-1) as { asked?: string; id?: string; code?: string };
    if (asked) return language === "ko" ? "질문" : "question";
    if (id) { removed = true; return REMOVED; }
    const reason = code ? knownAdmiralReason(code, language) : null;
    if (!reason) return token;
    const at = rest.at(-3) as number;
    return text[at - 1] === "(" && text[at + token.length] === ")" ? reason : `“${reason}”`;
  });
  if (!removed) return plain;
  return plain
    .replace(new RegExp(`[(\\[]\\s*${REMOVED}\\s*[)\\]]`, "gu"), "")
    .replace(new RegExp(`\\s*[,;]\\s*${REMOVED}(?=\\s*(?:[).\\]]|$))`, "gu"), "")
    // 식별자를 뺀 자리의 조사는 앞말에 붙인다.
    .replace(new RegExp(`\\s*${REMOVED}(?=(?:을|를|이|가|은|는|에|의|와|과|로|으로)(?![가-힣]))`, "gu"), "")
    .replaceAll(REMOVED, "")
    .replace(/[ \t]{2,}/gu, " ")
    .replace(/[ \t]+(?=[.,:;)\]]|$)/gmu, "")
    .trim();
}

export function formatAdmiralAttentionReason(
  reason: string | null | undefined,
  language: AdmiralLanguage,
): string | null {
  const trimmed = reason?.trim();
  if (!trimmed) return null;
  return knownAdmiralReason(trimmed, language) ?? (plainAdmiralText(trimmed, language) || null);
}

const GENERIC_ADMIRAL_FAILURE_CODES = new Set([
  "admiral_turn_failed",
  "admiral_turn_error",
  "turn_failed",
  "failed",
]);

const SINGLE_ERROR_CODE_RE = /^[a-z][a-z0-9_-]*$/iu;

function classifyAdmiralTurnFailureCode(raw: string | null | undefined): string | null {
  const trimmed = raw?.trim();
  if (!trimmed) return null;
  const lower = trimmed.toLowerCase();
  if (GENERIC_ADMIRAL_FAILURE_CODES.has(lower)) return null;

  if (SINGLE_ERROR_CODE_RE.test(trimmed)) {
    if (
      lower === "authentication-required"
      || lower === "authentication_required"
      || lower === "authentication_failed"
      || lower === "unauthorized"
      || lower === "agent_signed_out"
      || lower === "chat_cli_signed_out"
    ) {
      return "agent_signed_out";
    }
    if (lower === "agent_cli_unavailable" || lower === "chat_cli_unavailable") {
      return "agent_cli_unavailable";
    }
    if (lower === "too_many_requests" || lower === "rate_limited") {
      return "rate_limited";
    }
    if (lower === "timeout" || lower === "timed_out") {
      return "network";
    }
    if (Object.hasOwn(commodoreEn, `commodore.errorCode.${lower}`)) {
      return lower;
    }
    const formattedKo = formatAdmiralAttentionReason(lower, "ko");
    if (formattedKo && formattedKo !== lower) return lower;
    return null;
  }

  if (/\b(?:authentication[_-]?(?:required|failed)|agent_signed_out|chat_cli_signed_out|unauthorized)\b|not logged in|please run \/login|no codex sign-in|no codex account is selected|codex account pinned to this turn is no longer available|no account home|\b401\b.{0,40}(?:unauth|auth|login|token|cred)/iu.test(trimmed)) {
    return "agent_signed_out";
  }
  if (/\b(?:agent_cli_unavailable|chat_cli_unavailable)\b|\bspawn\b.{0,80}\benoent\b|\benoent\b.{0,60}\bspawn\b|\bcli\s+(?:is\s+)?(?:unavailable|not found|missing)\b|(?:executable|command|binary)\s+not found/iu.test(trimmed)) {
    return "agent_cli_unavailable";
  }
  if (/\b429\b|rate[ _-]?limit|overloaded|too many requests|quota|usage[ _-]?limit/iu.test(trimmed)) {
    return "rate_limited";
  }
  if (/budget[ _-]?exceeded/iu.test(trimmed)) {
    return "budget_exceeded";
  }
  if (/prompt is too long|prompt too long|context[ _-]?(?:length|window)[^.]{0,40}(?:exceed|too long)|context_length_exceeded/iu.test(trimmed)) {
    return "prompt_too_long";
  }
  if (/image[^.]{0,80}(?:too large|exceeds?|\bover\b|\bmax(?:imum)?\b|\b5\s*mb\b)/iu.test(trimmed)) {
    return "image_too_large";
  }
  if (/\b413\b|request (?:body|entity) too large|payload too large|too many bytes/iu.test(trimmed)) {
    return "payload_too_large";
  }
  if (/\b5\d\d\b|internal server error|bad gateway|service unavailable|server_error/iu.test(trimmed)) {
    return "upstream_error";
  }
  if (/ECONN|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|ECONNRESET|network error|fetch failed|socket hang|timed?[ _-]?out|connection error/iu.test(trimmed)) {
    return "network";
  }
  if (/\b400\b|invalid[ _-]?request|malformed|message required|base64 image blocks/iu.test(trimmed)) {
    return "invalid_request";
  }
  if (/exited with code|exited with signal|was ended by SIG|process (?:exited|terminated)/iu.test(trimmed)) {
    return "cli_exited";
  }
  if (/\bsession_disposed\b|\bdisposed\b/iu.test(trimmed)) {
    return "session_disposed";
  }
  if (/\bmodel_unavailable\b|model[ _-]?(?:not[ _-]?found|unavailable)/iu.test(trimmed)) {
    return "model_unavailable";
  }
  return null;
}

/**
 * 제독 자신의 턴 실패(`admiral_turn_failed`)를 한/영 안내 문구로 바꾼다.
 * `detail`에 로그인 풀림·CLI 없음·사용 한도 등 알려진 원인이 있으면 기존 오류 문구로 표시하고,
 * 알 수 없는 원인은 기본 안내 문구로 내려 `detail` 원문·계정·경로를 노출하지 않는다.
 */
export function formatAdmiralTurnFailure(
  error: string | null | undefined,
  detail: string | null | undefined,
  language: AdmiralLanguage,
): string {
  const causeCode = classifyAdmiralTurnFailureCode(error) ?? classifyAdmiralTurnFailureCode(detail);
  if (causeCode) {
    const formatted = formatAdmiralAttentionReason(causeCode, language);
    if (formatted) return formatted;
  }
  return formatAdmiralAttentionReason("admiral_turn_failed", language)
    ?? getAdmiralT(language)("admiral.conversation.turnError");
}

/** 로그인하기 전에는 다시 보내도 같은 까닭으로 실패한다. */
export const needsAdmiralSignIn = (error: string | undefined, detail: string | undefined): boolean =>
  (classifyAdmiralTurnFailureCode(error) ?? classifyAdmiralTurnFailureCode(detail)) === "agent_signed_out";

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

/** 카드 밖의 짧은 자리에서는 무엇이 틀렸는지 되풀이하지 않고 바로잡았다는 것만 알린다. */
export function formatAdmiralFixNote(fixes: number | undefined, language: AdmiralLanguage): string | undefined {
  if (!fixes) return undefined;
  return fixes === 1 ? getAdmiralT(language)("admiral.ask.fixedOne") : getAdmiralT(language)("admiral.ask.fixedMany", { n: fixes });
}
