import { realpath } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";

import type { ClaudeAttributionSettings } from "@fleet-console/agent-runtime/claude";
import { readBoundedFile } from "@fleet-console/models";

const SETTINGS_MAX_BYTES = 1024 * 1024;
/** Fleet 세션 안에서 띄운 Console은 부모의 계정 홈을 `CLAUDE_CONFIG_DIR`로 물려받는다. 그 홈에는 사람의 설정이 없다. */
const FLEET_CLAUDE_HOME = /[\\/]agent-runtime[\\/]claude[\\/](?:accounts[\\/][^\\/]+|api-key)[\\/]*$/;

/**
 * 사람의 원래 Claude 설정에서 커밋·PR 서명 항목만 읽는다. 세션은 격리 홈에서 `settingSources: []`로 떠서 이 파일을
 * 스스로 읽지 못한다. 다른 항목은 돌려주지 않고, 파일이 없거나 읽지 못하면 빈 값이라 Claude Code 기본값이 남는다.
 */
export async function readClaudeAttribution(env: Readonly<NodeJS.ProcessEnv> = process.env): Promise<ClaudeAttributionSettings> {
  const inherited = env.CLAUDE_CONFIG_DIR?.trim();
  const configDir = inherited && !FLEET_CLAUDE_HOME.test(inherited) ? inherited : path.join(homedir(), ".claude");
  try {
    // dotfiles 저장소로 이어 둔 심볼릭 링크도 사람의 설정이다.
    const text = await readBoundedFile(await realpath(path.join(configDir, "settings.json")), SETTINGS_MAX_BYTES);
    if (text === null) return {};
    const settings = JSON.parse(text) as { attribution?: unknown; includeCoAuthoredBy?: unknown } | null;
    const attribution = pickAttribution(settings?.attribution);
    return {
      ...(attribution ? { attribution } : {}),
      ...(typeof settings?.includeCoAuthoredBy === "boolean" ? { includeCoAuthoredBy: settings.includeCoAuthoredBy } : {}),
    };
  } catch {
    return {};
  }
}

function pickAttribution(value: unknown): ClaudeAttributionSettings["attribution"] {
  // `false`는 전부 끔과 같다. 이전 버전 Claude Code가 불리언을 거부하므로 객체로 옮긴다.
  if (value === false) return { commit: "", pr: "", sessionUrl: false };
  if (!value || typeof value !== "object") return undefined;
  const { commit, pr, sessionUrl } = value as Record<string, unknown>;
  const picked = {
    ...(typeof commit === "string" ? { commit } : {}),
    ...(typeof pr === "string" ? { pr } : {}),
    ...(typeof sessionUrl === "boolean" ? { sessionUrl } : {}),
  };
  return Object.keys(picked).length > 0 ? picked : undefined;
}
