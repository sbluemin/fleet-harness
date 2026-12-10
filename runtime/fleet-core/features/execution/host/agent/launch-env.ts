import { realpath, stat } from "node:fs/promises";
import { userInfo } from "node:os";
import path from "node:path";
import { claudeGatewayModelPolicy } from "@fleet-console/ai-gateway";

const CLAUDE_PROFILE_ENV = "FLEET_CONSOLE_CLAUDE_PROFILE";

export interface ClaudeConversationAccount {
  readonly uid: number;
  readonly homedir: string;
  readonly username: string;
}

export function usesNativeClaudeModel(model: string): boolean {
  try { return claudeGatewayModelPolicy.resolve(model).discovery === undefined; }
  catch { return false; }
}

/** Opt in at the host, never via a request or a plugin environment. Keep gateway models on the instance cache. */
export function defaultClaudeConversationAccount(
  model: string,
  env = process.env,
  account: () => ClaudeConversationAccount = () => userInfo(),
): ClaudeConversationAccount | undefined {
  if (env[CLAUDE_PROFILE_ENV] !== "user-default" || !usesNativeClaudeModel(model)) return undefined;
  try {
    const user = account();
    return user.uid > 0 && env.HOME === user.homedir && env.USER === user.username && env.LOGNAME === user.username ? user : undefined;
  } catch { return undefined; }
}

/** Check just the known workspace and UUID. Never enumerate the OS profile's conversations. */
export async function ownedDefaultClaudeTranscript(account: ClaudeConversationAccount, cwd: string, sessionId: string): Promise<string | null> {
  if (!/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(sessionId)) return null;
  try {
    const project = (await realpath(cwd)).replace(/[^a-zA-Z0-9]/g, "-");
    const candidate = path.join(account.homedir, ".claude", "projects", project, `${sessionId}.jsonl`);
    if (await realpath(candidate) !== candidate) return null;
    const file = await stat(candidate);
    return file.isFile() && file.uid === account.uid && file.nlink === 1 ? candidate : null;
  } catch { return null; }
}

/** Select the installed CLI's normal profile without copying credentials or changing the host environment. */
export function defaultClaudeChatAccount(model: string, session?: { readonly source?: string; readonly transcriptPath?: string; readonly defaultClaudeProfile?: true }): ClaudeConversationAccount | undefined {
  // An unstarted launch is not a saved conversation. Only this Console's chat runtime can mark a capture.
  return !session || (!session.transcriptPath && session.source === "launch") || session.defaultClaudeProfile === true
    ? defaultClaudeConversationAccount(model) : undefined;
}

export function defaultClaudeConversationEnv(env: NodeJS.ProcessEnv, account: ClaudeConversationAccount): NodeJS.ProcessEnv {
  // Only OS essentials and Fleet's instance paths. No inherited provider, credential, proxy,
  // or Claude settings overrides can select a different endpoint or account for this child.
  const next: NodeJS.ProcessEnv = { HOME: account.homedir, USER: account.username, LOGNAME: account.username };
  for (const key of ["PATH", "TMPDIR", "TEMP", "TMP", "LANG", "LC_ALL", "LC_CTYPE",
    "FLEET_DATA_DIR", "FLEET_CONSOLE_DATA_DIR", "FLEET_DESKTOP_DATA_DIR",
    "CLAUDE_CODE_TMPDIR", "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC"]) {
    if (env[key] !== undefined) next[key] = env[key];
  }
  return next;
}

/**
 * Console이 띄우는 에이전트 자식(Claude·Antigravity 공통)에 런타임 포트가 명시 주입하는
 * 비비밀 호출자 신원(Objective id 또는 `commodore:<id>`). 상속된 값은 아래 정리 함수에서
 * 먼저 걷고, 실행 포트 경계에서만 현재 세션 자신의 좌표를 다시 싣는다.
 */
export const FLEET_CALLER_SESSION_ID_ENV = "FLEET_CONSOLE_WORKSPACE_SESSION_ID";

const CONSOLE_INTERNAL_ENV_KEYS = [
  "FLEET_CONSOLE_OWNER_ID",
  "FLEET_CONSOLE_OWNER_KIND",
  "FLEET_CONSOLE_PROTOCOL_VERSION",
  "FLEET_CONSOLE_RESOURCE_ROOT",
  "FLEET_CONSOLE_DESKTOP_DEVELOPMENT",
  "FLEET_CONSOLE_DESKTOP_VERSION",
  "FLEET_COMPUTER_USE_HELPER",
  "FLEET_COMPUTER_USE_PLATFORM_VERSION",
  "FLEET_CONSOLE_PACKAGE_ROOT",
  FLEET_CALLER_SESSION_ID_ENV,
  CLAUDE_PROFILE_ENV,
  "FLEET_CONSOLE_AGENT_CALL_SESSION_ID",
  "FLEET_CONSOLE_WORKSPACE_RUN_ID",
  // 퇴역한 외부 훅의 자격. 상속된 값이 자식에게 따라가면 더는 쓰지 않는 비밀이 자식 env에 남는다.
  "FLEET_MOD_TOKEN",
  "FLEET_MOD_BASE_URL",
  "FLEET_COMPACT_HOOK_TOKEN",
  "FLEET_COMPACT_BASE_URL",
  "CLAUDE_CODE_ENABLE_FUNCTION_HOOKS",
] as const;

// 데스크톱 셸이 sidecar에 주입하는 프로토콜 마커와 호스트 내부 힌트가 자식 프로세스로 새어 나가면,
// 그 안에서 실행된 다른 fleet console이 자신을 desktop sidecar로 오인하거나(리소스 루트 검증 실패)
// 잘못된 desktop 소유 잠금에 붙는다.
export function stripConsoleInternalEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const next: NodeJS.ProcessEnv = { ...env };
  for (const key of CONSOLE_INTERNAL_ENV_KEYS) delete next[key];
  return next;
}

/**
 * 호스트가 정한 호출자 신원만 자식 환경에 싣는다. 플러그인 env 합병 뒤에 불러 덮어쓰기를 막고,
 * 신원이 없는 세션(비상주 에이전트·이력 재생·인증 프로브 등)에서는 같은 키를 확실히 비운다.
 */
export function withCallerSessionId(
  env: Readonly<Record<string, string | undefined>>,
  callerSessionId: string | undefined,
): NodeJS.ProcessEnv {
  const next: NodeJS.ProcessEnv = { ...env };
  const trimmed = callerSessionId?.trim();
  if (trimmed) next[FLEET_CALLER_SESSION_ID_ENV] = trimmed;
  else delete next[FLEET_CALLER_SESSION_ID_ENV];
  return next;
}

/**
 * Chat Mode의 SDK 자식이 받을 환경.
 *
 * `FLEET_CONSOLE_SESSION_ID`까지 지운다. SDK 자식에게는 주입할 값이 없고, 상위 환경에서
 * 상속된 값이 따라가면 훅들이 다른 세션 축에 보고할 수 있다.
 */
export function chatChildEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const next = stripConsoleInternalEnv(env);
  delete next.FLEET_CONSOLE_SESSION_ID;
  // vendor SDK가 자식의 `CLAUDE_CODE_ENTRYPOINT`를 `sdk-ts`로 세우고, Claude Code는 SDK 진입점에서
  // Artifact를 기본으로 끈다(2.1.251 실측: `CLAUDE_CODE_ARTIFACT`가 참이 아니면서 진입점이 `sdk-*`
  // 이면 비활성). 상속된 값이 있으면 그대로 둔다 — 운영자가 끈 것을 여기서 되살리지 않는다.
  next.CLAUDE_CODE_ARTIFACT ??= "1";
  return next;
}
