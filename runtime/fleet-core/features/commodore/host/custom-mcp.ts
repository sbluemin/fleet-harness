import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import type { ClaudeExternalMcpServer } from "@fleet-console/agent-runtime/claude";
import {
  CUSTOM_MCP_MARKETPLACE,
  type CustomMcpConnectionInput,
  type CustomMcpInput,
  type CustomMcpValueInput,
  type CustomMcpView,
} from "@fleet-console/protocol/features/commodore/shared/contracts/plugins";
import { CommodoreStoreError } from "./errors.js";

/**
 * 사용자 지정 MCP 서버 — 사람이 넣은 서버 하나를 Console 이 만드는 플러그인 하나로 둔다.
 *
 * ```
 * <root>/custom-mcp.json                              서버 정의(0600). 비밀 값은 없고 `${VAR}` 자리만 있다
 * <root>/loaded/fleet-custom/<slug>/<내용 해시>/       세션이 싣는 플러그인 폴더 — 정의에서 언제든 다시 만든다
 * ```
 *
 * 전달·인증·키·지휘관 토글은 설치한 플러그인의 경로를 그대로 탄다. 토큰·헤더·환경 변수의 값은 전부 비밀로 보고 플러그인 키
 * 보관소(`keys.json`)에 둔다. 이 모듈은 명령을 실행하지 않는다.
 */

const FILE = "custom-mcp.json";
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
/** 도구 이름이 `mcp__plugin_<slug>_<slug>__<도구>` 라 길면 모델 쪽 도구 이름 상한에 닿는다. */
const MAX_SLUG = 20;
const HEADER_NAME = /^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/;
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

export interface CustomMcpServer {
  readonly slug: string;
  readonly name: string;
  readonly description?: string;
  readonly enabled: boolean;
  readonly config: Extract<ClaudeExternalMcpServer, { readonly type: "stdio" }> | (Extract<ClaudeExternalMcpServer, { readonly url: string }> & { readonly type: "http" });
}

export const customMcpId = (slug: string): string => `${slug}@${CUSTOM_MCP_MARKETPLACE}`;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const isStringRecord = (value: unknown): value is Record<string, string> => isRecord(value) && Object.values(value).every((item) => typeof item === "string");

function readServer(raw: unknown): CustomMcpServer | null {
  if (!isRecord(raw) || typeof raw.slug !== "string" || !SLUG.test(raw.slug) || typeof raw.name !== "string" || !isRecord(raw.config)) return null;
  const { type, url, headers, command, args, env } = raw.config;
  const base = { slug: raw.slug, name: raw.name, ...(typeof raw.description === "string" ? { description: raw.description } : {}), enabled: raw.enabled !== false };
  if (type === "http" && typeof url === "string" && (headers === undefined || isStringRecord(headers))) return { ...base, config: { type, url, ...(headers ? { headers } : {}) } };
  if (type === "stdio" && typeof command === "string" && Array.isArray(args) && args.every((arg) => typeof arg === "string") && (env === undefined || isStringRecord(env))) {
    return { ...base, config: { type, command, args, ...(env ? { env } : {}) } };
  }
  return null;
}

/** 정의 파일과 플러그인 폴더. 정의 파일이 없거나 형식이 틀리면 빈 목록이다. */
export function createCustomMcpStore(root: string) {
  const file = path.join(root, FILE);
  const homeOf = (slug: string) => path.join(root, "loaded", CUSTOM_MCP_MARKETPLACE, slug);
  const list = (): readonly CustomMcpServer[] => {
    let raw: unknown;
    try { raw = JSON.parse(fs.readFileSync(file, "utf8")); } catch { return []; }
    if (!isRecord(raw) || raw.version !== 1 || !Array.isArray(raw.servers)) return [];
    return raw.servers.flatMap((item) => readServer(item) ?? []);
  };
  const write = (servers: readonly CustomMcpServer[]): void => {
    fs.mkdirSync(root, { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify({ version: 1, servers }, null, 2)}\n`, { mode: 0o600 });
    fs.renameSync(tmp, file);
  };
  const find = (slug: string) => list().find((server) => server.slug === slug);
  return {
    list,
    find,
    put(server: CustomMcpServer): void {
      const current = list();
      write(current.some((item) => item.slug === server.slug) ? current.map((item) => item.slug === server.slug ? server : item) : [...current, server]);
    },
    remove(slug: string): void {
      write(list().filter((server) => server.slug !== slug));
      fs.rmSync(homeOf(slug), { recursive: true, force: true });
    },
    /** 세션이 실을 플러그인 폴더. 내용이 같으면 그대로 쓰고, 달라졌으면 새로 만든 뒤 옛 폴더를 지운다. */
    dirOf(slug: string): string | null {
      const server = find(slug);
      if (!server) return null;
      const manifest = `${JSON.stringify({
        name: slug, displayName: server.name, ...(server.description ? { description: server.description } : {}), mcpServers: { [slug]: server.config },
      }, null, 2)}\n`;
      const revision = createHash("sha256").update(manifest).digest("hex").slice(0, 12);
      const home = homeOf(slug);
      const target = path.join(home, revision);
      const manifestFile = path.join(target, ".claude-plugin", "plugin.json");
      let existing = "";
      try { existing = fs.readFileSync(manifestFile, "utf8"); } catch { /* 아직 없다 */ }
      if (existing !== manifest) {
        fs.mkdirSync(path.dirname(manifestFile), { recursive: true, mode: 0o700 });
        const tmp = `${manifestFile}.${process.pid}.tmp`;
        fs.writeFileSync(tmp, manifest, { mode: 0o600 });
        fs.renameSync(tmp, manifestFile);
        for (const name of fs.readdirSync(home)) if (name !== revision) fs.rmSync(path.join(home, name), { recursive: true, force: true });
      }
      return target;
    },
  };
}

/** 이름에서 만든 식별자. 한 번 정하면 이름을 바꿔도 그대로다 — 키·로그인·토글이 이 이름에 묶인다. */
export function customMcpSlug(name: string, taken: ReadonlySet<string>): string {
  const base = name.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, MAX_SLUG).replace(/^-+|-+$/g, "") || "custom-mcp";
  for (let index = 1; ; index += 1) {
    const suffix = index === 1 ? "" : `-${index}`;
    const slug = `${base.slice(0, MAX_SLUG - suffix.length).replace(/-+$/, "")}${suffix}`;
    if (!taken.has(slug)) return slug;
  }
}

/**
 * 한 줄 명령을 인자로 나눈다. 따옴표 안은 그대로 두고, 역슬래시는 따옴표나 공백 앞에서만 이스케이프로 읽는다 — Windows 경로가
 * 깨지지 않게. 셸은 거치지 않으므로 `|`·`&&`·`$VAR` 은 뜻이 없다. 따옴표가 닫히지 않으면 null.
 */
export function splitCommandLine(line: string): readonly string[] | null {
  const parts: string[] = [];
  let current: string | null = null;
  let quote: string | null = null;
  for (let at = 0; at < line.length; at += 1) {
    const char = line[at]!;
    if (quote) {
      if (char === quote) quote = null;
      else if (char === "\\" && quote === "\"" && line[at + 1] === "\"") { current += "\""; at += 1; }
      else current += char;
    } else if (char === "\"" || char === "'") { quote = char; current ??= ""; }
    else if (/\s/.test(char)) { if (current !== null) parts.push(current); current = null; }
    else if (char === "\\" && /["'\s]/.test(line[at + 1] ?? "")) { current = (current ?? "") + line[at + 1]!; at += 1; }
    else current = (current ?? "") + char;
  }
  if (quote) return null;
  if (current !== null) parts.push(current);
  return parts;
}

/** `splitCommandLine` 으로 다시 읽으면 같은 인자가 되는 한 줄. */
export function joinCommandLine(parts: readonly string[]): string {
  return parts.map((part) => part && !/[\s"']|\\$/.test(part) ? part : `'${part.replaceAll("'", `'"'"'`)}'`).join(" ");
}

/**
 * 값 하나의 키 이름. 모든 플러그인의 키가 한 자식 환경에 함께 얹히므로 서버마다 다른 이름이어야 한다. slug 에는 `--` 가 없어
 * 첫 `__` 앞이 늘 서버 이름이다.
 */
const keyName = (slug: string, name: string): string => `MCP_${slug.toUpperCase().replaceAll("-", "_")}__${name.replace(/[^A-Za-z0-9_]/g, "_")}`;
const TOKEN_KEY = "BEARER_TOKEN";

export interface CustomMcpDraft {
  readonly config: CustomMcpServer["config"];
  /** 이번에 넣은 값. */
  readonly values: ReadonlyMap<string, string>;
  /** 저장해 둔 값을 그대로 쓰겠다고 한 키. */
  readonly kept: readonly string[];
}

/** 입력을 선언과 키로 나눈다. 쓸 수 없는 입력은 화면이 이유를 말할 수 있는 코드로 거절한다. */
export function draftCustomMcp(slug: string, connection: CustomMcpConnectionInput): CustomMcpDraft {
  const values = new Map<string, string>();
  const kept: string[] = [];
  const secret = (key: string, value: string | undefined): string => {
    // Windows 자식 환경은 대소문자를 가리지 않는다.
    if ([...values.keys(), ...kept].some((used) => used.toLowerCase() === key.toLowerCase())) throw new CommodoreStoreError("custom_invalid_value");
    if (value === undefined) kept.push(key);
    else if (!value.trim() || /[\0\r\n]/.test(value)) throw new CommodoreStoreError("custom_invalid_value");
    else values.set(key, value.trim());
    return `\${${key}}`;
  };
  const table = (rows: readonly CustomMcpValueInput[], valid: RegExp, normalize: (name: string) => string) => {
    const entries = rows.map(({ name, value }) => {
      if (!valid.test(name)) throw new CommodoreStoreError("custom_invalid_value");
      return [name, secret(keyName(slug, normalize(name)), value)] as const;
    });
    return entries.length ? Object.fromEntries(entries) : undefined;
  };
  if (connection.type === "stdio") {
    const [command, ...args] = splitCommandLine(connection.command) ?? [];
    if (!command || /[\0\r\n]/.test(connection.command)) throw new CommodoreStoreError("custom_invalid_command");
    const env = table(connection.env, ENV_NAME, (name) => name);
    return { config: { type: "stdio", command, args, ...(env ? { env } : {}) }, values, kept };
  }
  let url: URL;
  try { url = new URL(connection.url); } catch { throw new CommodoreStoreError("custom_invalid_url"); }
  // 주소에 넣은 계정·암호는 화면과 기록에 그대로 드러난다 — 토큰이나 헤더로 받는다.
  if (!["https:", "http:"].includes(url.protocol) || url.username || url.password || url.hash || /\s/.test(connection.url)) throw new CommodoreStoreError("custom_invalid_url");
  if (connection.token && connection.headers.some(({ name }) => name.toLowerCase() === "authorization")) throw new CommodoreStoreError("custom_invalid_value");
  const headers = {
    ...(connection.token ? { Authorization: `Bearer ${secret(keyName(slug, TOKEN_KEY), connection.token.value)}` } : {}),
    ...table(connection.headers, HEADER_NAME, (name) => name.toLowerCase()),
  };
  return { config: { type: "http", url: connection.url, ...(Object.keys(headers).length ? { headers } : {}) }, values, kept };
}

/** 저장해 둔 값을 새 주소로 보내게 되는 편집인가 — 다른 서버로 바꾸면 값도 다시 받는다. */
export function movesOrigin(before: CustomMcpServer["config"] | undefined, after: CustomMcpServer["config"]): boolean {
  if (!before) return false;
  if (before.type !== "http" || after.type !== "http") return before.type !== after.type;
  try { return new URL(before.url).origin !== new URL(after.url).origin; } catch { return true; }
}

export function customMcpView(server: CustomMcpServer): CustomMcpView {
  const { config, enabled } = server;
  if (config.type === "stdio") return { enabled, type: "stdio", command: joinCommandLine([config.command, ...(config.args ?? [])]), env: Object.keys(config.env ?? {}) };
  const token = `Bearer \${${keyName(server.slug, TOKEN_KEY)}}`;
  const headers = Object.entries(config.headers ?? {});
  const isToken = ([name, value]: readonly [string, string]) => name === "Authorization" && value === token;
  return { enabled, type: "http", url: config.url, token: headers.some(isToken), headers: headers.filter((entry) => !isToken(entry)).map(([name]) => name) };
}

/** 이름·설명을 다듬은 서버 정의. */
export function customMcpServer(slug: string, input: CustomMcpInput, config: CustomMcpServer["config"], enabled: boolean): CustomMcpServer {
  return { slug, name: input.name, ...(input.description ? { description: input.description } : {}), enabled, config };
}
