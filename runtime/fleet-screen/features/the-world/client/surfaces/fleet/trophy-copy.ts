import type { ConsoleLocale } from "@fleet-console/i18n";

import type {
  WorldDeliverablePrErrorCode,
  WorldDeliverablePrItem,
} from "../../../shared/world-types.js";

export type WorldPrDisplayState =
  | "merged"
  | "open"
  | "closed"
  | "unchecked"
  | "unavailable"
  | "error";

type TrophyMessageMap = Readonly<Record<string, string>>;

const KO_MESSAGES = {
  // Section tabs
  sectionTabsAria: "전과 종류",
  sectionAll: "모두",
  sectionPrs: "PR",
  sectionEvidences: "결과물",
  sectionFollowups: "이어서 할 일",

  // Search
  searchPlaceholder: "끝낸 목표 찾기",

  // Headings
  headingArtifacts: "링크",
  headingFollowupBatches: "이어서 시작한 목표",

  // Show more
  loadMoreBtn: "{count}개 더 보기",

  // Loading & empty states
  loadingHint: "전과를 불러오고 있어요",
  emptyAll: "아직 끝낸 목표가 없어요.",
  emptyPrs: "아직 올린 PR이 없어요.",
  emptyEvidences: "아직 남긴 결과물이 없어요.",
  emptyFollowups: "이어서 할 일이 없어요.",

  // Objective card
  objectiveArchived: "보관함",
  objectivePrPill: "PR {count}개",
  objectiveEvidencePill: "결과물 {count}개",
  objectiveFollowupPill: "이어서 할 일 {count}개",
  actionWarpVillageAria: "{name} 마을로 이동",
  actionDialogueAria: "{name} 대화 열기",
  actionInspectObjectiveAria: "{title} 콘솔 목표 화면에서 보기 (닫으면 월드로 복귀)",
  actionOpenConsoleAria: "{title} 콘솔로 이동해 머무르기 (닫아도 월드로 돌아오지 않음)",
  actionMoreAria: "{title} 더 보기",

  // PR card
  prStateMerged: "합쳐짐",
  prStateOpen: "열림",
  prStateClosed: "닫힘",
  prStateUnchecked: "아직 안 봄",
  prStateUnavailable: "확인 못 함",
  prStateError: "오류",
  prReasonGhUnavailable: "이 컴퓨터에 GitHub 도구가 없어요",
  prReasonAuthRequired: "GitHub에 로그인해야 해요",
  prReasonRateLimited: "GitHub이 잠시 막았어요",
  prReasonTimeout: "GitHub이 늦게 답해요",
  prReasonNetwork: "인터넷에 연결되지 않았어요",
  prReasonForbidden: "볼 권한이 없어요",
  prReasonNotFound: "PR을 찾지 못했어요",
  prReasonInvalidResponse: "GitHub의 답을 읽지 못했어요",
  prReasonLookupFailed: "PR을 확인하지 못했어요",
  prStaleBadge: "조금 전에 본 상태예요",
  prOpenExternalAria: "{repo} #{number} PR을 새 탭에서 열기",

  // Evidence card & preview modal
  evidenceOpenImageAria: "{name} 그림 크게 보기",
  evidenceOpenReportAria: "{name} 미리 보기",
  previewImageDialogAria: "{name} 그림",
  previewReportDialogAria: "{name} 미리 보기",
  previewModeFormatted: "보기 좋게",
  previewModeRaw: "원문",
  previewModeAria: "보는 방법",
  previewCloseAria: "미리보기 닫기",
  previewOpenRawLink: "파일 열기",
  previewUnavailable: "미리보기를 열 수 없어요.",
  artifactOpenExternalAria: "{label} 링크 열기",

  // Follow-up card
  followupImpactLabel: "좋아지는 점",
  followupSummaryLabel: "내용",
  followupEvidenceLabel: "근거",
  followupBriefLabel: "할 일",
  followupAdoptBtn: "시작하기",
  followupAdoptingBtn: "시작하는 중",
  followupAdoptAria: "{title} 시작하기",
  followupReviewOnBoardBtn: "살펴보기",
  followupReviewOnBoardAria: "{title} 살펴보기",
  followupActionFailed: "하지 못했어요: {error}",
  followupUnknownError: "까닭을 알 수 없어요",
} as const satisfies TrophyMessageMap;

export type TrophyMessageKey = keyof typeof KO_MESSAGES;

const EN_MESSAGES: Readonly<Record<TrophyMessageKey, string>> = {
  // Section tabs
  sectionTabsAria: "Kinds of results",
  sectionAll: "All",
  sectionPrs: "PRs",
  sectionEvidences: "Files",
  sectionFollowups: "Next steps",

  // Search
  searchPlaceholder: "Find finished goals",

  // Headings
  headingArtifacts: "Links",
  headingFollowupBatches: "Goals started from here",

  // Show more
  loadMoreBtn: "Show {count} more",

  // Loading & empty states
  loadingHint: "Loading results",
  emptyAll: "No finished goals yet.",
  emptyPrs: "No PRs yet.",
  emptyEvidences: "No files yet.",
  emptyFollowups: "No next steps.",

  // Objective card
  objectiveArchived: "Archived",
  objectivePrPill: "PR {count}",
  objectiveEvidencePill: "files {count}",
  objectiveFollowupPill: "next steps {count}",
  actionWarpVillageAria: "Warp to {name} village",
  actionDialogueAria: "Open dialogue with {name}",
  actionInspectObjectiveAria: "View objective {title} in Console (returns to The World on close)",
  actionOpenConsoleAria: "Switch to Console for {title} and stay there (closing will not return to The World)",
  actionMoreAria: "More for {title}",

  // PR card
  prStateMerged: "Merged",
  prStateOpen: "Open",
  prStateClosed: "Closed",
  prStateUnchecked: "Not checked",
  prStateUnavailable: "Can’t check",
  prStateError: "Error",
  prReasonGhUnavailable: "GitHub tool not installed",
  prReasonAuthRequired: "Auth required",
  prReasonRateLimited: "Rate limited",
  prReasonTimeout: "Timed out",
  prReasonNetwork: "Network error",
  prReasonForbidden: "Forbidden",
  prReasonNotFound: "Not found",
  prReasonInvalidResponse: "Invalid response",
  prReasonLookupFailed: "Lookup failed",
  prStaleBadge: "Checked a while ago",
  prOpenExternalAria: "Open pull request {repo} #{number} in a new tab",

  // Evidence card & preview modal
  evidenceOpenImageAria: "Enlarge {name}",
  evidenceOpenReportAria: "Preview report {name}",
  previewImageDialogAria: "Expanded image preview for {name}",
  previewReportDialogAria: "Report preview for {name}",
  previewModeFormatted: "Formatted",
  previewModeRaw: "Raw",
  previewModeAria: "View as",
  previewCloseAria: "Close preview",
  previewOpenRawLink: "Open file",
  previewUnavailable: "Couldn’t open the preview.",
  artifactOpenExternalAria: "Open link {label}",

  // Follow-up card
  followupImpactLabel: "What gets better",
  followupSummaryLabel: "Summary",
  followupEvidenceLabel: "Evidence",
  followupBriefLabel: "What to do",
  followupAdoptBtn: "Start",
  followupAdoptingBtn: "Starting",
  followupAdoptAria: "Start {title}",
  followupReviewOnBoardBtn: "Take a look",
  followupReviewOnBoardAria: "Look at {title}",
  followupActionFailed: "That didn’t work: {error}",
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
