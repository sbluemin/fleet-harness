import { spawn, type ChildProcessByStdio } from "node:child_process";
import type { Readable, Writable } from "node:stream";

type ProbeChildProcess = ChildProcessByStdio<Writable, Readable, null>;

export interface WindowsFullScreenDetector {
  check(): Promise<boolean>;
  stop(): void;
}

export interface CreateWindowsFullScreenDetectorOptions {
  readonly platform?: NodeJS.Platform;
  readonly selfPid?: number;
  readonly timeoutMs?: number;
  readonly warmupTimeoutMs?: number;
  readonly powershellPath?: string;
  readonly spawnProcess?: (
    command: string,
    args: readonly string[],
    options: { readonly stdio: ["pipe", "pipe", "ignore"]; readonly windowsHide: true },
  ) => ProbeChildProcess;
}

const DEFAULT_CHECK_TIMEOUT_MS = 1_500;
const DEFAULT_WARMUP_TIMEOUT_MS = 15_000;

/**
 * Windows 11에서 전면 전체화면 앱(영상·게임·브라우저 F11·프레젠테이션)을
 * 저비용으로 감지하기 위한 단일 숨김 PowerShell 헬퍼 스크립트.
 *
 * - 최초 1회만 `Add-Type`으로 P/Invoke를 컴파일하고 이후에는 stdin 한 줄 요청마다
 *   `1`(전체화면) 또는 `0`(비전체화면)을 stdout으로 응답한다.
 * - 자기 프로세스(Fleet Console) 및 바탕화면/작업표시줄 셸 창(`Progman`, `WorkerW`,
 *   `Shell_TrayWnd`, `Shell_SecondaryTrayWnd`)은 제외한다.
 */
function buildWindowsFullScreenProbeScript(selfPid: number): string {
  const safePid = Number.isInteger(selfPid) && selfPid > 0 ? selfPid : 0;
  return [
    "$ErrorActionPreference = 'SilentlyContinue'",
    "$code = @'",
    "using System;",
    "using System.Runtime.InteropServices;",
    "using System.Text;",
    "public static class FleetFullScreenProbe {",
    "  [StructLayout(LayoutKind.Sequential)]",
    "  public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }",
    "  [StructLayout(LayoutKind.Sequential)]",
    "  public struct MONITORINFO { public int cbSize; public RECT rcMonitor; public RECT rcWork; public uint dwFlags; }",
    "  [DllImport(\"user32.dll\")] public static extern IntPtr GetForegroundWindow();",
    "  [DllImport(\"user32.dll\")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);",
    "  [DllImport(\"user32.dll\")] public static extern bool IsWindowVisible(IntPtr hWnd);",
    "  [DllImport(\"user32.dll\")] public static extern bool IsIconic(IntPtr hWnd);",
    "  [DllImport(\"user32.dll\")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);",
    "  [DllImport(\"user32.dll\")] public static extern IntPtr MonitorFromWindow(IntPtr hwnd, uint dwFlags);",
    "  [DllImport(\"user32.dll\")] public static extern bool GetMonitorInfo(IntPtr hMonitor, ref MONITORINFO lpmi);",
    "  [DllImport(\"user32.dll\", CharSet = CharSet.Unicode)] public static extern int GetClassName(IntPtr hWnd, StringBuilder lpClassName, int nMaxCount);",
    "  [DllImport(\"shell32.dll\")] public static extern int SHQueryUserNotificationState(out int pquns);",
    "  public static bool IsOtherAppFullScreen(uint selfPid) {",
    "    IntPtr hwnd = GetForegroundWindow();",
    "    if (hwnd == IntPtr.Zero) return false;",
    "    uint pid = 0;",
    "    GetWindowThreadProcessId(hwnd, out pid);",
    "    if (pid == 0 || (selfPid != 0 && pid == selfPid)) return false;",
    "    if (!IsWindowVisible(hwnd) || IsIconic(hwnd)) return false;",
    "    StringBuilder cls = new StringBuilder(64);",
    "    GetClassName(hwnd, cls, cls.Capacity);",
    "    string className = cls.ToString();",
    "    if (className == \"Progman\" || className == \"WorkerW\" || className == \"Shell_TrayWnd\" || className == \"Shell_SecondaryTrayWnd\") return false;",
    "    int quns = 0;",
    "    if (SHQueryUserNotificationState(out quns) == 0 && (quns == 2 || quns == 3 || quns == 4)) return true;",
    "    RECT wr;",
    "    if (!GetWindowRect(hwnd, out wr)) return false;",
    "    IntPtr mon = MonitorFromWindow(hwnd, 2);",
    "    if (mon == IntPtr.Zero) return false;",
    "    MONITORINFO mi = new MONITORINFO();",
    "    mi.cbSize = Marshal.SizeOf(typeof(MONITORINFO));",
    "    if (!GetMonitorInfo(mon, ref mi)) return false;",
    "    RECT mr = mi.rcMonitor;",
    "    return wr.Left <= mr.Left + 2 && wr.Top <= mr.Top + 2 && wr.Right >= mr.Right - 2 && wr.Bottom >= mr.Bottom - 2;",
    "  }",
    "}",
    "'@",
    "Add-Type -TypeDefinition $code -Language CSharp | Out-Null",
    `while (($line = [Console]::In.ReadLine()) -ne $null) {`,
    "  $reqId = $line.Trim()",
    "  $flag = '0'",
    `  if ([FleetFullScreenProbe]::IsOtherAppFullScreen([uint32]${safePid})) { $flag = '1' }`,
    "  if ($reqId.Length -gt 0) { [Console]::Out.WriteLine($reqId + ':' + $flag) } else { [Console]::Out.WriteLine($flag) }",
    "  [Console]::Out.Flush()",
    "}",
  ].join("\n");
}

export function createWindowsFullScreenDetector(
  options: CreateWindowsFullScreenDetectorOptions = {},
): WindowsFullScreenDetector {
  const platform = options.platform ?? process.platform;
  const selfPid = options.selfPid ?? process.pid;
  const timeoutMs = Math.max(200, Math.round(options.timeoutMs ?? DEFAULT_CHECK_TIMEOUT_MS));
  const warmupTimeoutMs = Math.max(timeoutMs, Math.round(options.warmupTimeoutMs ?? DEFAULT_WARMUP_TIMEOUT_MS));
  const powershellPath = options.powershellPath ?? "powershell.exe";
  const spawnProcess = options.spawnProcess;

  let child: ProbeChildProcess | null = null;
  let childWarmedUp = false;
  let stdoutBuffer = "";
  let nextRequestId = 0;
  let pendingRequestId: string | null = null;
  let pendingResolve: ((result: boolean) => void) | null = null;
  let pendingTimer: ReturnType<typeof setTimeout> | null = null;

  const settlePending = (value: boolean): void => {
    if (pendingTimer !== null) {
      clearTimeout(pendingTimer);
      pendingTimer = null;
    }
    pendingRequestId = null;
    const resolve = pendingResolve;
    pendingResolve = null;
    resolve?.(value);
  };

  const teardownChild = (): void => {
    const target = child;
    child = null;
    childWarmedUp = false;
    stdoutBuffer = "";
    settlePending(false);
    if (!target) return;
    try {
      target.stdin.end();
    } catch {
      // 무시
    }
    try {
      target.kill();
    } catch {
      // 이미 종료됨
    }
  };

  const ensureChild = (): ProbeChildProcess | null => {
    if (platform !== "win32") return null;
    if (child && !child.killed && child.exitCode === null) return child;
    try {
      const script = buildWindowsFullScreenProbeScript(selfPid);
      // Use UTF-16LE -EncodedCommand so Win32 CreateProcess / PowerShell -Command never strips quotes or newlines.
      const encodedScript = Buffer.from(script, "utf16le").toString("base64");
      // 창은 아래 windowsHide가 감춘다. `-WindowStyle Hidden`까지 주면 띄운 뒤 몇 초 동안 메인 스레드를 붙들어 새 창이 뜨지 못한다.
      const args = ["-NoProfile", "-NonInteractive", "-EncodedCommand", encodedScript];
      const spawned = spawnProcess
        ? spawnProcess(powershellPath, args, {
            stdio: ["pipe", "pipe", "ignore"],
            windowsHide: true,
          })
        : spawn(powershellPath, args, {
            stdio: ["pipe", "pipe", "ignore"],
            windowsHide: true,
          });
      child = spawned;
      childWarmedUp = false;
      stdoutBuffer = "";
      spawned.stdout.setEncoding("utf8");
      spawned.stdout.on("data", (chunk: string) => {
        if (child !== spawned) return;
        stdoutBuffer += chunk;
        let newlineIdx = stdoutBuffer.indexOf("\n");
        while (newlineIdx !== -1) {
          const line = stdoutBuffer.slice(0, newlineIdx).trim();
          stdoutBuffer = stdoutBuffer.slice(newlineIdx + 1);
          if (pendingResolve !== null && pendingRequestId !== null) {
            const sepIdx = line.indexOf(":");
            if (sepIdx > 0) {
              const id = line.slice(0, sepIdx);
              const flag = line.slice(sepIdx + 1);
              if (id === pendingRequestId && (flag === "0" || flag === "1")) {
                childWarmedUp = true;
                settlePending(flag === "1");
              }
            }
          }
          newlineIdx = stdoutBuffer.indexOf("\n");
        }
      });
      spawned.once("error", () => {
        if (child === spawned) {
          child = null;
          childWarmedUp = false;
          stdoutBuffer = "";
          settlePending(false);
        }
      });
      spawned.once("exit", () => {
        if (child === spawned) {
          child = null;
          childWarmedUp = false;
          stdoutBuffer = "";
          settlePending(false);
        }
      });
      return spawned;
    } catch {
      child = null;
      childWarmedUp = false;
      return null;
    }
  };

  return {
    check(): Promise<boolean> {
      if (platform !== "win32") return Promise.resolve(false);
      if (pendingResolve !== null) return Promise.resolve(false);
      const proc = ensureChild();
      if (!proc) return Promise.resolve(false);
      const requestId = String(++nextRequestId);
      const effectiveTimeoutMs = childWarmedUp ? timeoutMs : warmupTimeoutMs;
      return new Promise<boolean>((resolve) => {
        pendingRequestId = requestId;
        pendingResolve = resolve;
        pendingTimer = setTimeout(() => {
          pendingTimer = null;
          // 타임아웃된 호스트 프로세스를 즉시 재기동해 지연 응답으로 인한 stdout 1칸 밀림을 원천 차단한다.
          teardownChild();
        }, effectiveTimeoutMs);
        try {
          proc.stdin.write(`${requestId}\n`);
        } catch {
          teardownChild();
        }
      });
    },

    stop(): void {
      teardownChild();
    },
  };
}
