import type { ClaudeCommand, ClaudeInput, ClaudeLocalPlugin } from "./contracts.js";

/**
 * 본문 전체를 되풀이로 맞추는 정규식(`^[…]+={0,2}$`)은 쓰지 않는다. V8은 오래 산 프로세스에서 새 정규식을 최적화 없이
 * 컴파일하고, 그 코드는 글자마다 되돌아갈 자리를 쌓아 4,194,304자(사진 3MiB)를 넘으면 `Maximum call stack size exceeded`를 던진다.
 */
function isBase64(data: string): boolean {
  if (!data || data.length % 4 !== 0) return false;
  const end = data.search(/[^A-Za-z0-9+/]/);
  return end < 0 || (end > 0 && /^={1,2}$/.test(data.slice(end)));
}

/** 사용자 입력만 받는다 — URL·파일 경로·vendor 객체는 이 경계를 넘지 않는다. */
export function assertClaudeInput(input: unknown): asserts input is ClaudeInput {
  if (typeof input === "string" && input.trim()) return;
  if (Array.isArray(input) && input.length > 0 && input.every((block) => {
    if (!block || typeof block !== "object") return false;
    if (block.type === "text") return typeof block.text === "string" && Object.keys(block).every((key) => key === "type" || key === "text");
    const source = block.source;
    return block.type === "image" && Object.keys(block).every((key) => key === "type" || key === "source")
      && source && source.type === "base64" && ["image/png", "image/jpeg", "image/gif", "image/webp"].includes(source.media_type)
      && Object.keys(source).every((key) => ["type", "media_type", "data"].includes(key))
      && typeof source.data === "string" && isBase64(source.data);
  }) && input.some((block) => block.type === "image" || block.text.trim())) return;
  throw new TypeError("Message required: a non-empty string or text/base64 image blocks.");
}

/** SDK가 실제로 광고한 명령과 한정 별칭만 옮긴다. 이미 쓰는 이름과 주인이 여럿인 이름은 건드리지 않는다. */
export function legacySkillAliases(
  commands: readonly ClaudeCommand[],
  namespaces: readonly NonNullable<ClaudeLocalPlugin["skillNamespaces"]>[],
) {
  const taken = new Set(commands.flatMap(({ name, aliases }) => [name, ...aliases]));
  const result = new Map<string, string>();
  for (const { current, legacy } of namespaces) {
    const prefix = `${current}:`;
    for (const command of commands) {
      if (!command.name.startsWith(prefix)) continue;
      for (const name of [command.name, ...command.aliases]) {
        if (!name.startsWith(prefix)) continue;
        const alias = `${legacy}:${name.slice(prefix.length)}`;
        if (taken.has(alias)) continue;
        if (result.has(alias)) {
          result.delete(alias);
          taken.add(alias);
        } else result.set(alias, command.name);
      }
    }
  }
  const byCommand = new Map<string, string[]>();
  for (const [alias, target] of result) {
    const list = byCommand.get(target) ?? [];
    list.push(alias);
    byCommand.set(target, list);
  }
  return {
    aliases: result,
    commands: commands.map((command) => {
      const extra = byCommand.get(command.name);
      return extra ? { ...command, aliases: [...command.aliases, ...extra] } : command;
    }),
  };
}

export function resolveSkillInput(input: ClaudeInput, aliases: ReadonlyMap<string, string>): ClaudeInput {
  if (!aliases.size) return input;
  const text = typeof input === "string" ? input : input[0]?.type === "text" ? input[0].text : undefined;
  const name = text?.match(/^\/(\S+)/u)?.[1];
  const target = name && aliases.get(name);
  if (!text || !name || !target) return input;
  assertClaudeInput(input);
  const resolved = `/${target}${text.slice(name.length + 1)}`;
  return typeof input === "string" ? resolved : [{ type: "text", text: resolved }, ...input.slice(1)];
}
