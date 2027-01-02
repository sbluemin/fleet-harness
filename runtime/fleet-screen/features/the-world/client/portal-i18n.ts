import type { ConsoleLocale } from "@fleet-console/i18n";

import { usesAppleCommandKey } from "../../../core/client/src/runtime/keyboard-convention.js";
import type { WorldAssetsProblem } from "./world-assets.js";

export const WORLD_PORTAL_SHORTCUT = usesAppleCommandKey() ? "⌘⇧W" : "Ctrl+Shift+W";

/**
 * 더 월드 진입점(사이드바 버튼 · 지연 로드/오류 베일) 전용 경량 다국어 사전.
 *
 * 본체 사전(`i18n/index.ts`, ~131 KB)이 메인 번들로 유입되지 않도록 진입 전 UI에 필요한
 * 최소 키만 분리한다.
 */
export type TheWorldPortalKey =
  | "portal.label"
  | "portal.title"
  | "portal.aria"
  | "portal.resumeTitle"
  | "portal.resumeAria"
  | "portal.exitTitle"
  | "portal.exitAria"
  | "portal.restLabel"
  | "portal.restTitle"
  | "portal.restAria"
  | "portal.continueInVillage"
  | "stage.loadingTitle"
  | "stage.loadingLong"
  | "stage.downloading"
  | "stage.returnConsole"
  | "stage.errorTitle"
  | "stage.errorSub"
  | "stage.retry"
  | "stage.retryEco"
  | "stage.pausedTitle"
  | "stage.pausedSub"
  | "assets.errorTitle"
  | `assets.${WorldAssetsProblem}`;

const EN: Readonly<Record<TheWorldPortalKey, string>> = {
  "portal.label": "The World",
  "portal.title": `Enter The World (${WORLD_PORTAL_SHORTCUT})`,
  "portal.aria": "Enter The World",
  "portal.resumeTitle": `Return to The World (${WORLD_PORTAL_SHORTCUT})`,
  "portal.resumeAria": "Return to The World",
  "portal.exitTitle": `Switch to Console (${WORLD_PORTAL_SHORTCUT})`,
  "portal.exitAria": "Switch from The World to Fleet Console",
  "portal.restLabel": "Close The World completely",
  "portal.restTitle": "Close The World completely",
  "portal.restAria": "Close The World completely",
  "portal.continueInVillage": "Continue chat in this village",
  "stage.loadingTitle": "On the way to Starlight Meadow",
  "stage.loadingLong": "Taking a little longer",
  "stage.downloading": "Downloading The World",
  "stage.returnConsole": "Back to Console",
  "stage.errorTitle": "Could not open The World",
  "stage.errorSub": "It stopped while getting the graphics ready.\nIf opening it again does not help, try lower graphics.",
  "stage.retry": "Open again",
  "stage.retryEco": "Open with lower graphics",
  "stage.pausedTitle": "The World has paused",
  "stage.pausedSub": "The graphics stopped for a moment.\nIt carries on by itself, or you can open it again.",
  "assets.errorTitle": "Could not download The World",
  "assets.offline": "The files did not arrive because there is no internet.\nCheck your connection and open it again.",
  "assets.storage": "This computer could not save the files.\nCheck its free space and open it again.",
  "assets.release": "The files are not available right now.\nOpen it again in a little while.",
  "assets.outdated": "The Console on this computer is too old for The World.\nUpdate it and open it again.",
  "assets.unknown": "The Console did not answer.\nOpen it again in a little while.",
};

const KO: Readonly<Record<TheWorldPortalKey, string>> = {
  "portal.label": "더 월드",
  "portal.title": `더 월드로 들어가기 (${WORLD_PORTAL_SHORTCUT})`,
  "portal.aria": "더 월드로 들어가기",
  "portal.resumeTitle": `더 월드로 돌아가기 (${WORLD_PORTAL_SHORTCUT})`,
  "portal.resumeAria": "더 월드로 돌아가기",
  "portal.exitTitle": `콘솔로 전환하기 (${WORLD_PORTAL_SHORTCUT})`,
  "portal.exitAria": "더 월드에서 플릿 콘솔로 전환하기",
  "portal.restLabel": "월드 완전히 닫기",
  "portal.restTitle": "월드 완전히 닫기",
  "portal.restAria": "월드 완전히 닫기",
  "portal.continueInVillage": "이 마을에서 대화 이어가기",
  "stage.loadingTitle": "별빛 초원으로 가는 중",
  "stage.loadingLong": "조금 더 걸리고 있어요",
  "stage.downloading": "더 월드를 내려받는 중",
  "stage.returnConsole": "콘솔로 돌아가기",
  "stage.errorTitle": "더 월드를 열지 못했어요",
  "stage.errorSub": "그래픽을 준비하다 멈췄어요.\n다시 열어도 안 되면 그래픽을 낮춰 보세요.",
  "stage.retry": "다시 열기",
  "stage.retryEco": "그래픽 낮춰서 열기",
  "stage.pausedTitle": "더 월드가 잠시 멈췄어요",
  "stage.pausedSub": "그래픽이 잠깐 끊겼어요.\n기다리면 저절로 이어지고, 바로 다시 열 수도 있어요.",
  "assets.errorTitle": "더 월드를 내려받지 못했어요",
  "assets.offline": "인터넷이 끊겨 파일을 받지 못했어요.\n연결을 확인하고 다시 열어 주세요.",
  "assets.storage": "이 컴퓨터에 파일을 저장하지 못했어요.\n남은 공간을 확인하고 다시 열어 주세요.",
  "assets.release": "지금은 파일을 받을 수 없어요.\n잠시 뒤 다시 열어 주세요.",
  "assets.outdated": "이 컴퓨터의 콘솔이 오래되어 들어갈 수 없어요.\n콘솔을 업데이트하고 다시 열어 주세요.",
  "assets.unknown": "콘솔이 응답하지 않았어요.\n잠시 뒤 다시 열어 주세요.",
};

export function getPortalT(locale: ConsoleLocale | undefined): (key: TheWorldPortalKey) => string {
  const dict = locale === "en" ? EN : KO;
  return (key) => dict[key];
}
