import { LIFECYCLE_WAIT_NOTICE_MS } from "@fleet-console/protocol/lifecycle";
import type { DesktopBrandTarget } from "@fleet-console/protocol/desktop/brand";
import { describeConsoleLifecycleWait, parseConsoleLifecycleWait, type ConsoleLifecycleWait } from "@fleet-console/protocol/lifecycle/wait";

import type { EntryPageSnapshot, EntryPageWebContents, EntryPalette, EntryTone, EntryZoom } from "./entry-page.js";
import type { HomeContractCheckResult } from "./home-contract.js";

export type RuntimeEntryState =
  | "wsl"
  | "compatibility"
  | "checking"
  | "node"
  | "installing"
  | "offline"
  | "firstfail"
  | "update-required"
  | "starting"
  | "waiting"
  | "dev";

type EntryWait = Exclude<ConsoleLifecycleWait, "update-preflight">;

export type EntryLanguage = "ko" | "en";

export interface LaunchWindow {
  isDestroyed?(): boolean;
  loadURL(url: string): Promise<void>;
  show(): void;
  webContents: EntryPageWebContents & { navigationHistory: { clear(): void } };
}

export interface LaunchControllerDependencies {
  readonly createWindow: () => Promise<LaunchWindow>;
  readonly handoffOrigin: (origin: string) => void;
  /** `--own-screen` 전용: 집 Console 대신 창에 실을 자기 화면 문서 URL(`fleet-desktop://app/index.html`). */
  readonly screenUrl?: string;
  /** `--own-screen` 전용: 화면 문서가 `shell.signalReady()`를 부를 때까지(상한 포함) 기다린다. */
  readonly waitForScreenReady?: () => Promise<void>;
  readonly synchronizeTheme?: (origin: string) => Promise<void>;
  readonly onConsoleLoaded?: () => void;
  readonly pushEntry: (contents: EntryPageWebContents, snapshot: EntryPageSnapshot) => Promise<void>;
  /** 수동 진입 덮개가 있으면 Console을 그 아래 먼저 적재한다. */
  readonly entryContents?: () => EntryPageWebContents | undefined;
  /** 적재된 Console의 선택적 공개 닻. 구현은 반드시 상한을 둔다. */
  readonly brandTarget?: () => Promise<DesktopBrandTarget | undefined>;
  readonly dismissEntry?: () => void;
  readonly startOrAdopt: (report: { wait(wait: EntryWait): void }) => Promise<string>;
  readonly dev?: boolean;
  readonly lang?: EntryLanguage;
  readonly desktopVersion?: string;
  /** 지금 설치돼 있는 관리형 Console 버전. 모르면 null — 버전 줄에서 뺀다. */
  readonly consoleVersion?: () => string | null;
  /** 사용자 테마의 색 — 기억해 둔 것이든 Console이 방금 알린 것이든 지금 아는 최신 값. 모르면 기본 판. */
  readonly palette?: () => EntryPalette | undefined;
  /** 진입 화면과 넘겨받을 Console의 배율 — 넘겨주기 도착 자리를 Console 배율의 맨 위 줄에 맞춘다. 모르면 배율 1 좌표. */
  readonly zoom?: () => EntryZoom | undefined;
  /** 넘겨주기 전 브랜드가 상단 자리로 줄어드는 전환을 기다린다. 기본은 settleEntryHandoff. */
  readonly settleHandoff?: (contents: EntryPageWebContents) => Promise<void>;
  readonly onFirstRunFailure?: () => Promise<boolean>;
  /**
   * 집 Console이 뜬 뒤 화면을 싣기 전에 `/api/v1/contract`를 직접 확인한다.
   * `"compatible"`이면 추가 대기 0으로 기존 경로를 그대로 탄다.
   */
  readonly checkHomeContract?: (origin: string) => Promise<HomeContractCheckResult>;
  /**
   * 계약이 없거나 부족한 집 Console(`"update-server"`)에 대해 필수 업데이트·재기동을 수행한다.
   * 회복된 새 Console URL을 돌려주거나, 지금 갱신할 수 없으면 `null`을 돌려 진입 화면의 "다시 시도"로 넘긴다.
   */
  readonly recoverHomeConsole?: (context: {
    readonly origin: string | null;
    readonly wait: (wait: EntryWait) => void;
    readonly push: (state: RuntimeEntryState, detail?: string, progress?: number) => Promise<void>;
  }) => Promise<string | null>;
  /** 진입 화면의 "다시 시도" 단추 클릭을 기다린다. `false`면 창 닫힘·종료로 보고 화면을 싣지 않는다. */
  readonly waitForUpdateRetry?: () => Promise<boolean>;
  readonly beforeStart?: () => Promise<void>;
  readonly onWindowReady?: (push: (state: RuntimeEntryState, detail?: string, progress?: number) => Promise<void>) => void;
}

export interface LaunchController { start(): Promise<LaunchWindow>; }

/**
 * 진입 CSS의 넘겨주기 전환(entry.css `--handoff-duration`)과 맞춘 대기. 이 시간 안에 문서를
 * 바꾸면 줄어들던 마크가 중간에서 멈춘 채 Console이 그려진다.
 */
export const HANDOFF_SETTLE_MS = 460;

/**
 * 동작 줄이기가 켜져 있으면 진입 CSS가 전환을 없애므로 기다릴 것이 없다 — 그 설정은 진입 렌더러의
 * 미디어 쿼리가 가장 정확히 안다. 묻지 못하면 전환이 도는 쪽으로 보고 기다린다.
 */
export async function settleEntryHandoff(contents: EntryPageWebContents): Promise<void> {
  let reduced = false;
  try { reduced = await contents.executeJavaScript("matchMedia('(prefers-reduced-motion: reduce)').matches") === true; } catch { /* 렌더러가 답하지 못하면 기본 대기 */ }
  if (!reduced) await new Promise<void>((resolve) => setTimeout(resolve, HANDOFF_SETTLE_MS));
}

export function createLaunchController(dependencies: LaunchControllerDependencies): LaunchController {
  const settleHandoff = dependencies.settleHandoff ?? settleEntryHandoff;
  return {
    async start() {
      const window = await dependencies.createWindow();
      const context: EntryContext = {
        dev: dependencies.dev ?? false,
        lang: dependencies.lang ?? "en",
        desktopVersion: dependencies.desktopVersion,
        consoleVersion: dependencies.consoleVersion ?? (() => null),
        palette: dependencies.palette ?? (() => undefined),
        zoom: dependencies.zoom ?? (() => undefined),
      };
      const entry = dependencies.entryContents?.() ?? window.webContents;
      let brandTarget: DesktopBrandTarget | undefined;
      const push = async (state: RuntimeEntryState, detail?: string, progress?: number): Promise<void> => {
        if (window.isDestroyed?.()) return;
        await dependencies.pushEntry(entry, { ...snapshotFor(context, state, detail, progress), ...(brandTarget ? { brandTarget } : {}) });
      };
      await push(context.dev ? "dev" : "checking");
      dependencies.onWindowReady?.(push);
      window.show();
      await dependencies.beforeStart?.();
      if (window.isDestroyed?.()) return window;
      let consoleUrl = "";
      let retryingIncompatibleHome = false;
      while (true) {
        let shouldCheckContract = true;
        const notice = createWaitNotice(push);
        try {
          if (!retryingIncompatibleHome) {
            consoleUrl = await dependencies.startOrAdopt({ wait: notice.wait });
          } else {
            await push("checking");
            if (dependencies.recoverHomeConsole) {
              const recoveredUrl = await dependencies.recoverHomeConsole({
                origin: consoleUrl ? new URL(consoleUrl).origin : null,
                wait: notice.wait,
                push,
              });
              if (recoveredUrl) consoleUrl = recoveredUrl;
              else shouldCheckContract = false;
            } else {
              consoleUrl = await dependencies.startOrAdopt({ wait: notice.wait });
            }
          }
        } catch (error) {
          if (!retryingIncompatibleHome && isFirstRunProcurementFailure(error)) {
            await push("firstfail");
            if (!dependencies.onFirstRunFailure || !await dependencies.onFirstRunFailure()) throw error;
            continue;
          }
          if (retryingIncompatibleHome) {
            shouldCheckContract = false;
          } else {
            throw error;
          }
        } finally {
          notice.cancel();
        }
        if (window.isDestroyed?.()) return window;
        if (!dependencies.checkHomeContract) break;
        if (shouldCheckContract) {
          const contract = await dependencies.checkHomeContract(new URL(consoleUrl).origin);
          if (retryingIncompatibleHome ? (contract === "compatible" || contract === "update-screen") : contract !== "update-server") break;

          if (!retryingIncompatibleHome && dependencies.recoverHomeConsole) {
            const recoverNotice = createWaitNotice(push);
            try {
              const recoveredUrl = await dependencies.recoverHomeConsole({
                origin: new URL(consoleUrl).origin,
                wait: recoverNotice.wait,
                push,
              });
              if (window.isDestroyed?.()) return window;
              if (recoveredUrl) {
                consoleUrl = recoveredUrl;
                const rechecked = await dependencies.checkHomeContract(new URL(consoleUrl).origin);
                if (rechecked === "compatible" || rechecked === "update-screen") break;
              }
            } catch {
              // 필수 업데이트 실패는 진입 화면의 "다시 시도" 안내로 넘겨 화면의 막다른 배너를 띄우지 않는다.
            } finally {
              recoverNotice.cancel();
            }
          }
        }

        if (window.isDestroyed?.()) return window;
        retryingIncompatibleHome = true;
        await push("update-required");
        if (!dependencies.waitForUpdateRetry) {
          throw new Error("home_console_update_required");
        }
        if (!await dependencies.waitForUpdateRetry() || window.isDestroyed?.()) return window;
      }
      if (window.isDestroyed?.()) return window;
      const origin = new URL(consoleUrl).origin;
      const targetUrl = dependencies.screenUrl ?? consoleUrl;
      dependencies.handoffOrigin(origin);
      await dependencies.synchronizeTheme?.(origin);
      try {
        // 덮개는 입력과 포커스를 쥔 채 남고, 문서는 그 아래 먼저 그려진다.
        if (entry !== window.webContents && !window.isDestroyed?.()) {
          await window.loadURL(targetUrl);
          if (dependencies.waitForScreenReady && !window.isDestroyed?.()) {
            await dependencies.waitForScreenReady().catch(() => undefined);
          }
          brandTarget = await dependencies.brandTarget?.().catch(() => undefined);
        }
        await push("starting", "ready");
        if (!window.isDestroyed?.()) await settleHandoff(entry);
        if (!window.isDestroyed?.()) {
          if (entry === window.webContents) {
            await window.loadURL(targetUrl);
            if (dependencies.waitForScreenReady && !window.isDestroyed?.()) {
              await dependencies.waitForScreenReady().catch(() => undefined);
            }
          }
          if (!window.isDestroyed?.()) window.webContents.navigationHistory.clear();
        }
        if (!window.isDestroyed?.()) dependencies.onConsoleLoaded?.();
      } finally {
        // 닻·렌더러·적재 실패 어느 쪽도 덮개만 남겨 창을 가리지 않는다.
        dependencies.dismissEntry?.();
      }
      return window;
    },
  };
}

/**
 * 대기 문장은 계약의 LIFECYCLE_WAIT_NOTICE_MS가 지난 뒤에만 진입 화면에 올린다. 그보다 짧게 끝나는 대기는
 * 조용하다. 한 번 올린 뒤에 이어지는 대기는 바로 올리고, 아직 올리기 전이면 마지막 대기 이름으로 바꿔 올린다.
 */
function createWaitNotice(push: (state: RuntimeEntryState, detail?: string) => Promise<void>): { readonly wait: (wait: EntryWait) => void; readonly cancel: () => void } {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let shown = false;
  let current: EntryWait | null = null;
  return {
    wait: (wait) => {
      current = wait;
      if (shown) {
        void push("waiting", wait);
        return;
      }
      timer ??= setTimeout(() => {
        shown = true;
        if (current !== null) void push("waiting", current);
      }, LIFECYCLE_WAIT_NOTICE_MS);
    },
    cancel: () => {
      if (timer !== null) clearTimeout(timer);
      timer = null;
    },
  };
}

function isFirstRunProcurementFailure(error: unknown): error is Error {
  return error instanceof Error && error.message === "console_runtime_unavailable";
}

interface EntryContext {
  readonly dev: boolean;
  readonly lang: EntryLanguage;
  readonly desktopVersion?: string;
  readonly consoleVersion: () => string | null;
  readonly palette: () => EntryPalette | undefined;
  readonly zoom: () => EntryZoom | undefined;
}

interface EntryLine {
  readonly tone: EntryTone;
  readonly title: string;
  readonly detail?: string;
  readonly actionLabel?: string;
  readonly progress?: number | "indeterminate";
  readonly handoff?: boolean;
}

const COPY = {
  ko: {
    tagline: "에이전트 작업을 한 화면에서",
    checking: "업데이트 확인 중",
    wsl: "WSL Console 시작 중",
    compatibility: "이 컴퓨터의 Console을 업데이트해야 합니다",
    compatibilityDetail: "현재 Desktop과 호환되는 버전을 확인하고 있어요.",
    node: "실행 환경을 받는 중",
    nodeDetail: "Node.js",
    installing: (target: string) => `${target} 설치 중`,
    installingFallback: "Fleet Console 설치 중",
    offlineInstallFailed: "업데이트를 설치하지 못했어요",
    offlineUnreachable: "업데이트를 확인하지 못했어요",
    offlineDetail: "설치된 버전으로 시작해요",
    firstfail: "Fleet Console을 설치하지 못했어요",
    firstfailDetail: "연결을 확인한 뒤 다시 시도해 주세요",
    updateRequired: "이 컴퓨터의 Fleet Console 업데이트가 필요합니다",
    updateRequiredDetail: "네트워크 연결을 확인한 뒤 다시 시도해 주세요",
    retryAction: "다시 시도",
    starting: "Console 시작 중",
    ready: "준비됐어요",
    devDetail: "개발 빌드 · 업데이트 건너뜀",
    wait: {
      "owner-starting": "Console 시작 중",
      "spawned-starting": "Console 시작 중",
      "owner-stopping": "Console 종료를 기다리는 중",
      "stop-ladder": "Console 종료를 기다리는 중",
    },
  },
  en: {
    tagline: "Agent work, on one screen",
    checking: "Checking for updates",
    wsl: "Starting WSL Console",
    compatibility: "This computer’s Console needs an update",
    compatibilityDetail: "Checking for a version compatible with this Desktop.",
    node: "Downloading the runtime",
    nodeDetail: "Node.js",
    installing: (target: string) => `Installing ${target}`,
    installingFallback: "Installing Fleet Console",
    offlineInstallFailed: "Couldn't install the update",
    offlineUnreachable: "Couldn't check for updates",
    offlineDetail: "Starting with the installed version",
    firstfail: "Couldn't install Fleet Console",
    firstfailDetail: "Check your connection and try again",
    updateRequired: "Fleet Console on this computer needs an update",
    updateRequiredDetail: "Check your connection and try again",
    retryAction: "Try again",
    starting: "Starting Console",
    ready: "Ready",
    devDetail: "Development build · updates skipped",
    wait: {
      "owner-starting": "Starting Console",
      "spawned-starting": "Starting Console",
      "owner-stopping": "Waiting for Console to shut down",
      "stop-ladder": "Waiting for Console to shut down",
    },
  },
} as const;

function snapshotFor(context: EntryContext, state: RuntimeEntryState, detail?: string, progress?: number): EntryPageSnapshot {
  const copy = COPY[context.lang];
  const line = lineFor(copy, state, detail, progress);
  const palette = context.palette();
  const zoom = context.zoom();
  return {
    platform: process.platform,
    lang: context.lang,
    dev: context.dev,
    tagline: copy.tagline,
    versions: versionLine(context),
    ...line,
    ...(palette ? { palette } : {}),
    ...(zoom ? { zoom } : {}),
  };
}

function lineFor(copy: (typeof COPY)[EntryLanguage], state: RuntimeEntryState, detail?: string, progress?: number): EntryLine {
  // 조달 경로는 진행률을 0으로만 알린다 — 0은 "얼마나 남았는지 모른다"로 읽고 흐르는 막대를 쓴다.
  const bar = typeof progress === "number" && progress > 0 ? progress : "indeterminate";
  switch (state) {
    case "wsl": return { tone: "busy", title: copy.wsl, detail, progress: "indeterminate" };
    case "compatibility": return { tone: "busy", title: copy.compatibility, detail: copy.compatibilityDetail, progress: "indeterminate" };
    case "dev": return { tone: "busy", title: copy.starting, detail: copy.devDetail, progress: "indeterminate" };
    case "node": return { tone: "busy", title: copy.node, detail: copy.nodeDetail, progress: bar };
    case "installing": return { tone: "busy", title: detail ? copy.installing(detail) : copy.installingFallback, progress: bar };
    case "offline": return { tone: "warning", title: detail === "install-failed" ? copy.offlineInstallFailed : copy.offlineUnreachable, detail: copy.offlineDetail };
    case "firstfail": return { tone: "failed", title: copy.firstfail, detail: copy.firstfailDetail };
    case "update-required": return { tone: "failed", title: copy.updateRequired, detail: copy.updateRequiredDetail, actionLabel: copy.retryAction };
    case "starting": return detail === "ready" ? { tone: "done", title: copy.ready, progress: 100, handoff: true } : { tone: "busy", title: copy.starting, progress: "indeterminate" };
    case "waiting": return waitingLine(copy, detail);
    default: return { tone: "busy", title: copy.checking, progress: "indeterminate" };
  }
}

function waitingLine(copy: (typeof COPY)[EntryLanguage], detail: string | undefined): EntryLine {
  const wait = parseConsoleLifecycleWait(detail);
  if (wait === null || wait === "update-preflight") return { tone: "busy", title: copy.checking, progress: "indeterminate" };
  return { tone: "busy", title: copy.wait[wait], detail: describeConsoleLifecycleWait(wait), progress: "indeterminate" };
}

function versionLine(context: EntryContext): string {
  const parts: string[] = [];
  if (context.desktopVersion) parts.push(`Desktop ${context.desktopVersion}`);
  const consoleVersion = context.dev ? null : context.consoleVersion();
  if (consoleVersion) parts.push(`Console ${consoleVersion}`);
  return parts.join(" · ");
}
