import type { ConsoleLocale, Translate } from "@fleet-console/i18n";
import { createTranslator } from "@fleet-console/i18n/translate";

export const companionEn = {
  "companion.overlay.canvasAria": "Fleet Desktop Companion 3D Overlay",
  "companion.menu.aria": "Companion actions",
  "companion.menu.openChat": "Open chat",
  "companion.menu.openConsole": "Open in Console",
  "companion.rooms": "Desktop roundtables",
  "companion.roomMember": "Commodore",
  "companion.roomYou": "You",
  "companion.roomPhoto": "Photo",
  "companion.roomPaused": "Paused",
  "companion.roomJudging": "Discussing",
  "companion.menu.motionSubmenu": "Motion & behavior",
  "companion.menu.layoutSubmenu": "Layout & display",
  "companion.menu.motionSection": "Motion",
  "companion.menu.batterySaverActive": "Battery saver active",
  "companion.menu.motionCalm": "Calm",
  "companion.menu.motionLively": "Lively",
  "companion.menu.motionStill": "Still",
  "companion.menu.rangeSection": "Roam range",
  "companion.menu.rangeEdgeBand": "Edge stroll",
  "companion.menu.rangeFree": "Free roam",
  "companion.menu.rangePinned": "Pinned",
  "companion.menu.interactions": "Commodore interactions",
  "companion.menu.commandReactions": "Command event reactions",
  "companion.menu.stillOnBattery": "Still on battery",
  "companion.menu.hideOnFullScreen": "Hide over full-screen apps",
  "companion.menu.bottomSafeMargin": "Bottom input margin",
  "companion.menu.remoteIndicator": "Remote server indicator",
  "companion.menu.alwaysShowNametag": "Always show Commodore names",
  "companion.menu.displaySection": "Switch display",
  "companion.admiral": "Admiral",
  "companion.menu.hideAdmiral": "Hide Admiral",
  "companion.menu.showAdmiral": "Show Admiral again",
  "companion.menu.pinAdmiral": "Pin Admiral",
  "companion.menu.unpinAdmiral": "Unpin Admiral",
  "companion.menu.pinActor": "Pin this Commodore",
  "companion.menu.snooze": "Hide for now",
  "companion.menu.gatherToEdge": "Gather to edge",
  "companion.menu.resetPositions": "Reset positions",
  "companion.menu.stepAside": "Step aside",
} as const;

export type CompanionMessageKey = keyof typeof companionEn;

export const companionKo: Record<CompanionMessageKey, string> = {
  "companion.overlay.canvasAria": "Fleet 데스크톱 컴패니언 3D 오버레이",
  "companion.menu.aria": "컴패니언 메뉴",
  "companion.menu.openChat": "대화 열기",
  "companion.menu.openConsole": "콘솔에서 열기",
  "companion.rooms": "바탕화면 원탁",
  "companion.roomMember": "사령관",
  "companion.roomYou": "나",
  "companion.roomPhoto": "사진",
  "companion.roomPaused": "일시 정지",
  "companion.roomJudging": "판단 중",
  "companion.menu.motionSubmenu": "움직임·동작",
  "companion.menu.layoutSubmenu": "배치·표시",
  "companion.menu.motionSection": "움직임",
  "companion.menu.batterySaverActive": "배터리 절전 중",
  "companion.menu.motionCalm": "차분하게",
  "companion.menu.motionLively": "활발하게",
  "companion.menu.motionStill": "가만히",
  "companion.menu.rangeSection": "이동 범위",
  "companion.menu.rangeEdgeBand": "가장자리 산책",
  "companion.menu.rangeFree": "화면 자유 배회",
  "companion.menu.rangePinned": "현재 자리 고정",
  "companion.menu.interactions": "사령관끼리 상호작용",
  "companion.menu.commandReactions": "지휘 이벤트 반응",
  "companion.menu.stillOnBattery": "배터리 사용 시 가만히 전환",
  "companion.menu.hideOnFullScreen": "전체화면 앱 위에서 자동 숨기기",
  "companion.menu.bottomSafeMargin": "하단 입력줄 안전 여백",
  "companion.menu.remoteIndicator": "원격 서버 미세 표식",
  "companion.menu.alwaysShowNametag": "사령관 이름 항상 표시",
  "companion.menu.displaySection": "모니터 전환",
  "companion.admiral": "제독",
  "companion.menu.hideAdmiral": "제독 숨기기",
  "companion.menu.showAdmiral": "제독 다시 보이기",
  "companion.menu.pinAdmiral": "제독 자리 고정",
  "companion.menu.unpinAdmiral": "제독 자리 고정 해제",
  "companion.menu.pinActor": "이 사령관 자리 고정",
  "companion.menu.snooze": "잠시 숨기기",
  "companion.menu.gatherToEdge": "가장자리로 모으기",
  "companion.menu.resetPositions": "배치 초기화",
  "companion.menu.stepAside": "잠깐 비키기",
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
