import type { ConsoleLocale } from "@fleet-console/i18n";

import type {
  WorldDeliverablePrErrorCode,
  WorldDeliverablePrItem,
  WorldTrophyHallSection,
} from "../../shared/world-types.js";

export type WorldPrDisplayState =
  | "merged"
  | "open"
  | "closed"
  | "unchecked"
  | "unavailable"
  | "error";

export interface WorldPrBreakdownCounts {
  readonly merged: number;
  readonly open: number;
  readonly closed: number;
  readonly unverified: number;
  readonly error: number;
}

type TrophyMessageMap = Readonly<Record<string, string>>;

const KO_MESSAGES = {
  // KPI summary
  kpiObjectives: "완료 목표",
  kpiPrs: "PR 현황",
  kpiPrBreakdown: "머지 {merged} · 열림 {open}",
  kpiPrClosedPart: "닫힘 {count}",
  kpiPrUnverifiedPart: "미확인 {count}",
  kpiPrErrorPart: "오류 {count}",
  kpiEvidences: "봉인 결과물",
  kpiFollowups: "열린 후속 안건",
  kpiJumpAria: "{label} 섹션 보기",

  // Section tabs
  sectionTabsAria: "전과 전시관 섹션 전환",
  sectionAll: "전체",
  sectionPrs: "PR 현황",
  sectionEvidences: "봉인 결과물",
  sectionFollowups: "열린 후속 안건",

  // Filters & search
  searchPlaceholder: "목표 제목·PR 번호·파일명·후속 안건 키워드 검색…",
  searchAria: "완료 보고 키워드 검색",
  searchClearAria: "검색어 지우기",
  searchResultCount: "{count}건",
  filterCommodoreLabel: "사령관",
  filterCommodoreAria: "사령관별 전과 필터",
  filterCommodoreAll: "전체 사령관",
  filterCommodoreClear: "{name} 필터 해제",
  filterTheaterLabel: "구역",
  filterTheaterAria: "구역별 전과 필터",
  filterTheaterAll: "전체 구역",
  filterResetAll: "필터 초기화",

  // Headings
  headingObjectives: "완료·보관 목표",
  headingPrs: "PR 현황",
  headingEvidences: "봉인 결과물",
  headingArtifacts: "외부 아티팩트",
  headingFollowups: "열린 후속 안건 백로그",

  // Progressive pagination
  showingCount: "{shown} / {total} 표시 중",
  loadMoreBtn: "+{count}건 더 보기",
  loadMoreAria: "{section} 항목 {count}건 더 보기",
  viewSectionTabBtn: "{section} 탭에서 보기",

  // Loading & empty states
  loadingHint: "완료·보관 목표와 전과를 불러오는 중입니다…",
  emptyAll: "아직 전시할 완료 목표나 전과가 없습니다.",
  emptyFiltered: "선택한 사령관·구역 조건에 맞는 전과가 없습니다.",
  emptySearch: "'{query}' 검색 조건에 맞는 전과가 없습니다.",
  emptyPrs: "표시할 PR이 없습니다.",
  emptyEvidences: "표시할 봉인 결과물이 없습니다.",
  emptyFollowups: "처리 대기 중인 열린 후속 안건이 없습니다.",

  // Objective card
  objectiveArchived: "보관됨",
  objectiveDone: "완료",
  objectivePrPill: "PR {count}",
  objectiveEvidencePill: "결과물 {count}",
  objectiveFollowupPill: "후속 {count}",
  objectiveRetroToggle: "회고 요약 ({count})",
  objectiveRetroWell: "잘된 점",
  objectiveRetroShort: "아쉬운 점",
  objectiveRetroBecause: "이유",
  objectiveRetroIfOnly: "개선 여지",
  actionWarpVillage: "마을 이동",
  actionWarpVillageAria: "{name} 마을로 이동",
  actionDialogue: "대화",
  actionDialogueAria: "{name} 사령관과 대화",
  actionInspectObjective: "목표 보기",
  actionInspectObjectiveAria: "{title} 목표 상세 보기",
  actionOpenConsoleAria: "{title} 목표를 콘솔에서 열기",
  actionOpenConsoleTitle: "콘솔에서 열기",
  actionMoreAria: "{title} 추가 작업 메뉴",

  // PR card
  prStateMerged: "머지됨",
  prStateOpen: "열림",
  prStateClosed: "닫힘",
  prStateUnchecked: "미조회",
  prStateUnavailable: "확인 불가",
  prStateError: "조회 오류",
  prReasonGhUnavailable: "gh 미설치",
  prReasonAuthRequired: "인증 필요",
  prReasonRateLimited: "요청 제한",
  prReasonTimeout: "시간 초과",
  prReasonNetwork: "네트워크 오류",
  prReasonForbidden: "접근 거부",
  prReasonNotFound: "찾을 수 없음",
  prReasonInvalidResponse: "응답 오류",
  prReasonLookupFailed: "조회 실패",
  prStaleBadge: "갱신 필요",
  prOpenExternal: "PR 열기",
  prOpenExternalAria: "{repo} #{number} PR을 새 탭에서 열기",

  // Evidence card & preview modal
  evidenceImageBadge: "이미지",
  evidenceMarkdownBadge: "마크다운",
  evidenceFileBadge: "리포트",
  evidenceOpenPreview: "미리보기",
  evidenceOpenImageAria: "{name} 스크린샷 확대 보기",
  evidenceOpenReportAria: "{name} 마크다운·리포트 인월드 미리보기",
  previewImageDialogAria: "{name} 이미지 확대 미리보기",
  previewReportDialogAria: "{name} 리포트 인월드 미리보기",
  previewModeFormatted: "서식 보기",
  previewModeRaw: "원문 보기",
  previewModeAria: "리포트 미리보기 형식 전환",
  previewCloseAria: "미리보기 닫기",
  previewCloseBtn: "닫기",
  previewOpenRawLink: "원본 파일 열기",
  previewUnavailable: "이 환경에서는 인월드 텍스트 미리보기를 사용할 수 없습니다.",
  artifactOpenExternal: "링크 열기",
  artifactOpenExternalAria: "{label} 아티팩트 링크 열기",

  // Follow-up card
  followupImpactLabel: "사용자 영향",
  followupEvidenceToggle: "근거·브리프 보기 ({count})",
  followupEvidenceHide: "근거·브리프 접기",
  followupBriefLabel: "후속 목표 브리프",
  followupAdoptBtn: "1클릭 채택 · 목표화",
  followupAdoptingBtn: "목표 생성 중…",
  followupAdoptAria: "{title} 후속 안건 즉시 채택",
  followupAdoptedStatus: "채택됨 · 후속 목표 생성",
  followupOpenCreatedBtn: "새 목표 열기",
  followupOpenCreatedAria: "생성된 후속 목표 열기",
  followupReviewOnBoardBtn: "목표 보드에서 검토",
  followupReviewOnBoardAria: "{title} 후속 안건을 목표 보드에서 검토",
  followupDiscardBtn: "보류",
  followupDiscardingBtn: "보류 중…",
  followupDiscardAria: "{title} 후속 안건 보류",
  followupDiscardedStatus: "보류 처리됨",
  followupActionFailed: "처리에 실패했습니다: {error}",
  followupUnknownError: "알 수 없는 오류",
} as const satisfies TrophyMessageMap;

export type TrophyMessageKey = keyof typeof KO_MESSAGES;

const EN_MESSAGES: Readonly<Record<TrophyMessageKey, string>> = {
  // KPI summary
  kpiObjectives: "Completed",
  kpiPrs: "Pull Requests",
  kpiPrBreakdown: "{merged} merged · {open} open",
  kpiPrClosedPart: "{count} closed",
  kpiPrUnverifiedPart: "{count} unverified",
  kpiPrErrorPart: "{count} error",
  kpiEvidences: "Sealed Evidences",
  kpiFollowups: "Open Follow-ups",
  kpiJumpAria: "View {label} section",

  // Section tabs
  sectionTabsAria: "Trophy Hall sections",
  sectionAll: "All",
  sectionPrs: "PRs",
  sectionEvidences: "Evidences",
  sectionFollowups: "Follow-ups",

  // Filters & search
  searchPlaceholder: "Search objective title, PR #, filename, or follow-up…",
  searchAria: "Search completed deliverables",
  searchClearAria: "Clear search query",
  searchResultCount: "{count} matches",
  filterCommodoreLabel: "Commodore",
  filterCommodoreAria: "Filter trophies by commodore",
  filterCommodoreAll: "All Commodores",
  filterCommodoreClear: "Clear {name} filter",
  filterTheaterLabel: "Theater",
  filterTheaterAria: "Filter trophies by theater",
  filterTheaterAll: "All Theaters",
  filterResetAll: "Reset filters",

  // Headings
  headingObjectives: "Completed & Archived Objectives",
  headingPrs: "Pull Requests",
  headingEvidences: "Sealed Evidences",
  headingArtifacts: "External Artifacts",
  headingFollowups: "Open Follow-up Backlog",

  // Progressive pagination
  showingCount: "Showing {shown} of {total}",
  loadMoreBtn: "Show {count} more",
  loadMoreAria: "Show {count} more items in {section}",
  viewSectionTabBtn: "View in {section} tab",

  // Loading & empty states
  loadingHint: "Loading completed objectives and deliverables…",
  emptyAll: "No completed objectives or deliverables to showcase yet.",
  emptyFiltered: "No deliverables match the selected commodore or theater filter.",
  emptySearch: "No deliverables match '{query}'.",
  emptyPrs: "No pull requests to display.",
  emptyEvidences: "No sealed evidences to display.",
  emptyFollowups: "No open follow-ups awaiting action.",

  // Objective card
  objectiveArchived: "Archived",
  objectiveDone: "Done",
  objectivePrPill: "{count} PR",
  objectiveEvidencePill: "{count} Evidence",
  objectiveFollowupPill: "{count} Follow-up",
  objectiveRetroToggle: "Retrospective ({count})",
  objectiveRetroWell: "Went well",
  objectiveRetroShort: "Fell short",
  objectiveRetroBecause: "Because",
  objectiveRetroIfOnly: "Next time",
  actionWarpVillage: "Village",
  actionWarpVillageAria: "Warp to {name} village",
  actionDialogue: "Talk",
  actionDialogueAria: "Open dialogue with {name}",
  actionInspectObjective: "Inspect",
  actionInspectObjectiveAria: "Inspect objective {title}",
  actionOpenConsoleAria: "Open objective {title} in Console",
  actionOpenConsoleTitle: "Open in Console",
  actionMoreAria: "More actions for {title}",

  // PR card
  prStateMerged: "Merged",
  prStateOpen: "Open",
  prStateClosed: "Closed",
  prStateUnchecked: "Unchecked",
  prStateUnavailable: "Unavailable",
  prStateError: "Lookup error",
  prReasonGhUnavailable: "gh unavailable",
  prReasonAuthRequired: "Auth required",
  prReasonRateLimited: "Rate limited",
  prReasonTimeout: "Timed out",
  prReasonNetwork: "Network error",
  prReasonForbidden: "Forbidden",
  prReasonNotFound: "Not found",
  prReasonInvalidResponse: "Invalid response",
  prReasonLookupFailed: "Lookup failed",
  prStaleBadge: "Stale",
  prOpenExternal: "Open PR",
  prOpenExternalAria: "Open pull request {repo} #{number} in a new tab",

  // Evidence card & preview modal
  evidenceImageBadge: "Image",
  evidenceMarkdownBadge: "Markdown",
  evidenceFileBadge: "Report",
  evidenceOpenPreview: "Preview",
  evidenceOpenImageAria: "Expand screenshot {name}",
  evidenceOpenReportAria: "Preview report {name} in-world",
  previewImageDialogAria: "Expanded image preview for {name}",
  previewReportDialogAria: "In-world report preview for {name}",
  previewModeFormatted: "Formatted",
  previewModeRaw: "Raw",
  previewModeAria: "Switch report preview format",
  previewCloseAria: "Close preview",
  previewCloseBtn: "Close",
  previewOpenRawLink: "Open raw file",
  previewUnavailable: "In-world text preview is unavailable in this environment.",
  artifactOpenExternal: "Open link",
  artifactOpenExternalAria: "Open artifact link {label}",

  // Follow-up card
  followupImpactLabel: "User impact",
  followupEvidenceToggle: "Evidence & brief ({count})",
  followupEvidenceHide: "Hide evidence & brief",
  followupBriefLabel: "Follow-up objective brief",
  followupAdoptBtn: "Adopt as Objective",
  followupAdoptingBtn: "Creating…",
  followupAdoptAria: "Adopt follow-up {title} as an objective",
  followupAdoptedStatus: "Adopted · Follow-up objective created",
  followupOpenCreatedBtn: "Open new objective",
  followupOpenCreatedAria: "Open newly created follow-up objective",
  followupReviewOnBoardBtn: "Review on board",
  followupReviewOnBoardAria: "Review follow-up {title} on objective board",
  followupDiscardBtn: "Dismiss",
  followupDiscardingBtn: "Dismissing…",
  followupDiscardAria: "Dismiss follow-up {title}",
  followupDiscardedStatus: "Dismissed",
  followupActionFailed: "Action failed: {error}",
  followupUnknownError: "Unknown error",
};

export type TrophyTranslate = (
  key: TrophyMessageKey,
  params?: Readonly<Record<string, string | number>>,
) => string;

export function getTrophyHallT(locale: ConsoleLocale | undefined): TrophyTranslate {
  const dict: Readonly<Record<TrophyMessageKey, string>> = locale === "en" ? EN_MESSAGES : KO_MESSAGES;
  return (key, params) => {
    let text = dict[key];
    if (params) {
      for (const [k, v] of Object.entries(params)) {
        text = text.replaceAll(`{${k}}`, String(v));
      }
    }
    return text;
  };
}

const PR_UNAVAILABLE_ERROR_CODES: ReadonlySet<WorldDeliverablePrErrorCode> = new Set([
  "gh_unavailable",
  "auth_required",
  "rate_limited",
  "timeout",
  "network",
]);

export function classifyPrDisplayState(
  pr: Pick<WorldDeliverablePrItem, "state" | "errorCode">,
): WorldPrDisplayState {
  if (pr.state === "merged" || pr.state === "open" || pr.state === "closed" || pr.state === "unchecked") {
    return pr.state;
  }
  if (pr.errorCode && PR_UNAVAILABLE_ERROR_CODES.has(pr.errorCode)) {
    return "unavailable";
  }
  return "error";
}

export function getPrDisplayStateLabel(state: WorldPrDisplayState, t: TrophyTranslate): string {
  switch (state) {
    case "merged":
      return t("prStateMerged");
    case "open":
      return t("prStateOpen");
    case "closed":
      return t("prStateClosed");
    case "unavailable":
      return t("prStateUnavailable");
    case "error":
      return t("prStateError");
    default:
      return t("prStateUnchecked");
  }
}

export function getPrErrorReasonLabel(
  errorCode: WorldDeliverablePrErrorCode | null | undefined,
  t: TrophyTranslate,
): string | null {
  switch (errorCode) {
    case "gh_unavailable":
      return t("prReasonGhUnavailable");
    case "auth_required":
      return t("prReasonAuthRequired");
    case "rate_limited":
      return t("prReasonRateLimited");
    case "timeout":
      return t("prReasonTimeout");
    case "network":
      return t("prReasonNetwork");
    case "forbidden":
      return t("prReasonForbidden");
    case "not_found_or_forbidden":
      return t("prReasonNotFound");
    case "invalid_response":
      return t("prReasonInvalidResponse");
    case "lookup_failed":
      return t("prReasonLookupFailed");
    default:
      return null;
  }
}

export function formatPrBreakdown(counts: WorldPrBreakdownCounts, t: TrophyTranslate): string {
  const parts: string[] = [t("kpiPrBreakdown", { merged: counts.merged, open: counts.open })];
  if (counts.closed > 0) parts.push(t("kpiPrClosedPart", { count: counts.closed }));
  if (counts.unverified > 0) parts.push(t("kpiPrUnverifiedPart", { count: counts.unverified }));
  if (counts.error > 0) parts.push(t("kpiPrErrorPart", { count: counts.error }));
  return parts.join(" · ");
}

export function getSectionLabel(section: WorldTrophyHallSection, t: TrophyTranslate): string {
  switch (section) {
    case "prs":
      return t("sectionPrs");
    case "evidences":
      return t("sectionEvidences");
    case "followups":
      return t("sectionFollowups");
    default:
      return t("sectionAll");
  }
}
