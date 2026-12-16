import path from "node:path";

import { isolatedAgentEnv } from "../child-env.js";
import type { ClaudeSdkOptions } from "./contracts.js";

/** 로그인과 실행 모두 호스트가 정규화한 같은 절대 경로를 쓴다. macOS 키체인은 경로 문자열 자체를 해시한다. */
export function claudeLaunchEnv(
  inherited: Readonly<NodeJS.ProcessEnv>,
  home: ClaudeSdkOptions["home"],
): Record<string, string> {
  if (!home || (home.kind !== "subscription" && home.kind !== "api-key")
    || !path.isAbsolute(home.configDir) || path.resolve(home.configDir) !== home.configDir) {
    throw new TypeError("Claude requires a normalized absolute config directory.");
  }
  const env = isolatedAgentEnv(inherited);
  // CLAUDE_SECURESTORAGE_CONFIG_DIR은 빈 값도 금지한다. 빈 값이면 기본 키체인으로 돌아간다.
  env.CLAUDE_CONFIG_DIR = home.configDir;
  env.CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH ??= "1";
  if (home.kind === "api-key") {
    const key = home.apiKey?.trim();
    if (!key) throw new TypeError("An Anthropic API key is required.");
    env.ANTHROPIC_API_KEY = key;
    env.CLAUDE_CODE_DISABLE_FAST_MODE = "1";
  }
  return env;
}
