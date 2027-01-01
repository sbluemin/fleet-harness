// Fatal startup conditions the user has to see: the sidecar would not come up, or a
// console this Desktop cannot adopt already owns the lock. Both end in a dialog and
// then an exit, so they share this file rather than each owning one.

import type { ConsoleLockRecoverRefusalCode } from "@fleet-console/lifecycle";
import type { UnprovenConsoleLockOwnerState } from "@fleet-console/protocol/lifecycle";

import type { SidecarLockConflictCode, SidecarLockDiagnostic } from "./sidecar-supervisor.js";

export type ConsoleLockRecoverLanguage = "ko" | "en";

// ─── boot failure ──────────────────────────────────────────────────────────────

/**
 * 부팅이 끝내 실패했을 때 사용자에게 남기는 말.
 *
 * Finder나 트레이로 실행하면 stderr는 어디에도 보이지 않는다 — 창도, 설명도 없이 앱이 사라지면
 * 사용자에게 남는 정보가 없다. 실패 코드를 무슨 일 · 왜 · 지금 할 일 세 조각으로 옮겨,
 * 종료하기 전에 한 번은 말하고 끝낸다.
 */
export interface BootFailureNotice {
  readonly title: string;
  readonly message: string;
  readonly detail: string;
}

export interface BootFailureDialogDependencies {
  readonly showErrorBox: (title: string, content: string) => void;
  readonly exit: (code: number) => void;
  /** 자세한 원인이 적힌 로그 파일의 디렉터리. 사용자가 열어 볼 수 있는 자리다. */
  readonly logDirectory?: string | null;
  readonly lang?: ConsoleLockRecoverLanguage;
}

function logLocationLine(logDirectory: string | null | undefined, lang: ConsoleLockRecoverLanguage): string {
  if (!logDirectory) return "";
  return lang === "ko" ? `\n\n진단 로그: ${logDirectory}` : `\n\nDiagnostic log: ${logDirectory}`;
}

export function describeBootFailure(
  error: unknown,
  logDirectory?: string | null,
  lang: ConsoleLockRecoverLanguage = "en",
): BootFailureNotice {
  const code = error instanceof Error ? error.message : String(error);
  const korean = lang === "ko";
  const where = logLocationLine(logDirectory, lang);
  const title = korean ? "Fleet Console을 시작하지 못했어요" : "Could not start Fleet Console";

  if (code === "managed_node_engine_unsupported") {
    return {
      title,
      message: korean
        ? "설치된 Node 런타임이 이 버전과 맞지 않아요."
        : "The managed Node runtime does not match this version.",
      detail: `${korean ? "최신 Fleet Console Desktop을 다시 설치해 주세요." : "Reinstall the latest Fleet Console Desktop release."}${where}`,
    };
  }
  if (CONSOLE_LOCK_ERRORS.has(code)) {
    return {
      title,
      message: korean
        ? "이전 실행의 잠금 파일이 남아 있어 시작하지 못했어요."
        : "An existing lock file prevented Fleet Console from starting.",
      detail: `${korean ? "실행 중인 Fleet Console을 종료한 뒤 다시 열어 주세요." : "Close any running Fleet Console and open it again."}${where}`,
    };
  }
  return {
    title,
    message: korean
      ? "창을 열기 전에 시작이 멈췄어요."
      : "Startup stopped before the Console window opened.",
    detail: `${korean ? "다시 열어 보고, 계속 실패하면 최신 버전으로 다시 설치해 주세요." : "Try opening it again. If it keeps failing, reinstall the latest release."}${where}`,
  };
}

const CONSOLE_LOCK_ERRORS = new Set(["console_lock_held", "console_lock_ownerless", "console_lock_refused"]);

/**
 * Lock failures a person can clear from the dialog. A refused lock (symlink, another user) is never offered.
 * A Console that is starting, stopping, or that outlived SIGKILL is not offered either: it may still be that Console.
 */
export function consoleLockRecoverOffered(error: unknown): boolean {
  const code = error instanceof Error ? error.message : "";
  if (code === "console_lock_ownerless" || code === "console_lock_held") return true;
  if (code !== "console_lock_process_unverified") return false;
  const observed = readConflictDiagnostic(error)?.observed;
  return observed === "unverified" || observed === "untrusted";
}

export function showBootFailureAndExit(error: unknown, dependencies: BootFailureDialogDependencies): void {
  const notice = describeBootFailure(error, dependencies.logDirectory ?? null, dependencies.lang ?? "en");
  try {
    dependencies.showErrorBox(notice.title, `${notice.message}\n\n${notice.detail}`);
  } catch {
    // 다이얼로그를 띄우지 못하는 상황이라도 종료 처리는 그대로 진행한다.
  } finally {
    dependencies.exit(1);
  }
}

// ─── console already owned ─────────────────────────────────────────────────────

export interface ConsoleConflictDialogOptions {
  readonly buttons: string[];
  readonly cancelId: number;
  readonly defaultId: number;
  readonly detail: string;
  readonly message: string;
  readonly title: string;
  readonly type: "warning";
}

export interface ConsoleConflictHandlerDependencies {
  readonly quit: () => void;
  readonly showMessageBox: (options: ConsoleConflictDialogOptions) => Promise<unknown>;
  /** 자세한 원인이 적힌 로그 파일의 디렉터리. 사용자가 열어 볼 수 있는 자리다. */
  readonly logDirectory?: string | null;
  readonly lang?: ConsoleLockRecoverLanguage;
}

const CONSOLE_CONFLICT_ERRORS: ReadonlySet<string> = new Set<SidecarLockConflictCode>([
  "cli_daemon_requires_confirmation",
  "console_lock_foreign_process_unhealthy",
  "console_lock_process_unverified",
  "console_lock_process_unhealthy",
]);

type ConflictKind = "running" | "not-responding" | UnprovenConsoleLockOwnerState | "outlived-kill";

interface LocalizedConflictCopy {
  readonly title: string;
  readonly message: string;
  readonly detail: string;
}

const CONFLICT_COPY: Readonly<Record<ConflictKind, Readonly<Record<ConsoleLockRecoverLanguage, LocalizedConflictCopy>>>> = {
  "running": {
    ko: {
      title: "Fleet Console이 이미 실행 중이에요",
      message: "다른 Fleet Console이 이미 실행 중이에요.",
      detail: "실행 중인 Console을 종료(창이 없으면 터미널에서 fleet console stop)한 뒤 다시 열어 주세요.",
    },
    en: {
      title: "Fleet Console is already running",
      message: "Another Fleet Console is already running.",
      detail: "Close that Console (if it has no window, run fleet console stop in a terminal), then open Fleet Console Desktop again.",
    },
  },
  "not-responding": {
    ko: {
      title: "Fleet Console이 응답하지 않아요",
      message: "다른 Fleet Console이 실행 중이지만 응답하지 않아요.",
      detail: "응답하지 않는 Console을 종료(창이 없으면 터미널에서 fleet console stop)한 뒤 다시 열어 주세요.",
    },
    en: {
      title: "Fleet Console is not responding",
      message: "Another Fleet Console is running but not responding.",
      detail: "Close the unresponsive Console (if it has no window, run fleet console stop in a terminal), then open Fleet Console Desktop again.",
    },
  },
  "untrusted": {
    ko: {
      title: "Fleet Console 잠금을 확인할 수 없어요",
      message: "안전 검사를 통과하지 못한 잠금 파일이 사용 중이어서 시작하지 않았어요.",
      detail: "실행 중인 Fleet Console을 종료하거나 진단 로그를 확인한 뒤 다시 시도해 주세요.",
    },
    en: {
      title: "Fleet Console's lock can't be trusted",
      message: "A running process holds a lock that failed safety checks, so startup stopped.",
      detail: "Close any running Fleet Console or check the diagnostic log before trying again.",
    },
  },
  "unverified": {
    ko: {
      title: "Fleet Console 잠금이 사용 중이에요",
      message: "다른 프로세스가 잠금 파일을 잡고 있어 시작하지 않았어요.",
      detail: "실행 중인 Fleet Console을 종료(창이 없으면 터미널에서 fleet console stop)한 뒤 다시 열어 주세요.",
    },
    en: {
      title: "Fleet Console's lock is in use",
      message: "Another process is holding the Fleet Console lock, so startup stopped.",
      detail: "Close any running Fleet Console (if it has no window, run fleet console stop in a terminal), then open Fleet Console Desktop again.",
    },
  },
  "starting": {
    ko: {
      title: "Fleet Console이 시작되는 중이에요",
      message: "이전 Fleet Console이 아직 시작을 마치지 못했어요.",
      detail: "잠시 기다린 뒤 다시 열어 주세요.",
    },
    en: {
      title: "Fleet Console is still starting",
      message: "The previous Fleet Console has not finished starting.",
      detail: "Wait a moment, then open Fleet Console Desktop again.",
    },
  },
  "stopping": {
    ko: {
      title: "Fleet Console이 종료되는 중이에요",
      message: "이전 Fleet Console이 아직 종료되지 않았어요.",
      detail: "종료가 끝난 뒤 다시 열어 주세요.",
    },
    en: {
      title: "Fleet Console is still shutting down",
      message: "The previous Fleet Console has not finished shutting down.",
      detail: "Wait until it finishes closing, then open Fleet Console Desktop again.",
    },
  },
  "outlived-kill": {
    ko: {
      title: "이전 Fleet Console이 종료되지 않았어요",
      message: "이전 Fleet Console이 강제 종료 뒤에도 남아 있어요.",
      detail: "종료된 뒤 다시 열거나, 계속 남아 있으면 컴퓨터를 재시작해 주세요.",
    },
    en: {
      title: "Previous Fleet Console did not exit",
      message: "The previous Fleet Console stayed running after force-quit.",
      detail: "Wait for it to exit and open Fleet Console Desktop again, or restart your computer if it stays stuck.",
    },
  },
};

export function isConsoleConflict(error: unknown): boolean {
  return error instanceof Error && CONSOLE_CONFLICT_ERRORS.has(error.message);
}

/**
 * The acknowledgement for a Console this Desktop would not adopt, start beside, or could not stop.
 * Keyed on the error code and observed state only; never exposes lock payloads, tokens, or raw pid dumps.
 */
export function describeConsoleConflict(
  error: unknown,
  logDirectory?: string | null,
  lang: ConsoleLockRecoverLanguage = "en",
): ConsoleConflictDialogOptions {
  const code = error instanceof Error ? error.message : "";
  const diagnostic = readConflictDiagnostic(error);
  const kind = conflictKind(code, diagnostic?.observed);
  const copy = CONFLICT_COPY[kind][lang];
  const where = logLocationLine(logDirectory, lang);
  return {
    type: "warning",
    title: copy.title,
    message: copy.message,
    detail: `${copy.detail}${where}`,
    buttons: [lang === "ko" ? "확인" : "OK"],
    defaultId: 0,
    cancelId: 0,
  };
}

const RECOVER_BUTTON_LABELS: Readonly<Record<ConsoleLockRecoverLanguage, { readonly recover: string; readonly cancel: string }>> = {
  ko: { recover: "잠금 정리 후 다시 시작", cancel: "취소" },
  en: { recover: "Clear the lock and start again", cancel: "Cancel" },
};

/** The recover dialog, or null when this failure must not offer to delete the lock. */
export function describeConsoleLockRecoverDialog(
  error: unknown,
  logDirectory?: string | null,
  lang: ConsoleLockRecoverLanguage = "en",
): ConsoleConflictDialogOptions | null {
  if (!consoleLockRecoverOffered(error)) return null;
  const labels = RECOVER_BUTTON_LABELS[lang];
  const code = error instanceof Error ? error.message : "";
  const diagnostic = readConflictDiagnostic(error);
  const { title, message, detail } = describeRecoverBody(code, diagnostic, logDirectory ?? null, lang);
  return {
    type: "warning",
    title,
    message,
    detail,
    buttons: [labels.recover, labels.cancel],
    defaultId: 1,
    cancelId: 1,
  };
}

function describeRecoverBody(
  code: string,
  diagnostic: ConflictDiagnostic | null,
  logDirectory: string | null,
  lang: ConsoleLockRecoverLanguage,
): { readonly title: string; readonly message: string; readonly detail: string } {
  const korean = lang === "ko";
  const where = logLocationLine(logDirectory, lang);
  const recoverPrompt = korean
    ? "실행 중인 Fleet이 없다면 잠금을 정리하고 다시 시작할 수 있어요."
    : "If no Fleet Console is running, you can clear the lock and start again.";

  if (code === "console_lock_process_unverified") {
    const untrusted = diagnostic?.observed === "untrusted";
    const title = korean
      ? (untrusted ? "Fleet Console 잠금을 신뢰할 수 없어요" : "Fleet Console 잠금이 사용 중이에요")
      : (untrusted ? "Fleet Console's lock can't be trusted" : "Fleet Console's lock is in use");
    const message = korean
      ? (untrusted ? "안전 검사를 통과하지 못한 잠금 파일이 남아 있어요." : "다른 프로세스가 잠금 파일을 사용 중이에요.")
      : (untrusted ? "A running process holds a lock that failed safety checks." : "Another process is holding the Fleet Console lock.");
    return { title, message, detail: `${recoverPrompt}${where}` };
  }

  const title = korean ? "Fleet Console을 시작하지 못했어요" : "Could not start Fleet Console";
  const message = korean
    ? "이전 실행 기록이 남아 있어요."
    : "A leftover lock from a previous run is blocking startup.";
  return { title, message, detail: `${recoverPrompt}${where}` };
}

const RECOVER_REFUSAL_COPY: Readonly<Record<ConsoleLockRecoverRefusalCode, Readonly<Record<ConsoleLockRecoverLanguage, { readonly message: string; readonly detail: string }>>>> = {
  live_console: {
    ko: {
      message: "실행 중인 Console이 있어 잠금을 그대로 뒀어요.",
      detail: "실행 중인 Fleet Console을 종료(창이 없으면 터미널에서 fleet console stop)한 뒤 다시 시작해 주세요.",
    },
    en: {
      message: "A Fleet Console is still running, so the lock was left in place.",
      detail: "Close the running Fleet Console (if it has no window, run fleet console stop in a terminal) and try again.",
    },
  },
  active_update: {
    ko: {
      message: "업데이트가 진행 중이어서 잠금을 그대로 뒀어요.",
      detail: "업데이트가 끝난 뒤 다시 시작해 주세요.",
    },
    en: {
      message: "A Fleet Console update is still in progress.",
      detail: "Wait for the update to finish and try again.",
    },
  },
  symlink: {
    ko: {
      message: "잠금 경로에 심볼릭 링크가 있어 자동으로 정리하지 않았어요.",
      detail: "잠금 경로를 직접 확인해 주세요.",
    },
    en: {
      message: "The lock path contains a symbolic link, so it was left untouched.",
      detail: "Check the lock path before trying again.",
    },
  },
  foreign_owner: {
    ko: {
      message: "다른 사용자 소유의 항목이 있어 자동으로 정리하지 않았어요.",
      detail: "소유자와 권한을 확인해 주세요.",
    },
    en: {
      message: "Another user owns an entry in the lock slot, so it was left untouched.",
      detail: "Check the owner and permissions before trying again.",
    },
  },
  not_regular_file: {
    ko: {
      message: "잠금 경로가 일반 파일이 아니어서 자동으로 정리하지 않았어요.",
      detail: "잠금 경로를 직접 확인해 주세요.",
    },
    en: {
      message: "The lock path is not a regular file, so it was left untouched.",
      detail: "Check the lock path before trying again.",
    },
  },
  lock_changed: {
    ko: {
      message: "확인하는 동안 잠금 상태가 바뀌어 그대로 뒀어요.",
      detail: "잠시 뒤 다시 시도해 주세요.",
    },
    en: {
      message: "The lock changed while checking it, so it was left untouched.",
      detail: "Try again in a moment.",
    },
  },
  unreadable: {
    ko: {
      message: "잠금 상태를 안전하게 확인하지 못해 그대로 뒀어요.",
      detail: "잠시 뒤 다시 시도해 주세요.",
    },
    en: {
      message: "Could not safely verify the lock, so it was left untouched.",
      detail: "Try again in a moment.",
    },
  },
};

const PATH_INSPECTION_REFUSALS: ReadonlySet<ConsoleLockRecoverRefusalCode> = new Set([
  "symlink",
  "foreign_owner",
  "not_regular_file",
]);

export function describeConsoleLockRecoverRefusedDialog(
  result: { readonly code?: ConsoleLockRecoverRefusalCode; readonly reason: string },
  lang: ConsoleLockRecoverLanguage = "en",
  lockFile?: string | null,
): ConsoleConflictDialogOptions {
  const korean = lang === "ko";
  const code = result.code ?? "unreadable";
  const copy = RECOVER_REFUSAL_COPY[code][lang];
  const pathLine = lockFile && PATH_INSPECTION_REFUSALS.has(code)
    ? (korean ? `\n\n잠금 파일: ${lockFile}` : `\n\nLock file: ${lockFile}`)
    : "";
  return {
    type: "warning",
    title: korean ? "잠금을 지우지 않았어요" : "The lock was left in place",
    message: copy.message,
    detail: `${copy.detail}${pathLine}`,
    buttons: [korean ? "확인" : "OK"],
    defaultId: 0,
    cancelId: 0,
  };
}

export async function showConsoleConflictAndQuit(error: unknown, dependencies: ConsoleConflictHandlerDependencies): Promise<void> {
  try {
    await dependencies.showMessageBox(
      describeConsoleConflict(error, dependencies.logDirectory ?? null, dependencies.lang ?? "en"),
    );
  } catch {
    // The Desktop must still quit if Electron cannot display the acknowledgement dialog.
  } finally {
    dependencies.quit();
  }
}

function conflictKind(code: string, observed: string | undefined): ConflictKind {
  if (code === "cli_daemon_requires_confirmation") return "running";
  if (code === "console_lock_process_unhealthy") return "outlived-kill";
  if (code === "console_lock_foreign_process_unhealthy") return "not-responding";
  return unprovenState(observed);
}

/** The contract's own state for the explanation; anything it does not name reads as the most cautious one. */
function unprovenState(observed: string | undefined): UnprovenConsoleLockOwnerState {
  return observed === "untrusted" || observed === "starting" || observed === "stopping" ? observed : "unverified";
}

type ConflictDiagnostic = Pick<SidecarLockDiagnostic, "pid" | "lockFile" | "observed" | "reason">;

/**
 * The four diagnostic fields, each read on its own and type-checked. Nothing else on the error is read: the supervisor
 * holds lock payloads (and their tokens) nearby, and a copied object could carry one into the dialog.
 */
function readConflictDiagnostic(error: unknown): ConflictDiagnostic | null {
  if (!(error instanceof Error)) return null;
  const source = (error as { diagnostic?: unknown }).diagnostic;
  if (typeof source !== "object" || source === null) return null;
  const { pid, lockFile, observed, reason } = source as Record<string, unknown>;
  if (typeof pid !== "number" || !Number.isSafeInteger(pid) || pid <= 0) return null;
  if (typeof lockFile !== "string" || lockFile.length === 0) return null;
  if (typeof observed !== "string" || typeof reason !== "string") return null;
  return { pid, lockFile, observed, reason };
}
