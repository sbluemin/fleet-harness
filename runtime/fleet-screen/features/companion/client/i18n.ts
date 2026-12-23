import type { ConsoleLocale, Translate } from "@fleet-console/i18n";
import { createTranslator } from "@fleet-console/i18n/translate";

export const companionEn = {
  "companion.overlay.canvasAria": "Fleet Desktop Companion 3D Overlay",
  "companion.menu.aria": "Companion actions",
  "companion.menu.openChat": "Open chat",
  "companion.menu.openPlan": "Plan an operation",
  "companion.menu.openConsole": "Open in Console",
  "companion.menu.sizeSection": "Size",
  "companion.menu.sizeAuto": "Auto",
  "companion.menu.sizeAutoValue": "Auto ({size})",
  "companion.menu.sizeSmall": "Small",
  "companion.menu.sizeMedium": "Medium",
  "companion.menu.sizeLarge": "Large",
  "companion.menu.motionSection": "Motion",
  "companion.menu.batterySaverActive": "Battery saver active",
  "companion.menu.motionCalm": "Calm",
  "companion.menu.motionLively": "Lively",
  "companion.menu.motionStill": "Still",
  "companion.menu.stillOnBattery": "Stop on battery",
  "companion.menu.hideOnFullScreen": "Hide in full screen",
  "companion.menu.displaySection": "Switch display",
  "companion.admiral": "Admiral",
  "companion.reportReady": "Report ready",
  "companion.finished.done": "Done",
  "companion.finished.failed": "Failed",
  "companion.finished.openAria": "Open what finished most recently",
  "companion.notice.kind.approval": "Approval",
  "companion.notice.kind.ask": "Question",
  "companion.notice.kind.review": "Review",
  "companion.notice.kind.error": "Error",
  "companion.notice.computer": "Computer use request",
  "companion.notice.description": "Description change",
  "companion.notice.launch": "Ready to hand off",
  "companion.notice.failure": "Couldn't finish",
  "companion.notice.admiral": "Admiral needs your attention",
  "companion.notice.count": "{count}",
  "companion.notice.kindCount": "{kind} {count}",
  "companion.notice.heading": "{count} waiting",
  "companion.notice.more": "See {count} more →",
  "companion.notice.kindAria": "{kind}: {count} waiting. Open in chat",
  "companion.notice.splitAria": "{count} waiting, starting with {kind}. Open in chat",
  "companion.notice.moreAria": "{count} more waiting. Open in chat",
  "companion.menu.snooze": "Hide for now",
  "companion.menu.resetPosition": "Reset position",
} as const;

export type CompanionMessageKey = keyof typeof companionEn;

export const companionKo: Record<CompanionMessageKey, string> = {
  "companion.overlay.canvasAria": "Fleet 데스크톱 컴패니언 3D 오버레이",
  "companion.menu.aria": "컴패니언 메뉴",
  "companion.menu.openChat": "대화 열기",
  "companion.menu.openPlan": "작전 입안",
  "companion.menu.openConsole": "콘솔에서 열기",
  "companion.menu.sizeSection": "크기",
  "companion.menu.sizeAuto": "자동",
  "companion.menu.sizeAutoValue": "자동 ({size})",
  "companion.menu.sizeSmall": "작게",
  "companion.menu.sizeMedium": "보통",
  "companion.menu.sizeLarge": "크게",
  "companion.menu.motionSection": "움직임",
  "companion.menu.batterySaverActive": "배터리 절전 중",
  "companion.menu.motionCalm": "차분하게",
  "companion.menu.motionLively": "활발하게",
  "companion.menu.motionStill": "가만히",
  "companion.menu.stillOnBattery": "배터리 사용 시 멈춤",
  "companion.menu.hideOnFullScreen": "전체 화면에서 숨기기",
  "companion.menu.displaySection": "모니터 전환",
  "companion.admiral": "제독",
  "companion.reportReady": "보고 완료",
  "companion.finished.done": "완료",
  "companion.finished.failed": "실패",
  "companion.finished.openAria": "가장 최근에 끝난 작전 열기",
  "companion.notice.kind.approval": "승인",
  "companion.notice.kind.ask": "질문",
  "companion.notice.kind.review": "검토",
  "companion.notice.kind.error": "오류",
  "companion.notice.computer": "컴퓨터 사용 요청",
  "companion.notice.description": "사령관 설명 변경",
  "companion.notice.launch": "맡기기 승인",
  "companion.notice.failure": "일을 마치지 못함",
  "companion.notice.admiral": "제독이 확인을 기다려요",
  "companion.notice.count": "{count}건",
  "companion.notice.kindCount": "{kind} {count}",
  "companion.notice.heading": "제독 · 확인 필요 {count}건",
  "companion.notice.more": "외 {count}건 모두 보기 →",
  "companion.notice.kindAria": "{kind} {count}건, 채팅에서 열기",
  "companion.notice.splitAria": "{kind} 등 {count}건, 채팅에서 열기",
  "companion.notice.moreAria": "그 밖의 {count}건, 채팅에서 열기",
  "companion.menu.snooze": "잠시 숨기기",
  "companion.menu.resetPosition": "위치 초기화",
};

const COMPANION_MESSAGES: Record<ConsoleLocale, Record<CompanionMessageKey, string>> = {
  en: companionEn,
  ko: companionKo,
};

const translators: Record<ConsoleLocale, Translate<CompanionMessageKey>> = {
  en: createTranslator(COMPANION_MESSAGES, "en"),
  ko: createTranslator(COMPANION_MESSAGES, "ko"),
};

export function resolveCompanionLocale(locale: string | null | undefined): ConsoleLocale {
  return typeof locale === "string" && locale.toLowerCase().startsWith("ko") ? "ko" : "en";
}

export function getCompanionT(locale: string | null | undefined): Translate<CompanionMessageKey> {
  return translators[resolveCompanionLocale(locale)];
}
