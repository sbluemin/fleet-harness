import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import type { OwnedProcessPort } from "@fleet-console/process";
import { withAgyAutoUpdateDisabled } from "@fleet-console/agent-runtime/antigravity";
import type { ClaudeGatewayExternalMcpServer } from "@fleet-console/agent-runtime/claude";

import { inside, staysInside } from "./contained-path.js";
import { CommodoreStoreError } from "./errors.js";
import {
  MAX_CUSTOM_MARKETPLACES,
  MAX_GLOBAL_PLUGINS,
  MAX_PLUGIN_CARD_DESCRIPTION,
  MAX_PLUGIN_DETAIL_DESCRIPTION,
  MAX_PLUGIN_ICON_BYTES,
  MAX_PLUGIN_KEYWORDS,
  MAX_PLUGIN_PARTS,
  MAX_PLUGIN_README_BYTES,
  PRESET_MARKETPLACES,
  splitPluginId,
  type MarketplaceErrorCode,
  type MarketplaceSourceKind,
  type MarketplaceView,
  type PluginCatalogEntry,
  type PluginCatalogView,
  type PluginComponents,
  type PluginContents,
  type PluginDetail,
} from "@fleet-console/protocol/features/commodore/shared/contracts/plugins";
import { pluginIdSchema } from "./schemas/plugins.js";
import { httpUrl } from "@fleet-console/protocol/features/commodore/shared/url";

/**
 * Fleet 플러그인 — 마켓플레이스 등록부와 미리보기 캐시는 Console 데이터에, 설치는 사람의 실제 Claude·agy 홈에 둔다.
 *
 * ```
 * <root>/registry.json         마켓플레이스 목록(기본 제공·커스텀, 켜짐·상태)과 신뢰한 플러그인 버전 — Fleet 의 진실
 * <root>/global.json           Fleet 에서 설치한 플러그인 목록(`plugin@marketplace`) — 키·인증·agy 미러의 범위
 * <root>/claude/               미리보기·신뢰 확인 캐시(CLAUDE_CONFIG_DIR) — 카탈로그와 설치 전 실행 명령 읽기 전용
 * <root>/home-migration.json   옛 격리 설치본을 실제 홈으로 옮긴 기록
 * ```
 *
 * 미리보기 캐시는 어느 세션·키·인증 경로도 싣지 않는다. 설치·삭제·업데이트는 `claude plugin …`·`agy plugin …` 명령에만 맡기고,
 * 그 자식은 Console 환경을 그대로 물려받아 사람의 실제 홈(`CLAUDE_CONFIG_DIR` 또는 `~/.claude`, agy 는 `~/.gemini`)을 쓴다.
 * Fleet 은 실제 홈의 파일을 읽기만 하고 쓰지 않는다. 각 CLI 가 자기 홈에서 플러그인을 직접 싣는다 — 사령관·지휘관·구성원
 * 세션과 사람의 터미널 모두. agy 에는 Claude 가 설치한 폴더를 `agy plugin install <폴더>` 로 하나씩 넘긴다. plugin.json 이
 * 없는(marketplace 항목이 구성 요소를 선언하는 strict:false) 플러그인은 agy 가 받지 못해 건너뛴다.
 * Console 프로세스는 플러그인 코드를 실행하지 않는다.
 */

export interface CommodorePluginsOptions {
  /** `<consoleDataDir>/commodore-plugins`. */
  readonly root: string;
  readonly executable: () => Promise<string>;
  /** 설치된 agy — 없으면 agy 쪽 설치·삭제를 건너뛴다. Windows cmd shim 이면 `prefixArgs`. */
  readonly agy?: () => Promise<{ readonly command: string; readonly prefixArgs?: readonly string[] } | undefined>;
  readonly processes?: OwnedProcessPort;
  readonly now?: () => number;
  /** 자식에게 줄 기반 환경. 생략하면 Console 프로세스 환경이다. 실제 홈 위치도 이 환경으로 읽는다. */
  readonly env?: () => NodeJS.ProcessEnv;
  /** agy 사본 변환 지점(`AGY_COPY_TRANSFORMS`)을 하나씩 끈다. 생략하면 모두 켠다. */
  readonly agyTransforms?: Partial<Record<AgyCopyTransform, boolean>>;
  /** 실제 홈 경로 표기를 고를 플랫폼(테스트 주입용). 생략하면 이 프로세스의 플랫폼이다. */
  readonly platform?: NodeJS.Platform;
  /**
   * GitHub owner 아바타를 가져오는 함수(테스트 주입용). 생략하면 고정 호스트(`github.com`·`avatars.githubusercontent.com`)에서만
   * 안전하게 읽는다.
   */
  readonly fetchAvatar?: (owner: string) => Promise<{ readonly bytes: Buffer; readonly mime: string } | null>;
}

/**
 * 사람의 실제 Claude 홈 설정 폴더 — 터미널의 Claude Code 와 Fleet 세션이 쓰는 그 홈이다. `CLAUDE_CONFIG_DIR` 가 있으면
 * 그것, 없으면 OS 홈(Windows 는 `%USERPROFILE%`, 그 밖은 `$HOME`)의 `.claude`.
 */
export function realClaudeConfigDir(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string {
  const configured = env.CLAUDE_CONFIG_DIR?.trim();
  if (configured) return configured;
  const home = (platform === "win32" ? env.USERPROFILE : env.HOME)?.trim() || os.homedir();
  return (platform === "win32" ? path.win32 : path.posix).join(home, ".claude");
}

/** 실제 홈 설치 한 건의 결과. agy 쪽은 Claude 설치가 끝난 뒤의 미러 결과다. */
export interface HomeInstallResult {
  readonly claude: "installed" | "present";
  readonly agy: AgyMirrorOutcome;
}
export type AgyMirrorOutcome = "installed" | "present" | "skipped-strict" | "unavailable" | "failed";

/**
 * 변환 지점 — Fleet 이 agy 에 넘길 플러그인 사본을 바꾸는 곳은 여기 적은 두 가지뿐이다. 사람 원칙 "CLI 홈 설정 존중(변환 금지)"의
 * 예외라 한 곳에 모아 두고, `CommodorePluginsOptions.agyTransforms` 로 하나씩 끌 수 있다. 바꾸는 것은 언제나 홈 밖 Fleet 임시
 * 사본이고(원본 설치본·홈은 그대로), agy 홈에 쓰는 것은 `agy plugin install` 자신이다.
 */
export const AGY_COPY_TRANSFORMS = Object.freeze({
  /**
   * 무엇: 사본의 MCP 선언(`.mcp.json`, plugin.json `mcpServers` 와 그것이 가리키는 JSON, strict:false 면 세우는 plugin.json)에서
   * 키 서버(기본값 없는 `${VAR}` 를 쓰는 서버)를 뺀다.
   * 왜: agy 는 홈 플러그인의 `${VAR}` 를 펼치지 못한다. 그 서버는 Fleet 이 Console 키를 채워 `<플러그인>_<서버>` 로 ACP 에 싣는다.
   * 끄면: Fleet agy 세션에서 같은 서버가 홈(펼치지 못한 채)과 ACP 로 두 번 실린다. 터미널 agy 에는 펼치지 못한 서버가 보인다.
   */
  stripKeyServers: true,
  /**
   * 무엇: plugin.json 이 없는 strict:false 설치본 사본에, marketplace 항목의 구성 요소 선언(`manifestFor`, COMPONENT_KEYS 전부)으로
   * `.claude-plugin/plugin.json` 을 세운다. 항목의 MCP 선언(객체·경로 참조)과 사본에 이미 있던 `.mcp.json` 은 사본의 `.mcp.json` 하나로
   * 모으고 plugin.json 에는 싣지 않는다 — agy 1.5.27 은 plugin.json 의 `mcpServers`(인라인·경로 모두)를 읽지 않고 `.mcp.json` 만 읽는다(실측).
   * 왜: agy 는 marketplace 항목 선언을 읽지 못해 그 설치본을 플러그인으로 알아보지 못한다(`could not detect plugin structure`).
   * 끄면: strict:false 플러그인은 agy(Fleet 세션·터미널)에 설치되지 않는다(스킬·MCP 모두).
   */
  strictManifest: true,
} as const);
export type AgyCopyTransform = keyof typeof AGY_COPY_TRANSFORMS;

/**
 * 세션 하나가 받는 Fleet 플러그인 몫 — 두 런타임이 같은 세션 집합에서 같은 호출로 받는다.
 * `env` 는 Console 에 넣은 키(Claude·agy 세션 프로세스 환경). `agyMcpServers` 는 agy 세션만 ACP `session/new` 로 싣는
 * 키 서버 선언(이름 `<플러그인>_<서버>`, 값의 `${VAR}` 는 `env` 로 채운다) — Claude 경로는 이 필드를 읽지 않는다.
 */
export interface FleetPluginSessionLoad {
  readonly env: Readonly<Record<string, string>>;
  readonly agyMcpServers: Readonly<Record<string, ClaudeGatewayExternalMcpServer>>;
}

/** 플러그인 단위 업데이트 결과 — 성공한 CLI 가 알린 이전·새 버전과 바뀐 카탈로그. */
export interface PluginUpdateResult {
  readonly outcome: "updated" | "up_to_date";
  readonly oldVersion: string;
  readonly newVersion: string;
  readonly view: PluginCatalogView;
}

/**
 * 플러그인 MCP 서버 하나의 인증 방식. `oauth`는 원격 서버가 표준 401 로 요구하면 Claude Code 가 대신 로그인하는 서버,
 * `key`는 선언이 `${VAR}`로 사람의 키를 받는 서버다. 헤더에 고정 자격이 있거나 키 없는 stdio 는 목록에 없다.
 */
export interface PluginAuthServer {
  readonly pluginId: string;
  /** 플러그인 선언의 서버 키(`.mcp.json`의 이름) — 화면이 쓰는 이름. */
  readonly server: string;
  /** 세션이 쓰는 서버 이름(`plugin:<플러그인>:<서버>`). */
  readonly name: string;
  readonly config: ClaudeGatewayExternalMcpServer;
  readonly mode: "oauth" | "key";
  /** 이 서버가 받는 키 이름(기본값 없는 `${VAR}`). */
  readonly keys: readonly string[];
  /** 아직 값이 없는 키 — Console 에 넣은 것도, Console 환경에 있는 것도 아니다. */
  readonly missing: readonly string[];
  /** Console 에 넣어 둔 키. */
  readonly saved: readonly string[];
  /** 선언이 기본값 없이 가리키지만 키로 받지 않는 실행 환경 이름(예: `${FLEET_X}`) 중 Console 환경에도 없는 것 — 채울 길이 없다. */
  readonly unsupported: readonly string[];
}

interface RegistryMarketplace {
  readonly name: string;
  readonly kind: MarketplaceSourceKind;
  readonly locator: string;
  readonly ref?: string;
  readonly preset: boolean;
  readonly enabled: boolean;
  readonly status: "ready" | "syncing" | "failed";
  readonly error?: MarketplaceErrorCode;
  readonly updatedAt?: number;
  /** 마지막으로 받기를 시도한 시각 — 실패한 기본 제공을 목록 읽기마다 다시 받지 않게 한다. */
  readonly attemptedAt?: number;
  /** 마켓 갱신 때 확인한 설치 플러그인의 출처 커밋. 목록 읽기는 네트워크 대신 이 스냅샷을 쓴다. */
  readonly revisions?: Readonly<Record<string, { readonly source: string; readonly sha: string }>>;
}

interface Registry {
  readonly version: 1;
  readonly marketplaces: readonly RegistryMarketplace[];
  /** 실행 명령이 있는 플러그인을 사람이 신뢰한 버전. 버전이 바뀌면 다시 묻는다. */
  readonly trusted: Readonly<Record<string, string>>;
}

interface CliResult {
  readonly outcome?: string;
  readonly updateOutcome?: string;
  readonly oldVersion?: string;
  readonly newVersion?: string;
  readonly failureCode?: string;
  readonly message?: string;
  readonly marketplace?: string;
}

interface MarketplaceEntry {
  readonly name: string;
  readonly description?: string;
  readonly version?: string;
  readonly strict?: boolean;
  readonly [key: string]: unknown;
}

/** `${NAME}`·`${NAME:-기본값}` — Claude Code 가 MCP 선언에서 펼치는 자리표시. `${user_config.*}`는 이름 문법이 달라 걸리지 않는다. */
const PLACEHOLDER = /\$\{([A-Za-z_][A-Za-z0-9_]{0,127})(:-[^}]*)?\}/g;
/** 플러그인이 아니라 실행 환경이 정하는 이름 — 키로 받지도 자식 환경에 얹지도 않는다. */
const RESERVED_KEY = /^(?:PATH|HOME|SHELL|USER|LOGNAME|PWD|TMPDIR|TEMP|TMP|NODE_OPTIONS|NODE_PATH|(?:LD|DYLD|CLAUDE|ANTHROPIC|FLEET|FLEET_CONSOLE|NPM|npm)_[A-Za-z0-9_]*)$/;
export const MAX_PLUGIN_KEY_BYTES = 8_192;
const GLOBAL_FILE = "global.json";
/** 옛 격리 홈 설치본을 실제 홈으로 옮긴 기록. */
const MIGRATION_FILE = "home-migration.json";
/** 이전 대상 상한 — 옛 전역 상한과 사령관 수를 넉넉히 덮는다. */
const MAX_MIGRATION_PLUGINS = 512;
/** 같은 id 의 이전을 다시 시도하는 기동 횟수 상한 — 넘으면 실패로 남기고 더 시도하지 않는다. */
const MAX_MIGRATION_ATTEMPTS = 5;
const AGY_CLI_TIMEOUT_MS = 60_000;
const KEYS_FILE = "keys.json";
const PRESET_REFRESH_MS = 24 * 60 * 60_000;
/**
 * 기본 켜짐을 한 번 정했다는 표시. registry 의 version 이 아니다.
 * 옛 빌드는 registry.json 을 `{ version, marketplaces, trusted }` 로만 다시 쓰지만 이 파일은 건드리지 않는다.
 */
const PRESET_ACTIVATION_FILE = "preset-activation.json";
/** 실패한 기본 제공을 목록 읽기로 다시 받기까지의 간격. 「갱신」 단추는 이 간격과 무관하게 바로 받는다. */
const PRESET_RETRY_MS = 10 * 60_000;
const CLI_TIMEOUT_MS = 180_000;
/** marketplace 항목이 플러그인 대신 선언할 수 있는 구성 요소 키. */
export const COMPONENT_KEYS = ["commands", "agents", "skills", "hooks", "mcpServers", "lspServers", "outputStyles"] as const;
const segment = /^[A-Za-z0-9](?:[A-Za-z0-9._-]{0,126}[A-Za-z0-9_-])?$/;

/** 사람이 넣은 출처를 알아본다. 파일 경로는 받지 않는다 — 원격 Console 에서 서버 디스크를 가리키는 통로가 되지 않게. */
export function detectMarketplaceSource(raw: string, rawRef?: string): { readonly kind: MarketplaceSourceKind; readonly locator: string; readonly ref?: string; readonly cliSource: string } | null {
  const value = raw.trim();
  const refPattern = /^[A-Za-z0-9._/-]{1,128}$/;
  const split = (input: string, separator: "@" | "#"): [string, string | undefined] => {
    const at = input.lastIndexOf(separator);
    return at > 0 && refPattern.test(input.slice(at + 1)) ? [input.slice(0, at), input.slice(at + 1)] : [input, undefined];
  };
  const pick = (inline: string | undefined) => {
    const ref = rawRef?.trim() || inline;
    if (ref !== undefined && (!refPattern.test(ref) || ref.startsWith("-"))) return null;
    return ref;
  };
  if (/\s/.test(value) || value.startsWith("-")) return null;
  // ssh 는 scp 형식(`user@host:path`)만 Claude CLI 가 받는다 — `ssh://` URL 은 invalid_source 로 거절된다(CLI 2.1.310 실측).
  // 포트 없는 `ssh://user@host/path` 는 같은 뜻의 scp 형식으로 바꿔 넘기고, 포트가 있는 것은 그 형식으로 옮길 수 없어 받지 않는다.
  const scp = /^[A-Za-z0-9._-]+@[A-Za-z0-9.-]+:(?!\/\/)[A-Za-z0-9._/~-]+?(?:\.git)?$/;
  const sshUrl = /^ssh:\/\/([A-Za-z0-9._-]+)@([A-Za-z0-9.-]+)(\/[A-Za-z0-9._/~-]+?(?:\.git)?)$/;
  {
    const [base, inline] = split(value, "#");
    const converted = sshUrl.exec(base);
    const cliBase = converted ? `${converted[1]}@${converted[2]}:${converted[3]}` : scp.test(base) ? base : null;
    if (cliBase) { const ref = pick(inline); if (ref === null) return null; return { kind: "git", locator: base, ...(ref ? { ref } : {}), cliSource: ref ? `${cliBase}#${ref}` : cliBase }; }
    if (base.startsWith("ssh://")) return null;
  }
  if (/^https:\/\/\S+$/i.test(value)) {
    let url: URL;
    try { url = new URL(value); } catch { return null; }
    if (url.username || url.password) return null;
    if (/\.json$/i.test(url.pathname)) return rawRef?.trim() ? null : { kind: "url", locator: url.href, cliSource: url.href };
    const [base, inline] = split(`${url.origin}${url.pathname}`, "#");
    const ref = pick(url.hash ? url.hash.slice(1) : inline);
    if (ref === null) return null;
    return { kind: "git", locator: base, ...(ref ? { ref } : {}), cliSource: ref ? `${base}#${ref}` : base };
  }
  const [base, inline] = split(value, "@");
  if (/^[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}$/.test(base) && !base.endsWith(".git")) {
    const ref = pick(inline);
    if (ref === null) return null;
    return { kind: "github", locator: base, ...(ref ? { ref } : {}), cliSource: ref ? `${base}@${ref}` : base };
  }
  return null;
}

const readJson = (file: string): unknown => {
  try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return undefined; }
};
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
/** 기록에 남길 오류 코드 — 한 낱말 소문자·밑줄만. */
const safeCode = (code: string): string => /^[a-z_]{1,64}$/.test(code) ? code : "error";

/**
 * 플러그인 폴더 안의 텍스트만 상한까지 읽는다. 링크가 폴더 밖을 가리키거나 널 바이트가 있으면 없는 파일로 친다.
 * 반환 문자열에는 경로가 없다.
 */
function readContainedText(dir: string, relative: string, maxBytes: number): { readonly text: string; readonly truncated: boolean } | null {
  const lexical = inside(dir, relative);
  if (!lexical || !staysInside(dir, lexical)) return null;
  let realFile: string;
  try { realFile = fs.realpathSync(lexical); } catch { return null; }
  let stat: fs.Stats;
  try { stat = fs.statSync(realFile); } catch { return null; }
  if (!stat.isFile() || stat.size <= 0) return null;
  const truncated = stat.size > maxBytes;
  let fd: number | null = null;
  try {
    fd = fs.openSync(realFile, "r");
    const bytes = Buffer.alloc(Math.min(stat.size, maxBytes));
    const got = fs.readSync(fd, bytes, 0, bytes.length, 0);
    const slice = bytes.subarray(0, got);
    if (slice.includes(0)) return null;
    const text = slice.toString("utf8").replace(/^﻿/, "").trim();
    return text ? { text, truncated } : null;
  } catch { return null; } finally { if (fd !== null) fs.closeSync(fd); }
}

const README_NAMES = ["README.md", "README.markdown"] as const;

/** 선언된 상대 경로, 없으면 README 파일. URL·스킴은 받지 않는다 — 상세 조회는 네트워크로 읽지 않는다. */
function readmeOf(dir: string, declared: readonly unknown[]): { readonly text: string; readonly truncated: boolean } | undefined {
  const relatives: string[] = [];
  const push = (value: unknown) => {
    if (typeof value !== "string") return;
    const relative = value.trim();
    if (!relative || /^[a-z][a-z0-9+.-]*:/i.test(relative) || relatives.includes(relative)) return;
    relatives.push(relative);
  };
  for (const value of declared) push(value);
  for (const name of README_NAMES) push(name);
  for (const relative of relatives) {
    const found = readContainedText(dir, relative, MAX_PLUGIN_README_BYTES);
    if (found) return found;
  }
  return undefined;
}

/** 폴더 안 이름만. 밖을 가리키는 링크는 건너뛴다. 경로는 이름에 넣지 않는다. */
function partNames(root: string, dirs: readonly string[], accept: (name: string, full: string) => boolean): string[] {
  const names: string[] = [];
  const seen = new Set<string>();
  const push = (name: string) => {
    const label = name.replace(/\.md$/i, "").trim().slice(0, 120);
    if (!label || seen.has(label) || names.length >= MAX_PLUGIN_PARTS) return;
    seen.add(label);
    names.push(label);
  };
  for (const dir of dirs) {
    if (!staysInside(root, dir)) continue;
    let stat: fs.Stats;
    try { stat = fs.statSync(dir); } catch { continue; }
    if (stat.isFile()) { if (accept(path.basename(dir), dir)) push(path.basename(dir)); continue; }
    if (accept(path.basename(dir), dir) && fs.existsSync(path.join(dir, "SKILL.md"))) { push(path.basename(dir)); continue; }
    let entries: string[];
    try { entries = fs.readdirSync(dir); } catch { continue; }
    for (const name of entries) {
      const full = path.join(dir, name);
      if (!staysInside(root, full)) continue;
      if (accept(name, full)) push(name);
    }
  }
  return names;
}

const ICON_TYPES: Readonly<Record<string, string>> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp", ".svg": "image/svg+xml" };
const ICON_EXTS = [".png", ".svg", ".webp", ".jpg", ".jpeg", ".gif"] as const;
const PLUGIN_CONVENTION_ICONS = [
  ...ICON_EXTS.map((ext) => `.claude-plugin/icon${ext}`),
  ...ICON_EXTS.map((ext) => `icon${ext}`),
  ".svg", ".png", ".webp", ".jpg", ".jpeg", ".gif",
].map((item, index) => (index >= ICON_EXTS.length * 2 ? `logo${item}` : item));
const MARKETPLACE_CONVENTION_ICONS = ICON_EXTS.map((ext) => `.claude-plugin/icon${ext}`);
const GITHUB_OWNER = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/;
const GITHUB_RESERVED = new Set([
  "about", "account", "apps", "collections", "contact", "enterprise", "events", "explore", "features",
  "issues", "login", "logout", "marketplace", "new", "notifications", "orgs", "pricing", "pulls",
  "resources", "search", "security", "settings", "signup", "solutions", "sponsors", "topics", "trending", "users",
]);
const ALLOWED_AVATAR_HOSTS = new Set(["github.com", "avatars.githubusercontent.com"]);
const AVATAR_CACHE_DIR = "avatar-cache";
const AVATAR_CACHE_TTL_MS = 7 * 24 * 60 * 60_000;
const AVATAR_FAILURE_TTL_MS = 5 * 60_000;
const AVATAR_FETCH_TIMEOUT_MS = 8_000;
const MAX_AVATAR_REDIRECTS = 3;
const MAX_AVATAR_CONCURRENCY = 6;
const MAX_AVATAR_CACHE_ENTRIES = 500;

/** 확장자가 말하는 형식과 실제 바이트가 맞는가 — 이름만 그림인 파일을 그림으로 내주지 않는다. */
function looksLike(mime: string, bytes: Buffer): boolean {
  const starts = (...values: number[]) => values.every((value, index) => bytes[index] === value);
  switch (mime) {
    case "image/png": return starts(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a);
    case "image/jpeg": return starts(0xff, 0xd8, 0xff);
    case "image/gif": return bytes.subarray(0, 6).toString("latin1") === "GIF87a" || bytes.subarray(0, 6).toString("latin1") === "GIF89a";
    case "image/webp": return bytes.subarray(0, 4).toString("latin1") === "RIFF" && bytes.subarray(8, 12).toString("latin1") === "WEBP";
    case "image/svg+xml": return /^\s*(?:<\?xml[^>]*>\s*)?(?:<!--[\s\S]*?-->\s*)*(?:<!DOCTYPE[^>]*>\s*)?<svg[\s>]/i.test(bytes.subarray(0, 4096).toString("utf8").replace(/^﻿/, ""));
    default: return false;
  }
}

/** 원격 아바타 바이트의 실제 래스터 그림 형식 — SVG 등 능동 문서는 원격에서 받지 않는다. */
function detectRasterMime(bytes: Buffer): string | null {
  for (const mime of ["image/png", "image/jpeg", "image/webp", "image/gif"] as const) {
    if (looksLike(mime, bytes)) return mime;
  }
  return null;
}

/**
 * plugin.json `icon` 이 가리키는 그림 파일. 어휘로 플러그인 폴더 안인지 본 뒤, 실제 경로(심볼릭 링크를 푼)로 다시 폴더 안인지 보고,
 * 정해진 그림 형식·크기·바이트 머리만 받는다. 하나라도 어긋나면 아이콘이 없는 것으로 친다.
 */
function iconFileOf(dir: string, declared: unknown): { readonly file: string; readonly mime: string } | null {
  const lexical = inside(dir, declared);
  if (!lexical) return null;
  const mime = ICON_TYPES[path.extname(lexical).toLowerCase()];
  if (!mime) return null;
  let realDir: string;
  let realFile: string;
  try { realDir = fs.realpathSync(dir); realFile = fs.realpathSync(lexical); } catch { return null; }
  if (!realFile.startsWith(realDir + path.sep)) return null;
  try {
    const stat = fs.statSync(realFile);
    if (!stat.isFile() || stat.size === 0 || stat.size > MAX_PLUGIN_ICON_BYTES) return null;
  } catch { return null; }
  return { file: realFile, mime };
}

/** 폴더 안의 보조 매니페스트 JSON — 심볼릭 링크가 폴더 밖을 가리키면 읽지 않는다. */
function readContainedJson(dir: string, relative: string): Record<string, unknown> | null {
  const lexical = inside(dir, relative);
  if (!lexical || !staysInside(dir, lexical)) return null;
  const raw = readJson(lexical);
  return isRecord(raw) ? raw : null;
}

const hasExplicitIcon = (manifest: Record<string, unknown>): boolean => manifest.icon !== undefined || manifest.logo !== undefined;

/**
 * 플러그인 폴더 안 아이콘 후보 목록.
 * `.claude-plugin/plugin.json` 이 `icon`·`logo` 를 명시했으면 그 선언만 신뢰한다(잘못된 경로·가짜 그림을 관례 파일로 덮지 않는다).
 * 선언이 없으면 같은 저장소의 다른 에이전트 매니페스트(`.antigravity-plugin`·`.cursor-plugin`·`.codex-plugin`·루트 `plugin.json`)와
 * 관례 경로(`.claude-plugin/icon.*`, `icon.*`, `logo.*`)를 차례로 찾는다.
 */
function pluginLocalIconCandidates(dir: string, manifest: Record<string, unknown>): readonly unknown[] {
  if (hasExplicitIcon(manifest)) {
    const declared: unknown[] = [];
    if (manifest.icon !== undefined) declared.push(manifest.icon);
    if (manifest.logo !== undefined) declared.push(manifest.logo);
    return declared;
  }
  const candidates: unknown[] = [];
  const push = (value: unknown) => {
    if (typeof value === "string" && value.trim() && !candidates.includes(value)) candidates.push(value);
  };
  const antigravity = readContainedJson(dir, ".antigravity-plugin/plugin.json");
  if (antigravity) { push(antigravity.logo); push(antigravity.icon); }
  const cursor = readContainedJson(dir, ".cursor-plugin/plugin.json");
  if (cursor) { push(cursor.logo); push(cursor.icon); }
  const codex = readContainedJson(dir, ".codex-plugin/plugin.json");
  if (codex) {
    if (isRecord(codex.interface)) { push(codex.interface.logo); push(codex.interface.composerIcon); }
    push(codex.logo); push(codex.icon);
  }
  const rootManifest = readContainedJson(dir, "plugin.json");
  if (rootManifest) { push(rootManifest.icon); push(rootManifest.logo); }
  for (const name of PLUGIN_CONVENTION_ICONS) push(name);
  return candidates;
}

function readVerifiedIconFile(dir: string, candidates: readonly unknown[]): { readonly bytes: Buffer; readonly mime: string } | null {
  for (const candidate of candidates) {
    const found = iconFileOf(dir, candidate);
    if (!found) continue;
    let bytes: Buffer;
    try { bytes = fs.readFileSync(found.file); } catch { continue; }
    if (bytes.byteLength > 0 && bytes.byteLength <= MAX_PLUGIN_ICON_BYTES && looksLike(found.mime, bytes)) {
      return { bytes, mime: found.mime };
    }
  }
  return null;
}

function normalizeGitHubOwner(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!GITHUB_OWNER.test(trimmed)) return null;
  const lower = trimmed.toLowerCase();
  return GITHUB_RESERVED.has(lower) ? null : lower;
}

/** GitHub 저장소 주소(HTTPS·SSH·raw)에서 조직/사용자 이름만 뽑는다. */
export function githubOwnerFromUrl(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const value = raw.trim();
  if (!value) return null;
  const scp = /^git@github\.com:([A-Za-z0-9-]+)\/[A-Za-z0-9._-]+(?:\.git)?\/?$/i.exec(value);
  if (scp) return normalizeGitHubOwner(scp[1]);
  let url: URL;
  try { url = new URL(value); } catch { return null; }
  if (url.protocol !== "https:" && url.protocol !== "http:" && url.protocol !== "ssh:") return null;
  const host = url.hostname.toLowerCase();
  if (host !== "github.com" && host !== "raw.githubusercontent.com") return null;
  const segments = url.pathname.split("/").filter(Boolean);
  if (segments.length < 2) return null;
  return normalizeGitHubOwner(segments[0]);
}

/** 외부 GitHub 출처를 가진 플러그인 항목의 owner. 마켓 안 상대 경로 출처는 다른 벤더 플러그인일 수 있어 상속하지 않는다. */
function githubOwnerOfPlugin(entry: MarketplaceEntry): string | null {
  if (!isRecord(entry.source)) return null;
  if (entry.source.source === "github" && typeof entry.source.repo === "string") {
    const [owner, repo, extra] = entry.source.repo.trim().split("/");
    return owner && repo && extra === undefined ? normalizeGitHubOwner(owner) : null;
  }
  if ((entry.source.source === "url" || entry.source.source === "git-subdir") && typeof entry.source.url === "string") {
    return githubOwnerFromUrl(entry.source.url);
  }
  return null;
}

function githubOwnerOfMarketplace(row: Pick<RegistryMarketplace, "kind" | "locator">): string | null {
  if (row.kind === "github") {
    const [owner, repo, extra] = row.locator.trim().split("/");
    return owner && repo && extra === undefined ? normalizeGitHubOwner(owner) : null;
  }
  return githubOwnerFromUrl(row.locator);
}

/** GitHub owner 공개 아바타를 고정 호스트 allowlist·크기 상한·래스터 매직 바이트 검사로 읽는다. */
async function fetchGitHubOwnerAvatar(owner: string): Promise<{ readonly bytes: Buffer; readonly mime: string } | null> {
  const safeOwner = normalizeGitHubOwner(owner);
  if (!safeOwner) return null;
  let current = `https://github.com/${encodeURIComponent(safeOwner)}.png?size=128`;
  for (let hop = 0; hop <= MAX_AVATAR_REDIRECTS; hop += 1) {
    let response: Response;
    try {
      response = await fetch(current, {
        redirect: "manual",
        signal: AbortSignal.timeout(AVATAR_FETCH_TIMEOUT_MS),
        headers: { Accept: "image/png,image/jpeg,image/webp,image/gif,*/*;q=0.1", "User-Agent": "fleet-console" },
      });
    } catch { return null; }
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location");
      void response.body?.cancel().catch(() => undefined);
      if (!location || hop === MAX_AVATAR_REDIRECTS) return null;
      let next: URL;
      try { next = new URL(location, current); } catch { return null; }
      if (next.protocol !== "https:" || !ALLOWED_AVATAR_HOSTS.has(next.hostname.toLowerCase())) return null;
      current = next.href;
      continue;
    }
    if (!response.ok) {
      void response.body?.cancel().catch(() => undefined);
      return null;
    }
    const contentLength = Number(response.headers.get("content-length"));
    if (Number.isFinite(contentLength) && contentLength > MAX_PLUGIN_ICON_BYTES) {
      void response.body?.cancel().catch(() => undefined);
      return null;
    }
    let bytes: Buffer;
    try {
      if (!response.body) return null;
      const chunks: Buffer[] = [];
      let total = 0;
      const reader = response.body.getReader();
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          if (!value) continue;
          total += value.byteLength;
          if (total > MAX_PLUGIN_ICON_BYTES) { void reader.cancel().catch(() => undefined); return null; }
          chunks.push(Buffer.from(value));
        }
      } finally { reader.releaseLock(); }
      bytes = Buffer.concat(chunks, total);
    } catch { return null; }
    if (bytes.byteLength === 0 || bytes.byteLength > MAX_PLUGIN_ICON_BYTES) return null;
    const mime = detectRasterMime(bytes);
    return mime ? { bytes, mime } : null;
  }
  return null;
}

const text = (value: unknown, max: number): string | undefined => (typeof value === "string" && value.trim() ? value.trim().slice(0, max) : undefined);
const personName = (value: unknown): string | undefined => text(typeof value === "string" ? value : isRecord(value) ? value.name : undefined, 120);
const webAddress = (value: unknown): string | undefined => {
  const raw = text(value, 2048);
  return raw ? httpUrl(raw) ?? undefined : undefined;
};
const licenseOf = (value: unknown): string | undefined => text(typeof value === "string" ? value : isRecord(value) ? value.type ?? value.name : undefined, 80);
const repositoryOf = (value: unknown): string | undefined => webAddress(typeof value === "string" ? value : isRecord(value) ? value.url : undefined);
const keywordsOf = (value: unknown): readonly string[] | undefined => {
  const list = Array.isArray(value) ? value : typeof value === "string" ? value.split(",") : [];
  const words: string[] = [];
  for (const item of list) {
    const word = text(item, 40);
    if (!word || words.includes(word)) continue;
    words.push(word);
    if (words.length >= MAX_PLUGIN_KEYWORDS) break;
  }
  return words.length ? words : undefined;
};

export function createCommodorePlugins(options: CommodorePluginsOptions) {
  const now = options.now ?? Date.now;
  /** 미리보기·신뢰 확인 캐시 — 세션·키·인증 어느 경로도 이 홈을 싣지 않는다. */
  const previewHome = path.join(options.root, "claude");
  /** 옛 빌드가 strict:false 플러그인의 자립 사본을 두던 곳 — 이전이 끝나면 걷는다. */
  const legacyLoadedRoot = path.join(options.root, "loaded");
  /** agy 에 넘길 설치 사본을 잠시 세우는 Fleet 소유 자리 — 홈 밖이다. 설치가 끝나면 지운다. */
  const agyStagingRoot = path.join(options.root, "agy-staging");
  const baseEnv = (): NodeJS.ProcessEnv => options.env?.() ?? process.env;
  /** 사람의 실제 Claude 홈 — 읽기만 한다. 바꾸는 것은 `claude plugin …` 자식이다. */
  const realHome = (): string => realClaudeConfigDir(baseEnv(), options.platform);
  const avatarCacheDir = path.join(options.root, AVATAR_CACHE_DIR);
  const registryFile = path.join(options.root, "registry.json");
  const fetchAvatar = options.fetchAvatar ?? fetchGitHubOwnerAvatar;
  const avatarInflight = new Map<string, Promise<{ readonly bytes: Buffer; readonly mime: string } | null>>();
  const avatarFailedAt = new Map<string, number>();
  let avatarActive = 0;
  const avatarWaiters: (() => void)[] = [];
  let queue: Promise<unknown> = Promise.resolve();
  let ensuring: Promise<void> | null = null;

  const acquireAvatarSlot = async (): Promise<void> => {
    if (avatarActive < MAX_AVATAR_CONCURRENCY) { avatarActive += 1; return; }
    await new Promise<void>((resolve) => { avatarWaiters.push(resolve); });
    avatarActive += 1;
  };
  const releaseAvatarSlot = (): void => {
    avatarActive = Math.max(0, avatarActive - 1);
    avatarWaiters.shift()?.();
  };

  /** 디스크에 캐시된 GitHub owner 아바타 — 매직 바이트와 크기 상한을 매번 확인한다. */
  const readCachedAvatar = (owner: string): { readonly bytes: Buffer; readonly mime: string; readonly fresh: boolean } | null => {
    const file = path.join(avatarCacheDir, `${owner}.img`);
    let stat: fs.Stats;
    try { stat = fs.statSync(file); } catch { return null; }
    if (!stat.isFile() || stat.size === 0 || stat.size > MAX_PLUGIN_ICON_BYTES) return null;
    let bytes: Buffer;
    try { bytes = fs.readFileSync(file); } catch { return null; }
    const mime = detectRasterMime(bytes);
    if (!mime) return null;
    return { bytes, mime, fresh: now() - stat.mtimeMs < AVATAR_CACHE_TTL_MS };
  };

  const writeCachedAvatar = (owner: string, bytes: Buffer): void => {
    const file = path.join(avatarCacheDir, `${owner}.img`);
    const tmp = `${file}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`;
    try {
      fs.mkdirSync(avatarCacheDir, { recursive: true });
      fs.writeFileSync(tmp, bytes, { mode: 0o600 });
      fs.renameSync(tmp, file);
    } catch {
      try { fs.rmSync(tmp, { force: true }); } catch { /* ignore */ }
      return;
    }
    try {
      const entries = fs.readdirSync(avatarCacheDir).filter((name) => name.endsWith(".img"));
      if (entries.length <= MAX_AVATAR_CACHE_ENTRIES) return;
      const stamped = entries.map((name) => {
        const full = path.join(avatarCacheDir, name);
        let mtime = 0;
        try { mtime = fs.statSync(full).mtimeMs; } catch { mtime = 0; }
        return { full, mtime };
      }).sort((a, b) => a.mtime - b.mtime);
      for (const old of stamped.slice(0, stamped.length - MAX_AVATAR_CACHE_ENTRIES)) {
        try { fs.rmSync(old.full, { force: true }); } catch { /* ignore */ }
      }
    } catch { /* ignore */ }
  };

  /**
   * GitHub owner 아바타 — owner 단위로 디스크에 7일 캐시하고 동시 요청은 하나로 합친다.
   * 만료 뒤 갱신에 실패하면 이전 캐시(stale)를 돌려줘 오프라인에서도 깨지지 않게 한다.
   */
  const readGitHubAvatar = async (owner: string | null): Promise<{ readonly bytes: Buffer; readonly mime: string } | null> => {
    const safeOwner = normalizeGitHubOwner(owner);
    if (!safeOwner) return null;
    const cached = readCachedAvatar(safeOwner);
    if (cached?.fresh) return { bytes: cached.bytes, mime: cached.mime };
    const failedAt = avatarFailedAt.get(safeOwner);
    if (failedAt !== undefined && now() - failedAt < AVATAR_FAILURE_TTL_MS) {
      return cached ? { bytes: cached.bytes, mime: cached.mime } : null;
    }
    let pending = avatarInflight.get(safeOwner);
    if (!pending) {
      pending = (async () => {
        await acquireAvatarSlot();
        try {
          const fetched = await fetchAvatar(safeOwner);
          if (fetched && fetched.bytes.byteLength > 0 && fetched.bytes.byteLength <= MAX_PLUGIN_ICON_BYTES) {
            const mime = detectRasterMime(fetched.bytes);
            if (mime) {
              avatarFailedAt.delete(safeOwner);
              writeCachedAvatar(safeOwner, fetched.bytes);
              return { bytes: fetched.bytes, mime };
            }
          }
          avatarFailedAt.set(safeOwner, now());
          return cached ? { bytes: cached.bytes, mime: cached.mime } : null;
        } catch {
          avatarFailedAt.set(safeOwner, now());
          return cached ? { bytes: cached.bytes, mime: cached.mime } : null;
        } finally {
          releaseAvatarSlot();
          avatarInflight.delete(safeOwner);
        }
      })();
      avatarInflight.set(safeOwner, pending);
    }
    return await pending;
  };

  /** CLI 는 같은 홈의 파일을 고쳐 쓰므로 한 번에 하나씩만 돈다. */
  const serial = <T>(task: () => Promise<T>): Promise<T> => {
    const next = queue.then(task, task);
    queue = next.catch(() => undefined);
    return next;
  };

  const readRegistry = (): Registry => {
    const raw = readJson(registryFile);
    if (isRecord(raw) && raw.version === 1 && Array.isArray(raw.marketplaces)) {
      return { version: 1, marketplaces: raw.marketplaces.filter((row): row is RegistryMarketplace => isRecord(row) && typeof row.name === "string" && segment.test(row.name)), trusted: isRecord(raw.trusted) ? raw.trusted as Record<string, string> : {} };
    }
    return { version: 1, marketplaces: [], trusted: {} };
  };
  const writeRegistry = (registry: Registry): void => {
    fs.mkdirSync(options.root, { recursive: true });
    const tmp = `${registryFile}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify(registry, null, 2)}\n`, { mode: 0o600 });
    fs.renameSync(tmp, registryFile);
  };
  const update = (change: (registry: Registry) => Registry): Registry => { const next = change(readRegistry()); writeRegistry(next); return next; };
  /**
   * Fleet 에서 설치한 플러그인 목록 — 키·인증·agy 미러가 다루는 범위다. 세션은 이 목록이 아니라 각 CLI 홈에서 싣는다.
   * registry.json 과 같은 방식(임시 파일 + rename, mode 0600)으로 쓰고, 파일이 없거나 형식이 틀리면 빈 목록으로 읽는다.
   * 옛 파일의 `objectiveExcluded` 는 읽지 않고, 다음 쓰기에서 떨어진다.
   */
  const globalFile = path.join(options.root, GLOBAL_FILE);
  const readIdList = (value: unknown, limit: number): string[] => {
    if (!Array.isArray(value)) return [];
    const seen = new Set<string>();
    const ids: string[] = [];
    for (const id of value) {
      if (typeof id !== "string" || !pluginIdSchema.safeParse(id).success || seen.has(id)) continue;
      seen.add(id);
      ids.push(id);
      if (ids.length >= limit) break;
    }
    return ids;
  };
  const readGlobal = (): string[] => {
    const raw = readJson(globalFile);
    // 이전은 옛 사령관별 선택까지 합쳐 새 설치 상한을 넘을 수 있다 — 읽기는 이전 상한까지 보존한다.
    return isRecord(raw) && raw.version === 1 ? readIdList(raw.plugins, MAX_MIGRATION_PLUGINS) : [];
  };
  const writeGlobal = (plugins: readonly string[]): void => {
    fs.mkdirSync(options.root, { recursive: true });
    const tmp = `${globalFile}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify({ version: 1, plugins }, null, 2)}\n`, { mode: 0o600 });
    fs.renameSync(tmp, globalFile);
  };
  /**
   * 목록에 더하거나 뺀다 — 그대로면 쓰지 않고 `changed: false`. 상한을 넘기는 추가는 `limit`. 새 설치 상한은 `MAX_GLOBAL_PLUGINS` 이고,
   * 이전은 이미 홈에 옮긴 옛 선택 전체를 보존하도록 `MAX_MIGRATION_PLUGINS` 로 부른다.
   */
  const setGlobal = (pluginId: string, installed: boolean, limit: number = MAX_GLOBAL_PLUGINS): { readonly plugins: readonly string[]; readonly changed: boolean } => {
    const current = readGlobal();
    const has = current.includes(pluginId);
    if (has === installed) return { plugins: current, changed: false };
    const next = installed ? [...current, pluginId] : current.filter((id) => id !== pluginId);
    if (next.length > limit) throw new CommodoreStoreError("limit");
    writeGlobal(next);
    return { plugins: next, changed: true };
  };

  /**
   * 옛 격리 홈 이전 기록 — `pending` 은 아직 실제 홈에 옮기지 못한 id, `attempts` 는 실패 횟수, `results` 는 마지막 결과.
   * 처음 만들 때 그 시점의 전역·사령관 설치 목록을 `pending` 으로 굳혀 두므로, 사령관 state.json 에서 옛 필드가 사라진 뒤에도
   * 다음 기동이 이어서 옮긴다.
   */
  const migrationFile = path.join(options.root, MIGRATION_FILE);
  interface MigrationRecord {
    readonly version: 1;
    readonly pending: readonly string[];
    readonly attempts: Readonly<Record<string, number>>;
    readonly results: Readonly<Record<string, string>>;
    /**
     * 이전 비교 기준선 — id 별로 처음 평가할 때(미리보기 캐시를 새 버전으로 받기 전) 읽은 옛 설치본의 실행 명령. 그 뒤 미리보기
     * 캐시가 바뀌어도 이것과 비교한다. id 가 pending 에서 빠지면 함께 걷는다.
     */
    readonly baselines?: Readonly<Record<string, string>>;
    readonly completedAt?: number;
  }
  const readMigration = (): MigrationRecord | null => {
    const raw = readJson(migrationFile);
    if (!isRecord(raw) || raw.version !== 1) return null;
    const numbers = isRecord(raw.attempts) ? Object.fromEntries(Object.entries(raw.attempts).filter((entry): entry is [string, number] => typeof entry[1] === "number")) : {};
    const results = isRecord(raw.results) ? Object.fromEntries(Object.entries(raw.results).filter((entry): entry is [string, string] => typeof entry[1] === "string")) : {};
    const baselines = isRecord(raw.baselines) ? Object.fromEntries(Object.entries(raw.baselines).filter((entry): entry is [string, string] => typeof entry[1] === "string")) : {};
    return { version: 1, pending: readIdList(raw.pending, MAX_MIGRATION_PLUGINS), attempts: numbers, results, ...(Object.keys(baselines).length ? { baselines } : {}), ...(typeof raw.completedAt === "number" ? { completedAt: raw.completedAt } : {}) };
  };
  const writeMigration = (record: MigrationRecord): void => {
    fs.mkdirSync(options.root, { recursive: true });
    const tmp = `${migrationFile}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600 });
    fs.renameSync(tmp, migrationFile);
  };
  const patchMarketplace = (name: string, patch: Partial<RegistryMarketplace>, clearError = false) => update((registry) => ({
    ...registry,
    marketplaces: registry.marketplaces.map((row) => {
      if (row.name !== name) return row;
      const { error: _error, ...rest } = row;
      return { ...(clearError ? rest : row), ...patch };
    }),
  }));

  const activationFile = path.join(options.root, PRESET_ACTIVATION_FILE);
  const activationSettled = (): boolean => {
    const raw = readJson(activationFile);
    return isRecord(raw) && raw.settled === true;
  };
  const writeActivation = (): void => {
    fs.mkdirSync(options.root, { recursive: true });
    const tmp = `${activationFile}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify({ settled: true })}\n`, { mode: 0o600 });
    fs.renameSync(tmp, activationFile);
  };
  /** Fleet 설치 목록과 아직 옮기지 못한 이전 대상이 가리키는 마켓플레이스 이름. 형식이 아닌 값은 건너뛴다. */
  const selectedMarketplaceNames = (): ReadonlySet<string> => {
    const names = new Set<string>();
    for (const id of [...readGlobal(), ...(readMigration()?.pending ?? [])]) {
      if (!pluginIdSchema.safeParse(id).success) continue;
      names.add(splitPluginId(id).marketplace);
    }
    return names;
  };
  /** 설치한 플러그인이 가리키는 기본 제공 이름. 형식이 아닌 값과 기본 제공이 아닌 마켓은 설치로 치지 않는다. */
  const selectedPresetNames = (): ReadonlySet<string> => {
    const names = new Set<string>();
    // 전역 설치도 기본 켜짐을 한 번 정할 때 본다 — 어느 사령관도 고르지 않은 기본 제공을 전역이 가리키면 그대로 둔다.
    for (const marketplace of selectedMarketplaceNames()) {
      if (PRESET_MARKETPLACES.some((preset) => preset.name === marketplace)) names.add(marketplace);
    }
    return names;
  };
  /**
   * 기본 제공에서 빠진 옛 행을 정리한다. 어느 사령관·전역도 쓰지 않으면 등록부에서 걷고,
   * 이미 플러그인을 설치해 쓰는 중이면 일반 마켓(`preset: false`)으로 내려 계속 쓰고 제거도 가능하게 둔다.
   */
  const reconcileRetiredPresets = (): void => {
    const presetNames = new Set<string>(PRESET_MARKETPLACES.map((preset) => preset.name));
    const current = readRegistry();
    if (!current.marketplaces.some((row) => row.preset && !presetNames.has(row.name))) return;
    let keep: ReadonlySet<string>;
    try { keep = selectedMarketplaceNames(); }
    catch { return; }
    update((registry) => {
      const marketplaces = registry.marketplaces.flatMap((row): RegistryMarketplace[] => {
        if (!row.preset || presetNames.has(row.name)) return [row];
        return keep.has(row.name) ? [{ ...row, preset: false }] : [];
      });
      return { ...registry, marketplaces };
    });
  };
  /**
   * 이미 있는 기본 제공 행의 켜짐을 한 번만 맞춘다. 기본으로 꺼 둘 마켓은, Fleet 에서 그 마켓 플러그인을 설치했으면
   * 그대로 두고(켜져 있었으면 켜진 채), 아니면 끈다. 기본으로 켜 둘 마켓과 사람이 이미 끈 행은 건드리지 않는다.
   * 표시를 남긴 뒤에는 다시 쓰지 않는다. 고른 목록을 읽지 못하면 표시도 남기지 않고 다음 목록 읽기에서 다시 본다.
   */
  const settlePresetActivation = (): void => {
    if (activationSettled()) return;
    let keep: ReadonlySet<string>;
    try { keep = selectedPresetNames(); }
    catch { return; }
    const current = readRegistry();
    const marketplaces = current.marketplaces.map((row) => {
      const preset = PRESET_MARKETPLACES.find((item) => item.name === row.name);
      if (!preset || preset.enabled || !row.enabled || keep.has(row.name)) return row;
      return { ...row, enabled: false, ...(row.status === "syncing" ? { status: "ready" as const } : {}) };
    });
    if (marketplaces.some((row, index) => row !== current.marketplaces[index])) writeRegistry({ ...current, marketplaces });
    writeActivation();
  };

  /**
   * `claude plugin … --json`. `preview` 는 미리보기 캐시(CLAUDE_CONFIG_DIR 를 덮는다), `home` 은 Console 환경을 그대로 물려받아
   * 사람의 실제 홈을 쓴다 — 사람이 정한 `CLAUDE_CONFIG_DIR` 도 그대로 따른다.
   */
  const runCli = async (args: readonly string[], target: "preview" | "home" = "preview"): Promise<CliResult> => {
    // Claude Code CLI 를 찾지 못한 것도 CLI 실패 하나로 돌려준다 — 던지면 받는 중(syncing)으로 적어 둔 상태가 그대로 남고,
    // 화면은 받는 중인 동안 2초마다 목록을 다시 읽으며 그때마다 기본 제공 받기를 또 시도한다.
    let command: string;
    try { command = await options.executable(); } catch { return { outcome: "failed", failureCode: "cli_unavailable" }; }
    if (target === "preview") fs.mkdirSync(previewHome, { recursive: true });
    const env: NodeJS.ProcessEnv = { ...baseEnv(), ...(target === "preview" ? { CLAUDE_CONFIG_DIR: previewHome } : {}), GIT_TERMINAL_PROMPT: "0" };
    for (const key of Object.keys(env)) if (key.startsWith("FLEET_CONSOLE_")) delete env[key];
    return await new Promise<CliResult>((resolve) => {
      const fullArgs = ["plugin", ...args, "--json"];
      const owned = options.processes?.spawnOwned({ command, args: fullArgs, cwd: options.root, env, stdin: "ignore" });
      const child = owned ?? spawn(command, fullArgs, { cwd: options.root, env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
      let stdout = "";
      let stderr = "";
      child.stdout?.on("data", (chunk: Buffer) => { if (stdout.length < 1_000_000) stdout += chunk.toString("utf8"); });
      child.stderr?.on("data", (chunk: Buffer) => { if (stderr.length < 64_000) stderr += chunk.toString("utf8"); });
      const timer = setTimeout(() => { if (owned) owned.killGroup("SIGTERM"); else child.kill("SIGTERM"); }, CLI_TIMEOUT_MS);
      child.on("error", () => { clearTimeout(timer); resolve({ outcome: "failed", failureCode: "spawn_failed" }); });
      child.on("close", () => {
        clearTimeout(timer);
        const line = stdout.trim().split("\n").reverse().find((candidate) => candidate.trim().startsWith("{"));
        let parsed: unknown;
        try { parsed = line ? JSON.parse(line) : undefined; } catch { parsed = undefined; }
        resolve(isRecord(parsed) ? parsed as CliResult : { outcome: "failed", failureCode: "unparsed", message: stderr.slice(-400) });
      });
    });
  };

  /** 커밋 확인만 하는 Git 자식. 인증 프롬프트·임의 전송 헬퍼를 막고 실패·시간 초과는 후보 없음으로 돌린다. */
  const readGit = (args: readonly string[], cwd: string): Promise<string | undefined> => new Promise((resolve) => {
    const env = { ...(options.env?.() ?? process.env), GIT_TERMINAL_PROMPT: "0", GIT_SSH_COMMAND: "ssh -o BatchMode=yes -o StrictHostKeyChecking=yes" };
    const fullArgs = ["-c", "protocol.allow=never", ...["https", "http", "ssh", "git", "file"].flatMap((protocol) => ["-c", `protocol.${protocol}.allow=always`]), ...args];
    let owned: ReturnType<OwnedProcessPort["spawnOwned"]> | undefined;
    let child: ReturnType<typeof spawn> | NonNullable<typeof owned>;
    try {
      owned = options.processes?.spawnOwned({ command: "git", args: fullArgs, cwd, env, stdin: "ignore" });
      child = owned ?? spawn("git", fullArgs, { cwd, env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    } catch { resolve(undefined); return; }
    let stdout = "";
    let expired = false;
    const timer = setTimeout(() => {
      expired = true;
      if (owned) owned.killGroup("SIGKILL"); else child.kill("SIGKILL");
      resolve(undefined);
    }, 15_000);
    child.stdout?.on("data", (chunk: Buffer) => { if (stdout.length < 64_000) stdout += chunk.toString("utf8"); });
    child.stderr?.on("data", () => undefined);
    child.on("error", () => { clearTimeout(timer); resolve(undefined); });
    child.on("close", (code) => { clearTimeout(timer); resolve(!expired && code === 0 ? stdout.trim() : undefined); });
  });

  const errorCode = (result: CliResult): MarketplaceErrorCode => {
    const text = `${result.failureCode ?? ""} ${result.message ?? ""}`.toLowerCase();
    if (result.failureCode === "invalid_source") return "invalid_source";
    if (result.failureCode === "cli_unavailable") return "cli_unavailable";
    // CLI 의 보호 거부 — 네트워크 문제가 아니므로 원인을 그대로 알린다(CLI 2.1.310 실측 문구·코드).
    if (/reserved for official anthropic marketplaces/.test(text)) return "reserved_name";
    if (result.failureCode === "declared" || /doesn't match its extraknownmarketplaces entry/.test(text)) {
      const name = /cannot add marketplace "([^"]+)"/i.exec(result.message ?? "")?.[1];
      return name && PRESET_MARKETPLACES.some((preset) => preset.name === name) ? "preset_name" : "name_taken";
    }
    if (/auth|permission denied|could not read username|publickey|host key verification|could not read from remote repository|403|401/.test(text)) return "auth_failed";
    if (/marketplace\.json|manifest/.test(text)) return "no_manifest";
    if (result.failureCode === "not_found" || /not found|404|does not exist/.test(text)) return "not_found";
    return "fetch_failed";
  };

  const knownIn = (configDir: string): Record<string, { readonly installLocation?: string }> => {
    const raw = readJson(path.join(configDir, "plugins", "known_marketplaces.json"));
    return isRecord(raw) ? raw as Record<string, { readonly installLocation?: string }> : {};
  };
  /** 미리보기 캐시가 받아 둔 마켓플레이스 — 카탈로그는 이것으로 읽는다. */
  const known = () => knownIn(previewHome);
  type InstallRecord = { readonly scope?: string; readonly installPath?: string; readonly version?: string; readonly gitCommitSha?: string };
  /** CLI 가 쓴 설치 기록 그대로 읽는다. 쓰지 않는다. */
  const installsIn = (configDir: string): Record<string, readonly InstallRecord[]> => {
    const raw = readJson(path.join(configDir, "plugins", "installed_plugins.json"));
    return isRecord(raw) && isRecord(raw.plugins) ? raw.plugins as Record<string, readonly InstallRecord[]> : {};
  };
  /** 실제 홈의 사용자 범위 설치 — 없으면 그 id 의 첫 기록. */
  const userRecord = (rows: readonly InstallRecord[] | undefined): InstallRecord | undefined => rows?.find((row) => row.scope === "user") ?? rows?.[0];
  /** 실제 홈의 설치 기록 — 카탈로그의 「설치됨」·업데이트 후보·키·인증이 이것을 본다. */
  const installed = (): Record<string, readonly InstallRecord[]> => installsIn(realHome());
  const homeRecord = (id: string): InstallRecord | undefined => userRecord(installsIn(realHome())[id]);
  const previewRecord = (id: string): InstallRecord | undefined => installsIn(previewHome)[id]?.[0];
  const existingDir = (record: InstallRecord | undefined): string | null =>
    record?.installPath && fs.existsSync(record.installPath) ? record.installPath : null;
  /** 실제 홈에 설치된 폴더 — CLI 가 세션에서 싣는 그 폴더다. */
  const homeDirOf = (id: string): string | null => existingDir(homeRecord(id));

  /** marketplace.json 원문과, 받은 것이 디렉터리(git 출처)면 그 루트. url 출처는 파일 하나라 루트가 없다. */
  const documentOf = (name: string): { readonly root: string | null; readonly raw: Record<string, unknown> } | null => {
    const location = known()[name]?.installLocation;
    if (!location) return null;
    let file = location;
    let root: string | null = null;
    try { if (fs.statSync(location).isDirectory()) { root = location; file = path.join(location, ".claude-plugin", "marketplace.json"); } } catch { return null; }
    const raw = readJson(file);
    return isRecord(raw) ? { root, raw } : null;
  };
  /** marketplace.json 의 플러그인 항목. 위치가 파일(url 출처)이든 디렉터리든 읽는다. */
  const entriesOf = (name: string): readonly MarketplaceEntry[] => {
    const raw = documentOf(name)?.raw;
    if (!raw || !Array.isArray(raw.plugins)) return [];
    return raw.plugins.filter((entry): entry is MarketplaceEntry => isRecord(entry) && typeof entry.name === "string" && segment.test(entry.name));
  };
  /**
   * 받기 전에도 읽을 수 있는 플러그인 폴더 — 마켓플레이스 저장소 안의 상대 경로 출처뿐이다(Claude Code 도 받기 전에는 이것만 읽는다).
   * 외부 출처(github·git-subdir 등)는 받은 뒤 설치본에서만 읽힌다.
   */
  type MarketplaceDocument = ReturnType<typeof documentOf>;
  const bundledDirOf = (document: MarketplaceDocument, entry: MarketplaceEntry): string | null => {
    if (!document?.root || typeof entry.source !== "string") return null;
    const pluginRoot = isRecord(document.raw.metadata) && typeof document.raw.metadata.pluginRoot === "string" ? document.raw.metadata.pluginRoot : null;
    const relative = entry.source.startsWith("./") || entry.source === "." || !pluginRoot || entry.source.includes("/") ? entry.source : path.posix.join(pluginRoot, entry.source);
    const dir = inside(document.root, relative);
    return dir && fs.existsSync(path.join(dir, ".claude-plugin", "plugin.json")) ? dir : null;
  };
  const entryOf = (id: string): MarketplaceEntry | undefined => {
    const { plugin, marketplace } = splitPluginId(id);
    return entriesOf(marketplace).find((entry) => entry.name === plugin);
  };

  const revisionSource = (document: MarketplaceDocument, entry: MarketplaceEntry): string =>
    JSON.stringify([document?.root, entry.source]);
  const cachedRevision = (id: string, document: MarketplaceDocument, entry: MarketplaceEntry): string | undefined => {
    const { plugin, marketplace } = splitPluginId(id);
    const cached = readRegistry().marketplaces.find((row) => row.name === marketplace)?.revisions?.[plugin];
    return cached?.source === revisionSource(document, entry) && /^[a-f0-9]{40,64}$/i.test(cached.sha) ? cached.sha : undefined;
  };
  /** CLI 와 같이 상대 출처는 폴더의 마지막 커밋이 아니라 마켓 HEAD 를 버전으로 삼는다. */
  const refreshRevisions = async (name: string): Promise<void> => {
    const document = documentOf(name);
    const installs = installed();
    const revisions: Record<string, { source: string; sha: string }> = {};
    const pending = entriesOf(name).filter((entry) => installs[`${entry.name}@${name}`]);
    const requests = new Map<string, Promise<string | undefined>>();
    const once = (key: string, read: () => Promise<string | undefined>) => {
      let result = requests.get(key);
      if (!result) { result = read(); requests.set(key, result); }
      return result;
    };
    const readRevision = async (entry: MarketplaceEntry): Promise<string | undefined> => {
      if (typeof entry.source === "string") {
        // 상위 저장소를 우연히 찾지 않는다 — 비 Git 디렉터리 마켓은 커밋 후보가 없다.
        if (!document?.root || !fs.existsSync(path.join(document.root, ".git"))) return undefined;
        return await once(document.root, () => readGit(["rev-parse", "--verify", "HEAD^{commit}"], document.root!));
      }
      const source = isRecord(entry.source) ? entry.source : null;
      if (!source || source.sha) return undefined;
      const url = source.source === "github" && typeof source.repo === "string" && /^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/.test(source.repo)
        ? `https://github.com/${source.repo}.git`
        : (source.source === "url" || source.source === "git-subdir") && typeof source.url === "string" ? source.url : undefined;
      if (!url || !url.trim() || url.startsWith("-") || /[\s\0]/.test(url)) return undefined;
      const ref = source.ref === undefined ? "HEAD" : source.ref;
      if (typeof ref !== "string" || !ref || ref.startsWith("-") || !/^[A-Za-z0-9._/-]+$/.test(ref)) return undefined;
      return await once(JSON.stringify([url, ref]), async () => {
        const refs = ref === "HEAD" || ref.startsWith("refs/") ? [ref] : [`refs/heads/${ref}`, `refs/tags/${ref}`];
        const output = await readGit(["ls-remote", "--exit-code", "--", url, ...refs.flatMap((item) => [item, `${item}^{}`])], options.root);
        const found = new Map(output?.split("\n").map((line) => line.split(/\s+/) as [string, string]).map(([sha, ref]) => [ref, sha]));
        for (const ref of refs) { const sha = found.get(`${ref}^{}`) ?? found.get(ref); if (sha) return sha; }
        return undefined;
      });
    };
    // 설치한 출처만 최대 네 개씩 확인한다. 하나가 실패해도 다른 마켓 항목과 설치본에는 영향이 없다.
    await Promise.all(Array.from({ length: Math.min(4, pending.length) }, async () => {
      for (let entry = pending.shift(); entry; entry = pending.shift()) {
        const sha = await readRevision(entry);
        if (sha && /^[a-f0-9]{40,64}$/i.test(sha)) revisions[entry.name] = { source: revisionSource(document, entry), sha };
      }
    }));
    patchMarketplace(name, { revisions });
  };
  const bundledVersion = (id: string, document: MarketplaceDocument, entry: MarketplaceEntry, dir: string): string | undefined =>
    text(manifestOf(dir).version, 128) ?? text(entry.version, 128) ?? cachedRevision(id, document, entry)?.slice(0, 12);

  /**
   * 그 폴더 플러그인의 구성 요소 선언 — 폴더의 plugin.json, 없고 marketplace 항목이 strict:false 이면 그 항목의 선언이다.
   * Claude Code 가 strict:false 플러그인을 싣는 방식을 읽기로만 따른다(파일을 만들지 않는다). 실행 명령 확인·MCP 이름·키가 쓴다.
   */
  const manifestFor = (id: string, dir: string): Record<string, unknown> => {
    if (fs.existsSync(path.join(dir, ".claude-plugin", "plugin.json"))) return manifestOf(dir);
    const entry = entryOf(id);
    if (entry?.strict !== false) return {};
    const manifest: Record<string, unknown> = { name: splitPluginId(id).plugin };
    if (typeof entry.version === "string") manifest.version = entry.version;
    if (typeof entry.description === "string") manifest.description = entry.description;
    for (const key of COMPONENT_KEYS) if (entry[key] !== undefined) manifest[key] = entry[key];
    return manifest;
  };

  /** 선언된 경로 목록(문자열·배열)을 기본 디렉터리와 함께 푼다. */
  const declaredDirs = (dir: string, declared: unknown, fallback: string): string[] => {
    const list = Array.isArray(declared) ? declared : typeof declared === "string" ? [declared] : [];
    return [...new Set([path.join(dir, fallback), ...list.map((item) => inside(dir, item)).filter((item): item is string => item !== null)])];
  };
  const countEntries = (dirs: readonly string[], match: (name: string, full: string) => boolean): number => {
    let count = 0;
    for (const dir of dirs) {
      let stat: fs.Stats;
      try { stat = fs.statSync(dir); } catch { continue; }
      if (stat.isFile()) { if (match(path.basename(dir), dir)) count += 1; continue; }
      if (match(path.basename(dir), dir) && fs.existsSync(path.join(dir, "SKILL.md"))) { count += 1; continue; }
      for (const name of fs.readdirSync(dir)) if (match(name, path.join(dir, name))) count += 1;
    }
    return count;
  };

  const hookCommands = (dir: string, manifest: Record<string, unknown> = manifestOf(dir)): string[][] => {
    const commands: string[][] = [];
    const absorb = (value: unknown) => {
      const table = isRecord(value) && isRecord(value.hooks) ? value.hooks : value;
      if (!isRecord(table)) return;
      for (const [event, groups] of Object.entries(table)) {
        if (!Array.isArray(groups)) continue;
        for (const group of groups) for (const hook of isRecord(group) && Array.isArray(group.hooks) ? group.hooks : []) {
          if (isRecord(hook) && typeof hook.command === "string") commands.push([event, hook.command]);
        }
      }
    };
    const readInside = (file: string | null) => file && staysInside(dir, file) ? readJson(file) : undefined;
    const declared = manifest.hooks;
    for (const item of Array.isArray(declared) ? declared : [declared]) {
      if (typeof item === "string") absorb(readInside(inside(dir, item)));
      else absorb(item);
    }
    absorb(readInside(path.join(dir, "hooks", "hooks.json")));
    return commands;
  };

  const describe = (id: string, dir: string): Pick<PluginCatalogEntry, "components" | "runs" | "version"> => {
    const manifest = manifestFor(id, dir);
    const hooks = hookCommands(dir, manifest);
    const mcp = mcpDeclarations(dir, manifest);
    const components: PluginComponents = {
      skills: countEntries(declaredDirs(dir, manifest.skills, "skills"), (name, full) => fs.existsSync(path.join(full, "SKILL.md"))),
      agents: countEntries(declaredDirs(dir, manifest.agents, "agents"), (name) => name.endsWith(".md")),
      commands: countEntries(declaredDirs(dir, manifest.commands, "commands"), (name) => name.endsWith(".md")),
      hooks: hooks.length,
      mcp: Object.keys(mcp).length,
    };
    // 사람의 신뢰가 필요한 것은 이 컴퓨터에서 실행되는 것뿐이다 — 훅 명령, stdio MCP, 원격 MCP 의 동적 헤더 명령.
    const runs = [
      ...hooks.map(([event, command]) => ({ kind: "hook" as const, label: event!, command: command! })),
      ...Object.entries(mcp).flatMap(([name, config]) => [
        ...(typeof config.command === "string" && config.command.trim()
          ? [{ kind: "mcp" as const, label: name, command: [config.command, ...(Array.isArray(config.args) ? config.args.map(String) : [])].join(" ") }]
          : []),
        ...(typeof config.headersHelper === "string" && config.headersHelper.trim()
          ? [{ kind: "mcp" as const, label: `${name} headersHelper`, command: config.headersHelper }]
          : []),
      ]),
    ];
    const version = typeof manifest.version === "string" ? manifest.version : (homeDirOf(id) === dir ? homeRecord(id) : previewRecord(id))?.version;
    return { components, ...(runs.length ? { runs } : {}), ...(version ? { version } : {}) };
  };

  /**
   * 카드에 보일 표시 필드. 항목 값이 먼저이고, 없으면 읽을 수 있는 폴더의 plugin.json 값이다.
   * 아이콘은 로컬 폴더(선언·동료 매니페스트·관례 파일) 또는 외부 GitHub 출처의 owner 아바타가 있으면 true 다.
   */
  const display = (entry: MarketplaceEntry, dir: string | null, descriptionMax = MAX_PLUGIN_CARD_DESCRIPTION): Pick<PluginCatalogEntry, "description" | "displayName" | "category" | "author" | "homepage" | "license" | "repository" | "keywords" | "icon"> => {
    const manifest = dir ? manifestOf(dir) : {};
    const description = text(entry.description, descriptionMax) ?? text(manifest.description, descriptionMax);
    const displayName = text(entry.displayName, 120) ?? text(manifest.displayName, 120);
    const category = text(entry.category, 60) ?? text(manifest.category, 60);
    const author = personName(entry.author) ?? personName(manifest.author);
    const homepage = webAddress(entry.homepage) ?? webAddress(manifest.homepage);
    const license = licenseOf(entry.license) ?? licenseOf(manifest.license);
    const repository = repositoryOf(entry.repository) ?? repositoryOf(manifest.repository);
    const keywords = keywordsOf(entry.keywords) ?? keywordsOf(manifest.keywords);
    const localIcon = dir !== null && pluginLocalIconCandidates(dir, manifest).some((candidate) => iconFileOf(dir, candidate) !== null);
    const icon = localIcon || (!hasExplicitIcon(manifest) && githubOwnerOfPlugin(entry) !== null);
    return {
      ...(description ? { description } : {}), ...(displayName ? { displayName } : {}), ...(category ? { category } : {}),
      ...(author ? { author } : {}), ...(homepage ? { homepage } : {}), ...(license ? { license } : {}),
      ...(repository ? { repository } : {}), ...(keywords ? { keywords } : {}), ...(icon ? { icon: true as const } : {}),
    };
  };
  /** 구성 이름. 플러그인 코드는 실행하지 않고, 폴더 밖 링크는 이름에도 넣지 않는다. */
  const contentsOf = (id: string, dir: string): PluginContents => {
    const manifest = manifestFor(id, dir);
    const events: string[] = [];
    for (const [event] of hookCommands(dir, manifest)) {
      if (!event || events.includes(event) || events.length >= MAX_PLUGIN_PARTS) continue;
      events.push(event.slice(0, 120));
    }
    return {
      skills: partNames(dir, declaredDirs(dir, manifest.skills, "skills"), (_name, full) => fs.existsSync(path.join(full, "SKILL.md"))),
      commands: partNames(dir, declaredDirs(dir, manifest.commands, "commands"), (name) => name.endsWith(".md")),
      agents: partNames(dir, declaredDirs(dir, manifest.agents, "agents"), (name) => name.endsWith(".md")),
      hooks: events,
      mcp: Object.keys(mcpDeclarations(dir, manifest)).slice(0, MAX_PLUGIN_PARTS),
    };
  };
  /** 표시에 쓸 폴더 — 실제 홈 설치본, 미리보기로 받은 것, 마켓플레이스 안의 상대 경로 폴더 순이다. */
  const displayDirOf = (id: string, document: MarketplaceDocument, entry: MarketplaceEntry, installs: ReturnType<typeof installed>): string | null =>
    existingDir(userRecord(installs[id])) ?? existingDir(previewRecord(id)) ?? bundledDirOf(document, entry);

  const view = (row: RegistryMarketplace): MarketplaceView => {
    const document = documentOf(row.name);
    const raw = document?.raw;
    const description = raw ? text(raw.description, 300) ?? (isRecord(raw.metadata) ? text(raw.metadata.description, 300) : undefined) : undefined;
    const owner = raw ? personName(raw.owner) : undefined;
    const hasLocalIcon = Boolean(document?.root && MARKETPLACE_CONVENTION_ICONS.some((candidate) => iconFileOf(document.root!, candidate) !== null));
    const icon = hasLocalIcon || githubOwnerOfMarketplace(row) !== null;
    return {
      name: row.name, kind: row.kind, locator: row.locator, ...(row.ref ? { ref: row.ref } : {}),
      preset: row.preset, enabled: row.enabled, status: row.status, ...(row.error ? { error: row.error } : {}),
      ...(row.updatedAt ? { updatedAt: row.updatedAt } : {}), pluginCount: entriesOf(row.name).length,
      ...(description ? { description } : {}), ...(owner ? { owner } : {}), ...(icon ? { icon: true as const } : {}),
    };
  };
  /**
   * 설치본 대비 마켓 쪽 새 버전 후보 — 파일만 읽고 CLI·네트워크를 부르지 않는다.
   * - 상대 경로 출처(마켓 저장소 안 폴더): plugin.json version → 마켓 항목 version → 갱신 때 확인한 마켓 HEAD 앞 12자.
   * - 외부 출처(url·git-subdir·github): source.sha 또는 갱신 때 확인한 원격 커밋이 설치본과 다르면 항목 version →
   *   sha 앞 12자. ref 는 버전 선언이 아니다. 새 버전의 실행 명령은 미리 읽을 수 없어 runs 는 싣지 않는다.
   * - 설치본과 같은 표시값이어도 sha 가 다르면 싣는다(버전을 올리지 않은 채 내용만 바뀐 경우). 그 밖이나 읽을 수 없으면 비움.
   */
  const latestOf = (
    id: string,
    entry: MarketplaceEntry,
    document: MarketplaceDocument,
    installedVersion: string | undefined,
    installs: ReturnType<typeof installed>,
    trusted: Readonly<Record<string, string>>,
  ): Pick<PluginCatalogEntry, "latestVersion" | "latestRuns"> => {
    if (!installs[id] || !installedVersion) return {};
    const bundled = bundledDirOf(document, entry);
    if (typeof entry.source === "string") {
      const candidate = bundled ? bundledVersion(id, document, entry, bundled) : text(entry.version, 128) ?? cachedRevision(id, document, entry)?.slice(0, 12);
      if (!candidate || candidate === installedVersion) return {};
      const runs = bundled ? describe(id, bundled).runs : undefined;
      return { latestVersion: candidate, ...(runs?.length && trusted[id] !== candidate ? { latestRuns: runs } : {}) };
    }
    const source = isRecord(entry.source) ? entry.source : null;
    const sha = source && typeof source.sha === "string" && source.sha ? source.sha : cachedRevision(id, document, entry);
    const installedSha = userRecord(installs[id])?.gitCommitSha;
    if (!source || !sha || !installedSha || sha === installedSha) return {};
    const display = text(entry.version, 128) ?? sha.slice(0, 12);
    if (!display) return {};
    return { latestVersion: display };
  };
  const catalog = (): PluginCatalogView => {
    const registry = readRegistry();
    const installs = installed();
    const plugins: PluginCatalogEntry[] = [];
    for (const row of registry.marketplaces) {
      if (!row.enabled) continue;
      const document = documentOf(row.name);
      for (const entry of entriesOf(row.name)) {
        const id = `${entry.name}@${row.name}`;
        const dir = displayDirOf(id, document, entry, installs);
        const described = dir && installs[id] ? describe(id, dir) : null;
        plugins.push({ id, name: entry.name, marketplace: row.name, ...display(entry, dir),
          ...(typeof entry.version === "string" ? { version: entry.version } : {}),
          ...(described ? { ...described, ...latestOf(id, entry, document, described.version, installs, registry.trusted) } : {}) });
      }
    }
    const order = new Map<string, number>(PRESET_MARKETPLACES.map((preset, index) => [preset.name, index]));
    const marketplaces = [...registry.marketplaces].sort((a, b) => (a.preset === b.preset ? (order.get(a.name) ?? 0) - (order.get(b.name) ?? 0) : a.preset ? -1 : 1)).map(view);
    return { marketplaces, plugins };
  };

  /** CLI 가 명령 확인을 요구했다는 실패인가 — 신뢰 확인으로 돌려준다. */
  const confirmationRequired = (result: CliResult): boolean =>
    result.failureCode === "trust_required" || result.failureCode === "confirmation_required" || result.failureCode === "accept_command" || result.failureCode === "command_confirmation" || /--accept-command/i.test(result.message ?? "");

  /**
   * 실제 홈이 그 마켓플레이스를 알게 한다 — 모르면 등록부 출처로 `claude plugin marketplace add`, 알면 `marketplace update`
   * (실패해도 받아 둔 목록으로 설치를 시도한다). 실제 홈의 마켓은 Fleet 이 그 마켓 플러그인을 설치할 때만 더한다.
   */
  const ensureHomeMarketplace = async (name: string): Promise<void> => {
    if (knownIn(realHome())[name]) {
      const result = await runCli(["marketplace", "update", name], "home");
      if (result.failureCode === "cli_unavailable") throw new CommodoreStoreError("cli_unavailable");
      return;
    }
    const row = readRegistry().marketplaces.find((item) => item.name === name);
    const preset = PRESET_MARKETPLACES.find((item) => item.name === name);
    const source = row ? detectMarketplaceSource(row.locator, row.ref) : preset ? detectMarketplaceSource(preset.repo) : null;
    if (!source) throw new CommodoreStoreError(row || preset ? "invalid_source" : "not_found");
    const result = await runCli(["marketplace", "add", source.cliSource], "home");
    if (result.outcome !== "ok") throw new CommodoreStoreError(errorCode(result));
    if (result.marketplace !== name) throw new CommodoreStoreError("no_manifest");
  };

  /** `agy plugin …`. agy 가 없으면 `unavailable`. 사람의 실제 agy 홈을 쓴다(HOME 을 바꾸지 않는다). */
  const runAgy = async (args: readonly string[]): Promise<{ readonly ok: boolean; readonly stdout: string; readonly unavailable?: true }> => {
    let agy: Awaited<ReturnType<NonNullable<CommodorePluginsOptions["agy"]>>>;
    try { agy = await options.agy?.(); } catch { agy = undefined; }
    if (!agy) return { ok: false, stdout: "", unavailable: true };
    const env: NodeJS.ProcessEnv = withAgyAutoUpdateDisabled(baseEnv());
    for (const key of Object.keys(env)) if (key.startsWith("FLEET_CONSOLE_")) delete env[key];
    const fullArgs = [...(agy.prefixArgs ?? []), "plugin", ...args];
    return await new Promise((resolve) => {
      let owned: ReturnType<OwnedProcessPort["spawnOwned"]> | undefined;
      let child: ReturnType<typeof spawn> | NonNullable<typeof owned>;
      try {
        owned = options.processes?.spawnOwned({ command: agy.command, args: fullArgs, cwd: options.root, env, stdin: "ignore" });
        child = owned ?? spawn(agy.command, fullArgs, { cwd: options.root, env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
      } catch { resolve({ ok: false, stdout: "" }); return; }
      let stdout = "";
      const timer = setTimeout(() => { if (owned) owned.killGroup("SIGTERM"); else child.kill("SIGTERM"); }, AGY_CLI_TIMEOUT_MS);
      child.stdout?.on("data", (chunk: Buffer) => { if (stdout.length < 1_000_000) stdout += chunk.toString("utf8"); });
      child.stderr?.on("data", () => undefined);
      child.on("error", () => { clearTimeout(timer); resolve({ ok: false, stdout }); });
      child.on("close", (code) => { clearTimeout(timer); resolve({ ok: code === 0, stdout }); });
    });
  };
  /** agy 홈에 설치된 플러그인 이름. agy 가 없으면 `unavailable`, 목록을 읽지 못하면 null. */
  const agyNames = async (): Promise<ReadonlySet<string> | "unavailable" | null> => {
    const result = await runAgy(["list", "--json"]);
    if (result.unavailable) return "unavailable";
    if (!result.ok) return null;
    const start = result.stdout.indexOf("[");
    try {
      const parsed: unknown = JSON.parse(start >= 0 ? result.stdout.slice(start) : result.stdout);
      return new Set(Array.isArray(parsed) ? parsed.flatMap((row) => isRecord(row) && typeof row.name === "string" ? [row.name] : []) : []);
    } catch { return null; }
  };
  /** agy 가 알리는 그 플러그인의 버전 — 모르면 undefined. */
  const agyVersionOf = async (name: string): Promise<string | undefined> => {
    const result = await runAgy(["list", "--json"]);
    if (!result.ok) return undefined;
    const start = result.stdout.indexOf("[");
    try {
      const parsed: unknown = JSON.parse(start >= 0 ? result.stdout.slice(start) : result.stdout);
      const row = Array.isArray(parsed) ? parsed.find((item) => isRecord(item) && item.name === name) : undefined;
      return isRecord(row) && typeof row.version === "string" && row.version ? row.version : undefined;
    } catch { return undefined; }
  };
  const transformOn = (name: AgyCopyTransform): boolean => options.agyTransforms?.[name] ?? AGY_COPY_TRANSFORMS[name];
  /** strict:false 설치본에 세울 plugin.json — 변환 지점 `strictManifest` 가 꺼져 있거나 strict:false 가 아니면 없다. */
  const strictManifestOf = (id: string, dir: string): Record<string, unknown> | undefined => {
    if (fs.existsSync(path.join(dir, ".claude-plugin", "plugin.json")) || !transformOn("strictManifest")) return undefined;
    const manifest = manifestFor(id, dir);
    return Object.keys(manifest).length ? manifest : undefined;
  };
  /** agy 가 그 설치본에 붙이는 이름 — plugin.json `name`, strict:false 면 세울 plugin.json 의 이름. agy 에 깔 수 없으면 null. */
  const agyNameOf = (id: string, dir: string | null): string | null => {
    if (!dir) return null;
    if (fs.existsSync(path.join(dir, ".claude-plugin", "plugin.json"))) return pluginNameOf(dir, splitPluginId(id).plugin);
    const manifest = strictManifestOf(id, dir);
    return manifest && typeof manifest.name === "string" && segment.test(manifest.name) ? manifest.name : null;
  };

  /**
   * agy 에 넘긴 사본의 기록 — Fleet 데이터(`agy-mirror.json`)에만 둔다. 원본 설치본(경로·커밋)과 변환 서명이 기록과 다르면
   * agy 쪽을 uninstall 뒤 새 사본으로 다시 깔아 Claude 원본 버전을 따라가게 한다.
   */
  const mirrorFile = path.join(options.root, "agy-mirror.json");
  /** `pendingRemoval`: Claude 쪽은 지웠지만 agy 쪽 삭제가 실패했다 — 다음 삭제 요청과 기동 때 다시 지운다. */
  type MirrorRecord = { readonly name: string; readonly installPath: string; readonly gitCommitSha?: string; readonly version?: string; readonly transforms: string; readonly pendingRemoval?: true };
  const readMirror = (): Record<string, MirrorRecord> => {
    const raw = readJson(mirrorFile);
    return isRecord(raw) && isRecord(raw.plugins) ? raw.plugins as Record<string, MirrorRecord> : {};
  };
  const writeMirror = (id: string, record: MirrorRecord | null): void => {
    const plugins = { ...readMirror() };
    if (record) plugins[id] = record; else delete plugins[id];
    fs.mkdirSync(options.root, { recursive: true });
    const tmp = `${mirrorFile}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify({ version: 1, plugins }, null, 2)}\n`, { mode: 0o600 });
    fs.renameSync(tmp, mirrorFile);
  };
  /**
   * 키 서버 — 선언(기본값 없는 `${VAR}` 를 쓰는 MCP 서버)만으로 정한다. Console 에 키가 있는지와 무관해서 agy 설치판이
   * 키 입력에 따라 바뀌지 않는다. agy 는 홈 플러그인의 `${VAR}` 를 펼치지 못하므로 이 서버들은 agy 홈에 두지 않고 세션마다
   * 키를 채워 ACP 로 싣는다(`agyKeyedServers`).
   */
  const keyedServerKeys = (id: string, dir: string): ReadonlySet<string> => !transformOn("stripKeyServers") ? new Set() :
    new Set(pluginMcpServers(dir, splitPluginId(id).plugin, manifestFor(id, dir)).filter(({ config }) => placeholdersOf(config).length > 0).map(({ server }) => server));

  /**
   * agy 에 넘길 설치 원본 — 변환 지점(`AGY_COPY_TRANSFORMS`)을 적용하는 유일한 곳이다. 바꿀 것이 없으면 Claude 설치 폴더 그대로다.
   * 있으면 홈 밖 Fleet 임시 폴더에 링크를 따라가지 않고(`.in_use` 제외) 사본을 만들고 한 사본에서 둘 다 처리한다:
   * `manifest` 가 있으면(strictManifest) `.claude-plugin/plugin.json` 을 세우고, `drop` 이 있으면(stripKeyServers) 사본의 MCP 선언
   * (`.mcp.json`, plugin.json `mcpServers` 와 그것이 가리키는 JSON)에서 그 서버만 뺀다. 원본 설치본과 홈은 건드리지 않는다.
   * 사본 안 링크는 따라 쓰지 않는다(지우고 새로 쓴다). 호출자는 성공·실패와 무관하게 `release` 로 사본을 거둔다.
   */
  const agyInstallSource = (id: string, dir: string, drop: ReadonlySet<string>, manifest?: Record<string, unknown>): { readonly path: string; release(): void } => {
    if (!drop.size && !manifest) return { path: dir, release: () => undefined };
    // 사본은 줄 세운 CLI 작업 안에서만 세운다 — 중단으로 남은 이전 사본도 여기서 걷는다.
    fs.rmSync(agyStagingRoot, { recursive: true, force: true });
    fs.mkdirSync(agyStagingRoot, { recursive: true, mode: 0o700 });
    const base = fs.mkdtempSync(path.join(agyStagingRoot, "plugin-"));
    const copy = path.join(base, path.basename(dir));
    const release = () => fs.rmSync(base, { recursive: true, force: true });
    try {
      fs.cpSync(dir, copy, { recursive: true, dereference: false, verbatimSymlinks: true, filter: (source) => path.basename(source) !== ".in_use" });
      /** 사본 안 JSON 을 고쳐 쓴다 — 링크면 따라가지 않고 지운 뒤 새 파일로 쓴다. 사본 밖이면 손대지 않는다. */
      const rewrite = (file: string, change: (value: Record<string, unknown>) => Record<string, unknown>) => {
        if (!file.startsWith(copy + path.sep)) return;
        const stat = fs.lstatSync(file, { throwIfNoEntry: false });
        if (!stat) return;
        const raw = stat.isSymbolicLink() ? (staysInside(copy, file) ? readJson(file) : undefined) : readJson(file);
        if (!isRecord(raw)) return;
        if (stat.isSymbolicLink()) fs.unlinkSync(file);
        fs.writeFileSync(file, `${JSON.stringify(change(raw), null, 2)}\n`, { mode: 0o600 });
      };
      const strip = (value: unknown): unknown => {
        if (!isRecord(value)) return value;
        const nested = isRecord(value.mcpServers);
        const table = nested ? value.mcpServers as Record<string, unknown> : value;
        const kept = Object.fromEntries(Object.entries(table).filter(([name]) => !drop.has(name)));
        return nested ? { ...value, mcpServers: kept } : kept;
      };
      const metaDir = path.join(copy, ".claude-plugin");
      if (manifest) {
        const { mcpServers: declared, ...rest } = manifest;
        // MCP 선언은 agy 가 읽는 `.mcp.json` 으로 모은다 — Claude Code 와 같이 항목 선언 뒤에 기존 `.mcp.json` 을 덮는다. `${…}` 는 원문 그대로다.
        const servers: Record<string, unknown> = {};
        const absorb = (value: unknown) => {
          const table = isRecord(value) && isRecord(value.mcpServers) ? value.mcpServers : value;
          if (isRecord(table)) for (const [name, config] of Object.entries(table)) if (isRecord(config) && segment.test(name)) servers[name] = config;
        };
        const readCopyJson = (relative: string) => {
          const file = inside(copy, relative);
          return file && staysInside(copy, file) ? readJson(file) : undefined;
        };
        for (const item of Array.isArray(declared) ? declared : [declared]) absorb(typeof item === "string" ? readCopyJson(item) : item);
        absorb(readCopyJson(".mcp.json"));
        if (fs.lstatSync(metaDir, { throwIfNoEntry: false })?.isSymbolicLink()) fs.unlinkSync(metaDir);
        fs.mkdirSync(metaDir, { recursive: true });
        fs.rmSync(path.join(metaDir, "plugin.json"), { force: true });
        fs.writeFileSync(path.join(metaDir, "plugin.json"), `${JSON.stringify(rest, null, 2)}\n`, { flag: "wx", mode: 0o600 });
        if (Object.keys(servers).length) {
          const dotMcp = path.join(copy, ".mcp.json");
          fs.rmSync(dotMcp, { force: true });
          fs.writeFileSync(dotMcp, `${JSON.stringify({ mcpServers: servers }, null, 2)}\n`, { flag: "wx", mode: 0o600 });
        }
      }
      if (drop.size) {
        const pluginJson = path.join(metaDir, "plugin.json");
        const declared = (readJson(pluginJson) as Record<string, unknown> | undefined)?.mcpServers;
        for (const item of Array.isArray(declared) ? declared : [declared]) {
          const file = typeof item === "string" ? inside(copy, item) : null;
          if (file) rewrite(file, (value) => strip(value) as Record<string, unknown>);
        }
        rewrite(pluginJson, (value) => {
          if (Array.isArray(value.mcpServers)) return { ...value, mcpServers: value.mcpServers.map((item) => (typeof item === "string" ? item : strip(item))) };
          return isRecord(value.mcpServers) ? { ...value, mcpServers: strip(value.mcpServers) } : value;
        });
        rewrite(path.join(copy, ".mcp.json"), (value) => strip(value) as Record<string, unknown>);
      }
      return { path: copy, release };
    } catch (error) { release(); throw error; }
  };

  /**
   * Claude 가 실제 홈에 설치한 그 플러그인을 agy 홈에 맞춘다. 변환 지점(`AGY_COPY_TRANSFORMS`)이 필요하면 홈 밖 임시 사본을,
   * 아니면 설치 폴더를 그대로 `agy plugin install` 로 넘긴다. 이미 agy 에 같은 이름이 있으면, 그것이 지금 원본 설치본(경로·커밋)과
   * 변환에서 만든 Fleet 사본이 아니거나 버전이 다를 때 uninstall 뒤 다시 깐다 — 업데이트·이전·재설치가 모두 이 경로라 agy 쪽이
   * Claude 원본 버전을 따른다. 변환이 필요 없고 버전도 같은 기존 설치(터미널에서 먼저 깐 것)는 그대로 쓴다. 실패는 로그로만 남긴다.
   */
  const mirrorToAgy = async (id: string, previousName?: string | null): Promise<AgyMirrorOutcome> => {
    const dir = homeDirOf(id);
    const name = agyNameOf(id, dir);
    if (!dir || !name) {
      console.warn(`[commodore] plugin ${id}: agy install skipped — no plugin.json and the strictManifest transform is off`);
      return "skipped-strict";
    }
    const names = await agyNames();
    if (names === "unavailable") return "unavailable";
    const drop = keyedServerKeys(id, dir);
    const manifest = strictManifestOf(id, dir);
    const record = homeRecord(id);
    const version = text((manifest ?? manifestOf(dir)).version, 128) ?? record?.version;
    const transforms = JSON.stringify([[...drop].sort(), manifest ? "manifest" : null]);
    const wanted: MirrorRecord = { name, installPath: dir, ...(record?.gitCommitSha ? { gitCommitSha: record.gitCommitSha } : {}), ...(version ? { version } : {}), transforms };
    const mirrored = readMirror()[id];
    if (previousName && previousName !== name && names?.has(previousName)) await removeFromAgy(id, previousName);
    if (names?.has(name)) {
      const current = mirrored && mirrored.name === name && mirrored.installPath === wanted.installPath && mirrored.gitCommitSha === wanted.gitCommitSha && mirrored.transforms === transforms;
      const agyVersion = await agyVersionOf(name);
      const stale = agyVersion !== undefined && version !== undefined && agyVersion !== version;
      if ((current || (!mirrored && !drop.size && !manifest)) && !stale) return "present";
      const removed = await runAgy(["uninstall", name]);
      if (!removed.ok) { console.warn(`[commodore] plugin ${id}: agy plugin uninstall failed`); return "failed"; }
    }
    let source: ReturnType<typeof agyInstallSource>;
    try { source = agyInstallSource(id, dir, drop, manifest); }
    catch { console.warn(`[commodore] plugin ${id}: agy install copy failed`); return "failed"; }
    try {
      const result = await runAgy(["install", source.path]);
      if (!result.ok) { console.warn(`[commodore] plugin ${id}: agy plugin install failed`); writeMirror(id, null); return "failed"; }
      writeMirror(id, wanted);
      if (drop.size) console.info(`[commodore] plugin ${id}: installed into agy without ${drop.size} key server(s); sessions load them through ACP`);
      return "installed";
    } finally { source.release(); }
  };
  /** agy 홈에서 그 이름을 지운다. 없으면 아무 일도 없다. Fleet 사본 기록도 걷는다. */
  /**
   * agy 홈에서 그 이름을 지운다. 없거나 agy 가 없으면 지운 것으로 친다. 지웠으면 Fleet 사본 기록도 걷는다.
   * 목록을 읽지 못하거나 uninstall 이 실패하면 false — 기록은 남겨 다시 지울 수 있게 한다.
   */
  const removeFromAgy = async (id: string, name: string | null): Promise<boolean> => {
    let removed = true;
    if (name) {
      const names = await agyNames();
      if (names === null) removed = false;
      else if (names instanceof Set && names.has(name)) removed = (await runAgy(["uninstall", name])).ok;
    }
    if (!removed) { console.warn(`[commodore] plugin ${id}: agy plugin uninstall failed`); return false; }
    if (readMirror()[id]) writeMirror(id, null);
    return true;
  };

  /**
   * 실제 홈 설치 — 이미 설치돼 있으면 다시 설치하지 않고 그대로 쓴다. 아니면 그 마켓을 실제 홈에 알린 뒤
   * `claude plugin install <id>`. `reviewedRuns` 가 있으면 실제로 받은 실행 명령이 사람이 본 것과 다를 때(그 버전을 신뢰한
   * 기록도 없을 때) 방금 깐 것을 `claude plugin uninstall` 로 거두고 `trust_required` 로 돌려준다. 그다음 agy 에 넘긴다.
   */
  const installHome = async (id: string, reviewedRuns: string | null): Promise<HomeInstallResult> => {
    let claude: HomeInstallResult["claude"] = "present";
    if (!homeDirOf(id)) {
      await ensureHomeMarketplace(splitPluginId(id).marketplace);
      const result = await runCli(["install", id], "home");
      if (result.outcome !== "ok" || !homeDirOf(id)) {
        if (confirmationRequired(result)) throw new CommodoreStoreError("trust_required");
        throw new CommodoreStoreError(result.failureCode === "cli_unavailable" ? "cli_unavailable" : "install_failed");
      }
      claude = "installed";
      const dir = homeDirOf(id)!;
      const runs = describe(id, dir).runs ?? [];
      const version = text(manifestFor(id, dir).version, 128) ?? homeRecord(id)?.version ?? "unversioned";
      if (reviewedRuns !== null && runs.length > 0 && JSON.stringify(runs) !== reviewedRuns && readRegistry().trusted[id] !== version) {
        await runCli(["uninstall", id], "home");
        // 미리보기가 낡았다 — 다음 확인이 실제로 받을 버전의 명령을 보게 새로 받는다.
        await runCli(["marketplace", "update", splitPluginId(id).marketplace], "preview");
        await runCli(["update", id], "preview");
        throw new CommodoreStoreError("trust_required");
      }
    }
    return { claude, agy: await mirrorToAgy(id) };
  };

  /**
   * 플러그인 단위 업데이트 — 실제 홈의 설치본을 `claude plugin update <id> --json` 으로 올린다. `-y`·`--accept-command` 는 쓰지 않는다.
   * 실패하면 설치본은 그대로다(CLI 가 그렇게 남긴다).
   *
   * 신뢰: 새 버전에 실행 명령이 있고 그 버전을 신뢰한 적이 없으면 실제 홈을 바꾸기 전에 거절한다(`trust_required`, details
   * `{ version, runs }`). 상대 경로 출처는 번들 폴더로, 그 밖은 미리보기 캐시에 새 버전을 받아 판단한다 — 미리보기 캐시는 어느 세션도
   * 싣지 않는다. `trusted` 로 다시 오면 `trusted[id] = 새 버전` 을 기록하고 진행한다. 올린 뒤 agy 에 있던 것은 새 폴더로 바꿔 넘긴다.
   */
  const updateOne = async (id: string, trustedFlag: boolean, reviewedVersion?: string, reviewedRuns?: PluginCatalogEntry["runs"]): Promise<PluginUpdateResult> => {
    const { marketplace } = splitPluginId(id);
    const row = requireRow(marketplace);
    if (!row.enabled) throw new CommodoreStoreError("disabled");
    const entry = entryOf(id);
    if (!entry) throw new CommodoreStoreError("plugin_not_found");
    const before = homeRecord(id);
    const beforeDir = existingDir(before);
    if (!beforeDir) throw new CommodoreStoreError("plugin_not_found");
    // 신뢰는 사람이 본 그 버전과 그 명령에만 준다 — 확인한 뒤 출처가 바뀌었으면 받은 것으로 다시 묻는다.
    const approves = (version: string, runs: PluginCatalogEntry["runs"]) =>
      trustedFlag && reviewedVersion === version && JSON.stringify(reviewedRuns ?? null) === JSON.stringify(runs ?? []);
    const beforeDescribed = describe(id, beforeDir);
    const beforeVersion = beforeDescribed.version ?? before?.version;
    const beforeRuns = JSON.stringify(beforeDescribed.runs ?? []);
    const beforeAgyName = agyNameOf(id, beforeDir);
    /** 실행 명령이 있고, 그 버전을 신뢰한 기록이 없거나 명령이 지금 것과 달라졌으면 사람이 본 것과 같을 때만 진행한다. */
    const judge = (version: string, runs: NonNullable<PluginCatalogEntry["runs"]>) => {
      if (!runs.length || (readRegistry().trusted[id] === version && JSON.stringify(runs) === beforeRuns)) return;
      if (!approves(version, runs)) throw new CommodoreStoreError("trust_required", undefined, { version, runs });
      update((registry) => ({ ...registry, trusted: { ...registry.trusted, [id]: version } }));
    };
    // 새 버전의 실행 명령을 실제 홈을 바꾸기 전에 읽는다 — 상대 출처는 번들 폴더, 그 밖은 미리보기 캐시에 받은 새 버전.
    const document = documentOf(row.name);
    const bundled = bundledDirOf(document, entry);
    const candidate = bundled ? bundledVersion(id, document, entry, bundled) : undefined;
    let preview: { readonly version: string; readonly runs: NonNullable<PluginCatalogEntry["runs"]> } | null = null;
    if (bundled && candidate) {
      preview = { version: candidate, runs: describe(id, bundled).runs ?? [] };
    } else {
      const fetched = await runCli([previewRecord(id) ? "update" : "install", id], "preview");
      if (fetched.outcome !== "ok") {
        if (fetched.failureCode === "cli_unavailable") throw new CommodoreStoreError("cli_unavailable");
        if (fetched.failureCode === "source_missing") throw new CommodoreStoreError("source_missing");
        throw new CommodoreStoreError("update_failed");
      }
      const dir = existingDir(previewRecord(id));
      if (dir) preview = { version: text(manifestFor(id, dir).version, 128) ?? previewRecord(id)?.version ?? "unversioned", runs: describe(id, dir).runs ?? [] };
    }
    // 표시 버전이 같아도 명령이 바뀌었으면 묻는다.
    if (preview && (preview.version !== beforeVersion || JSON.stringify(preview.runs) !== beforeRuns)) judge(preview.version, preview.runs);
    await ensureHomeMarketplace(marketplace);
    const result = await runCli(["update", id], "home");
    if (result.outcome !== "ok") {
      if (confirmationRequired(result)) {
        const version = preview?.version ?? (typeof result.newVersion === "string" && result.newVersion ? result.newVersion : undefined) ?? beforeVersion;
        throw new CommodoreStoreError("trust_required", undefined, { ...(version ? { version } : {}), runs: preview?.runs ?? [] });
      }
      if (result.failureCode === "source_missing") throw new CommodoreStoreError("source_missing");
      if (result.failureCode === "not_found") throw new CommodoreStoreError("not_found");
      if (result.failureCode === "cli_unavailable") throw new CommodoreStoreError("cli_unavailable");
      throw new CommodoreStoreError("update_failed");
    }
    const oldVersion = typeof result.oldVersion === "string" && result.oldVersion ? result.oldVersion : undefined;
    const newVersion = typeof result.newVersion === "string" && result.newVersion ? result.newVersion : undefined;
    if (!oldVersion || !newVersion) throw new CommodoreStoreError("update_failed");
    // 표시 버전이 같아도 설치본(경로·커밋)이 바뀌었으면 새 내용으로 본다.
    const after = homeRecord(id);
    const moved = after?.installPath !== before?.installPath || after?.gitCommitSha !== before?.gitCommitSha;
    if (!moved && (result.updateOutcome === "up_to_date" || oldVersion === newVersion)) return { outcome: "up_to_date" as const, oldVersion, newVersion, view: catalog() };
    const afterDir = existingDir(after);
    if (!afterDir) throw new CommodoreStoreError("update_failed");
    // 확인한 것과 실제로 받은 명령이 다르면 알린다 — 실제 홈은 CLI 명령으로만 바꾸므로 되돌리지 않는다.
    const runs = describe(id, afterDir).runs ?? [];
    if (runs.length && JSON.stringify(runs) !== JSON.stringify(preview?.runs ?? JSON.parse(beforeRuns))) console.warn(`[commodore] plugin ${id}: updated commands differ from the reviewed preview`);
    // agy 쪽도 새 원본 버전을 따른다(이름이 바뀌었으면 옛 이름을 걷는다).
    await mirrorToAgy(id, beforeAgyName);
    return { outcome: "updated" as const, oldVersion, newVersion, view: catalog() };
  };

  /**
   * 실제 홈 삭제 — 설치본에서 agy 이름을 먼저 읽고 `claude plugin uninstall <id>`, agy 에 그 이름이 있으면 `agy plugin uninstall`.
   * 터미널에서 먼저 깐 같은 플러그인도 지워진다(홈이 하나다). 그다음 Fleet 목록에서 뺀다.
   */
  const uninstallHome = async (id: string): Promise<void> => {
    const dir = homeDirOf(id);
    const mirrored = readMirror()[id];
    // Claude 쪽을 이미 지운 재시도에서도 agy 이름을 잃지 않게 Fleet 사본 기록의 이름을 쓴다.
    const agyName = agyNameOf(id, dir) ?? mirrored?.name ?? null;
    if (homeRecord(id)) {
      const result = await runCli(["uninstall", id], "home");
      if (homeRecord(id)) throw new CommodoreStoreError(result.failureCode === "cli_unavailable" ? "cli_unavailable" : "install_failed");
    }
    if (!await removeFromAgy(id, agyName)) {
      // 부분 실패는 성공으로 보이지 않게 오류로 돌려준다. 목록에는 남고, 다음 삭제 요청과 기동 때 agy 쪽을 다시 지운다.
      if (agyName) writeMirror(id, { ...(mirrored ?? { installPath: "", transforms: "" }), name: agyName, pendingRemoval: true });
      throw new CommodoreStoreError("install_failed");
    }
  };

  /** 지난 삭제에서 agy 쪽만 남은 것을 다시 지운다. 지우면 Fleet 목록에서도 뺀다. 그사이 다시 설치했으면 표시만 걷는다. */
  const retryPendingRemovals = async (): Promise<void> => {
    for (const [id, record] of Object.entries(readMirror())) {
      if (!record.pendingRemoval) continue;
      if (homeRecord(id)) { writeMirror(id, { ...record, pendingRemoval: undefined } as MirrorRecord); continue; }
      if (await removeFromAgy(id, record.name)) setGlobal(id, false);
    }
  };

  /**
   * 이전 후보의 실행 명령을 확인한다 — 이전은 사람이 예전에 신뢰한 설치를 옮기는 일이라 다시 묻지 않지만, 그 뒤 마켓에서 바뀐
   * 명령까지 신뢰한 것은 아니다. 실제 홈을 바꾸기 전에 받을 버전의 명령(상대 출처는 번들 폴더, 그 밖은 미리보기 캐시에 받은 것)을
   * 옛 설치본(미리보기 캐시 = 옛 격리 홈의 설치 기록) 명령과 비교해, 다르고 그 버전을 신뢰한 기록도 없으면 `trust_required`.
   * 같으면 그 명령을 돌려줘 `installHome` 이 실제로 받은 것과 한 번 더 맞춰 보게 한다. 이미 홈에 있으면 설치하지 않으므로 보지 않는다.
   * 옛 명령은 처음 평가 때 한 번만 읽어 `remember` 로 이전 기록에 고정한다 — 후보를 받느라 미리보기 캐시가 새 버전으로 바뀐 뒤의
   * 기동에서 기준선이 새 명령으로 옮겨 가 확인 없이 설치되지 않게.
   */
  const reviewMigration = async (id: string, baseline: string | undefined, remember: (runs: string) => void, refreshed: Set<string>): Promise<string | null> => {
    if (homeDirOf(id)) return null;
    let oldRuns = baseline;
    if (oldRuns === undefined) {
      const oldDir = existingDir(previewRecord(id));
      oldRuns = JSON.stringify(oldDir ? describe(id, oldDir).runs ?? [] : []);
      remember(oldRuns);
    }
    // 후보는 실제 홈에 깔릴 그 버전이어야 한다 — `installHome` 이 홈 마켓을 갱신하고 설치하므로, 판정 전에 미리보기 쪽 마켓도 같은
    // 출처에서 다시 받는다(이 기동에서 마켓마다 한 번). 그래야 번들(상대 출처)도 옛 클론이 아니라 새 버전의 명령으로 판정하고,
    // 미신뢰 명령이 사람 홈에 한 순간도 깔리지 않는다. 기준선은 그 전에 고정했다.
    const { marketplace } = splitPluginId(id);
    if (!refreshed.has(marketplace)) {
      refreshed.add(marketplace);
      await refreshPreviewMarketplace(marketplace);
    }
    // 판정할 후보를 읽지 못하면 설치하지 않는다(fail-closed) — pending 에 남아 다음 기동에 다시 판정한다.
    const entry = entryOf(id);
    if (!entry) throw new CommodoreStoreError("plugin_not_found");
    let candidate = bundledDirOf(documentOf(marketplace), entry);
    if (!candidate) {
      const fetched = await runCli([previewRecord(id) ? "update" : "install", id], "preview");
      if (fetched.failureCode === "cli_unavailable") throw new CommodoreStoreError("cli_unavailable");
      candidate = existingDir(previewRecord(id));
      if (fetched.outcome !== "ok" || !candidate) throw new CommodoreStoreError("install_failed");
    }
    const runs = describe(id, candidate).runs ?? [];
    const version = text(manifestFor(id, candidate).version, 128) ?? text(entry.version, 128) ?? previewRecord(id)?.version ?? "unversioned";
    if (runs.length && JSON.stringify(runs) !== oldRuns && readRegistry().trusted[id] !== version) throw new CommodoreStoreError("trust_required");
    return JSON.stringify(runs);
  };

  /**
   * 마켓 갱신 뒤 그 마켓의 설치본 중 새 버전 후보가 보이는 것을 차례로 올린다. 사람의 확인 없이 도므로 신뢰는 주지 않는다 —
   * 새 버전에 신뢰하지 않은 실행 명령이 있으면 `updateOne` 이 거절·되돌리고 이전 버전에 머문다(개별 업데이트로 확인 후 올린다).
   * 하나의 실패가 갱신이나 다른 플러그인을 막지 않는다. 올린 플러그인 id 를 돌려준다.
   */
  const updateInstalledOf = async (name: string): Promise<string[]> => {
    const updated: string[] = [];
    const fleet = new Set(readGlobal());
    const candidates = catalog().plugins.filter((plugin) => plugin.marketplace === name && plugin.latestVersion && fleet.has(plugin.id));
    for (const plugin of candidates) {
      try {
        const result = await updateOne(plugin.id, false);
        if (result.outcome === "updated") updated.push(plugin.id);
      } catch { /* 신뢰 필요·출처 없음 등은 그 플러그인만 건너뛴다 — 후보 표시가 남아 개별로 올릴 수 있다. */ }
    }
    return updated;
  };

  /** 출처를 받아 등록한다. 성공하면 CLI 가 알려 준 marketplace.json name 으로 남긴다. */
  const fetchMarketplace = async (source: { readonly kind: MarketplaceSourceKind; readonly locator: string; readonly ref?: string; readonly cliSource: string }, preset: boolean, expected?: string): Promise<MarketplaceView> => {
    const result = await runCli(["marketplace", "add", source.cliSource]);
    if (result.outcome !== "ok" || !result.marketplace || !segment.test(result.marketplace)) {
      if (expected) patchMarketplace(expected, { status: "failed", error: errorCode(result) });
      throw new CommodoreStoreError(errorCode(result));
    }
    const name = result.marketplace;
    const isPresetName = PRESET_MARKETPLACES.some((item) => item.name === name);
    if (!preset && isPresetName) {
      // CLI 는 같은 이름의 마켓플레이스 출처를 바꿔 쓴다 — 기본 제공의 출처를 되돌려 놓고 거절한다.
      const original = PRESET_MARKETPLACES.find((item) => item.name === name)!;
      await runCli(["marketplace", "remove", name]).catch(() => undefined);
      await runCli(["marketplace", "add", original.repo]).catch(() => undefined);
      throw new CommodoreStoreError("preset_name");
    }
    if (expected && expected !== name) { patchMarketplace(expected, { status: "failed", error: "no_manifest" }); throw new CommodoreStoreError("no_manifest"); }
    const row: RegistryMarketplace = { name, kind: source.kind, locator: source.locator, ...(source.ref ? { ref: source.ref } : {}), preset, enabled: true, status: "ready", updatedAt: now() };
    const registry = update((current) => {
      const existing = current.marketplaces.find((item) => item.name === name);
      const merged = existing ? { ...row, enabled: existing.enabled } : row;
      return { ...current, marketplaces: existing ? current.marketplaces.map((item) => item.name === name ? merged : item) : [...current.marketplaces, merged] };
    });
    await refreshRevisions(name);
    return view(registry.marketplaces.find((item) => item.name === name)!);
  };

  /** 켜진 기본 제공을 등록하고, 하루 지난 것은 새로 받는다. 꺼진 곳은 배경에서 받지 않는다 — 켜거나 「갱신」할 때 받는다. 실패는 그 행의 상태로 남는다. */
  const ensurePresets = (): Promise<void> => ensuring ??= serial(async () => {
    try {
      for (const preset of PRESET_MARKETPLACES) {
        const row = readRegistry().marketplaces.find((item) => item.name === preset.name);
        // 꺼진 곳은 받지 않으므로 받는 중으로 남은 표시(켰다가 바로 끈 경우 등)를 걷는다 — 남겨 두면 화면이 끝없이 다시 읽는다.
        if (row && !row.enabled) { if (row.status === "syncing") patchMarketplace(preset.name, { status: "ready" }); continue; }
        if (row && row.status === "ready" && row.updatedAt && now() - row.updatedAt < PRESET_REFRESH_MS && known()[preset.name]) continue;
        if (row && row.status === "failed" && row.attemptedAt && now() - row.attemptedAt < PRESET_RETRY_MS) continue;
        if (!row) update((registry) => ({ ...registry, marketplaces: [...registry.marketplaces, { name: preset.name, kind: "github", locator: preset.repo, preset: true, enabled: preset.enabled, status: preset.enabled ? "syncing" : "ready", ...(preset.enabled ? { attemptedAt: now() } : {}) }] }));
        else patchMarketplace(preset.name, { status: "syncing", attemptedAt: now() });
        if (known()[preset.name]) {
          const result = await runCli(["marketplace", "update", preset.name]);
          if (result.outcome === "ok") await refreshRevisions(preset.name);
          // CLI 가 없으면 실패로 남겨 재시도 간격(PRESET_RETRY_MS)을 따르게 한다 — 받아 둔 이전 목록은 실패여도 그대로 보인다.
          const unavailable = result.failureCode === "cli_unavailable";
          patchMarketplace(preset.name, result.outcome === "ok" ? { status: "ready", updatedAt: now() } : { status: known()[preset.name] && !unavailable ? "ready" : "failed", ...(result.outcome === "ok" ? {} : { error: errorCode(result) }) }, result.outcome === "ok");
        } else {
          await fetchMarketplace({ kind: "github", locator: preset.repo, cliSource: preset.repo }, true, preset.name).catch(() => undefined);
        }
      }
    } finally { ensuring = null; }
  });

  const requireRow = (name: string): RegistryMarketplace => {
    const row = readRegistry().marketplaces.find((item) => item.name === name);
    if (!row) throw new CommodoreStoreError("not_found");
    return row;
  };

  /**
   * 미리보기 쪽 마켓을 실제 홈 설치가 받을 그 출처에서 다시 받는다(`installHome` 은 홈 마켓을 갱신하고 설치한다). 갱신 뒤에도
   * 카탈로그를 읽지 못하면(클론이 사라졌거나 망가짐) 등록부 출처로 미리보기 쪽 마켓을 한 번 지우고 다시 추가한다. 홈은 건드리지 않는다.
   */
  const refreshPreviewMarketplace = async (name: string): Promise<void> => {
    const updated = await runCli(["marketplace", "update", name], "preview");
    if (updated.failureCode === "cli_unavailable") throw new CommodoreStoreError("cli_unavailable");
    if (documentOf(name)) return;
    const row = readRegistry().marketplaces.find((item) => item.name === name);
    const preset = PRESET_MARKETPLACES.find((item) => item.name === name);
    const source = row ? detectMarketplaceSource(row.locator, row.ref) : preset ? detectMarketplaceSource(preset.repo) : null;
    if (!source) return;
    await runCli(["marketplace", "remove", name], "preview");
    await runCli(["marketplace", "add", source.cliSource], "preview");
  };

  /**
   * 구성 요소와 실행 명령을 채운 항목. 실제 홈에 이미 있으면 그 설치본을, 아니면 미리보기 캐시에 받아 읽는다 — 신뢰 확인 전에
   * 실제 홈을 바꾸지 않는다. 꺼진 마켓플레이스는 거절한다. `fresh` 면(화면의 설치 확인) 미리보기 쪽 마켓과 그 플러그인을 먼저
   * 실제 홈 설치가 받을 버전으로 갱신한다 — 신뢰 확인이 실제로 깔릴 버전의 명령을 보여 주고, 확인한 뒤의 설치가 홈에 깔았다
   * 되돌리는 일이 없게. 설치 때의 확인(`confirmTrust`)은 갱신하지 않고 사람이 본 그 사본을 쓴다.
   */
  const inspectNow = async (id: string, fresh = false): Promise<PluginCatalogEntry> => {
    const { plugin, marketplace } = splitPluginId(id);
    const row = requireRow(marketplace);
    if (!row.enabled) throw new CommodoreStoreError("disabled");
    const entry = entryOf(id);
    if (!entry) throw new CommodoreStoreError("plugin_not_found");
    if (fresh && !homeDirOf(id)) {
      await refreshPreviewMarketplace(marketplace);
      if (!entryOf(id)) throw new CommodoreStoreError("plugin_not_found");
      if (previewRecord(id)) {
        const updated = await runCli(["update", id], "preview");
        if (updated.failureCode === "cli_unavailable") throw new CommodoreStoreError("cli_unavailable");
        if (updated.outcome !== "ok") throw new CommodoreStoreError("install_failed");
      }
    }
    let dir = homeDirOf(id) ?? existingDir(previewRecord(id));
    if (!dir) {
      const result = await runCli(["install", id], "preview");
      if (result.outcome !== "ok") throw new CommodoreStoreError(result.failureCode === "cli_unavailable" ? "cli_unavailable" : "install_failed");
      dir = existingDir(previewRecord(id));
    }
    if (!dir) throw new CommodoreStoreError("install_failed");
    return { id, name: plugin, marketplace, ...display(entry, dir), ...describe(id, dir) };
  };
  const inspect = (id: string): Promise<PluginCatalogEntry> => serial(() => inspectNow(id, true));

  /**
   * 상세. 실제 홈 설치본·미리보기로 받은 것·마켓 안 상대 경로 폴더가 있으면 그대로 읽고, 없으면 inspect 와 같이 미리보기 캐시에 받은 뒤 읽는다.
   * README·구성 이름은 그 폴더 안에서만. 플러그인 코드는 실행하지 않는다.
   */
  const detail = (id: string): Promise<PluginDetail> => serial(async () => {
    const { plugin, marketplace } = splitPluginId(id);
    const row = requireRow(marketplace);
    if (!row.enabled) throw new CommodoreStoreError("disabled");
    const entry = entryOf(id);
    if (!entry) throw new CommodoreStoreError("plugin_not_found");
    let dir = displayDirOf(id, documentOf(marketplace), entry, installed());
    if (!dir) {
      const result = await runCli(["install", id], "preview");
      if (result.outcome !== "ok") throw new CommodoreStoreError(result.failureCode === "cli_unavailable" ? "cli_unavailable" : "install_failed");
      dir = existingDir(previewRecord(id));
      if (!dir) throw new CommodoreStoreError("install_failed");
    }
    const described = describe(id, dir);
    const version = described.version ?? (typeof entry.version === "string" ? entry.version : undefined);
    const readme = readmeOf(dir, [manifestFor(id, dir).readme, entry.readme]);
    return {
      id, name: plugin, marketplace, ...display(entry, dir, MAX_PLUGIN_DETAIL_DESCRIPTION), ...described,
      ...(version ? { version } : {}), contents: contentsOf(id, dir),
      ...(readme ? { readme: readme.text, ...(readme.truncated ? { readmeTruncated: true as const } : {}) } : {}),
    };
  });

  /**
   * 아이콘 그림 — 로컬 플러그인 폴더 안 검증된 그림을 먼저 찾고, 명시된 로컬 선언이 없으면 외부 GitHub 출처의 owner 아바타로 폴백한다.
   * 플러그인 코드는 실행하지 않는다.
   */
  const icon = async (id: string): Promise<{ readonly bytes: Buffer; readonly mime: string } | null> => {
    const { marketplace } = splitPluginId(id);
    if (!readRegistry().marketplaces.some((row) => row.name === marketplace)) return null;
    const entry = entryOf(id);
    if (!entry) return null;
    const dir = displayDirOf(id, documentOf(marketplace), entry, installed());
    const manifest = dir ? manifestOf(dir) : {};
    if (dir) {
      const local = readVerifiedIconFile(dir, pluginLocalIconCandidates(dir, manifest));
      if (local) return local;
      if (hasExplicitIcon(manifest)) return null;
    }
    return await readGitHubAvatar(githubOwnerOfPlugin(entry));
  };

  /** 마켓플레이스 아이콘 — 로컬 `.claude-plugin/icon.*` 이 있으면 먼저, 없으면 출처 GitHub owner 아바타. */
  const marketplaceIcon = async (name: string): Promise<{ readonly bytes: Buffer; readonly mime: string } | null> => {
    const row = readRegistry().marketplaces.find((item) => item.name === name);
    if (!row) return null;
    const root = documentOf(name)?.root;
    if (root) {
      const local = readVerifiedIconFile(root, MARKETPLACE_CONVENTION_ICONS);
      if (local) return local;
    }
    return await readGitHubAvatar(githubOwnerOfMarketplace(row));
  };

  /**
   * 플러그인 키 — `<root>/keys.json`(0600). 화면·로그·세션 기록에는 싣지 않고, 세션을 열 때 자식 환경에만 얹는다.
   * 세션마다가 아니라 플러그인마다 하나다 — OAuth 토큰도 Claude Code 보안 저장소에 서버마다 하나다.
   */
  const keysFile = path.join(options.root, KEYS_FILE);
  const readKeys = (): Readonly<Record<string, Readonly<Record<string, string>>>> => {
    const raw = readJson(keysFile);
    if (!isRecord(raw) || raw.version !== 1 || !isRecord(raw.keys)) return {};
    const keys: Record<string, Record<string, string>> = {};
    for (const [id, table] of Object.entries(raw.keys)) {
      if (!pluginIdSchema.safeParse(id).success || !isRecord(table)) continue;
      const own = Object.fromEntries(Object.entries(table).filter((entry): entry is [string, string] => typeof entry[1] === "string" && /^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(entry[0]) && !RESERVED_KEY.test(entry[0])));
      if (Object.keys(own).length) keys[id] = own;
    }
    return keys;
  };
  const writeKeys = (keys: Readonly<Record<string, Readonly<Record<string, string>>>>): void => {
    fs.mkdirSync(options.root, { recursive: true });
    const tmp = `${keysFile}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify({ version: 1, keys }, null, 2)}\n`, { mode: 0o600 });
    fs.chmodSync(tmp, 0o600);
    fs.renameSync(tmp, keysFile);
  };

  /**
   * 실제 홈에 설치된 플러그인과 그 MCP 서버(`pluginMcpServers`) — 각 CLI 가 홈에서 싣는 그 선언이다. 서버 이름은 Claude Code 가
   * 홈 플러그인에 붙이는 `plugin:<플러그인>:<서버>`, `${CLAUDE_PLUGIN_ROOT}` 는 그 설치 폴더다. 홈에 없는 것은 건너뛴다.
   */
  const loadable = (ids: readonly string[]) => {
    const found: { readonly id: string; readonly dir: string; readonly name: string; readonly servers: readonly PluginMcpServer[] }[] = [];
    for (const id of ids) {
      const dir = homeDirOf(id);
      if (!dir) continue;
      const manifest = manifestFor(id, dir);
      const name = typeof manifest.name === "string" && segment.test(manifest.name) ? manifest.name : splitPluginId(id).plugin;
      found.push({ id, dir, name, servers: pluginMcpServers(dir, name, manifest) });
    }
    return found;
  };

  /** 그 플러그인들의 MCP 선언이 가리키는, 사람이 Console 에 넣은 키. 같은 이름을 두 플러그인이 쓰면 앞선 쪽이다. */
  const envOf = (ids: readonly string[]): Record<string, string> => {
    const stored = readKeys();
    const env: Record<string, string> = {};
    for (const { id, servers } of loadable(ids)) {
      for (const { config } of servers) for (const key of keyNamesOf(config)) {
        const value = stored[id]?.[key];
        if (value && !(key in env)) env[key] = value;
      }
    }
    return env;
  };

  /**
   * agy 세션이 ACP 로 싣는 키 서버 — 실제 홈에 설치된 Fleet 플러그인의 키 서버 중 키가 모두 있는 것만. 이름은 agy 가 홈 플러그인
   * MCP 에 붙이는 `<플러그인>_<서버>` 와 같다(agy 홈판에는 그 서버가 없으므로 겹치지 않는다). 키가 없으면 싣지 않는다 — 그때 agy 에는
   * 그 서버가 없다. 값의 `${VAR}` 는 세션 쪽이 `env` 로 채운다.
   */
  const agyKeyedServers = (ids: readonly string[]): Record<string, ClaudeGatewayExternalMcpServer> => {
    const stored = readKeys();
    const base = baseEnv();
    const servers: Record<string, ClaudeGatewayExternalMcpServer> = {};
    for (const { id, name, servers: declared } of loadable(ids)) {
      for (const { server, config } of declared) {
        const placeholders = placeholdersOf(config);
        if (!placeholders.length) continue;
        if (placeholders.some((key) => (RESERVED_KEY.test(key) ? !base[key] : !stored[id]?.[key] && !base[key]))) continue;
        const agyName = `${name}_${server}`;
        if (!(agyName in servers)) servers[agyName] = config;
      }
    }
    return servers;
  };

  /** 설치 전 확인 — 실행 명령이 있고 이 버전을 신뢰한 적이 없으면 trust_required. trusted 면 기록한다. 사람이 본 명령을 돌려준다. */
  const confirmTrust = async (id: string, trusted: boolean): Promise<string> => {
    const entry = await inspectNow(id);
    const runs = JSON.stringify(entry.runs ?? []);
    if (!entry.runs?.length) return runs;
    const version = entry.version ?? "unversioned";
    if (readRegistry().trusted[id] === version) return runs;
    if (!trusted) throw new CommodoreStoreError("trust_required");
    update((registry) => ({ ...registry, trusted: { ...registry.trusted, [id]: version } }));
    return runs;
  };

  return {
    /**
     * 목록을 처음 읽을 때 없는 기본 제공 행을 세운다. 켜진 곳만 받는 중으로 두고 배경에서 등록·갱신한다.
     * Console 기동에서 하지 않는 이유: 화면을 열지 않는 Console(테스트·원격 전용 등)까지 네트워크로 저장소를 받게 되기 때문이다.
     */
    catalog(): PluginCatalogView {
      reconcileRetiredPresets();
      settlePresetActivation();
      const missing = PRESET_MARKETPLACES.filter((preset) => !readRegistry().marketplaces.some((row) => row.name === preset.name));
      if (missing.length) update((registry) => ({ ...registry, marketplaces: [...registry.marketplaces, ...missing.map((preset): RegistryMarketplace => ({ name: preset.name, kind: "github", locator: preset.repo, preset: true, enabled: preset.enabled, status: preset.enabled ? "syncing" : "ready" }))] }));
      void ensurePresets();
      return catalog();
    },
    /** Fleet 에서 설치한 플러그인 목록 — 파일이 없거나 형식이 틀리면 빈 목록이다. */
    listGlobal(): readonly string[] {
      return readGlobal();
    },
    /**
     * Fleet 설치 — 신뢰 확인(미리보기) 뒤 실제 Claude 홈에 `claude plugin install`, 이어 agy 홈에 `agy plugin install <폴더>`,
     * 그다음 Fleet 목록에 더한다. 이미 실제 홈에 있으면 다시 설치하지 않는다. 다른 CLI 작업·이전과 같은 줄에서 돈다.
     */
    install(pluginId: string, trusted: boolean): Promise<{ readonly plugins: readonly string[]; readonly changed: boolean; readonly result: HomeInstallResult }> {
      return serial(async () => {
        const before = readGlobal();
        if (!before.includes(pluginId) && before.length >= MAX_GLOBAL_PLUGINS) throw new CommodoreStoreError("limit");
        const reviewed = await confirmTrust(pluginId, trusted);
        const result = await installHome(pluginId, reviewed);
        return { ...setGlobal(pluginId, true), result };
      });
    },
    /** Fleet 삭제 — 실제 Claude·agy 홈에서 지우고 목록에서 뺀다. 터미널에서 먼저 깐 같은 플러그인도 지워진다. */
    uninstall(pluginId: string): Promise<{ readonly plugins: readonly string[]; readonly changed: boolean }> {
      return serial(async () => {
        await uninstallHome(pluginId);
        return setGlobal(pluginId, false);
      });
    },
    /**
     * 옛 격리 홈 설치본을 실제 홈으로 옮긴다 — 마켓 출처는 registry.json, 대상은 전역 목록과 `legacyIds`(옛 사령관 state.json 의
     * `plugins`)다. 처음 돌 때 대상을 이전 기록에 굳혀 두고, 실패한 id 는 다음 기동에 다시 시도한다(상한 `MAX_MIGRATION_ATTEMPTS`).
     * 이미 실제 홈에 있는 것은 다시 설치하지 않는다. 사람이 예전에 신뢰한 설치이므로 다시 묻지 않는다. 미리보기로만 받아 둔 것은
     * 대상이 아니다. Claude CLI 를 찾지 못하면 시도 횟수를 늘리지 않고 다음 기동에 다시 본다. 설치·삭제와 같은 줄에서 돈다.
     * 실제 홈에 옮긴(또는 이미 있던) 수를 돌려준다.
     */
    migrate(legacyIds: readonly string[]): Promise<number> {
      return serial(async () => {
        await retryPendingRemovals();
        let record = readMigration();
        if (!record) {
          const pending = readIdList([...readGlobal(), ...legacyIds], MAX_MIGRATION_PLUGINS);
          if (!pending.length) return 0;
          record = { version: 1, pending, attempts: {}, results: {} };
          writeMigration(record);
        }
        if (!record.pending.length) return 0;
        let moved = 0;
        const attempts: Record<string, number> = { ...record.attempts };
        const results: Record<string, string> = { ...record.results };
        const baselines: Record<string, string> = { ...record.baselines };
        const refreshed = new Set<string>();
        const left: string[] = [];
        let unavailable = false;
        for (const id of record.pending) {
          if (unavailable) { left.push(id); continue; }
          try {
            const result = await installHome(id, await reviewMigration(id, baselines[id], (runs) => {
              baselines[id] = runs;
              // 후보를 받기 전에 남긴다 — 이 기동이 중간에 끊겨도 다음 기동이 같은 기준선으로 비교한다.
              writeMigration({ ...record!, attempts, results, baselines });
            }, refreshed));
            results[id] = result.claude;
            setGlobal(id, true, MAX_MIGRATION_PLUGINS);
            moved += 1;
            console.info(`[commodore] plugin ${id} moved to the Claude home (${result.claude}); agy: ${result.agy}`);
          } catch (error) {
            const code = error instanceof CommodoreStoreError ? error.code : "error";
            if (code === "cli_unavailable") { unavailable = true; left.push(id); continue; }
            if (code === "trust_required") {
              // 바뀐 명령은 사람의 확인 없이 깔지 않는다 — 목록에서 빼 화면이 설치(신뢰 확인)를 다시 내게 하고, 다음 기동에 같은 판정을 한다.
              results[id] = "failed:trust_required";
              setGlobal(id, false);
              left.push(id);
              console.warn(`[commodore] plugin ${id} was not moved to the Claude home: its commands changed since they were trusted`);
              continue;
            }
            attempts[id] = (attempts[id] ?? 0) + 1;
            results[id] = `failed:${safeCode(code)}`;
            console.warn(`[commodore] plugin ${id} could not move to the Claude home (${results[id]}, attempt ${attempts[id]}/${MAX_MIGRATION_ATTEMPTS})`);
            if (attempts[id]! < MAX_MIGRATION_ATTEMPTS) left.push(id);
          }
        }
        const keptBaselines = Object.fromEntries(Object.entries(baselines).filter(([id]) => left.includes(id)));
        writeMigration({ version: 1, pending: left, attempts, results, ...(Object.keys(keptBaselines).length ? { baselines: keptBaselines } : {}), ...(left.length ? {} : { completedAt: now() }) });
        if (!left.length) fs.rmSync(legacyLoadedRoot, { recursive: true, force: true });
        return moved;
      });
    },
    async add(rawSource: string, ref?: string): Promise<MarketplaceView> {
      const source = detectMarketplaceSource(rawSource, ref);
      if (!source) throw new CommodoreStoreError("invalid_source");
      const registry = readRegistry();
      if (registry.marketplaces.some((row) => row.locator === source.locator && (row.ref ?? "") === (source.ref ?? ""))) throw new CommodoreStoreError("duplicate");
      if (registry.marketplaces.filter((row) => !row.preset).length >= MAX_CUSTOM_MARKETPLACES) throw new CommodoreStoreError("limit");
      return await serial(async () => {
        try { return await fetchMarketplace(source, false); }
        catch (error) { throw error instanceof CommodoreStoreError ? error : new CommodoreStoreError("fetch_failed"); }
      });
    },
    /**
     * 마켓플레이스를 다시 받는다(이름이 없으면 전부). 받은 마켓의 설치본에 새 버전이 보이면 함께 올리고(`updateInstalledOf`),
     * 올린 플러그인이 있으면 `onUpdated` 로 알린다 — 적용은 다음 세션부터다.
     */
    async refresh(name?: string, onUpdated?: (pluginIds: readonly string[]) => void): Promise<PluginCatalogView> {
      const names = name ? [requireRow(name).name] : readRegistry().marketplaces.map((row) => row.name);
      const updated: string[] = [];
      await serial(async () => {
        for (const target of names) {
          patchMarketplace(target, { status: "syncing", attemptedAt: now() });
          // 한 번도 받지 못한 기본 제공(예: 오프라인 첫 기동)은 CLI 가 모르므로 갱신이 아니라 추가로 받는다.
          const preset = PRESET_MARKETPLACES.find((item) => item.name === target);
          if (preset && !known()[target]) {
            await fetchMarketplace({ kind: "github", locator: preset.repo, cliSource: preset.repo }, true, target).catch(() => undefined);
            continue;
          }
          const result = await runCli(["marketplace", "update", target]);
          if (result.outcome === "ok") await refreshRevisions(target);
          patchMarketplace(target, result.outcome === "ok" ? { status: "ready", updatedAt: now() } : { status: "failed", error: errorCode(result) }, result.outcome === "ok");
          if (result.outcome === "ok") updated.push(...await updateInstalledOf(target));
        }
      });
      if (updated.length) onUpdated?.(updated);
      return catalog();
    },
    enable(name: string, enabled: boolean): PluginCatalogView {
      const row = requireRow(name);
      // 아직 받아 두지 않은 마켓을 켜면 받는 중으로 세워 화면이 끝날 때까지 다시 읽게 한다. 이미 받은 곳은 그대로 둔다.
      patchMarketplace(name, { enabled, ...(enabled && !row.enabled && !known()[name] ? { status: "syncing" } : {}) });
      return catalog();
    },
    async remove(name: string): Promise<PluginCatalogView> {
      const row = requireRow(name);
      if (row.preset) throw new CommodoreStoreError("preset_locked");
      await serial(async () => {
        // CLI 가 없으면 지우지 않는다 — 받아 둔 마켓플레이스와 그 플러그인이 Claude 홈에 남은 채 등록부에서만 사라지면 다시 찾을 길이 없다.
        const result = await runCli(["marketplace", "remove", name]);
        if (result.failureCode === "cli_unavailable") throw new CommodoreStoreError("cli_unavailable");
        update((registry) => ({ ...registry, marketplaces: registry.marketplaces.filter((item) => item.name !== name) }));
      });
      return catalog();
    },
    inspect,
    detail,
    icon,
    marketplaceIcon,
    /** 플러그인 단위 업데이트 — `updateOne` 을 다른 CLI 작업과 줄 세워 돈다. */
    async updatePlugin(id: string, trustedFlag: boolean, reviewedVersion?: string, reviewedRuns?: PluginCatalogEntry["runs"]): Promise<PluginUpdateResult> {
      return await serial(() => updateOne(id, trustedFlag, reviewedVersion, reviewedRuns));
    },
    /** 실제 홈에 설치된 그 플러그인들의 서버 중 사람의 인증이 필요할 수 있는 것 — OAuth 원격 서버와 `${VAR}` 키를 받는 서버. */
    authServers(ids: readonly string[]): readonly PluginAuthServer[] {
      const stored = readKeys();
      const base = options.env?.() ?? process.env;
      const found: PluginAuthServer[] = [];
      for (const { id, servers } of loadable(ids)) {
        for (const { server, name, config } of servers) {
          const keys = keyNamesOf(config);
          const missing = keys.filter((key) => !stored[id]?.[key] && !base[key]);
          const saved = keys.filter((key) => Boolean(stored[id]?.[key]));
          const unsupported = placeholdersOf(config).filter((key) => RESERVED_KEY.test(key) && !base[key]);
          if (keys.length || unsupported.length) { found.push({ pluginId: id, server, name, config, mode: "key", keys, missing, saved, unsupported }); continue; }
          // 헤더에 고정 자격이 있으면 Claude Code 는 OAuth 를 시도하지 않는다. stdio 는 로그인할 대상이 아니다.
          if (config.type === "stdio" || Object.keys(config.headers ?? {}).some((header) => header.toLowerCase() === "authorization")) continue;
          found.push({ pluginId: id, server, name, config, mode: "oauth", keys: [], missing: [], saved: [], unsupported: [] });
        }
      }
      return found;
    },
    /**
     * 키 값 — 생략하면 Fleet 목록 전체다. 모든 Claude·agy 세션 프로세스와 인증 확인 자식의 환경에 얹는다(그 CLI 가 홈 플러그인
     * 선언의 `${VAR}` 를 펼치는 기본 동작에 맡긴다). 선언이 가리키지 않는 이름과 실행 환경 이름은 싣지 않는다.
     */
    pluginEnv(ids: readonly string[] = readGlobal()): Readonly<Record<string, string>> {
      return envOf(ids);
    },
    /**
     * 세션 하나가 받는 Fleet 플러그인 몫 — 키 env 와 agy 전용 키 서버. Claude 가 키 env 를 받는 세션과 agy 가 키 서버를 받는 세션이
     * 같은 호출 하나에서 갈라지게 해 두 런타임의 적용 범위를 같게 둔다.
     */
    sessionPlugins(): FleetPluginSessionLoad {
      const ids = readGlobal();
      return { env: envOf(ids), agyMcpServers: agyKeyedServers(ids) };
    },
    /** 플러그인 키를 넣거나(`value`) 지운다(`null`). 그 플러그인 MCP 선언이 가리키는 이름만 받는다. 값은 돌려주지 않는다. */
    setKey(pluginId: string, key: string, value: string | null): void {
      const plugin = loadable([pluginId])[0];
      if (!plugin || !plugin.servers.some(({ config }) => keyNamesOf(config).includes(key))) throw new CommodoreStoreError("invalid_request");
      if (value !== null && (!value.trim() || Buffer.byteLength(value, "utf8") > MAX_PLUGIN_KEY_BYTES || /[\0\r\n]/.test(value))) throw new CommodoreStoreError("invalid_request");
      const keys = { ...readKeys() };
      const own = { ...keys[pluginId] };
      if (value === null) delete own[key]; else own[key] = value.trim();
      if (Object.keys(own).length) keys[pluginId] = own; else delete keys[pluginId];
      writeKeys(keys);
    },
  };
}

/** 플러그인 폴더의 plugin.json — 없거나 형식이 틀리면 빈 객체다. */
export function manifestOf(dir: string): Record<string, unknown> {
  const raw = readJson(path.join(dir, ".claude-plugin", "plugin.json"));
  return isRecord(raw) ? raw : {};
}

/** Claude Code 가 그 폴더 플러그인에 붙이는 이름 — plugin.json `name`, 없거나 쓸 수 없으면 설치 id 의 플러그인 몫. */
export function pluginNameOf(dir: string, fallback: string): string {
  const declared = manifestOf(dir).name;
  return typeof declared === "string" && segment.test(declared) ? declared : fallback;
}

/**
 * 플러그인의 MCP 선언 — manifest `mcpServers`(객체 또는 json 경로)와 루트 `.mcp.json`. `${CLAUDE_PLUGIN_ROOT}` 를 펼친다.
 * manifest 는 기본이 그 폴더의 plugin.json 이고, marketplace 항목과 합친 것을 넘길 수도 있다.
 */
function mcpDeclarations(dir: string, manifest: Record<string, unknown> = manifestOf(dir)): Record<string, Record<string, unknown>> {
  const servers: Record<string, Record<string, unknown>> = {};
  const absorb = (value: unknown) => {
    const table = isRecord(value) && isRecord(value.mcpServers) ? value.mcpServers : value;
    if (!isRecord(table)) return;
    for (const [name, config] of Object.entries(table)) if (isRecord(config) && segment.test(name)) servers[name] = config;
  };
  const readInside = (file: string | null) => file && staysInside(dir, file) ? readJson(file) : undefined;
  const declared = manifest.mcpServers;
  for (const item of Array.isArray(declared) ? declared : [declared]) {
    if (typeof item === "string") absorb(readInside(inside(dir, item)));
    else absorb(item);
  }
  absorb(readInside(path.join(dir, ".mcp.json")));
  const expand = (text: string) => text.replaceAll("${CLAUDE_PLUGIN_ROOT}", dir);
  const deep = (value: unknown): unknown => typeof value === "string" ? expand(value) : Array.isArray(value) ? value.map(deep) : isRecord(value) ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, deep(item)])) : value;
  return Object.fromEntries(Object.entries(servers).map(([name, config]) => [name, deep(config) as Record<string, unknown>]));
}

export interface PluginMcpServer {
  /** 플러그인 선언의 서버 키(`.mcp.json`의 이름). */
  readonly server: string;
  /** 세션이 쓰는 서버 이름(`plugin:<플러그인>:<서버>`). */
  readonly name: string;
  readonly config: ClaudeGatewayExternalMcpServer;
}

/**
 * 플러그인 폴더의 MCP 서버를 세션 선언으로. 서버 이름은 Claude Code 가 `--plugin-dir` 플러그인 서버에 붙이는
 * `plugin:<plugin.json name>:<서버>`(CLI 2.1.312 판독)다. `${CLAUDE_PLUGIN_ROOT}`를 펼치고, 동적 헤더 명령은
 * `--mcp-config`에서도 플러그인 로딩 때와 같은 루트 환경·작업 폴더로 실행되도록 감싼다. 쓸 수 없는 선언은 뺀다.
 */
export function pluginMcpServers(dir: string, pluginName: string, manifest?: Record<string, unknown>): PluginMcpServer[] {
  const servers: PluginMcpServer[] = [];
  for (const [server, config] of Object.entries(mcpDeclarations(dir, manifest))) {
    const name = `plugin:${pluginName}:${server}`;
    const converted = externalMcpServerOf(config, (helper) => pluginHeadersHelper(helper, dir));
    if (converted) servers.push({ server, name, config: converted });
  }
  return servers;
}

/**
 * Claude Code MCP 선언 하나를 세션의 외부 서버 선언으로 옮긴다. http·sse·ws 가 아니면 명령 없는 URL 은 http, 아니면 stdio 다.
 * 필드가 맞지 않는 선언은 null.
 */
export function externalMcpServerOf(config: Record<string, unknown>, wrapHeadersHelper: (command: string) => string = (command) => command): ClaudeGatewayExternalMcpServer | null {
  const type = config.type === "http" || config.type === "sse" || config.type === "ws" ? config.type : typeof config.url === "string" && config.command === undefined ? "http" : "stdio";
  if (type === "stdio") {
    if (typeof config.command !== "string") return null;
    return { type: "stdio", command: config.command, ...(Array.isArray(config.args) ? { args: config.args.map(String) } : {}), ...(isRecord(config.env) ? { env: Object.fromEntries(Object.entries(config.env).map(([key, value]) => [key, String(value)])) } : {}) };
  }
  if (typeof config.url !== "string" || !(type === "ws" ? /^wss?:\/\/\S+$/i : /^https?:\/\/\S+$/i).test(config.url)) return null;
  return { type, url: config.url, ...(isRecord(config.headers) ? { headers: Object.fromEntries(Object.entries(config.headers).map(([key, value]) => [key, String(value)])) } : {}), ...(typeof config.headersHelper === "string" ? { headersHelper: wrapHeadersHelper(config.headersHelper) } : {}) };
}

/** 원문은 셸 명령 그대로 두고 플러그인별 환경·작업 폴더만 복원한다. Console 은 이 명령을 실행하지 않는다. */
function pluginHeadersHelper(command: string, root: string): string {
  if (!command.trim()) return command;
  const quotedRoot = `'${root.replaceAll("'", "'\\''")}'`;
  return `cd ${quotedRoot} && export CLAUDE_PLUGIN_ROOT=${quotedRoot} && (\n${command}\n)`;
}

/**
 * 선언의 문자열 값에서 기본값 없는 `${VAR}` 이름. `headersHelper`는 넣지 않는다 — CLI 는 그 문자열을 펼치지 않고 셸에
 * 넘기므로(CLI 2.1.312 실측: 헬퍼 안의 지역 변수는 그대로 쓰이고, 없는 환경 변수는 빈 값이 된다) 그 안의 `${…}`는 키가 아니다.
 */
function placeholdersOf(config: ClaudeGatewayExternalMcpServer): string[] {
  const values = config.type === "stdio"
    ? [config.command, ...(config.args ?? []), ...Object.values(config.env ?? {})]
    : [config.url, ...Object.values(config.headers ?? {})];
  const names: string[] = [];
  for (const value of values) for (const match of value.matchAll(PLACEHOLDER)) {
    const name = match[1]!;
    if (match[2] === undefined && !names.includes(name)) names.push(name);
  }
  return names;
}

/** 사람이 Console 에 넣을 수 있는 키 — 실행 환경 이름은 키가 아니다. */
function keyNamesOf(config: ClaudeGatewayExternalMcpServer): string[] {
  return placeholdersOf(config).filter((name) => !RESERVED_KEY.test(name));
}
export type CommodorePlugins = ReturnType<typeof createCommodorePlugins>;
