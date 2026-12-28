import { promises as fs } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { BrowserMcpHost } from "../../../browser/host/mcp.js";
import type { ChromeMcpHost } from "../../../browser/host/chrome-mcp.js";
import type { AgentContextBreakdown, AgentInput, AgentSession } from "../../shared/agent.js";
import { createAgentSessionHost, type AgentSessionHostDeps, type InternalAgentSession, type InternalSessionOptions } from "./agent-session.js";

export { type AgentWorkspace, type WorkspaceBuiltin } from "./agent-session.js";

export interface ConsoleResidentSession extends AgentSession {
  send(input: AgentInput, options?: { readonly onAdmitted?: () => void }): Promise<void>;
  /** true면 `send`가 런타임 수락 직후 `onAdmitted`를 호출한다. 없는 대역 세션은 호출 직전에 깨움을 기록한다. */
  readonly reportsAdmission?: true;
  cancel(mode?: "close"): void;
  steer(input: AgentInput, id: string): boolean;
  contextUsage?(): Promise<AgentContextBreakdown | null>;
}
/** 상주 대화는 작업 폴더 도구(Bash·Glob·Grep·Skill)와 `workspace`를 받는다 — Console 내부 소유자만 여는 능력이다. */
export interface ConsoleResidentOptions extends InternalSessionOptions { readonly cwd: string }
export interface ConsoleResidentAgentHost {
  /** 현재 연결 상태와 무관한 세션의 브라우저 도구 지원 여부. */
  readonly browserTools?: boolean;
  createSession(options: ConsoleResidentOptions): Promise<ConsoleResidentSession>;
}
export type ConsoleResidentAgentDeps = AgentSessionHostDeps & { readonly resolveExecutablePath: () => Promise<string> };

/** 받은 브라우저를 세션을 열 때 등록한다. Chrome 연결 여부는 도구를 호출할 때마다 확인한다. */
export function residentBrowserBindings(
  pluginId: "commodore" | "admiral",
  hosts: {
    browserMcp: Pick<BrowserMcpHost, "connectPlugin" | "connectAdmiralPlugin">;
    chromeMcp?: Pick<ChromeMcpHost, "connectPlugin" | "connectAdmiralPlugin">;
  },
): Pick<AgentSessionHostDeps, "browserMcp" | "chromeMcp"> {
  const chrome = hosts.chromeMcp;
  return {
    browserMcp: {
      connectPlugin: (options) => pluginId === "admiral"
        ? hosts.browserMcp.connectAdmiralPlugin(options)
        : hosts.browserMcp.connectPlugin({ ...options, pluginId }),
    },
    ...(chrome === undefined ? {} : { chromeMcp: {
      connectPlugin: (options) => pluginId === "admiral"
        ? chrome.connectAdmiralPlugin(options)
        : chrome.connectPlugin({ ...options, pluginId }),
    } }),
  };
}

/** 단기 격리 세션 옵션 — 도구·작업 폴더·사용자 홈·상주 세션과 분리된 단발 실행만 허용한다. */
export interface ConsoleIsolatedOptions extends Pick<InternalSessionOptions, "model" | "effort" | "systemPrompt" | "sessionName" | "timeoutMs" | "maxTurns" | "maxBudgetUsd" | "onEvent"> {
  readonly settlement: "result-required";
  readonly timeoutMs: number;
  readonly autoMemoryEnabled: false;
  readonly tools?: {
    readonly builtins?: readonly [];
    readonly custom?: readonly [];
  };
}
export interface ConsoleIsolatedAgentHost {
  createSession(options: ConsoleIsolatedOptions): Promise<InternalAgentSession>;
}

/** Console 내부 전용 상주 대화. cwd는 빌리고 사용자의 CLI 홈은 소유하거나 지우지 않는다. */
export function createConsoleResidentAgentHost(deps: ConsoleResidentAgentDeps): ConsoleResidentAgentHost & { dispose(): Promise<void> } {
  const host = createAgentSessionHost(deps, async (options) => {
    if (!options.cwd || !path.isAbsolute(options.cwd) || options.timeoutMs !== undefined) throw new Error("resident_options_invalid");
    const stat = await fs.lstat(options.cwd);
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error("resident_cwd_invalid");
    return { cwd: options.cwd, resident: true };
  }, { workspace: true });
  return {
    browserTools: !!deps.browserMcp,
    async createSession(options) {
      const session = await host.createSession(options);
      return { ...session, reportsAdmission: true as const, steer: (input, id) => session.steer!(input, id), contextUsage: () => session.contextUsage!() };
    },
    dispose: () => host.dispose(),
  };
}

/**
 * Console 내부 단기 격리 실행 — 사령관 상주 세션과 분리된 임시 cwd·격리 홈·도구 0개·SDK 자동 메모리 비활성으로 실행한다.
 * 사용자 홈 MCP·플러그인·셸·작업 폴더를 열지 않으며, agy 런타임도 내장 도구·MCP 상속을 프로필로 차단한다.
 */
export function createConsoleIsolatedAgentHost(deps: ConsoleResidentAgentDeps): ConsoleIsolatedAgentHost & { dispose(): Promise<void> } {
  const host = createAgentSessionHost(deps, async (options) => {
    if (
      options.settlement !== "result-required"
      || options.timeoutMs === undefined
      || options.autoMemoryEnabled !== false
      || options.cwd !== undefined
      || options.workspace !== undefined
      || options.callerSessionId !== undefined
      || (options.tools?.builtins?.length ?? 0) > 0
      || (options.tools?.custom?.length ?? 0) > 0
      || options.tools?.browser !== undefined
      || options.tools?.computerUse !== undefined
    ) {
      throw new Error("isolated_options_invalid");
    }
    // 남은 폴더가 누구의 것인지 이름으로 알아본다.
    const owner = /^commodore-(?:deck|memory)/u.exec(options.sessionName ?? "")?.[0] ?? "isolated";
    const scratch = await fs.mkdtemp(path.join(tmpdir(), `fleet-${owner}-`));
    return { cwd: scratch, resident: false, isolateTools: true, release: () => fs.rm(scratch, { recursive: true, force: true }) };
  });
  return {
    createSession: (options) => host.createSession(options),
    dispose: () => host.dispose(),
  };
}
