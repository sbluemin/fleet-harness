import "@xterm/xterm/css/xterm.css";

import { FitAddon } from "@xterm/addon-fit";
import { SearchAddon } from "@xterm/addon-search";
import { Unicode11Addon } from "@xterm/addon-unicode11";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { WebglAddon } from "@xterm/addon-webgl";
import { Terminal as XtermTerminal, type ITheme } from "@xterm/xterm";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";

import { MobileTerminalKeyBar, NO_LATCHED_MODIFIERS, TerminalConfirmRow, TerminalKeyBar, type TerminalKeyBarModifiers } from "./terminal-key-bar.js";
import { applyTerminalModifiers, terminalKeySequence, type TerminalKeyId } from "./terminal-key-sequences.js";
import { createImeShiftEnterHandler } from "./ime-shift-enter.js";
import { createTerminalAlternateScreenController } from "./terminal-alternate-screen.js";
import { createTerminalConnection, type TerminalConnection, type TerminalConnectionStatus, type TerminalGridSize } from "./terminal-connection.js";
import { bindTerminalHumanInputDomListeners, createTerminalHumanInputGate, type TerminalHumanInputGate } from "./terminal-human-input.js";
import { describeTerminalFailure } from "./terminal-failure.js";
import { createTerminalCopyOnSelect } from "./terminal-copy-on-select.js";
import { createTerminalOsc52Clipboard } from "./terminal-osc52-clipboard.js";
import { createTerminalLinkHandler, createTerminalLinkRoute, TERMINAL_OPTIONS } from "./terminal-options.js";
import { createWrappedLinkProvider } from "./terminal-wrapped-links.js";
import { createFileLinkProvider, type TerminalFileLinkOutcome, type TerminalFileLinks } from "./terminal-file-links.js";
import { isTerminalSearchShortcut, TerminalSearchBar } from "./terminal-search-bar.js";
import { dispatchSyntheticTerminalWheel } from "./terminal-synthetic-wheel.js";
import { createTerminalTouchGestures } from "./terminal-touch-gestures.js";
import { createXtermGestureOriginGuard } from "./terminal-xterm-gesture-origin.js";
import { FailureNotice } from "../../components/failure-notice.js";
import type { ConsoleLocale } from "@fleet-console/i18n";
import { usesAppleCommandKey, usesWindowsSelectionCopy } from "../../../../../core/client/src/runtime/keyboard-convention.js";
import { useOptionalActiveServerStore } from "../../../../../core/client/src/runtime/screen-context.js";
import { MOBILE_SCHEME_ATTRIBUTES, readMobileScheme, type MobileScheme } from "../../../../settings/shared/mobile-scheme.js";

import { getT } from "../../agent/i18n/index.js";
import { terminalInactiveFlushMs, useTerminalPrefs } from "./terminal-preferences.js";
import { createTerminalScrollFollow, type TerminalScrollFollowController } from "./terminal-scroll-follow.js";
import { readTerminalViewPosition, saveTerminalViewPosition, type TerminalViewPosition } from "../../objective-view-state.js";
import { createTerminalStatusDetailReporter, type TerminalStatusDetailReporter } from "./status-detail.js";
import { createWindowsSelectionCopyHandler } from "./windows-selection-copy.js";
import { waitForTerminalFallbackFonts } from "./terminal-fallback-fonts.js";
import "./terminal-key-bar.css";

type TerminalThemeId = "dark" | "light";
/* 모바일 배치에서는 Console 테마 id가 아니라 모바일 색상 모드가 터미널 팔레트를 정한다 — 루트 토큰이
   모바일 팔레트로 바뀌었는데 ANSI·대비 하한만 데스크톱 id를 따르면 밝은 바탕에 다크용 색이 깔린다. */
type TerminalPaletteId = TerminalThemeId | "mobile-dark" | "mobile-light";

export interface TerminalSurfaceProps {
  readonly objectiveId: string;
  /** 계약 7.2 터미널 소켓 열기 필드(`cli?`, `commodoreId?`, `theaterId?`). */
  readonly ticketFields?: Readonly<Record<string, string>>;
  /** 독립 Shell은 terminal tint를, Objective 안의 Agent는 panel tint를 기준으로 투명 RGB floor를 만든다. */
  readonly surface?: "panel" | "shell";
  readonly theme?: TerminalThemeId;
  /**
   * 모바일 Objective 화면의 본문인가(호스트가 막대를 그리는 화면). 그러면 키 줄이 포인터 종류와 무관하게
   * 서고 모바일 문법(한 줄 가로 밀기 + 키보드 원, impl-spec S-30)으로 그려진다.
   */
  readonly mobile?: boolean;
  /** 터미널 프롬프트가 사람의 답을 기다리는 중 — 모바일 키 줄 위에 CLI 확인 줄을 세운다(D26). */
  readonly awaitingConfirm?: boolean;
  /**
   * 모바일 독 맨 위에 흐름대로 쌓을 것(허용 요청 카드 등). 독 밖에 떠 있으면 확인 줄·키 줄을 덮는다 —
   * 독 안에서 [이것] → [CLI 확인 줄] → [키 줄] 순서로 세로로 쌓는다(FD-07).
   */
  readonly mobileDockTop?: ReactNode;
  /**
   * PTY가 끝났다. 그 순간의 화면을 흐린 글자로 옮긴 전사본을 함께 준다 — 같은 자리에 새 셸을 다시 붙이는
   * 표면(Shell 재시작)이 앞 화면을 이어 보여 줄 수 있게 한다. 쓰지 않는 표면은 무시하면 된다.
   */
  readonly onExit?: (exit: TerminalExitInfo) => void;
  /**
   * Console이 이 터미널을 붙이지 못해(`terminal_unavailable` — 띄우기 실패 등) 재연결을 그만뒀다. 이 표면은 같은 연결로
   * 다시 시도하지 않는다. 다시 띄울 수 있는 표면(독립 CLI)만 받아 새 표면을 붙인다 — 생략하면 지금처럼 닫힌 화면에 남는다.
   */
  readonly onUnavailable?: () => void;
  /**
   * 마운트할 때 첫 재생보다 먼저 쓸 앞 셸의 흔적. 같은 페인에서 셸을 갈아 끼운 경우에만 넘긴다 —
   * 흐린 앞 화면과 "새 Shell" 구분선이 새 셸의 출력 위에 선다(K-10).
   */
  readonly carryOver?: TerminalCarryOver;
  // 이 터미널이 활성(선택)으로 전환될 때 마우스 클릭 없이 키보드 포커스를 잡아준다(Map 검색 이동 등).
  readonly active?: boolean;
  /**
   * 본문이 화면에 서 있는지(주차되지 않았는지) — 생략하면 보인다고 본다.
   */
  readonly visible?: boolean;
  readonly keyboardFocusRequestId?: number;
  /**
   * 다시 활성이 될 때(또는 새 키보드 요청에) 보던 스크롤 위치를 그대로 둔다. 생략하면 기존대로 바닥 추적을 재개한다 —
   * Objective 를 다시 고르는 것은 "지금을 보러 왔다"는 뜻이기 때문이다. 같은 화면을 숨겼다 다시 여는 표면(독립 CLI)만
   * 켠다: 그 표면에서 다시 연다는 것은 보던 자리로 돌아온다는 뜻이다. 입력하면 xterm 이 평소대로 바닥으로 내린다.
   */
  readonly keepScrollOnActivate?: boolean;
  // 맵 캔버스의 줌 배율(viewport.zoom). 캔버스 외 셸 패널 사용처는 기본 1.
  // 캔버스가 부모에 transform:scale(zoom)을 걸면 xterm의 마우스 셀 좌표 계산이 scale을 보정하지 못해
  // zoom≠1에서 커서/선택 위치가 어긋난다(분자=scale 반영 화면거리, 분모=scale 미반영 cellWidth). 이를
  // 터미널 마운트 단의 역스케일(scale(1/zoom)) + fontSize×zoom으로 net scale=1을 만들어 좌표를 정정한다.
  readonly zoom?: number;
  readonly onStatusDetail?: (detail: string) => void;
  readonly onCellWidth?: (width: number) => void;
  /**
   * 본문의 http(s) 링크를 눌렀을 때 — OSC 8 하이퍼링크든 출력에서 찾아낸 맨 URL이든 — 이 표면 대신
   * 열 곳을 정하는 쪽. 그 링크를 맡았으면 true를 돌려준다. 넘기지 않은 표면(전역 Shell)과 맡지 않은
   * 링크는 확인을 받은 뒤 새 창으로 연다.
   */
  readonly onOpenLink?: (url: string, at: { readonly x: number; readonly y: number }) => boolean;
  /**
   * 수정키·중간 클릭 손짓의 직접 열기 — 카드를 세우지 않는다. 열었으면 true,
   * 못 열면(false) 확인 뒤 새 창으로 여는 기본 경로로 떨어진다.
   */
  readonly onOpenLinkDirect?: (url: string, event: MouseEvent) => boolean;
  /**
   * 앱이 스스로 줄을 바꿔 그린 긴 URL을 이을 때의 원문 확인 — 화면에서 이어 붙인 글을 받아 그 안에
   * 들어 있는 원문 주소(예: 그 세션 transcript에 적힌 것)를 돌려준다. 넘기면 원문과 정확히 같은
   * 조각만 전체 주소 한 링크로 세운다. 넘기지 않은 표면은 맨 URL 탐지만 쓴다.
   */
  readonly knownLinks?: (text: string) => Promise<readonly string[]>;
  /** 관전 배지 문구용. 넘기지 않으면 영어로 떨어진다 — 배지 외의 동작에는 영향이 없다. */
  readonly locale?: ConsoleLocale;
  /**
   * 출력의 파일 경로(`src/a.ts:10:9` 등)를 ⌘/Ctrl+클릭으로 여는 곳. 넘기지 않으면 경로 링크를 세우지
   * 않는다. 맨 URL 링크보다 먼저 등록된다.
   */
  readonly fileLinks?: TerminalFileLinks;
}

interface TerminalOutputScheduler {
  readonly write: (data: Uint8Array) => void;
  readonly drain: (callback: () => void) => void;
  readonly setActive: (active: boolean) => void;
  readonly setInactiveFlushMs: (inactiveFlushMs: number) => void;
  readonly dispose: () => void;
}

const RESIZE_DEBOUNCE_MS = 80;
const ACTIVE_OUTPUT_FLUSH_MS = 16;
const MAX_BUFFERED_OUTPUT_BYTES = 1024 * 1024;
// 줌 보간(rAF tween)이 멈춘 뒤 보정을 1회만 적용하기 위한 디바운스. zoom prop은 보간 중 매 프레임 바뀌므로,
// 마지막 변경 후 이 시간이 지나야(=settle) counter-scale/fontSize/fit을 적용한다. 보간 중에는 부모 transform에
// 맡겨 글자가 부드럽게 확대/축소되고, atlas 재생성을 제스처당 1회로 묶어 WebGL 비용을 억제한다.
const ZOOM_SETTLE_MS = 120;

// 다크 테마의 brightBlack(SGR 90 — tsc 오류 코드, zsh 자동 제안, git 해시·날짜)은 대비 보정(mCR=1)을
// 받지 않으므로 팔레트 자체가 배경 대비 4.5:1 안팎을 보장한다(실측 배경 기준 4.7~4.9).
// 명도는 전경색보다 충분히 낮게 둬 일반 출력과의 위계(회색)를 유지한다.
// 이 값을 UI 헤어라인 토큰(--ink-rim)에 다시 묶으면 1.3:1로 퇴행한다.
const DARK_TERMINAL_THEME: ITheme = {
  background: "oklch(16.5% 0.016 245)",
  foreground: "oklch(94% 0.008 90)",
  cursor: "oklch(77% 0.085 200)",
  selectionBackground: "oklch(80% 0.085 78 / 13%)",
  black: "oklch(13% 0.014 245)",
  brightBlack: "oklch(60% 0.018 245)",
  red: "oklch(68% 0.13 25)",
  green: "oklch(76% 0.11 160)",
  yellow: "oklch(75% 0.08 90)",
  blue: "oklch(77% 0.085 200)",
  magenta: "oklch(70% 0.012 245)",
  cyan: "oklch(77% 0.085 200)",
  white: "oklch(94% 0.008 90)",
  brightRed: "oklch(68% 0.13 25)",
  brightGreen: "oklch(76% 0.11 160)",
  brightYellow: "oklch(80% 0.085 78)",
  brightBlue: "oklch(77% 0.085 200)",
  brightMagenta: "oklch(70% 0.012 245)",
  brightCyan: "oklch(77% 0.085 200)",
  brightWhite: "oklch(94% 0.008 90)",
};

// 라이트 터미널의 bright 계열은 밝히지 않고 더 진하게(L −5%p, C +0.02) 간다 — 밝은 배경에서 '밝은' ANSI는 판독 불능이기 때문.
// 단 brightWhite는 예외로 배경보다 밝게 유지한다(SGR 107 블록이 종이보다 희어야 극성이 산다).
// 라이트 배경은 화면 최명면이어야 한다: 테마의 --surface-panel(#ffffff)과 같고, 대화 바탕(#fcfcfc)보다 밝다.
// 작업면이 크롬보다 어두워지면 시선이 크롬으로 끌리는 극성 역전이 재발한다(다크는 반대 방향으로 동일 원칙).
// 종이·잉크·흑백 rung은 라이트 테마의 무채색 대기(채도 0)를 따른다. 유채 ANSI 6색은 CLI 콘텐츠의
// 의미색이므로 그대로 둔다(cursor=aurora·selection=brass 채널 역할도 불변).
const LIGHT_TERMINAL_THEME: ITheme = {
  background: "oklch(100% 0 0)",
  foreground: "oklch(22.6% 0 0)",
  cursor: "oklch(50% 0.1 210)",
  selectionBackground: "oklch(56% 0.125 82 / 20%)",
  black: "oklch(25% 0 0)",
  brightBlack: "oklch(46% 0 0)",
  red: "oklch(52% 0.16 25)",
  green: "oklch(50% 0.12 160)",
  yellow: "oklch(55% 0.11 82)",
  blue: "oklch(50% 0.1 250)",
  magenta: "oklch(51% 0.1 318)",
  cyan: "oklch(50% 0.1 210)",
  white: "oklch(89% 0 0)",
  brightRed: "oklch(47% 0.18 25)",
  brightGreen: "oklch(45% 0.14 160)",
  brightYellow: "oklch(49% 0.13 80)",
  brightBlue: "oklch(45% 0.11 250)",
  brightMagenta: "oklch(46% 0.12 318)",
  brightCyan: "oklch(45% 0.11 210)",
  brightWhite: "oklch(99.3% 0 0)",
};

/* 모바일 팔레트의 ANSI — 크롬과 같은 따뜻한 중성 회색 위에 신호와 같은 색상각을 쓴다. 커서·선택은
   신호 채널을 빌리지 않는 무채색이다. 배경 리터럴은 jsdom 폴백이고 실제 배경은 루트의
   --glass-tint-terminal(= --m-term-bg) 계산값이다. 다크는 화면 bg와 같은 값이라 상단 막대·키 줄과
   한 면으로 이어진다. brightBlack(4.5:1)이 다크 대비 보정(mCR=1) 없이 판독 하한을 지킨다. */
const MOBILE_DARK_TERMINAL_THEME: ITheme = {
  background: "#151515",
  foreground: "#e9e7e0",
  cursor: "#f9f9f7",
  selectionBackground: "rgb(249 249 247 / 18%)",
  black: "#2b2b29",
  brightBlack: "#7e7c74",
  red: "#e66767",
  green: "#74c99a",
  yellow: "#d9b46a",
  blue: "#7ea8e0",
  magenta: "#c69ad9",
  cyan: "#6fc6d6",
  white: "#c9c7bf",
  brightRed: "#f08c86",
  brightGreen: "#98dcb5",
  brightYellow: "#ecca8c",
  brightBlue: "#a0c1ee",
  brightMagenta: "#dab8e9",
  brightCyan: "#95dae6",
  brightWhite: "#f9f9f7",
};

/* 모바일 라이트도 데스크톱 라이트와 같은 이유로 bright 칸을 더 진하게 잡고 white를 회색으로 둔다(밝은 바탕의 흰
   글자 소멸 방지). 모든 칸이 4.5:1을 넘지만 agent CLI가 찍는 다크용 truecolor 때문에 대비 하한은
   켠다(LIGHT_TERMINAL_THEMES). */
const MOBILE_LIGHT_TERMINAL_THEME: ITheme = {
  background: "#fbfaf7",
  foreground: "#1b1b19",
  cursor: "#1b1b19",
  selectionBackground: "rgb(27 27 25 / 14%)",
  black: "#1b1b19",
  brightBlack: "#64625b",
  red: "#b8352f",
  green: "#1a7a4b",
  yellow: "#8f6512",
  blue: "#2d5fa6",
  magenta: "#86409c",
  cyan: "#0f7487",
  white: "#706e66",
  brightRed: "#9e2a25",
  brightGreen: "#14663e",
  brightYellow: "#77530c",
  brightBlue: "#234f8e",
  brightMagenta: "#723386",
  brightCyan: "#0b6273",
  brightWhite: "#45443f",
};

/* 라이트 터미널은 agent CLI가 직접 찍는 다크용 truecolor(회색 #999/#ccc, 연한 액센트)가 팔레트
   재매핑 밖에서 1.3~2.5:1로 붕괴한다. xterm minimumContrastRatio(4.5)는 WebGL·DOM 렌더러 모두에서
   truecolor를 포함한 전경색을 hue를 보존하며 바닥 대비까지 어둡게 보정하고 box-drawing 글리프는
   제외한다. 한계: dim(SGR 2) 셀은 dim 적용 "전" 색으로 floor/2를 판정한 뒤 알파 0.5를 곱하므로
   색상 dim은 보정을 받지 못한다 — dim 개선은 별도 트랙. 다크 테마는 1(off) 유지. */
const LIGHT_TERMINAL_THEMES: ReadonlySet<TerminalPaletteId> = new Set(["light", "mobile-light"]);
const LIGHT_MINIMUM_CONTRAST_RATIO = 4.5;

function terminalContrastFloorFor(theme: TerminalPaletteId): number {
  return LIGHT_TERMINAL_THEMES.has(theme) ? LIGHT_MINIMUM_CONTRAST_RATIO : 1;
}

function terminalPolarityFor(theme: TerminalPaletteId): "light" | "dark" {
  return LIGHT_TERMINAL_THEMES.has(theme) ? "light" : "dark";
}

function terminalPaletteFor(theme: TerminalThemeId, mobileScheme: MobileScheme | null): TerminalPaletteId {
  return mobileScheme === null ? theme : `mobile-${mobileScheme}`;
}

export interface TerminalExitInfo {
  /** 끝난 셸의 화면을 흐린 글자로 다시 쓰는 바이트열(화면 초기화 없음). */
  readonly transcript: string;
  /** 그 화면의 열 수. 전사본의 어느 행도 이보다 길지 않다. */
  readonly cols: number;
}

export interface TerminalCarryOver {
  readonly transcript: string;
  readonly reason: "replaced" | "consoleRestarted";
  /** 전사본이 쓰였던 폭. 새 표면이 이 폭에 닿기 전에 쓰면 긴 행이 잘린다. */
  readonly cols?: number;
}

export function TerminalSurface({ objectiveId, ticketFields, surface = "panel", theme = "dark", mobile = false, awaitingConfirm = false, mobileDockTop, onExit, onUnavailable, carryOver, active, visible = true, keyboardFocusRequestId, keepScrollOnActivate = false, zoom = 1, onStatusDetail, onOpenLink, onOpenLinkDirect, knownLinks, locale, onCellWidth, fileLinks }: TerminalSurfaceProps) {
  // 티켓 필드는 발급 순간에만 읽힌다 — 값이 바뀌었다고 살아 있는 PTY를 다시 붙이면
  // 사용자가 치던 셸이 끊긴다. 그래서 effect 의존성이 아니라 ref로 나른다.
  const ticketFieldsRef = useRef(ticketFields);
  ticketFieldsRef.current = ticketFields;
  // 모바일 팔레트가 서 있으면 그 극성이 팔레트를 정한다. 루트 속성 변이를 구독해 열린 터미널도
  // 리로드 없이 ANSI·대비 하한·배경을 다시 받는다(아래 테마 적용 effect가 이 값에 걸려 있다).
  const [mobileScheme, setMobileScheme] = useState<MobileScheme | null>(() => readMobileScheme());
  const activeTheme = terminalPaletteFor(theme, mobileScheme);
  const { renderer: terminalRenderer, inactiveFlush: terminalInactiveFlush, font: terminalFontSettings, scrollback: terminalScrollback, copyOnSelect: terminalCopyOnSelect } = useTerminalPrefs();
  const copyOnSelectRef = useRef(terminalCopyOnSelect);
  copyOnSelectRef.current = terminalCopyOnSelect;
  const fileLinksRef = useRef(fileLinks);
  fileLinksRef.current = fileLinks;
  const searchAddonRef = useRef<SearchAddon | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [linkNotice, setLinkNotice] = useState<string | null>(null);
  const inactiveFlushMs = terminalInactiveFlushMs(terminalInactiveFlush);
  const t = getT(locale);
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const canvasBoxRef = useRef<HTMLDivElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const terminalRef = useRef<XtermTerminal | null>(null);
  const connectionRef = useRef<TerminalConnection | null>(null);
  const webglAddonRef = useRef<WebglAddon | null>(null);
  // WebGL 상한(terminal-webgl-budget) 제거 후: 터미널이 하나뿐이라 슬롯 배분이 필요 없다.
  // 설정이 WebGL을 원하면 붙이고, GPU 컨텍스트를 잃으면 DOM 렌더러로 떨어졌다가 사용자가 다시
  // 손대면(active·visible·키보드 요청) 다시 붙인다. DOM 설정(wanted 분기)과 손실 폴백은 유지된다.
  const webglWanted = terminalRenderer === "webgl";
  const [webglLost, setWebglLost] = useState(false);
  const granted = webglWanted && !webglLost;
  const onWebglLost = useCallback(() => setWebglLost(true), []);
  const onWebglLostRef = useRef(onWebglLost);
  onWebglLostRef.current = onWebglLost;
  useEffect(() => {
    setWebglLost(false);
  }, [active, visible, keyboardFocusRequestId, webglWanted]);
  const activeServer = useOptionalActiveServerStore();
  const outputSchedulerRef = useRef<TerminalOutputScheduler | null>(null);
  const humanInputGateRef = useRef<TerminalHumanInputGate | null>(null);
  const statusDetailReporterRef = useRef<TerminalStatusDetailReporter | null>(null);
  const scrollFollowRef = useRef<TerminalScrollFollowController | null>(null);
  const restoredPositionRef = useRef<TerminalViewPosition | undefined>(surface === "panel" ? readTerminalViewPosition(objectiveId, activeServer ?? undefined) : undefined);
  const previousFocusRef = useRef({ active, keyboardFocusRequestId });
  // 줌 보정 effect에서 fit()을 재호출하기 위해 마운트 effect의 지역 FitAddon을 ref로 끌어올린다.
  const fitAddonRef = useRef<FitAddon | null>(null);
  // ResizeObserver와 zoom/font 보정이 같은 settle 큐를 쓴다. geometry 전환 중 zoom effect가 별도
  // fit을 먼저 실행하면 전환 끝의 observer fit까지 두 번 PTY resize/full refresh가 나가므로,
  // refresh 필요 여부만 OR해 마지막 geometry 알림 뒤 한 번에 처리한다.
  const scheduleFitAndResizeRef = useRef<((refresh?: boolean) => void) | null>(null);
  const fitAndResizeRef = useRef<((refresh?: boolean) => void) | null>(null);
  const cellSizeRef = useRef<{ readonly width: number; readonly height: number } | null>(null);
  // 실제 보정에 반영된 줌(=settle된 zoom). zoom prop은 보간 중 매 프레임 바뀌므로 디바운스로 이 값에 수렴시킨다.
  // 초기값을 zoom으로 두어 이미 확대된 패널이 마운트될 때 첫 렌더부터 올바른 스타일을 갖게 한다.
  const [appliedZoom, setAppliedZoom] = useState(zoom);
  const appliedZoomRef = useRef(appliedZoom);
  appliedZoomRef.current = appliedZoom;
  // 터치도 사용자가 설정한 글꼴 크기에서 시작한다. 핀치 배율은 이 표면에만 적용하며
  // 서버 설정을 덮어쓰거나 다른 터미널의 크기를 바꾸지 않는다.
  const [touchFontScale, setTouchFontScale] = useState(1);
  const touchFontScaleRef = useRef(touchFontScale);
  touchFontScaleRef.current = touchFontScale;
  // A touch keyboard has no Escape, no arrows, and no Ctrl, so the surface carries them itself.
  // The check is read once at mount: a device does not grow a keyboard mid-session, and re-reading
  // it every render would flip the bar in and out under a hybrid's changing pointer.
  const [touchKeyBar] = useState(prefersTouchTerminal);
  const keyBarVisible = touchKeyBar || mobile;
  // 모바일 키 줄의 Ctrl 고정(무장에서 한 번 더 누름) — 고정 동안은 키를 보내도 Ctrl이 풀리지 않는다.
  const [ctrlLocked, setCtrlLocked] = useState(false);
  const ctrlLockedRef = useRef(ctrlLocked);
  ctrlLockedRef.current = ctrlLocked;
  const [keyPanelOpen, setKeyPanelOpen] = useState(false);
  const keyPanelOpenRef = useRef(keyPanelOpen);
  keyPanelOpenRef.current = keyPanelOpen;
  // Ctrl and Alt latch rather than being held — a finger cannot press two keys at once — so they
  // arm the next key and release on it, wherever that key comes from.
  const [latchedModifiers, setLatchedModifiers] = useState<TerminalKeyBarModifiers>(NO_LATCHED_MODIFIERS);
  const latchedModifiersRef = useRef(latchedModifiers);
  latchedModifiersRef.current = latchedModifiers;
  // onExit는 매 렌더 새 함수일 수 있으므로 ref로 고정해 connection effect의 의존성에서 제외한다.
  const onExitRef = useRef(onExit);
  onExitRef.current = onExit;
  const onUnavailableRef = useRef(onUnavailable);
  onUnavailableRef.current = onUnavailable;
  const onStatusDetailRef = useRef(onStatusDetail);
  onStatusDetailRef.current = onStatusDetail;
  // 링크를 여는 문은 렌더마다 새 함수일 수 있고, 마운트 effect는 다시 돌지 않는다(세션이 끊긴다).
  const onOpenLinkRef = useRef(onOpenLink);
  onOpenLinkRef.current = onOpenLink;
  const onCellWidthRef = useRef(onCellWidth);
  onCellWidthRef.current = onCellWidth;
  const onOpenLinkDirectRef = useRef(onOpenLinkDirect);
  onOpenLinkDirectRef.current = onOpenLinkDirect;
  const knownLinksRef = useRef(knownLinks);
  knownLinksRef.current = knownLinks;
  // 마운트 때 한 번만 읽는다 — 같은 표면에서 값이 바뀌어도 이미 그린 화면에 다시 쓰지 않는다.
  const carryOverRef = useRef(carryOver);
  const localeRef = useRef(locale);
  localeRef.current = locale;
  // 비활성 Map 패널의 마운트 자동 포커스를 억제하기 위해 최신 active를 ref로 들고 있는다(마운트 effect는 재실행하지 않음).
  const activeRef = useRef(active);
  activeRef.current = active;
  // 마운트 effect는 prefs에 의존하지 않으므로(재실행하면 세션이 끊긴다) 최신 주기도 ref로 읽는다.
  const inactiveFlushMsRef = useRef(inactiveFlushMs);
  inactiveFlushMsRef.current = inactiveFlushMs;
  // 상태와 이유를 한 문자열로 이어 붙이면 화면이 그 문자열을 그대로 그리게 된다 — 그러면
  // 사용자는 기계 코드를 읽고, 이유를 사람 문장으로 옮길 자리가 사라진다. 둘은 갈라 둔다.
  const [status, setStatus] = useState<{ readonly kind: TerminalConnectionStatus; readonly code?: string }>({ kind: "connecting" });
  const statusKindRef = useRef<TerminalConnectionStatus>("connecting");
  // 계약 8절: `input`·`grid` 프레임 상태(`null` = 구 서버 또는 아직 미수신).
  const [inputHeld, setInputHeld] = useState<boolean | null>(null);
  const inputHeldRef = useRef<boolean | null>(null);
  const [serverGrid, setServerGrid] = useState<TerminalGridSize | null>(null);
  const serverGridRef = useRef<TerminalGridSize | null>(null);
  const [remoteGridLayout, setRemoteGridLayout] = useState<TerminalRemoteGridLayout | null>(null);
  // 서버가 등급을 잠갔으면 되찾기를 제안하지 않는다 — 눌러도 다시 관전으로 돌아오는 버튼은 거짓이다.
  const [controlLocked, setControlLocked] = useState(false);
  const [copiedAt, setCopiedAt] = useState(0);
  /** 한 번이라도 연결됐는가. 그 뒤의 연결 중·실패는 "끊김"이고, 그동안 입력을 잠근다(K-10). */
  const [hadLive, setHadLive] = useState(false);
  useEffect(() => {
    if (copiedAt === 0) return;
    const timer = window.setTimeout(() => setCopiedAt(0), 1_200);
    return () => window.clearTimeout(timer);
  }, [copiedAt]);
  // 마운트 effect는 심볼 폰트 선대기 등 await 뒤에 ticket 연결을 만들고 테마 변경에 재실행되지 않으므로,
  // 최신 극성은 ref로 읽는다(activeRef와 같은 이유) — 대기 중 테마가 바뀌어도 첫 ticket이 현재 극성을 싣는다.
  const colorSchemeRef = useRef(terminalPolarityFor(activeTheme));
  colorSchemeRef.current = terminalPolarityFor(activeTheme);
  // 터미널 인스턴스는 심볼 폰트 선대기 때문에 비동기로 생성된다. 같은 커밋에서 이미 실행된
  // WebGL/테마/폰트 effect는 null 터미널을 보고 건너뛰므로, 생성 완료를 epoch로 알려 재실행시킨다.
  const [mountedTerminalEpoch, setMountedTerminalEpoch] = useState(0);
  // 포커스 요청은 xterm 생성만으로는 충분하지 않고 입력 transport가 시작된 뒤에 처리해야 한다.
  const [inputReadyEpoch, setInputReadyEpoch] = useState(0);

  /**
   * Reads the latch and clears it in the same synchronous step. The clear has to land on the ref
   * rather than waiting for the state update, because the very next thing to run is xterm's data
   * listener — a latch still set there would apply the modifier a second time.
   */
  const consumeLatchedModifiers = useCallback((): TerminalKeyBarModifiers => {
    const modifiers = latchedModifiersRef.current;
    if (modifiers.ctrl || modifiers.alt) {
      // 고정된 Ctrl은 남기고 일회성 걸쇠(무장 Ctrl·Alt)만 거둔다.
      const kept = ctrlLockedRef.current ? { ctrl: true, alt: false } : NO_LATCHED_MODIFIERS;
      latchedModifiersRef.current = kept;
      setLatchedModifiers(kept);
    }
    return modifiers;
  }, []);
  // 마운트 effect는 재실행되지 않으므로(재실행하면 세션이 끊긴다) 최신 콜백을 ref로 읽는다.
  const consumeLatchedModifiersRef = useRef(consumeLatchedModifiers);
  consumeLatchedModifiersRef.current = consumeLatchedModifiers;

  const sendBarKey = useCallback((id: TerminalKeyId) => {
    const terminal = terminalRef.current;
    if (!terminal) return;
    const { ctrl, alt } = consumeLatchedModifiers();
    const sequence = terminalKeySequence(id, { ctrl, alt, shift: false }, terminal.modes.applicationCursorKeysMode);
    const gate = humanInputGateRef.current;
    if (gate) gate.runAsHumanInput(() => terminal.input(sequence, true));
    else terminal.input(sequence, true);
  }, [consumeLatchedModifiers]);

  const sendBarText = useCallback((text: string) => {
    const terminal = terminalRef.current;
    if (!terminal) return;
    const { ctrl, alt } = consumeLatchedModifiers();
    const encoded = applyTerminalModifiers(text, { ctrl, alt, shift: false });
    const gate = humanInputGateRef.current;
    if (gate) gate.runAsHumanInput(() => terminal.input(encoded, true));
    else terminal.input(encoded, true);
  }, [consumeLatchedModifiers]);

  const toggleBarModifier = useCallback((modifier: "ctrl" | "alt") => {
    const current = latchedModifiersRef.current;
    // 모바일 Ctrl은 세 단을 돈다: 꺼짐 → 무장 → 고정 → 꺼짐. 그 밖(데스크톱 터치 바·Alt)은 켬/끔이다.
    if (mobile && modifier === "ctrl" && current.ctrl && !ctrlLockedRef.current) {
      ctrlLockedRef.current = true;
      setCtrlLocked(true);
      return;
    }
    if (modifier === "ctrl" && ctrlLockedRef.current) {
      ctrlLockedRef.current = false;
      setCtrlLocked(false);
    }
    const next = { ...current, [modifier]: !current[modifier] };
    latchedModifiersRef.current = next;
    setLatchedModifiers(next);
  }, [mobile]);

  // 모바일 키보드 원 — 터미널 입력에 초점이 있으면 소프트 키보드를 내리고, 없으면 올린다.
  const toggleSoftKeyboard = useCallback(() => {
    const terminal = terminalRef.current;
    if (!terminal) return;
    const textarea = terminal.textarea;
    if (textarea && document.activeElement === textarea) terminal.blur();
    else terminal.focus();
  }, []);

  const toggleKeyPanel = useCallback(() => {
    const next = !keyPanelOpenRef.current;
    keyPanelOpenRef.current = next;
    setKeyPanelOpen(next);
    // The panel takes the soft keyboard's place instead of stacking above it: a phone showing both
    // leaves the session two or three rows tall, which is no longer a terminal.
    if (next) terminalRef.current?.blur();
    else terminalRef.current?.focus();
  }, []);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    let disposed = false;
    let resizeObserver: ResizeObserver | null = null;
    let resizeDebounce: ReturnType<typeof setTimeout> | null = null;
    let refreshAfterFit = false;
    let cleanupMountedTerminal: (() => void) | null = null;

    const mountTerminal = async () => {
      // WebGL glyph atlas는 첫 open 시점의 폰트 측정을 공유 캐시에 고정하므로, 심볼 폰트만 짧게 선대기한다.
      await waitForTerminalFallbackFonts();
      if (disposed) return;

      const terminalTheme = terminalThemeFor(activeTheme, surface);
      // 링크 하나에 문 하나 — OSC 8 하이퍼링크(linkHandler)와 출력에서 찾아낸 맨 URL(WebLinksAddon)이
      // 같은 경로를 지난다. 그 경로가 이 표면에 고르는 문이 있는지 매번 다시 본다(ref).
      const linkRoute = createTerminalLinkRoute({
        chooseTarget: (url, event) => onOpenLinkRef.current?.(url, { x: event.clientX, y: event.clientY }) === true,
        openDirect: (url, event) => onOpenLinkDirectRef.current?.(url, event) === true,
        openWindow: (url, target, features) => window.open(url, target, features),
        confirmNavigation: (url) => window.confirm(`Do you want to navigate to ${url}?\n\nWARNING: This link could potentially be dangerous`),
      });
      const terminal = new XtermTerminal({
        ...TERMINAL_OPTIONS,
        linkHandler: createTerminalLinkHandler(linkRoute),
        fontFamily: terminalFontSettings.family,
        fontSize: terminalFontSettings.size * appliedZoom * touchFontScaleRef.current,
        theme: terminalTheme,
        allowTransparency: terminalFieldIsTranslucent(terminalTheme.background ?? ""),
        minimumContrastRatio: terminalContrastFloorFor(activeTheme),
        scrollback: terminalScrollback,
      });
      terminalRef.current = terminal;
      const fitAddon = new FitAddon();
      fitAddonRef.current = fitAddon;
      terminal.loadAddon(fitAddon);
      const isMac = isMacPlatform();
      // 파일 경로 링크는 맨 URL 탐지보다 먼저 선다 — xterm은 먼저 등록한 공급자의 링크를 고른다.
      // 공급자는 매번 ref를 다시 읽으므로 표면이 링크를 끄거나 기준(cwd)을 바꾸면 곧바로 따른다.
      const fileLinkHint = getT(localeRef.current)(isMac ? "terminal.fileLink.hintMac" : "terminal.fileLink.hint");
      terminal.registerLinkProvider(createFileLinkProvider(terminal, {
        source: () => fileLinksRef.current,
        isMac,
        onHover: (hovering) => {
          if (hovering) container.title = fileLinkHint;
          else container.removeAttribute("title");
        },
        onOutcome: (outcome) => setLinkNotice(!outcome.ok && outcome.reason === "activation_required"
          ? fileLinkHint
          : describeFileLinkOutcome(outcome, localeRef.current)),
      }));
      const searchAddon = new SearchAddon();
      terminal.loadAddon(searchAddon);
      searchAddonRef.current = searchAddon;
      // 원문과 맞춰 이은 긴 주소가 맨 URL 탐지의 첫 줄 조각보다 앞선다 — xterm은 먼저 등록한 공급자의
      // 링크를 고른다. 원문과 맞지 않으면 이 공급자는 아무것도 내지 않아 아래 addon이 그대로 맡는다.
      if (knownLinksRef.current) {
        terminal.registerLinkProvider(createWrappedLinkProvider(terminal, {
          knownUrls: (text) => knownLinksRef.current?.(text) ?? Promise.resolve([]),
          activate: linkRoute,
        }));
      }
      // CLI가 뱉는 주소는 대개 맨 텍스트다(하이퍼링크를 지원하지 않는 터미널로 보므로). 그 텍스트를
      // 링크로 세우는 일은 이 addon이 진다 — 줄바꿈으로 갈린 URL까지 한 링크로 잇는다.
      terminal.loadAddon(new WebLinksAddon(linkRoute));
      terminal.open(container);
      syncTerminalViewportBackground(container, terminalTheme);
      const xtermScreen = container.querySelector<HTMLElement>(".xterm-screen");
      // 정수 cols×rows 뒤에 남는 한 셀 미만의 오른쪽·아래 공간은 xterm canvas 밖이다. 전체 화면 TUI는
      // 자기 화면을 마지막 셀까지 칠하므로, 그 셀의 배경색을 잉여까지 잇지 않으면 terminal field 색이
      // 테두리처럼 보인다. 입력·cell geometry는 그대로 두고 별도 비상호작용 strip에 마지막 열·행의
      // 배경색만 연장한다. Objective과 rail Shell이 공유하는 이 mount에서 처리해야 두 표면이 같은 계약을 가진다.
      const alternateScreenEdgeFill = xtermScreen ? createTerminalAlternateScreenEdgeFill(terminal, container, xtermScreen) : null;
      // xterm's own touch inertia emits gesture changes without a client point. Under mouse tracking
      // it serializes those missing coordinates as `NaN` and sends them to the PTY. Guard the private
      // event at the public DOM boundary rather than patching or deep-importing xterm internals.
      const xtermGestureOriginGuard = xtermScreen ? createXtermGestureOriginGuard(xtermScreen) : null;
      const copyOnSelect = createTerminalCopyOnSelect({
        terminal,
        selectionTarget: container,
        windowTarget: window,
        clipboard: navigator.clipboard,
        onCopied: () => setCopiedAt(Date.now()),
        isEnabled: () => copyOnSelectRef.current,
      });
      // 전체 화면 TUI(agent CLI 등)가 마우스 트래킹을 켜면 xterm은 드래그를 애플리케이션에 넘기고 자체
      // 선택을 끈다. 그때부터 선택 하이라이트도 복사도 애플리케이션이 수행하며, 복사 결과는 OSC 52로만
      // 터미널에 전달된다 — copy-on-select가 읽는 xterm 선택은 그 상태에서 항상 비어 있다.
      // 단 scrollback 재생 구간은 제외한다: 재생 청크에는 과거 복사의 OSC 52가 그대로 들어 있어,
      // 패널을 다시 열거나 재연결하는 것만으로 지금 클립보드가 낡은 내용으로 덮인다. connection이
      // 재생 시작/종료를 알려줄 때까지는 억제해 둔다.
      let replayingScrollback = true;
      const osc52Clipboard = createTerminalOsc52Clipboard({
        parser: terminal.parser,
        clipboard: navigator.clipboard,
        isReplayingScrollback: () => replayingScrollback,
      });
      terminal.loadAddon(new Unicode11Addon());
      terminal.unicode.activeVersion = "11";

      // 출처 기반 사람 입력 게이트: `held === false`인 동안 터미널 자체 응답(DA/CPR/OSC/포커스/마우스 이동)을
      // 가르고, 사람의 키·한글 조합·붙여넣기·TUI 클릭·휠·키 바 입력만 `take_input` 직후 PTY로 보낸다.
      const humanInputGate = createTerminalHumanInputGate();
      humanInputGateRef.current = humanInputGate;

      // Shift+Enter를 LF(\n)로 처리한다. xterm 기본 동작은 Shift 무관하게 Enter를 CR(\r)로 보내
      // TUI가 "제출"로 해석하므로, Shift+Enter는 LF를 직접 전송하고 기본 CR 전송을 막는다.
      // IME composition 중에는 xterm helper textarea의 compositionend 뒤 setTimeout(0)으로 LF를 예약해
      // xterm CompositionHelper의 최종 한글 전송(compositionend→setTimeout(0)) 뒤에 LF가 붙게 한다.
      const imeHandler = createImeShiftEnterHandler(() => humanInputGate.runAsHumanInput(() => terminal.input("\n")));
      const imeEventTarget = container.querySelector<HTMLElement>("textarea.xterm-helper-textarea, textarea") ?? container;
      const humanInputDom = bindTerminalHumanInputDomListeners({
        gate: humanInputGate,
        containerTarget: container,
        getMouseTrackingMode: () => terminal.modes.mouseTrackingMode,
        isAlternateScreen: () => terminal.buffer.active.type === "alternate",
      });
      imeEventTarget.addEventListener("compositionstart", imeHandler.onCompositionStart);
      imeEventTarget.addEventListener("compositionend", imeHandler.onCompositionEnd);
      imeEventTarget.addEventListener("focusout", imeHandler.onCompositionCancel);
      const windowsSelectionCopyHandler = createWindowsSelectionCopyHandler({
        isWindows: () => usesWindowsSelectionCopy(),
        getSelection: () => terminal.getSelection(),
        writeText: (text) => navigator.clipboard.writeText(text),
      });
      terminal.attachCustomKeyEventHandler((event) => {
        if (isTerminalSearchShortcut(event, isMac)) {
          // 브라우저 찾기는 캔버스 글자를 못 찾는다 — 터미널 안 찾기를 연다.
          event.preventDefault();
          setSearchOpen(true);
          return false;
        }
        const allowed = windowsSelectionCopyHandler.handleKeyEvent(event) && imeHandler.handleKeyEvent(event);
        if (allowed) humanInputGate.onKeyEvent(event);
        return allowed;
      });

      const scrollFollow = createTerminalScrollFollow({
        getViewport: () => terminal.buffer.active,
        scrollToBottom: () => scrollTerminalToBottom(terminal),
        scrollToLine: (line) => scrollTerminalToLine(terminal, line),
        requestFrame: (callback) => window.requestAnimationFrame(callback),
        cancelFrame: (handle) => window.cancelAnimationFrame(handle),
      });
      scrollFollowRef.current = scrollFollow;
      const scrollGesture = createTerminalScrollGestureTracker(
        container,
        imeEventTarget,
        scrollFollow.recordUserViewportChange,
      );
      const touchGestures = createTerminalTouchGestures(container, {
        // The wheel is the input xterm already routes correctly for whatever is running, so a pan
        // arrives as one rather than as a buffer scroll this surface chose on its own. The finger's
        // client point must travel with it: a coordinate-less WheelEvent encodes as `NaN` under
        // mouse tracking and Claude Code types that literal into the prompt.
        scrollByPixels: (deltaY, origin) => {
          const target = container.querySelector(".xterm-screen") ?? container.querySelector(".xterm") ?? container;
          dispatchSyntheticTerminalWheel(target, deltaY, origin);
        },
      }, {
        onFontScale: setTouchFontScale,
        readFontScale: () => touchFontScaleRef.current,
      });
      // 파싱을 마친 바이트를 서버에 알린다(흐름 제어). 연결은 스케줄러 뒤에 생기므로 나중에 이어 붙인다.
      let acknowledgeOutput: (bytes: number) => void = () => undefined;
      const outputScheduler = createTerminalOutputScheduler(
        terminal,
        activeRef.current !== false,
        inactiveFlushMsRef.current,
        (parsedBytes) => {
          acknowledgeOutput(parsedBytes);
          scrollFollow.restoreAfterOutputParsing();
          alternateScreenEdgeFill?.schedulePaint();
        },
      );
      outputSchedulerRef.current = outputScheduler;
      const statusDetailReporter = createTerminalStatusDetailReporter({
        report: (detail) => onStatusDetailRef.current?.(detail),
      });
      statusDetailReporterRef.current = statusDetailReporter;
      let alternateScreenController: ReturnType<typeof createTerminalAlternateScreenController> | null = null;
      let attachedGeneration: number | undefined;
      let restoreReplayPosition = true;
      let syncRemoteGridImpl: (refresh?: boolean) => void = () => undefined;
      const isFollowingRemoteGrid = () => (inputHeldRef.current === false || statusKindRef.current === "viewer")
        && serverGridRef.current !== null;
      const connection = createTerminalConnection({
        serverStore: activeServer,
        ...(ticketFieldsRef.current ? { ticketFields: ticketFieldsRef.current } : {}),
        // spawn env COLORFGBG 힌트 — 연결 생성 시점의 최신 극성으로 고정된다(PTY는 최초 spawn 시 env 확정).
        colorScheme: colorSchemeRef.current,
        isHumanInput: () => humanInputGate.consumeHumanInput(),
        terminal: {
          onData: (listener) => terminal.onData((data) => {
            // 입력권이 없고 `take_input`도 아직 안 보낸 동안 터미널 자동 응답이 스크롤 바닥 추적이나
            // 모바일 수식키 걸쇠를 소비하지 않도록 비소모 확인으로 먼저 거른다.
            const conn = connectionRef.current;
            if (conn?.getInputHeld() === false && !conn.isTakeInputPending() && !humanInputGate.isHumanInputActive()) return;
            // xterm's normal scrollOnUserInput behavior resumes follow for every local input,
            // not only Enter. Keep the explicit follow state in lockstep with it.
            restoredPositionRef.current = undefined;
            scrollFollow.resumeFollowing();
            // A latched Ctrl or Alt applies to whatever arrives next, and on a phone that is
            // usually a letter from the soft keyboard — which is the only way Ctrl+C exists there.
            // Keys sent from the bar clear the latch before calling input(), so they arrive here
            // already carrying their modifier and pass through untouched.
            const { ctrl, alt } = consumeLatchedModifiersRef.current();
            listener(ctrl || alt ? applyTerminalModifiers(data, { ctrl, alt, shift: false }) : data);
          }),
          // Legacy mouse encodings are binary strings rather than UTF-8 text. Preserve their bytes
          // through the WebSocket; SGR mouse reporting continues to use onData above.
          onBinary: (listener) => terminal.onBinary(listener),
          write: (data) => {
            statusDetailReporter.push(data);
            outputScheduler.write(data);
          },
          drain: outputScheduler.drain,
        },
        onReplayState: (replayState) => {
          if (typeof replayState.alternateScreenActive !== "boolean") return;
          alternateScreenController?.prepareReplay({
            alternateScreenActive: replayState.alternateScreenActive,
            ...(replayState.mouseProtocol ? { mouseProtocol: replayState.mouseProtocol } : {}),
            ...(replayState.mouseEncoding ? { mouseEncoding: replayState.mouseEncoding } : {}),
          });
        },
        onReplayStateChange: (replaying, replayState) => {
          replayingScrollback = replaying;
          if (!replaying && restoreReplayPosition) {
            restoreReplayPosition = false;
            const position = restoredPositionRef.current;
            // 저장된 좌표는 같은 PTY의 재생이 끝난 격자에만 쓴다. 새 PTY에는 이전 읽던 자리가 없다.
            if (position && position.generation === attachedGeneration) scrollFollow.restorePosition(position);
          }
          if (!replaying && typeof replayState?.alternateScreenActive === "boolean") {
            alternateScreenController?.finishReplay({
              alternateScreenActive: replayState.alternateScreenActive,
              ...(replayState.mouseProtocol ? { mouseProtocol: replayState.mouseProtocol } : {}),
              ...(replayState.mouseEncoding ? { mouseEncoding: replayState.mouseEncoding } : {}),
            });
          }
        },
        onExit: () => onExitRef.current?.({ transcript: staleTranscript(terminal), cols: terminal.cols }),
        /**
         * 다시 붙을 때마다 서버는 보유한 scrollback을 처음부터 다시 보낸다. 같은 PTY면 그 재생이 화면을
         * 다시 그리므로 앞 화면을 지우고(지우지 않으면 같은 출력이 두 벌 쌓인다), 다른 PTY면(세대가 바뀜 —
         * Console 재시작) 앞 화면을 흐리게 남기고 구분선을 그은 뒤 새 셸을 잇는다(K-10). 정리는 앞 연결의
         * 출력이 모두 파싱된 뒤 in-band로 쓴다 — 새 소켓은 이 Promise가 끝난 뒤에 열린다.
         */
        onAttach: async ({ attempt, generation }) => {
          const previousGeneration = attachedGeneration;
          attachedGeneration = generation;
          if (attempt === 0 || disposed) return;
          await new Promise<void>((resolve) => outputScheduler.drain(resolve));
          if (disposed) return;
          const replaced = generation !== undefined && previousGeneration !== undefined && generation !== previousGeneration;
          if (!replaced) {
            terminal.write(TERMINAL_FULL_RESET);
            return;
          }
          const restarted = generation - previousGeneration > CONSOLE_RESTART_GENERATION_GAP;
          terminal.write(`${TERMINAL_FULL_RESET}${staleTranscript(terminal)}${sessionDivider(restarted ? "consoleRestarted" : "replaced", localeRef.current)}`);
        },
        onControlLockChange: (lock) => { setControlLocked(lock === "locked"); },
        onInputHeldChange: (nextHeld) => {
          const wasFollowing = isFollowingRemoteGrid();
          inputHeldRef.current = nextHeld;
          setInputHeld(nextHeld);
          if (isFollowingRemoteGrid()) {
            syncRemoteGridImpl(true);
          } else if (wasFollowing) {
            setRemoteGridLayout(null);
          }
        },
        onGridChange: (nextGrid) => {
          const wasFollowing = isFollowingRemoteGrid();
          serverGridRef.current = nextGrid;
          setServerGrid(nextGrid);
          if (isFollowingRemoteGrid()) {
            syncRemoteGridImpl(false);
          } else if (wasFollowing) {
            setRemoteGridLayout(null);
          }
        },
        onStatus: (nextStatus, message) => {
          statusKindRef.current = nextStatus;
          if (nextStatus === "live") setHadLive(true);
          setStatus({ kind: nextStatus, code: message });
          if (nextStatus === "closed" && message === "terminal_unavailable") onUnavailableRef.current?.();
          if (isFollowingRemoteGrid()) syncRemoteGridImpl(false);
        },
      });
      connectionRef.current = connection;
      acknowledgeOutput = (bytes) => connection.acknowledge(bytes);

      const measureCellSize = () => {
        const screen = container.querySelector<HTMLElement>(".xterm-screen");
        if (screen && screen.clientWidth > 0 && screen.clientHeight > 0 && terminal.cols > 0 && terminal.rows > 0) {
          const measured = { width: screen.clientWidth / terminal.cols, height: screen.clientHeight / terminal.rows };
          cellSizeRef.current = measured;
          onCellWidthRef.current?.(measured.width);
          return measured;
        }
        return cellSizeRef.current;
      };

      const syncRemoteGrid = (refresh = false) => {
        const grid = serverGridRef.current;
        if (!grid || !isFollowingRemoteGrid()) return;
        scrollFollow.preserveAfterGeometryChange(() => {
          // 칸 크기는 격자와 무관하며, RenderService가 _isPaused 상태이면 terminal.resize() 뒤
          // .xterm-screen 갱신이 다음 프레임으로 미뤄질 수 있으므로 resize 전에 먼저 잰다.
          const cell = measureCellSize();
          if (terminal.cols !== grid.cols || terminal.rows !== grid.rows) {
            terminal.resize(grid.cols, grid.rows);
          }
          // .terminal-canvas(CSS inset 적용 뒤 상자) 안에서만 축소·여백을 계산해 모바일 상단 막대·좌우 14px 여백을 지킨다.
          const box = canvasBoxRef.current ?? viewportRef.current ?? container;
          const viewportSize = { width: box.clientWidth, height: box.clientHeight };
          if (cell && viewportSize.width > 0 && viewportSize.height > 0) {
            const nextLayout = computeRemoteGridCanvasLayout({
              grid,
              cell,
              viewport: viewportSize,
              appliedZoom: appliedZoomRef.current,
            });
            setRemoteGridLayout((prev) => (sameRemoteGridLayout(prev, nextLayout) ? prev : nextLayout));
            // 관찰 중 창 크기가 바뀌어도 pendingSize는 최신으로 유지해 held: true 도착 즉시 협상한다.
            const localEstimate = estimateLocalTerminalGrid({
              cell,
              viewport: viewportSize,
              appliedZoom: appliedZoomRef.current,
            });
            if (localEstimate) connection.resize(localEstimate.cols, localEstimate.rows);
          }
          if (refresh) terminal.refresh(0, terminal.rows - 1);
          alternateScreenEdgeFill?.schedulePaint();
        });
      };
      syncRemoteGridImpl = syncRemoteGrid;

      // 여기에 terminal.refresh(0, rows-1)를 두지 않는다. 격자가 바뀌었으면 xterm이 resize 경로에서
      // 이미 전체 refresh를 예약했고(RenderService가 bufferService.onResize와 handleResize 양쪽에서),
      // 바뀌지 않았으면 다시 그릴 내용이 없다. 어느 쪽이든 이 호출은 같은 rAF로 합쳐지는 낭비이고,
      // WebGL 경로에서는 커서 blink 애니메이션까지 되감는다. 스크롤 복원은 아래 wrapper가 소유한다.
      const fitAndResize = (refresh = false) => {
        if (isFollowingRemoteGrid()) {
          syncRemoteGrid(refresh);
          return;
        }
        scrollFollow.preserveAfterGeometryChange(() => {
          fitAddon.fit();
          measureCellSize();
          connection.resize(terminal.cols, terminal.rows);
          if (refresh) terminal.refresh(0, terminal.rows - 1);
          alternateScreenEdgeFill?.schedulePaint();
        });
      };
      fitAndResizeRef.current = fitAndResize;
      const scheduleFitAndResize = (refresh = false) => {
        refreshAfterFit ||= refresh;
        if (resizeDebounce) clearTimeout(resizeDebounce);
        resizeDebounce = setTimeout(() => {
          resizeDebounce = null;
          if (disposed) return;
          const shouldRefresh = refreshAfterFit;
          refreshAfterFit = false;
          fitAndResize(shouldRefresh);
        }, RESIZE_DEBOUNCE_MS);
      };
      scheduleFitAndResizeRef.current = scheduleFitAndResize;
      alternateScreenController = createTerminalAlternateScreenController({
        terminal,
        fitAddon: {
          fit: () => {
            if (isFollowingRemoteGrid()) return;
            fitAddon.fit();
          },
        },
        resizePty: connection.resize,
        isReplaying: () => replayingScrollback,
        onAlternateScreenChange: alternateScreenEdgeFill?.setActive,
      });

      const runInitialFit = async () => {
        await document.fonts?.ready;
        // 폰트 로딩 대기 중 세션이 전환되면(effect cleanup) 이미 dispose된 터미널에
        // fit/start를 호출하지 않는다 — 그렇지 않으면 빈 화면이나 잘못된 크기로 이어진다.
        if (disposed) return;
        fitAndResize();
        // 앞 셸의 흔적은 새 셸의 재생보다 먼저, 그리고 **최종 폭**으로 쓴다. 갈아 끼운 직후의 페인은 띠·배지가
        // 다시 서며 몇 번 더 크기를 바꾸는데(94→107→105열 실측), 자동 줄바꿈을 끈 채 중간 폭에 쓰면 긴 행의
        // 꼬리가 잘리고 마지막 칸이 덮어써진다(N6-01). 배치가 조용해질 때까지 짧게 기다린 뒤 다시 맞추고
        // 쓴다. 연결은 그 뒤에 연다 — 그사이 PTY 출력은 서버 scrollback에 쌓였다가 재생으로 이어진다.
        // 조용해진 폭이 앞 화면보다 좁으면 한 번 자리를 잡았다가 다시 넓어지는 중일 수 있다(실측 94→107→105) —
        // 앞 화면 폭에 닿거나 짧은 상한이 지날 때까지 더 맞춰 본다. 끝내 좁으면 그 폭이 최종이고, 거기서 자른다.
        const carried = carryOverRef.current;
        if (carried) {
          await waitForQuietLayout(container);
          const deadline = performance.now() + CARRY_WIDTH_WAIT_MS;
          while (!disposed) {
            fitAndResize();
            if (carried.cols === undefined || terminal.cols >= carried.cols || performance.now() >= deadline) break;
            await new Promise((resolve) => setTimeout(resolve, CARRY_WIDTH_POLL_MS));
          }
          if (disposed) return;
          terminal.write(`${carried.transcript}${sessionDivider(carried.reason, localeRef.current)}`);
        }
        connection.start();
        setInputReadyEpoch((epoch) => epoch + 1);
        // 마운트(셸 열기·세션 전환) 직후 xterm에 포커스를 줘 마우스 클릭 없이 바로 입력되게 한다.
        // 단, Map의 비활성 패널(active===false)은 건너뛴다 — 여러 패널이 마운트되며 포커스를 다투지 않게 한다.
        // 단일 셸 터미널(active===undefined)은 기존대로 포커스한다.
        // 확장 패널이 열려 있을 때도 건너뛴다: 패널은 소프트 키보드를 대체한 것이라, 여기서 포커스를
        // 돌려주면 패널 아래에서 키보드가 다시 열려 터미널이 몇 줄로 줄어든다. 터미널 마운트는 폰트
        // 대기 뒤에 끝나므로 그 사이에 패널을 연 경우가 실제로 이 경로를 밟는다.
        if (activeRef.current !== false && !keyPanelOpenRef.current) terminal.focus();
      };

      // 모바일에서 --m-chrome-top 변경 시 .terminal-canvas만 바뀌므로 .terminal-canvas와 .terminal-viewport를
      // 둘 다 관찰한다(원격 격자 추종 중 중복 알림은 sameRemoteGridLayout이 걸러 1회로 끝난다).
      resizeObserver = new ResizeObserver(() => scheduleFitAndResize());
      const canvasBox = canvasBoxRef.current;
      const viewportBox = viewportRef.current;
      if (canvasBox) resizeObserver.observe(canvasBox);
      if (viewportBox && viewportBox !== canvasBox) resizeObserver.observe(viewportBox);
      if (!canvasBox && !viewportBox) resizeObserver.observe(container);
      void runInitialFit();

      cleanupMountedTerminal = () => {
        if (surface === "panel") {
          const buffer = terminal.buffer.active;
          const pending = replayingScrollback ? restoredPositionRef.current : undefined;
          saveTerminalViewPosition(objectiveId, pending ?? {
            generation: attachedGeneration,
            following: scrollFollow.isFollowing(),
            bottomDistance: Math.max(0, buffer.baseY - buffer.viewportY),
          }, activeServer ?? undefined);
        }
        if (resizeDebounce) clearTimeout(resizeDebounce);
        imeEventTarget.removeEventListener("compositionstart", imeHandler.onCompositionStart);
        imeEventTarget.removeEventListener("compositionend", imeHandler.onCompositionEnd);
        imeEventTarget.removeEventListener("focusout", imeHandler.onCompositionCancel);
        humanInputDom.dispose();
        humanInputGate.dispose();
        humanInputGateRef.current = null;
        imeHandler.dispose();
        connection.dispose();
        alternateScreenController?.dispose();
        copyOnSelect.dispose();
        searchAddonRef.current = null;
        osc52Clipboard.dispose();
        scrollGesture.dispose();
        touchGestures.dispose();
        xtermGestureOriginGuard?.dispose();
        alternateScreenEdgeFill?.dispose();
        outputScheduler.dispose();
        statusDetailReporter.dispose();
        scrollFollow.dispose();
        terminalRef.current = null;
        connectionRef.current = null;
        outputSchedulerRef.current = null;
        statusDetailReporterRef.current = null;
        scrollFollowRef.current = null;
        fitAddonRef.current = null;
        scheduleFitAndResizeRef.current = null;
        fitAndResizeRef.current = null;
        cellSizeRef.current = null;
        inputHeldRef.current = null;
        serverGridRef.current = null;
        // xterm WebglAddon(0.19.0)은 terminal.dispose() 시 AddonManager가 addon을 자동 정리하는
        // 경로에 내부 버그가 있어 TypeError(reading "_isDisposed")를 던질 수 있다. 이 예외가
        // useEffect cleanup 밖으로 전파되면 error boundary가 없는 React 트리가 통째로 언마운트되어
        // (빈 화면) 새로고침 전까지 복구되지 않는다. 정리 단계의 예외이므로 컴포넌트 경계에서
        // 격리해 트리를 보호한다 — DOM 노드는 key 재마운트로 어차피 교체된다.
        try {
          terminal.dispose();
        } catch {
          // xterm 내부 dispose 버그(위 주석)를 흡수한다.
        }
      };

      // 비동기 생성 완료 신호 — null 터미널을 보고 건너뛴 effect들을 재실행시킨다.
      setMountedTerminalEpoch((epoch) => epoch + 1);
    };

    void mountTerminal();

    return () => {
      disposed = true;
      resizeObserver?.disconnect();
      cleanupMountedTerminal?.();
    };
  }, [objectiveId, surface, activeServer]);

  // 활성 전환 시 이미 마운트된 xterm에 포커스를 다시 주고 기존 contract대로 bottom following을 재개한다.
  // keyboard request는 동일 Objective 재선택 시 active 불변을, input-ready epoch는 비동기 마운트 갭을 대응한다.
  // 비활성 전환에서는 scheduler 속도만 낮추며 focus 요청도 소비하지 않는다.
  useEffect(() => {
    outputSchedulerRef.current?.setActive(active !== false);
    const previous = previousFocusRef.current;
    previousFocusRef.current = { active, keyboardFocusRequestId };
    if (!active) return;
    if (!keyPanelOpenRef.current) terminalRef.current?.focus();
    if (keepScrollOnActivate) return;
    // 배치 전환의 재마운트는 새 선택이 아니다. 비동기 입력 준비가 끝나도 복원 좌표를 바닥으로 덮지 않는다.
    // 사람이 다시 선택하거나 새 키보드 요청을 보낸 때는 기존 바닥 추적 정책을 그대로 쓴다.
    if (!restoredPositionRef.current || previous.active === false || previous.keyboardFocusRequestId !== keyboardFocusRequestId) {
      restoredPositionRef.current = undefined;
      scrollFollowRef.current?.resumeFollowing();
    }
  }, [active, keyboardFocusRequestId, inputReadyEpoch, keepScrollOnActivate]);

  // 흐름 제어는 화면에 보이며 활성인 Shell에만 건다. 숨은·비활성 표면은 출력을 느리게 파싱하므로, 거기서
  // PTY를 멈추면 화면이 없는 동안 빌드 같은 자식 프로세스가 느려진다. Agent 터미널은 건드리지 않는다.
  useEffect(() => {
    connectionRef.current?.setFlowControl(surface === "shell" && active !== false && visible);
  }, [surface, active, visible, mountedTerminalEpoch]);

  // 끊긴 동안 친 키는 갈 곳이 없다 — 조용히 버리지 않고 입력 자체를 잠근다(K-10). 관전은 따로 다룬다.
  const inputLocked = hadLive && (status.kind === "connecting" || status.kind === "failed");
  useEffect(() => {
    const terminal = terminalRef.current;
    if (terminal) terminal.options.disableStdin = inputLocked;
  }, [inputLocked, mountedTerminalEpoch]);

  // 갱신 주기 변경도 렌더러 전환처럼 세션을 끊지 않고 살아 있는 터미널에 바로 적용된다.
  // mountedTerminalEpoch는 비동기 마운트가 끝난 뒤 새 스케줄러에 현재 설정을 다시 흘려보내기 위한 것이다.
  useEffect(() => {
    outputSchedulerRef.current?.setInactiveFlushMs(inactiveFlushMs);
  }, [inactiveFlushMs, mountedTerminalEpoch]);

  // 리퀴드 글래스 게이트의 실효 상태 — 채널 계산값이 단일 진실이다(@supports·
  // prefers-reduced-transparency·테마 극성 세 게이트를 모두 통과했을 때만 backdrop 채널이 none이 아니다).
  const [liquidGlassPane, setLiquidGlassPane] = useState(() => readLiquidGlassPaneActive());
  useEffect(() => {
    const sync = () => {
      setLiquidGlassPane(readLiquidGlassPaneActive());
      setMobileScheme(readMobileScheme());
    };
    sync();
    const observer = new MutationObserver(sync);
    // 팔레트를 바꾸는 루트 속성은 data-theme만이 아니다 — 모바일 배치·색상 모드 전환도 terminal
    // 채널 계산값을 바꾸므로 같은 sync로 받아야 열린 터미널이 낡은 배경을 붙들지 않는다.
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", ...MOBILE_SCHEME_ATTRIBUTES] });
    // OS 접근성 설정(prefers-reduced-transparency)은 속성 변이 없이 채널을 닫는다 —
    // 미디어쿼리 변화도 같은 sync로 받아야 열린 터미널이 즉시 불투명 계약으로 돌아간다.
    // jsdom에는 matchMedia가 없으므로 기능 검사로 가드한다(테스트 환경 크래시 방지).
    const reducedTransparency = typeof window.matchMedia === "function"
      ? window.matchMedia("(prefers-reduced-transparency: reduce)")
      : null;
    reducedTransparency?.addEventListener("change", sync);
    return () => {
      observer.disconnect();
      reducedTransparency?.removeEventListener("change", sync);
    };
  }, []);

  // Renderer changes only attach/detach the WebGL addon; the live terminal and websocket stay intact.
  // 설정이 WebGL을 원하고 컨텍스트를 잃지 않은 동안만 붙인다 — 떼면 이 effect의 정리가 addon을 떼어
  // DOM 렌더러로 돌아가고, 다시 조건이 서면 새 addon을 붙인다.
  useEffect(() => {
    const terminal = terminalRef.current;
    if (!terminal) return;

    let disposed = false;

    if (granted) {
      try {
        const webglAddon = new WebglAddon();
        webglAddonRef.current = webglAddon;
        // 런타임 중 실제 GPU 컨텍스트가 손실되면 addon을 정리해 DOM 렌더러로 폴백한다. 단,
        // 언마운트(세션 전환)로 인한 terminal.dispose()는 addon을 이미 정리하므로, 그때 발생하는
        // 컨텍스트 손실 콜백에서 또 dispose하지 않도록 disposed로 가드해 중복 정리를 막는다.
        webglAddon.onContextLoss(() => {
          if (disposed) return;
          try {
            webglAddon.dispose();
          } catch {
            // xterm WebglAddon dispose 버그를 렌더러 폴백 경로에서도 흡수한다.
          }
          if (webglAddonRef.current === webglAddon) webglAddonRef.current = null;
          onWebglLostRef.current();
        });
        terminal.loadAddon(webglAddon);
      } catch {
        // WebGL 컨텍스트 생성 실패 — DOM 렌더러 유지
        try {
          webglAddonRef.current?.dispose();
        } catch {
          // xterm WebglAddon dispose 버그를 WebGL 초기화 실패 경로에서도 흡수한다.
        }
        webglAddonRef.current = null;
        onWebglLostRef.current();
      }
    }

    return () => {
      disposed = true;
      const webglAddon = webglAddonRef.current;
      if (!webglAddon) return;
      webglAddonRef.current = null;
      try {
        webglAddon.dispose();
      } catch {
        // xterm 내부 dispose 버그(메인 cleanup의 terminal.dispose 경로 포함)를 흡수한다.
      }
    };
  }, [granted, objectiveId, mountedTerminalEpoch]);

  useEffect(() => {
    const terminal = terminalRef.current;
    const container = containerRef.current;
    if (!terminal || !container) return;
    const applyTerminalTheme = () => {
      const terminalTheme = terminalThemeFor(activeTheme, surface);
      // 뷰포트 인라인 배경이 allowTransparency보다 먼저 자리를 잡아야 한다 — 이 옵션이 꺼지면
      // xterm이 `.xterm:not(.allow-transparency)` 클래스를 떼고, 그 규칙의 background-color:#000이
      // 인라인 값 없이 드러난다. 두 줄의 순서가 곧 그 검은 프레임을 막는 계약이다.
      syncTerminalViewportBackground(container, terminalTheme);
      terminal.options.allowTransparency = terminalFieldIsTranslucent(terminalTheme.background ?? "");
      terminal.options.theme = terminalTheme;
      terminal.options.minimumContrastRatio = terminalContrastFloorFor(activeTheme);
    };
    applyTerminalTheme();
    // liquidGlassPane 의존이 곧 리로드 없는 즉시 전환이다 — 테마가 게이트를 여닫으면 위
    // 옵저버가 상태를 올리고, 이 효과가 terminal 채널 계산값을 다시 읽는다.
  }, [activeTheme, mountedTerminalEpoch, liquidGlassPane, surface]);

  useEffect(() => {
    const terminal = terminalRef.current;
    if (!terminal) return;
    terminal.options.fontFamily = terminalFontSettings.family;
    scheduleFitAndResizeRef.current?.(true);
  }, [terminalFontSettings.family, mountedTerminalEpoch]);

  useEffect(() => {
    const terminal = terminalRef.current;
    if (terminal && terminal.options.scrollback !== terminalScrollback) terminal.options.scrollback = terminalScrollback;
  }, [terminalScrollback, mountedTerminalEpoch]);

  useEffect(() => {
    if (linkNotice === null) return;
    const timer = window.setTimeout(() => setLinkNotice(null), 2_400);
    return () => window.clearTimeout(timer);
  }, [linkNotice]);

  // 줌 settle 감지: zoom prop은 rAF 보간 중 매 프레임 바뀌므로, 마지막 변경 후 ZOOM_SETTLE_MS가 지나야
  // appliedZoom에 반영한다(타이머가 매 변경마다 리셋됨). 보간 중에는 부모 transform에 맡겨 글자가 부드럽게
  // 확대/축소되고, 보정(아래 effect)은 제스처당 1회만 발생한다.
  useEffect(() => {
    if (zoom === appliedZoom) return;
    const timer = setTimeout(() => setAppliedZoom(zoom), ZOOM_SETTLE_MS);
    return () => clearTimeout(timer);
  }, [zoom, appliedZoom]);

  // appliedZoom 반영: 마운트 단(.terminal-canvas)의 역스케일은 인라인 style(아래 zoomStyle)로 선언적으로
  // 적용되고, 여기서는 fontSize×zoom과 1회 refit만 명령형으로 수행한다. fontSize를 zoom배로 키워 부모
  // scale(zoom)과 합쳐도 painted 글자 크기가 동일하고(=base×parentZoom), cols/rows는 zoom에 불변이라
  // 그리드/픽셀 외형은 그대로 유지되며 xterm 좌표만 정정된다.
  useEffect(() => {
    const terminal = terminalRef.current;
    if (!terminal) return;
    terminal.options.fontSize = terminalFontSettings.size * appliedZoom * touchFontScale;
    // 여기서 WebglAddon.clearTextureAtlas()를 호출하면 안 된다. xterm WebGL의 글리프 atlas는 동일 설정(폰트·
    // 테마·cell크기) 터미널들이 모듈 레벨 캐시(acquireTextureAtlas)에서 1개를 공유한다. 따라서 한 터미널이
    // atlas를 비우면 형제 터미널이 쓰는 공유 atlas까지 함께 비워지고, 형제에는 재그리기 신호가 가지 않아
    // 다른 터미널 화면이 깨진다(특히 마운트·복원 시 effect가 1회 실행되며 발생). 게다가 fontSize가 실제로
    // 바뀌면 xterm이 옵션 변경 핸들러(_handleOptionsChanged→_refreshCharAtlas→acquireTextureAtlas)에서 새
    // cell크기 키로 atlas를 자동 재획득하므로 수동 무효화는 불필요하다. atlas는 건드리지 않고 이 터미널만
    // fit + refresh로 재배치/재도색한다. geometry observer와 같은 settle 큐를 써 마지막 크기에서
    // 한 번만 PTY resize/full refresh를 실행한다.
    scheduleFitAndResizeRef.current?.(true);
  }, [appliedZoom, touchFontScale, terminalFontSettings.size, mountedTerminalEpoch]);

  // 연결이 'live'면 상태 바를 숨겨 터미널 canvas가 카드를 가득 채우게 하고,
  // connecting/error 등 문제 상황에서만 상태를 노출한다.
  const isLive = status.kind === "live";
  /**
   * 관전 중에는 출력이 계속 흐르므로 화면을 가리지 않는다 — 상태 줄 대신 배지를 얹어
   * "보이지만 칠 수 없다"만 말한다. 이 구분이 없으면 반응 없는 키보드가 연결 장애로 읽힌다.
   */
  const isViewing = status.kind === "viewer";
  /**
   * 계약 8절: 1.0 서버의 control 소켓이 입력권을 쥐지 않은 상태(`held === false`).
   * 읽기 전용(`viewer`)과 달리 키·한글·붙여넣기·TUI 클릭·휠 또는 [입력 가져오기]로 즉시 입력권을 가져올 수 있으므로
   * stdin과 키 바는 열어 두고, 서버 격자(`grid`)를 축소·여백으로 표시한다.
   */
  const isWatchingWithoutInputRight = isLive && inputHeld === false;
  const remoteGridActive = (isWatchingWithoutInputRight || isViewing) && serverGrid !== null;
  const wasRemoteGridActiveRef = useRef(false);
  useLayoutEffect(() => {
    const wasActive = wasRemoteGridActiveRef.current;
    wasRemoteGridActiveRef.current = remoteGridActive;
    // 입력권을 되찾아 원격 격자 축소·여백을 푼 직후(.terminal-canvas가 inset:0으로 복귀한 뒤) 로컬 크기로 다시 맞춘다.
    if (wasActive && !remoteGridActive) {
      fitAndResizeRef.current?.(true);
    }
  }, [remoteGridActive]);
  /**
   * 실패는 상태 줄이 아니라 알림으로 나간다. 한 줄짜리 상태는 "무슨 일"까지만 실을 수 있어
   * 왜와 할 일을 담을 자리가 없고, 그 자리를 기계 코드가 대신 차지해 왔다.
   */
  const failure = status.kind === "failed" ? describeTerminalFailure(status.code, t) : null;
  // 줌 보정: 마운트 단을 레이아웃상 zoom배로 키운 뒤 scale(1/zoom)으로 되돌려 부모 scale(zoom)과 net 1로 상쇄한다.
  // %는 position:relative인 .terminal-viewport 기준이라 별도 측정 없이 inner 크기에 정확히 맞춰진다. zoom=1이면
  // 기본 스타일(.terminal-canvas의 inset:0)을 그대로 써 캔버스 외 셸 패널 사용처에 영향이 없다.
  const zoomStyle: CSSProperties | undefined = appliedZoom === 1
    ? undefined
    : {
        width: `${appliedZoom * 100}%`,
        height: `${appliedZoom * 100}%`,
        transform: `scale(${1 / appliedZoom})`,
        transformOrigin: "0 0",
      };
  const canvasStyle: CSSProperties | undefined = remoteGridActive && remoteGridLayout
    ? {
        inset: "auto",
        left: remoteGridLayout.left,
        top: remoteGridLayout.top,
        width: remoteGridLayout.width,
        height: remoteGridLayout.height,
        ...(remoteGridLayout.effectiveScale === 1
          ? {}
          : {
              transform: `scale(${remoteGridLayout.effectiveScale})`,
              transformOrigin: "0 0",
            }),
      }
    : zoomStyle;

  return (
    <section className="terminal-stage" aria-label={t("terminal.aria")}>
      <div className="terminal-shell">
        {failure ? (
          <div className="terminal-failure">
            <FailureNotice {...failure} />
          </div>
        ) : !isLive && !isViewing ? (
          <div className="terminal-status" aria-live="polite">
            <span className="terminal-status-dot" aria-hidden="true" />
            {t(status.kind === "closed" ? "terminal.connection.closed" : "terminal.connection.connecting")}
          </div>
        ) : null}
        {isViewing ? (
          <div className="terminal-viewer-badge" role="status">
            <span className="terminal-viewer-badge-dot" aria-hidden="true" />
            <span className="terminal-viewer-badge-text">{t(controlLocked ? "terminal.viewer.remoteControlled" : "terminal.viewer.readOnly")}</span>
            {controlLocked ? null : (
              <button type="button" className="terminal-viewer-badge-action" onClick={() => connectionRef.current?.takeBackControl()}>
                {t("terminal.viewer.takeBack")}
              </button>
            )}
          </div>
        ) : isWatchingWithoutInputRight ? (
          <div
            className="terminal-viewer-badge"
            role="status"
            data-input-right="watching"
            data-grid={serverGrid ? `${serverGrid.cols}x${serverGrid.rows}` : undefined}
          >
            <span className="terminal-viewer-badge-dot" aria-hidden="true" />
            <span className="terminal-viewer-badge-text">{t("terminal.inputRight.watching")}</span>
            <button
              type="button"
              className="terminal-viewer-badge-action"
              onClick={() => {
                connectionRef.current?.takeInput();
                terminalRef.current?.focus();
              }}
            >
              {t("terminal.inputRight.takeInput")}
            </button>
          </div>
        ) : null}
        <div
          className="terminal-viewport"
          ref={viewportRef}
          data-remote-grid={remoteGridActive ? "true" : undefined}
          data-remote-grid-mode={remoteGridActive && remoteGridLayout ? remoteGridLayout.mode : undefined}
        >
          <div className="terminal-canvas" ref={canvasBoxRef}>
            <div className="terminal-canvas-stage" ref={containerRef} style={canvasStyle} />
          </div>
          {inputLocked ? (
            <div className="terminal-copy-notice" role="status">{t("terminal.connection.inputLocked")}</div>
          ) : copiedAt !== 0 && !isViewing ? (
            <div className="terminal-copy-notice" role="status">{t("terminal.selection.copied")}</div>
          ) : linkNotice !== null ? (
            <div className="terminal-copy-notice" role="status">{linkNotice}</div>
          ) : null}
          {searchOpen && searchAddonRef.current ? (
            <TerminalSearchBar
              search={searchAddonRef.current}
              locale={locale}
              onClose={() => {
                setSearchOpen(false);
                terminalRef.current?.focus();
              }}
            />
          ) : null}
        </div>
        {/* A read-only session takes no input, so the bar stays away rather than offering keys that
            would go nowhere. */}
        {mobile && !isViewing ? (
          <div className="terminal-mobile-dock">
            {mobileDockTop}
            {awaitingConfirm ? <TerminalConfirmRow locale={locale} disabled={inputLocked} onKey={sendBarKey} onText={sendBarText} /> : null}
            <MobileTerminalKeyBar
              locale={locale}
              modifiers={latchedModifiers}
              ctrlLocked={ctrlLocked}
              disabled={inputLocked}
              onToggleModifier={toggleBarModifier}
              onToggleKeyboard={toggleSoftKeyboard}
              onKey={sendBarKey}
              onText={sendBarText}
            />
          </div>
        ) : keyBarVisible && !isViewing ? (
          <TerminalKeyBar
            locale={locale}
            modifiers={latchedModifiers}
            expanded={keyPanelOpen}
            onToggleModifier={toggleBarModifier}
            onToggleExpanded={toggleKeyPanel}
            onKey={sendBarKey}
            onText={sendBarText}
          />
        ) : null}
      </div>
    </section>
  );
}

function baseTerminalThemeFor(theme: TerminalPaletteId): ITheme {
  switch (theme) {
    case "dark": return DARK_TERMINAL_THEME;
    case "light": return LIGHT_TERMINAL_THEME;
    case "mobile-dark": return MOBILE_DARK_TERMINAL_THEME;
    case "mobile-light": return MOBILE_LIGHT_TERMINAL_THEME;
  }
}

/* 터미널 필드의 단일층 규약 — xterm 필드(cols×rows 격자)는 패널 본문을 꽉 채우지 못하므로,
   필드와 남는 거터가 서로 다른 층을 칠하면 경계 띠가 어긋난다(실측). 그래서:
   - 다크 + 게이트 열림: xterm 배경은 알파 0으로 비우고(RGB는 아래 glassFieldClearColor 참조),
     Agent Objective은 그 Objective을 담은 패널의 panel tint를, 독립 Shell은 .terminal-shell/expanded
     slot의 terminal tint를 필드·거터 한 겹으로 공유한다. 다크는 minimumContrastRatio=1이라
     투명 배경이 대비 보정에 관여하지 않는다.
   - 게이트 닫힘: mCR이 배경 실색을 요구하므로 xterm은 채널 계산값(불투명 --surface-panel)을
     그대로 받는다 — 컨테이너도 같은 채널을 칠해 필드·거터가 같은 값으로 만난다.
     라이트는 언제나 이쪽이다. theme.css가 라이트의
     --glass-panel-face를 설정과 무관하게 불투명으로 유지하므로
     readLiquidGlassPaneActive()는 false다. 아래 LIGHT_TERMINAL_THEMES 조건은 그래서
     제품 경로에서는 이미 참인 조건을 한 번 더 세우는 둘째 자물쇠다 — 남겨 둔다. 이 한 곳이
     틀리면 밝은 바탕에서 allowTransparency가 켜져 획 잉크가 18.2% 사라지는데(dpr=2 실측),
     그 비용에 비하면 조건 하나는 공짜다.
   xterm은 CSS 변수를 못 받으므로 계산값을 읽고, 압축 CSS의 oklch 변형(`.022` 선행 0
   생략·% 알파)을 xterm 파서가 검정으로 낙하시키므로(실측) canvas로 rgba() 정규화해 넘긴다.
   위 ITheme의 background 리터럴은 토큰을 읽을 수 없는 환경(jsdom·SSR)의 폴백이다. */
export function resolvePanelSurface(
  theme: TerminalPaletteId,
  fallback: string,
  surface: "panel" | "shell" = "panel",
): string {
  if (typeof document === "undefined") return fallback;
  const rootStyle = getComputedStyle(document.documentElement);
  if (!LIGHT_TERMINAL_THEMES.has(theme) && readLiquidGlassPaneActive()) {
    return glassFieldClearColor(surface === "shell" ? "--glass-tint-terminal" : "--glass-tint-terminal-floor", rootStyle);
  }
  const resolved = rootStyle.getPropertyValue("--glass-tint-terminal").trim();
  if (!resolved) return fallback;
  return normalizeCssColorToRgba(resolved) ?? fallback;
}

/* 다크 유리에서 필드를 비우는 값 — 알파는 0이지만 RGB는 검정이 아니라 유리 톤이어야 한다.
   xterm은 dim(SGR 2)을 `BgFlags.DIM`, 즉 **배경 워드의 비트**로 싣는다. WebGL RectangleRenderer는
   배경 사각형을 그릴지를 `bg !== 0` 하나로 판정하므로(updateBackgrounds), 배경이 default인 dim 셀도
   사각형 대상이 되고, 그 사각형은 테마 배경색을 쓰면서 알파를 상수 1로 덮어쓴다(_updateRectangle).
   화면 전체를 지우는 뷰포트 사각형만 알파를 보존하므로, 필드는 투명한데 dim 셀만 불투명해진다.
   `rgba(0,0,0,0)`을 넘기면 그 셀이 순수 검정으로 칠해진다 — Claude Code가 diff 거터를 dim으로
   찍는 것이 실측으로 확인됐고(PTY 원시 바이트), 유리 위에 검정 블록으로 드러났다.
   그래서 Objective은 유리 유효색의 불투명 근사(--glass-tint-terminal-floor)를, 독립 Shell은
   실제 terminal tint를 RGB에 싣는다: 알파 0이라 필드 자체는 뒤의 면과 blur를 통과시키고,
   알파가 1로 강제되는 dim 사각형만 각 면과 가까운 색이 된다. 유리는 뒤에 오는 것에 따라
   유효색이 흔들리므로 이 값은 일치가 아니라 근사다. */
function glassFieldClearColor(
  token: "--glass-tint-terminal-floor" | "--glass-tint-terminal",
  rootStyle: CSSStyleDeclaration = getComputedStyle(document.documentElement),
): string {
  const floor = rootStyle.getPropertyValue(token).trim();
  // 빈 값을 프로브에 넘기면 fillStyle 할당이 무시되어 직전 색이 그대로 읽힌다 — 여기서 끊는다.
  if (!floor) return "rgba(0, 0, 0, 0)";
  const channels = /^rgba?\(([^)]+)\)$/i.exec(normalizeCssColorToRgba(floor) ?? "")?.[1]?.split(",");
  if (!channels || channels.length < 3) return "rgba(0, 0, 0, 0)";
  return `rgba(${channels[0]?.trim()}, ${channels[1]?.trim()}, ${channels[2]?.trim()}, 0)`;
}

let colorProbeCtx: CanvasRenderingContext2D | null | undefined;

function normalizeCssColorToRgba(color: string): string | null {
  if (colorProbeCtx === undefined) {
    try {
      const probe = document.createElement("canvas");
      probe.width = 1;
      probe.height = 1;
      colorProbeCtx = probe.getContext("2d", { willReadFrequently: true });
      if (colorProbeCtx) colorProbeCtx.globalCompositeOperation = "copy";
    } catch {
      colorProbeCtx = null;
    }
  }
  if (!colorProbeCtx) return color;
  try {
    colorProbeCtx.fillStyle = color;
    colorProbeCtx.fillRect(0, 0, 1, 1);
    const d = colorProbeCtx.getImageData(0, 0, 1, 1).data;
    // noUncheckedIndexedAccess: 픽셀 인덱스 접근은 undefined 후보라 기본값으로 좁힌다.
    return `rgba(${d[0] ?? 0}, ${d[1] ?? 0}, ${d[2] ?? 0}, ${((d[3] ?? 255) / 255).toFixed(3)})`;
  } catch {
    return color;
  }
}

/* xterm의 allowTransparency는 "필드가 실제로 반투명한가" 하나에서만 파생된다 — 테마도
   게이트도 여기서 다시 판정하지 않고, resolvePanelSurface가 이미 정한 배경의 알파를 읽는다.

   상수 true로 두면 안 된다. 이 옵션은 투명도 지원 여부가 아니라 글리프 래스터 경로를 고른다:
   false면 TextureAtlas의 임시 캔버스가 {alpha:false}라 배경을 아는 상태에서 감마 보정된 텍스트가
   구워지고, clearColor()가 배경과 일치하는 픽셀만 비워 AA 경계까지 알파 255의 사전합성 RGB로
   아틀라스에 남는다(GPU는 복사만 한다). true면 글리프가 투명 위에 선형 커버리지 알파로만 그려지고
   GlyphRenderer가 sRGB 바이트 공간에서 다시 합성한다 — 감마 미보정 lerp는 밝은 바탕 위 어두운
   잉크의 커버리지를 과소 표현한다. 라이트(불투명 종이) 터미널에서 획 잉크가 18.2% 사라지고
   가장자리가 거칠어지는 것이 dpr=2 실측으로 확인됐다(다크는 반대 부호로 +2.6%라 드러나지 않았다).
   즉 불투명 배경에서 true는 이득이 없고 비용만 있다. */
export function terminalFieldIsTranslucent(background: string): boolean {
  const channels = /^rgba?\(([^)]+)\)$/i.exec(background.trim())?.[1]?.split(",");
  // rgba()가 아니면 resolvePanelSurface가 정규화를 못 한 환경이다(ITheme 폴백, 또는 canvas 프로브
  // 부재로 되돌아온 원문 oklch). 둘 다 xterm 자신도 알파를 파싱하지 못하는 환경이므로 불투명으로
  // 읽는다. 알파가 실제로 필요한 유일한 경로(다크+게이트 열림)는 glassFieldClearColor()가 폴백까지
  // 포함해 언제나 rgba() 형태로 돌려주므로 여기서 항상 검출된다.
  if (!channels) return false;
  return channels.length > 3 && Number.parseFloat(channels[3] ?? "1") < 1;
}

/* 게이트가 열려 있을 때만 패널 안쪽 면이 transparent다 — reduced-transparency·테마 극성을
   개별로 다시 판정하지 않고 채널 계산값 하나를 진실로 삼는다.
   특히 극성은 여기서 다시 묻지 않는다: 라이트를 닫는 일은 CSS 게이트가 하고, 이 함수는
   그 결과만 읽는다. JS에 극성 분기를 심으면 진실이 두 벌이 된다. */
export function readLiquidGlassPaneActive(): boolean {
  if (typeof document === "undefined") return false;
  return getComputedStyle(document.documentElement).getPropertyValue("--glass-panel-face").trim() === "transparent";
}

function terminalThemeFor(theme: TerminalPaletteId, surface: "panel" | "shell"): ITheme {
  const base = baseTerminalThemeFor(theme);
  return { ...base, background: resolvePanelSurface(theme, base.background ?? "", surface) };
}

export function syncTerminalViewportBackground(container: HTMLElement, theme: ITheme): void {
  const viewport = container.querySelector<HTMLElement>(".xterm-viewport");
  if (!viewport) return;
  if (theme.background) {
    // xterm 6은 테마 배경을 새 scroll host에만 적용하므로, 남는 viewport 영역도 같은 색으로 맞춘다.
    viewport.style.backgroundColor = theme.background;
  } else {
    viewport.style.removeProperty("background-color");
  }
}

interface TerminalAlternateScreenEdgeFill {
  readonly setActive: (active: boolean) => void;
  readonly schedulePaint: () => void;
  readonly dispose: () => void;
}

interface TerminalAlternateScreenEdgeFillOptions {
  readonly terminal: Pick<XtermTerminal, "buffer" | "cols" | "rows" | "onDimensionsChange" | "options">;
  readonly container: HTMLElement;
  readonly screen: HTMLElement;
  readonly createCanvas?: (edge: "right" | "bottom") => HTMLCanvasElement;
  readonly requestFrame?: (callback: FrameRequestCallback) => number;
  readonly cancelFrame?: (handle: number) => void;
  readonly devicePixelRatio?: () => number;
}

export function createTerminalAlternateScreenEdgeFill(
  terminal: TerminalAlternateScreenEdgeFillOptions["terminal"],
  container: HTMLElement,
  screen: HTMLElement,
): TerminalAlternateScreenEdgeFill;
export function createTerminalAlternateScreenEdgeFill(options: TerminalAlternateScreenEdgeFillOptions): TerminalAlternateScreenEdgeFill;
export function createTerminalAlternateScreenEdgeFill(
  terminalOrOptions: TerminalAlternateScreenEdgeFillOptions["terminal"] | TerminalAlternateScreenEdgeFillOptions,
  container?: HTMLElement,
  screen?: HTMLElement,
): TerminalAlternateScreenEdgeFill {
  const options = "terminal" in terminalOrOptions
    ? terminalOrOptions
    : { terminal: terminalOrOptions, container: container!, screen: screen! };
  const { terminal } = options;
  const rightCanvas = options.createCanvas?.("right") ?? document.createElement("canvas");
  const bottomCanvas = options.createCanvas?.("bottom") ?? document.createElement("canvas");
  const requestFrame = options.requestFrame ?? ((callback: FrameRequestCallback) => window.requestAnimationFrame(callback));
  const cancelFrame = options.cancelFrame ?? ((handle: number) => window.cancelAnimationFrame(handle));
  const readDevicePixelRatio = options.devicePixelRatio ?? (() => window.devicePixelRatio || 1);
  rightCanvas.className = "terminal-alternate-screen-edge-fill terminal-alternate-screen-edge-fill--right";
  bottomCanvas.className = "terminal-alternate-screen-edge-fill terminal-alternate-screen-edge-fill--bottom";
  rightCanvas.setAttribute("aria-hidden", "true");
  bottomCanvas.setAttribute("aria-hidden", "true");
  // xterm renderer의 screen 자식으로 canvas를 끼우지 않는다. WebGL/DOM renderer는 그 subtree를
  // 자기 레이어로 소유한다. 두 strip은 TerminalSurface mount 단의 형제이며 남는 영역만 점유한다.
  options.container.append(rightCanvas, bottomCanvas);

  let active = false;
  let disposed = false;
  let frame: number | null = null;
  let repaintRequested = false;
  let settlePaintPending = false;

  const hideCanvas = (canvas: HTMLCanvasElement) => {
    canvas.hidden = true;
    canvas.width = 0;
    canvas.height = 0;
  };
  const hide = () => {
    hideCanvas(rightCanvas);
    hideCanvas(bottomCanvas);
  };

  const sizeCanvas = (
    canvas: HTMLCanvasElement,
    left: number,
    top: number,
    width: number,
    height: number,
    dpr: number,
  ): CanvasRenderingContext2D | null => {
    if (width < 0.5 || height < 0.5) {
      hideCanvas(canvas);
      return null;
    }
    canvas.hidden = false;
    canvas.style.left = `${left}px`;
    canvas.style.top = `${top}px`;
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;
    canvas.width = Math.max(1, Math.ceil(width * dpr));
    canvas.height = Math.max(1, Math.ceil(height * dpr));
    const context = canvas.getContext("2d");
    if (!context) return null;
    context.setTransform(dpr, 0, 0, dpr, 0, 0);
    context.clearRect(0, 0, width, height);
    return context;
  };

  const paint = () => {
    frame = null;
    const containerRect = options.container.getBoundingClientRect();
    const screenRect = options.screen.getBoundingClientRect();
    const canvasWidth = screenRect.width;
    const canvasHeight = screenRect.height;
    if (disposed || !active || canvasWidth <= 0 || canvasHeight <= 0) {
      hide();
      return;
    }
    const screenLeft = screenRect.left - containerRect.left;
    const screenTop = screenRect.top - containerRect.top;
    const rightRemainder = Math.max(0, containerRect.right - screenRect.right);
    const bottomRemainder = Math.max(0, containerRect.bottom - screenRect.bottom);
    if (rightRemainder < 0.5 && bottomRemainder < 0.5) {
      hide();
      return;
    }

    const dpr = readDevicePixelRatio();
    // xterm의 public dimensions 이벤트는 resize 중 DOM screen rect보다 한 프레임 늦을 수 있다.
    // fill은 실제로 보이는 grid 경계만 잇기 때문에 paint 시점의 screen rect를 geometry authority로 쓴다.
    const rightContext = sizeCanvas(
      rightCanvas,
      screenLeft + canvasWidth,
      screenTop,
      rightRemainder,
      canvasHeight + bottomRemainder,
      dpr,
    );
    const bottomContext = sizeCanvas(
      bottomCanvas,
      screenLeft,
      screenTop + canvasHeight,
      canvasWidth,
      bottomRemainder,
      dpr,
    );
    const buffer = terminal.buffer.active;
    const viewportY = buffer.viewportY;
    const theme = terminal.options.theme ?? {};
    const rowHeight = canvasHeight / terminal.rows;
    const columnWidth = canvasWidth / terminal.cols;

    if (rightContext) {
      for (let row = 0; row < terminal.rows; row += 1) {
        rightContext.fillStyle = terminalCellVisualBackground(
          buffer.getLine(viewportY + row)?.getCell(terminal.cols - 1),
          theme,
        );
        rightContext.fillRect(0, row * rowHeight, rightRemainder, rowHeight + 0.5);
      }
      rightContext.fillStyle = terminalCellVisualBackground(
        buffer.getLine(viewportY + terminal.rows - 1)?.getCell(terminal.cols - 1),
        theme,
      );
      rightContext.fillRect(0, canvasHeight, rightRemainder, bottomRemainder);
    }

    if (bottomContext) {
      const lastLine = buffer.getLine(viewportY + terminal.rows - 1);
      for (let column = 0; column < terminal.cols; column += 1) {
        bottomContext.fillStyle = terminalCellVisualBackground(lastLine?.getCell(column), theme);
        bottomContext.fillRect(column * columnWidth, 0, columnWidth + 0.5, bottomRemainder);
      }
    }
  };

  const schedulePaint = () => {
    if (disposed || !active) return;
    if (frame !== null) {
      repaintRequested = true;
      return;
    }
    repaintRequested = false;
    frame = requestFrame(() => {
      paint();
      const shouldRepaint = repaintRequested;
      const shouldSettle = settlePaintPending;
      repaintRequested = false;
      settlePaintPending = false;
      // requestAnimationFrame 안에서 schedule하면 frame handle이 아직 남아 coalescing gate에 막힌다.
      // 먼저 현재 frame을 비운 뒤, 겹친 변경이나 xterm의 다음-frame screen commit을 이어 칠한다.
      if (!disposed && active && (shouldRepaint || shouldSettle)) schedulePaint();
    });
  };

  const dimensionsSubscription = terminal.onDimensionsChange(() => {
    settlePaintPending = true;
    schedulePaint();
  });
  // xterm은 renderer canvas와 `.xterm-screen` CSS 크기를 dimensions 이벤트보다 늦게 commit할 수 있다.
  // 실제 screen box의 변화 자체도 관찰해야 최대화 직후 옛 920×448 경계에 strip이 멈추지 않는다.
  const screenResizeObserver = typeof ResizeObserver === "undefined"
    ? null
    : new ResizeObserver(() => schedulePaint());
  screenResizeObserver?.observe(options.screen);

  return {
    setActive: (next) => {
      active = next;
      if (active) schedulePaint();
      else hide();
    },
    schedulePaint,
    dispose: () => {
      disposed = true;
      if (frame !== null) cancelFrame(frame);
      dimensionsSubscription.dispose();
      screenResizeObserver?.disconnect();
      rightCanvas.remove();
      bottomCanvas.remove();
    },
  };
}

function terminalCellVisualBackground(
  cell: ReturnType<NonNullable<ReturnType<XtermTerminal["buffer"]["active"]["getLine"]>>["getCell"]> | undefined,
  theme: ITheme,
): string {
  if (!cell) return theme.background ?? "transparent";
  const useForeground = cell.isInverse() !== 0;
  const color = useForeground ? cell.getFgColor() : cell.getBgColor();
  const isRgb = useForeground ? cell.isFgRGB() : cell.isBgRGB();
  const isPalette = useForeground ? cell.isFgPalette() : cell.isBgPalette();
  if (isRgb) return `rgb(${color >> 16 & 0xff}, ${color >> 8 & 0xff}, ${color & 0xff})`;
  if (isPalette) return terminalPaletteColor(color, theme);
  return useForeground ? theme.foreground ?? theme.background ?? "transparent" : theme.background ?? "transparent";
}

const TERMINAL_ANSI_THEME_KEYS = [
  "black", "red", "green", "yellow", "blue", "magenta", "cyan", "white",
  "brightBlack", "brightRed", "brightGreen", "brightYellow", "brightBlue", "brightMagenta", "brightCyan", "brightWhite",
] as const;

function terminalPaletteColor(index: number, theme: ITheme): string {
  if (index < TERMINAL_ANSI_THEME_KEYS.length) {
    return theme[TERMINAL_ANSI_THEME_KEYS[index] ?? "black"] ?? theme.background ?? "transparent";
  }
  const extended = theme.extendedAnsi?.[index - TERMINAL_ANSI_THEME_KEYS.length];
  if (extended) return extended;
  if (index < 232) {
    const value = index - 16;
    const levels = [0, 95, 135, 175, 215, 255];
    return `rgb(${levels[Math.floor(value / 36)] ?? 0}, ${levels[Math.floor(value / 6) % 6] ?? 0}, ${levels[value % 6] ?? 0})`;
  }
  const level = 8 + (index - 232) * 10;
  return `rgb(${level}, ${level}, ${level})`;
}

function scrollTerminalToBottom(terminal: XtermTerminal | null): void {
  if (!terminal) return;
  terminal.scrollToBottom();
  if (terminal.rows > 0) terminal.refresh(0, terminal.rows - 1);
}

function scrollTerminalToLine(terminal: XtermTerminal | null, line: number): void {
  if (!terminal) return;
  terminal.scrollToLine(line);
  if (terminal.rows > 0) terminal.refresh(0, terminal.rows - 1);
}

interface TerminalScrollGestureTracker {
  readonly dispose: () => void;
}

export function createTerminalScrollGestureTracker(
  container: HTMLElement,
  keyboardTarget: HTMLElement,
  recordUserViewportChange: () => void,
): TerminalScrollGestureTracker {
  const scrollHost = container.querySelector<HTMLElement>(".xterm-scrollable-element")
    ?? container.querySelector<HTMLElement>(".xterm-viewport");
  if (!scrollHost) return { dispose: () => undefined };

  let pointerScrolling = false;
  let gestureFrame: number | null = null;

  const scheduleUserViewportRecord = () => {
    if (gestureFrame !== null) window.cancelAnimationFrame(gestureFrame);
    // xterm synchronizes its DOM viewport on the frame after key/wheel handling. Read the public
    // buffer position after that synchronization instead of trying to correlate onScroll timing.
    gestureFrame = window.requestAnimationFrame(() => {
      gestureFrame = window.requestAnimationFrame(() => {
        gestureFrame = null;
        recordUserViewportChange();
      });
    });
  };
  const onWheel = () => scheduleUserViewportRecord();
  const onTouchStart = () => { pointerScrolling = true; };
  const onPointerDown = (event: PointerEvent) => {
    // 구형 네이티브 스크롤바와 xterm 6 커스텀 스크롤바, 터치 패닝을 모두 사용자 제스처로 분류한다.
    pointerScrolling = isTerminalScrollPointer(event, scrollHost);
  };
  const onViewportScroll = () => {
    if (pointerScrolling) scheduleUserViewportRecord();
  };
  const onPointerEnd = () => {
    const shouldRecord = pointerScrolling;
    pointerScrolling = false;
    if (shouldRecord) scheduleUserViewportRecord();
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (isTerminalScrollbackKey(event)) scheduleUserViewportRecord();
  };

  // xterm 핸들러보다 먼저 제스처 경계를 포착하고, xterm 동기화 뒤의 public viewport를 기록한다.
  scrollHost.addEventListener("wheel", onWheel, { capture: true, passive: true });
  scrollHost.addEventListener("touchstart", onTouchStart, { capture: true, passive: true });
  scrollHost.addEventListener("touchend", onPointerEnd);
  scrollHost.addEventListener("touchcancel", onPointerEnd);
  scrollHost.addEventListener("pointerdown", onPointerDown, true);
  scrollHost.addEventListener("scroll", onViewportScroll);
  window.addEventListener("pointerup", onPointerEnd);
  window.addEventListener("pointercancel", onPointerEnd);
  keyboardTarget.addEventListener("keydown", onKeyDown, true);

  return {
    dispose: () => {
      scrollHost.removeEventListener("wheel", onWheel, true);
      scrollHost.removeEventListener("touchstart", onTouchStart, true);
      scrollHost.removeEventListener("touchend", onPointerEnd);
      scrollHost.removeEventListener("touchcancel", onPointerEnd);
      scrollHost.removeEventListener("pointerdown", onPointerDown, true);
      scrollHost.removeEventListener("scroll", onViewportScroll);
      window.removeEventListener("pointerup", onPointerEnd);
      window.removeEventListener("pointercancel", onPointerEnd);
      keyboardTarget.removeEventListener("keydown", onKeyDown, true);
      if (gestureFrame !== null) window.cancelAnimationFrame(gestureFrame);
    },
  };
}

export function isTerminalScrollPointer(event: PointerEvent, scrollHost: HTMLElement): boolean {
  if (event.pointerType === "touch" || event.target === scrollHost) return true;
  return event.composedPath().some((target) => {
    const classList = (target as { readonly classList?: { contains: (token: string) => boolean } }).classList;
    return classList?.contains("scrollbar") === true;
  });
}

function isTerminalScrollbackKey(event: KeyboardEvent): boolean {
  return event.key === "PageUp" || event.key === "PageDown" || event.key === "Home" || event.key === "End";
}

export interface TerminalRemoteGridLayout {
  readonly width: number;
  readonly height: number;
  readonly left: number;
  readonly top: number;
  readonly fitScale: number;
  readonly effectiveScale: number;
  readonly mode: "exact" | "letterboxed" | "scaled";
}

/**
 * 입력권이 없는 화면이 서버 격자(`grid.cols × grid.rows`)를 자기 뷰포트에 맞춰
 * 균등 축소(`scaled`) 또는 중앙 여백(`letterboxed`)으로 그릴 캔버스 배치 계산(계약 8절).
 */
export function computeRemoteGridCanvasLayout(params: {
  readonly grid: TerminalGridSize;
  readonly cell: { readonly width: number; readonly height: number };
  readonly viewport: { readonly width: number; readonly height: number };
  readonly appliedZoom: number;
}): TerminalRemoteGridLayout | null {
  const { grid, cell, viewport, appliedZoom } = params;
  if (
    grid.cols <= 0 || grid.rows <= 0
    || cell.width <= 0 || cell.height <= 0
    || viewport.width <= 0 || viewport.height <= 0
    || appliedZoom <= 0
  ) {
    return null;
  }
  const naturalLayoutWidth = grid.cols * cell.width;
  const naturalLayoutHeight = grid.rows * cell.height;
  const visualNaturalWidth = naturalLayoutWidth / appliedZoom;
  const visualNaturalHeight = naturalLayoutHeight / appliedZoom;
  const fitScale = Math.min(1, viewport.width / visualNaturalWidth, viewport.height / visualNaturalHeight);
  const renderedWidth = visualNaturalWidth * fitScale;
  const renderedHeight = visualNaturalHeight * fitScale;
  const left = Math.max(0, Math.floor((viewport.width - renderedWidth) / 2));
  const top = Math.max(0, Math.floor((viewport.height - renderedHeight) / 2));
  const effectiveScale = fitScale / appliedZoom;
  const mode: TerminalRemoteGridLayout["mode"] = fitScale < 0.999
    ? "scaled"
    : left > 0 || top > 0
      ? "letterboxed"
      : "exact";
  return {
    width: Math.ceil(naturalLayoutWidth),
    height: Math.ceil(naturalLayoutHeight),
    left,
    top,
    fitScale,
    effectiveScale,
    mode,
  };
}

export function estimateLocalTerminalGrid(params: {
  readonly cell: { readonly width: number; readonly height: number };
  readonly viewport: { readonly width: number; readonly height: number };
  readonly appliedZoom: number;
}): TerminalGridSize | null {
  const { cell, viewport, appliedZoom } = params;
  if (cell.width <= 0 || cell.height <= 0 || viewport.width <= 0 || viewport.height <= 0 || appliedZoom <= 0) {
    return null;
  }
  const visualCellW = cell.width / appliedZoom;
  const visualCellH = cell.height / appliedZoom;
  const cols = Math.max(2, Math.floor(viewport.width / visualCellW));
  const rows = Math.max(1, Math.floor(viewport.height / visualCellH));
  return { cols, rows };
}

export function sameRemoteGridLayout(a: TerminalRemoteGridLayout | null, b: TerminalRemoteGridLayout | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.width === b.width
    && a.height === b.height
    && a.left === b.left
    && a.top === b.top
    && a.fitScale === b.fitScale
    && a.effectiveScale === b.effectiveScale
    && a.mode === b.mode;
}

export function createTerminalOutputScheduler(
  terminal: XtermTerminal,
  initiallyActive: boolean,
  initialInactiveFlushMs: number,
  afterOutputParsing: (parsedBytes: number) => void,
): TerminalOutputScheduler {
  let active = initiallyActive;
  let inactiveFlushMs = initialInactiveFlushMs;
  let disposed = false;
  let flushTimer: ReturnType<typeof setTimeout> | null = null;
  let pendingBytes = 0;
  let pending: Uint8Array[] = [];
  // drain은 "호출 시점 이전에 write된 바이트"의 파싱 완료만 기다린다(시퀀스 비교). 정지(quiescence)
  // 대기로 구현하면 재접속 직후 PTY가 연속 출력 중일 때 pendingBytes가 계속 차서 입력 구독이
  // 무기한 지연된다 — 폭주 프로세스에 Ctrl+C를 보내야 하는 순간에 입력이 잠기는 회귀가 된다.
  let writeSeq = 0;
  let parsedSeq = 0;
  let pendingDrains: Array<{ readonly seq: number; readonly callback: () => void }> = [];

  const clearFlushTimer = () => {
    if (!flushTimer) return;
    clearTimeout(flushTimer);
    flushTimer = null;
  };

  const runPendingDrains = () => {
    if (disposed || pendingDrains.length === 0) return;
    const ready = pendingDrains.filter((drain) => drain.seq <= parsedSeq);
    if (ready.length === 0) return;
    pendingDrains = pendingDrains.filter((drain) => drain.seq > parsedSeq);
    for (const drain of ready) drain.callback();
  };

  const flush = () => {
    clearFlushTimer();
    if (disposed || pendingBytes === 0) return;
    const output = concatTerminalOutput(pending, pendingBytes);
    pending = [];
    pendingBytes = 0;
    writeSeq += 1;
    const seq = writeSeq;
    const parsedBytes = output.byteLength;
    terminal.write(output, () => {
      parsedSeq = seq;
      // xterm은 write 콜백을 쓰기 큐를 한 칸 넘기기 **전에** 부른다. 그 안에서 resize(fit)가 일어나면
      // resize의 flushSync가 방금 파싱한 같은 청크를 다시 파싱해 출력이 두 번 쓰인다 — 재생 끝(drain)이
      // 모드 복원과 fit을 부르는 새로고침·재부착 경로가 바로 그것이었다(S-05). 콜백 밖으로 미룬다.
      queueMicrotask(() => {
        runPendingDrains();
        if (!disposed) afterOutputParsing(parsedBytes);
      });
    });
  };

  const scheduleFlush = () => {
    if (disposed || flushTimer || pendingBytes === 0) return;
    flushTimer = setTimeout(flush, active ? ACTIVE_OUTPUT_FLUSH_MS : inactiveFlushMs);
  };

  return {
    write: (data) => {
      if (disposed || data.byteLength === 0) return;
      pending.push(data);
      pendingBytes += data.byteLength;
      if (pendingBytes >= MAX_BUFFERED_OUTPUT_BYTES) {
        flush();
        return;
      }
      scheduleFlush();
    },
    drain: (callback) => {
      if (disposed) return;
      flush();
      if (parsedSeq === writeSeq) {
        callback();
        return;
      }
      pendingDrains.push({ seq: writeSeq, callback });
    },
    setActive: (nextActive) => {
      if (active === nextActive) return;
      active = nextActive;
      clearFlushTimer();
      if (active) {
        flush();
        return;
      }
      scheduleFlush();
    },
    // 설정 변경을 살아 있는 터미널에 즉시 적용한다(렌더러 전환과 같은 계약). 대기 중인 타이머는
    // 새 주기로 다시 건다 — 그렇게 하지 않으면 절약에서 즉시로 옮긴 직후 한 번은 옛 주기로 늦게 그려진다.
    setInactiveFlushMs: (nextInactiveFlushMs) => {
      if (inactiveFlushMs === nextInactiveFlushMs) return;
      inactiveFlushMs = nextInactiveFlushMs;
      if (active) return;
      clearFlushTimer();
      scheduleFlush();
    },
    dispose: () => {
      pendingDrains = [];
      flush();
      disposed = true;
      pending = [];
      pendingBytes = 0;
      clearFlushTimer();
    },
  };
}

function concatTerminalOutput(chunks: readonly Uint8Array[], totalBytes: number): Uint8Array {
  if (chunks.length === 1) return chunks[0] ?? new Uint8Array();
  const output = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    output.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return output;
}

/** 터치 키 바는 포인터 정밀도로 판정하며 글꼴 초기 크기와는 독립적이다. */
function prefersTouchTerminal(): boolean {
  return typeof window !== "undefined"
    && typeof window.matchMedia === "function"
    && window.matchMedia("(pointer: coarse)").matches;
}

function isMacPlatform(): boolean {
  return usesAppleCommandKey();
}

function describeFileLinkOutcome(outcome: TerminalFileLinkOutcome, locale?: ConsoleLocale): string | null {
  if (outcome.ok) return null;
  const t = getT(locale);
  switch (outcome.reason) {
    case "not_found": return t("terminal.fileLink.notFound");
    case "outside_theater": return t("terminal.fileLink.outsideTheater");
    case "no_handler":
    case "unsupported": return t("terminal.fileLink.unsupported");
    default: return t("terminal.fileLink.failed");
  }
}

/** RIS — 화면·스크롤백·모드를 모두 처음으로. 다시 붙은 재생이 같은 PTY의 화면을 처음부터 다시 그린다. */
const TERMINAL_FULL_RESET = "\x1bc";
/**
 * Shell 세대는 서버 기동 시각(ms)에서 출발해 PTY마다 1씩 오른다. 같은 서버 안에서는 1씩, 재시작을 넘으면
 * 기동 시각 차이만큼 뛴다 — 이 간격보다 크게 뛰면 Console이 다시 시작된 것으로 본다.
 */
const CONSOLE_RESTART_GENERATION_GAP = 1_000;

/**
 * 앞 셸의 화면을 흐린 글자로 다시 쓴다(화면 초기화는 부르는 쪽이 정한다). 색은 잃지만 무엇이 지나갔는지는
 * 남고, 새 셸의 출력과 섞여 읽히지 않는다. 화면에 보였던 줄 그대로(물리 행) 옮기고, 그동안 자동 줄바꿈을
 * 꺼 새 폭이 더 좁으면 줄 끝이 잘리게 한다 — 이어 붙여 새 폭으로 다시 접으면 단어 한가운데서 꺾인다
 * ("RE / ADME.md", D7).
 */
function staleTranscript(terminal: XtermTerminal): string {
  const buffer = terminal.buffer.normal;
  const lines: string[] = [];
  for (let y = 0; y < buffer.length; y += 1) {
    lines.push(buffer.getLine(y)?.translateToString(true) ?? "");
  }
  while (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  if (lines.length === 0) return "";
  const body = lines.map((line) => line.replace(/[\x00-\x1f\x7f]/g, "")).join("\r\n");
  return `\x1b[?7l\x1b[2m${body}\x1b[0m\x1b[?7h\r\n`;
}

/** 새 셸이 시작된 자리. 흐린 앞 화면과 갈리도록 테마 강조색(cyan)·굵게 쓴다. */
function sessionDivider(reason: TerminalCarryOver["reason"], locale: ConsoleLocale | undefined): string {
  const time = new Date().toLocaleTimeString(locale ?? "en", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const label = getT(locale)(reason === "consoleRestarted" ? "terminal.session.consoleRestarted" : "terminal.session.replaced", { time });
  return `\x1b[1;36m── ${label} ──\x1b[0m\r\n`;
}

/** 갈아 끼운 표면이 앞 화면 폭까지 넓어지기를 더 기다리는 상한과 그동안 다시 맞추는 간격. */
const CARRY_WIDTH_WAIT_MS = 600;
const CARRY_WIDTH_POLL_MS = 50;
/** 배치가 이만큼 바뀌지 않으면 자리를 잡은 것으로 본다. */
const LAYOUT_QUIET_MS = 150;
/** 계속 흔들려도 이 이상은 기다리지 않는다 — 셸 연결이 눈에 띄게 늦어지면 안 된다. */
const LAYOUT_QUIET_CAP_MS = 800;

/** 컨테이너 크기가 `LAYOUT_QUIET_MS` 동안 바뀌지 않을 때까지(최대 `LAYOUT_QUIET_CAP_MS`) 기다린다. */
function waitForQuietLayout(element: HTMLElement): Promise<void> {
  return new Promise((resolve) => {
    let quietTimer: ReturnType<typeof setTimeout> | null = null;
    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      if (quietTimer) clearTimeout(quietTimer);
      clearTimeout(capTimer);
      observer.disconnect();
      resolve();
    };
    const arm = () => {
      if (quietTimer) clearTimeout(quietTimer);
      quietTimer = setTimeout(finish, LAYOUT_QUIET_MS);
    };
    const capTimer = setTimeout(finish, LAYOUT_QUIET_CAP_MS);
    const observer = new ResizeObserver(arm);
    observer.observe(element);
    arm();
  });
}
