/** A Console launched from a CLI must not lend that CLI's login, endpoint, or home to another child.
 * Match case-insensitively even before Node normalizes duplicate environment keys on Windows.
 * Keep ordinary shell variables (including PATH and HOME), and only known non-auth Claude controls. */
const PROVIDER_ENV = /^(?:CLAUDE(?:CODE|_|$)|ANTHROPIC_|AWS_BEARER_TOKEN_BEDROCK|AGENT_PROXY_|CCR_AGENT_PROXY_|CODEX_|OPENAI_|GEMINI_|ANTIGRAVITY_|AGY_|GOOGLE_(?:API_KEY|APPLICATION_CREDENTIALS|GENAI_|CLOUD_|OAUTH_|ACCESS_TOKEN)|CLOUDSDK_)/i;
const CLAUDE_CONTROLS = new Set([
  "CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD", "CLAUDE_CODE_ARTIFACT", "CLAUDE_CODE_DISABLE_AUTO_MEMORY",
  "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC", "CLAUDE_CODE_MAX_RETRIES", "CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH",
]);

export function isolatedAgentEnv(inherited: Readonly<NodeJS.ProcessEnv>): Record<string, string> {
  return Object.fromEntries(Object.entries(inherited).filter((pair): pair is [string, string] => {
    const [key, value] = pair;
    return value !== undefined && (!PROVIDER_ENV.test(key) || CLAUDE_CONTROLS.has(key));
  }));
}
