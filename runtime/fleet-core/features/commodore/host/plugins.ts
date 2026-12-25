import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import type { OwnedProcessPort } from "@fleet-console/process";
import type { ClaudeExternalMcpServer } from "@fleet-console/agent-runtime/claude";

import type { AgentWorkspace } from "../../execution/host/agent/console-resident.js";
import { inside, staysInside } from "./contained-path.js";
import { createPluginHomes, type PluginHome } from "./plugin-homes.js";
import { CommodoreStoreError } from "./errors.js";
import { createCustomMcpStore, customMcpId, customMcpServer, customMcpSlug, customMcpView, draftCustomMcp, movesOrigin } from "./custom-mcp.js";
import {
  CUSTOM_MCP_MARKETPLACE,
  isCustomMcp,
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
  type CustomMcpInput,
  type CustomMcpSaved,
  type MarketplaceErrorCode,
  type MarketplaceSourceKind,
  type MarketplaceView,
  type PluginCatalogEntry,
  type PluginCatalogView,
  type PluginComponents,
  type PluginContents,
  type PluginDetail,
  type PluginUpdateCandidate,
  type PluginUpdatesView,
  type GlobalPluginReach,
  type GlobalPluginsView,
} from "@fleet-console/protocol/features/commodore/shared/contracts/plugins";
import { pluginIdSchema } from "./schemas/plugins.js";
import { httpUrl } from "@fleet-console/protocol/features/commodore/shared/url";

/**
 * 사령관 플러그인 등록부 — Console 데이터의 Fleet 전용 Claude 홈 하나를 소유한다.
 *
 * ```
 * <root>/registry.json   마켓플레이스 목록(기본 제공·커스텀, 켜짐·상태)과 신뢰한 플러그인 버전 — Fleet 의 진실
 * <root>/claude/          `claude plugin …` 이 쓰는 CLAUDE_CONFIG_DIR(known_marketplaces·installed_plugins·cache)
 * <root>/loaded/          marketplace.json 이 구성 요소를 선언하는(strict:false) 플러그인의 자립 사본과, 사용자 지정 MCP 서버의 플러그인 폴더
 * ```
 *
 * 받기·설치는 Claude Code CLI 에 맡긴다(github·git·URL 출처, 인증, 캐시). 사용자 `~/.claude` 는 읽지도 쓰지도 않는다.
 * 세션은 설치본에서 스킬과 MCP를 꺼내 쓴다. strict:false 플러그인은 설치본에 plugin.json 이 없어 로컬로 실으면
 * 구성 요소가 비므로(CLI 2.1.310 실측) 사본을 만들고 marketplace 항목의 구성 요소 선언을 plugin.json 으로 옮긴다.
 * Console 프로세스는 플러그인 코드를 실행하지 않는다.
 */

export interface CommodorePluginsOptions {
  /** `<consoleDataDir>/commodore-plugins`. */
  readonly root: string;
  readonly executable: () => Promise<string>;
  readonly processes?: OwnedProcessPort;
  readonly now?: () => number;
  /** 자식에게 줄 기반 환경. 생략하면 Console 프로세스 환경이다. */
  readonly env?: () => NodeJS.ProcessEnv;
  /**
   * GitHub owner 아바타를 가져오는 함수(테스트 주입용). 생략하면 고정 호스트(`github.com`·`avatars.githubusercontent.com`)에서만
   * 안전하게 읽는다.
   */
  readonly fetchAvatar?: (owner: string) => Promise<{ readonly bytes: Buffer; readonly mime: string } | null>;
  /** 이전 버전의 Fleet 설치분을 확인할 Codex·agy 계정 홈. */
  readonly listPluginHomes?: () => Promise<readonly PluginHome[]>;
}

/** 플러그인 단위 업데이트 결과 — 성공한 CLI 가 알린 이전·새 버전과 바뀐 카탈로그. */
export interface PluginUpdateResult {
  readonly outcome: "updated" | "up_to_date";
  readonly oldVersion: string;
  readonly newVersion: string;
  readonly view: PluginCatalogView;
}

/** 세션이 싣는 플러그인 하나 — 로컬 경로와, 호스트가 대신 소유할 MCP 선언. */
export interface ResolvedPlugin {
  readonly id: string;
  /** Claude Code 가 이 플러그인에 붙이는 이름(`pluginNameOf`) — 스킬 이름공간과 MCP 서버 이름의 가운데 몫. */
  readonly name: string;
  readonly path: string;
  /**
   * 서버 이름은 Claude Code 가 `--plugin-dir` 플러그인에 붙이는 `plugin:<플러그인>:<서버>` 그대로다. 값의 `${VAR}`는
   * 자리표시 그대로 두고 키는 `pluginEnv`로 자식 환경에 얹는다. Figma는 Claude가 같은 서버 이름과 설정으로 인증한다.
   */
  readonly mcpServers: Readonly<Record<string, ClaudeExternalMcpServer>>;
  /** 그 선언의 `${VAR}`에 채울, 사람이 Console 에 넣은 키. 세션 자식의 환경에만 얹는다. */
  readonly env: Readonly<Record<string, string>>;
}

/**
 * 플러그인 MCP 서버 하나의 인증 방식. `oauth`는 Fleet이 인증을 중계하는 서버와 Claude가 직접 연결하는 원격 서버,
 * `key`는 선언이 `${VAR}`로 사람의 키를 받는 서버다. 헤더에 고정 자격이 있거나 키 없는 stdio 는 목록에 없다.
 */
export interface PluginAuthServer {
  readonly pluginId: string;
  /** 플러그인 선언의 서버 키(`.mcp.json`의 이름) — 화면이 쓰는 이름. */
  readonly server: string;
  /** 세션이 쓰는 서버 이름(`plugin:<플러그인>:<서버>`). */
  readonly name: string;
  readonly config: ClaudeExternalMcpServer;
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
  /** 설치 이름으로 전환하기 직전의 스킬 이름공간. CLI가 옛 캐시를 지워도 이전 명령을 받는다. */
  readonly legacySkillNamespaces?: Readonly<Record<string, string>>;
  /** 마켓 갱신 때 확인한 설치 플러그인의 출처 커밋. 목록 읽기는 네트워크 대신 이 스냅샷을 쓴다. */
  readonly revisions?: Readonly<Record<string, { readonly source: string; readonly sha: string }>>;
}

interface Registry {
  readonly version: 1;
  readonly marketplaces: readonly RegistryMarketplace[];
  /** 실행 명령이 있는 플러그인을 사람이 신뢰한 버전. 버전이 바뀌면 다시 묻는다. */
  readonly trusted: Readonly<Record<string, string>>;
}

type GlobalRecord = GlobalPluginsView;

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
/**
 * `loaded/` 사본 형식 표식(`.claude-plugin/` 안). 표식이 이 값이 아닌 사본은 다시 만든다 — 상대 링크를 절대 링크로 바꿔 복사하던
 * 이전 사본(agy 가 "points outside"로 거부한다)이 다음 읽기에서 고쳐지게.
 */
const LOADED_COPY_MARKER = ".fleet-loaded-copy";
const LOADED_COPY_FORMAT = "2";
const KEYS_FILE = "keys.json";
const MARKETPLACE_REFRESH_MS = 24 * 60 * 60_000;
/**
 * 기본 켜짐을 한 번 정했다는 표시. registry 의 version 이 아니다.
 * 옛 빌드는 registry.json 을 `{ version, marketplaces, trusted }` 로만 다시 쓰지만 이 파일은 건드리지 않는다.
 */
const PRESET_ACTIVATION_FILE = "preset-activation.json";
/** 실패한 마켓플레이스를 배경에서 다시 받기까지의 간격. 「갱신」 단추는 이 간격과 무관하게 바로 받는다. */
const MARKETPLACE_RETRY_MS = 10 * 60_000;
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

const readText = (file: string): string => {
  try { return fs.readFileSync(file, "utf8"); } catch { return ""; }
};
const readJson = (file: string): unknown => {
  try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return undefined; }
};
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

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
  const home = path.join(options.root, "claude");
  const loadedRoot = path.join(options.root, "loaded");
  const avatarCacheDir = path.join(options.root, AVATAR_CACHE_DIR);
  const registryFile = path.join(options.root, "registry.json");
  const customMcp = createCustomMcpStore(options.root);
  const fetchAvatar = options.fetchAvatar ?? fetchGitHubOwnerAvatar;
  const avatarInflight = new Map<string, Promise<{ readonly bytes: Buffer; readonly mime: string } | null>>();
  const avatarFailedAt = new Map<string, number>();
  let avatarActive = 0;
  const avatarWaiters: (() => void)[] = [];
  let queue: Promise<unknown> = Promise.resolve();
  let ensuring: Promise<void> | null = null;
  /** 확인 없이 올리려다 신뢰가 필요해 멈춘 버전 — 외부 출처는 받아 봐야 실행 명령을 안다. */
  const reviewVersions = new Map<string, string>();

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

  const readRegistry = (): Registry => readPluginRegistry(registryFile);
  const writeRegistry = (registry: Registry): void => {
    fs.mkdirSync(options.root, { recursive: true });
    const tmp = `${registryFile}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify(registry, null, 2)}\n`, { mode: 0o600 });
    fs.renameSync(tmp, registryFile);
  };
  const update = (change: (registry: Registry) => Registry): Registry => { const next = change(readRegistry()); writeRegistry(next); return next; };
  /**
   * 전역 설치 목록 — 모든 사령관 세션이 싣는다. 목표 세션은 `objectiveExcluded` 에, 제독은
   * `admiralExcluded` 에 없는 것만 싣는다.
   * registry.json 과 같은 방식(임시 파일 + rename, mode 0600)으로 쓰고, 파일이 없거나 형식이 틀리면 빈 목록으로 읽는다.
   * `plugins` 의 순서와 내용은 토글을 저장할 때 바꾸지 않는다. 뺀 목록이 없으면 필드를 쓰지 않아 옛 파일과 같다.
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
  const readGlobalRecord = (): GlobalRecord => {
    const raw = readJson(globalFile);
    if (!isRecord(raw) || raw.version !== 1) return { plugins: [], objectiveExcluded: [], admiralExcluded: [] };
    const plugins = readIdList(raw.plugins, MAX_GLOBAL_PLUGINS);
    const allowed = new Set(plugins);
    const excluded = (value: unknown) => readIdList(value, MAX_GLOBAL_PLUGINS).filter((id) => allowed.has(id));
    return { plugins, objectiveExcluded: excluded(raw.objectiveExcluded), admiralExcluded: excluded(raw.admiralExcluded) };
  };
  const writeGlobal = (record: GlobalRecord): void => {
    const allowed = new Set(record.plugins);
    const objectiveExcluded = record.objectiveExcluded.filter((id) => allowed.has(id));
    const admiralExcluded = record.admiralExcluded.filter((id) => allowed.has(id));
    const body = {
      version: 1, plugins: record.plugins,
      ...(objectiveExcluded.length ? { objectiveExcluded } : {}),
      ...(admiralExcluded.length ? { admiralExcluded } : {}),
    };
    fs.mkdirSync(options.root, { recursive: true });
    const tmp = `${globalFile}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify(body, null, 2)}\n`, { mode: 0o600 });
    fs.renameSync(tmp, globalFile);
  };
  /** 꺼 둔 사용자 지정 MCP 서버를 뺀 목록 — 세션·인증·언급이 보는 전역 목록이다. 끈 서버의 자리와 토글은 파일에 남는다. */
  const activeOf = (ids: readonly string[]): readonly string[] => {
    const off = new Set(customMcp.list().filter((server) => !server.enabled).map((server) => customMcpId(server.slug)));
    return off.size ? ids.filter((id) => !off.has(id)) : ids;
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
  /** 전역 설치 플러그인이 가리키는 마켓플레이스 이름. 형식이 아닌 값은 건너뛴다. */
  const selectedMarketplaceNames = (): ReadonlySet<string> => {
    const names = new Set<string>();
    for (const id of readGlobalRecord().plugins) {
      if (!pluginIdSchema.safeParse(id).success) continue;
      names.add(splitPluginId(id).marketplace);
    }
    return names;
  };
  /** 전역 설치 플러그인이 가리키는 기본 제공 이름. 형식이 아닌 값과 기본 제공이 아닌 마켓은 설치로 치지 않는다. */
  const selectedPresetNames = (): ReadonlySet<string> => {
    const names = new Set<string>();
    for (const marketplace of selectedMarketplaceNames()) {
      if (PRESET_MARKETPLACES.some((preset) => preset.name === marketplace)) names.add(marketplace);
    }
    return names;
  };
  /**
   * 기본 제공에서 빠진 옛 행을 정리한다. 전역 설치가 쓰지 않으면 등록부에서 걷고,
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
   * 이미 있는 기본 제공 행의 켜짐을 한 번만 맞춘다. 기본으로 꺼 둘 마켓은, 어느 사령관이든 그 마켓 플러그인을 골랐으면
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

  const runCli = async (args: readonly string[]): Promise<CliResult> => {
    // Claude Code CLI 를 찾지 못한 것도 CLI 실패 하나로 돌려준다 — 던지면 받는 중(syncing)으로 적어 둔 상태가 그대로 남고,
    // 화면은 받는 중인 동안 2초마다 목록을 다시 읽으며 그때마다 기본 제공 받기를 또 시도한다.
    let command: string;
    try { command = await options.executable(); } catch { return { outcome: "failed", failureCode: "cli_unavailable" }; }
    fs.mkdirSync(home, { recursive: true });
    const env: NodeJS.ProcessEnv = { ...(options.env?.() ?? process.env), CLAUDE_CONFIG_DIR: home, GIT_TERMINAL_PROMPT: "0" };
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

  const known = (): Record<string, { readonly installLocation?: string }> => {
    const raw = readJson(path.join(home, "plugins", "known_marketplaces.json"));
    return isRecord(raw) ? raw as Record<string, { readonly installLocation?: string }> : {};
  };
  type InstallRecord = { readonly installPath?: string; readonly version?: string; readonly gitCommitSha?: string };
  /** CLI 가 쓴 설치 기록 그대로. 업데이트가 새 설치본을 판단할 때만 직접 읽는다. */
  const installedRaw = (): Record<string, readonly InstallRecord[]> => {
    const raw = readJson(path.join(home, "plugins", "installed_plugins.json"));
    return isRecord(raw) && isRecord(raw.plugins) ? raw.plugins as Record<string, readonly InstallRecord[]> : {};
  };
  /**
   * 업데이트 중인 플러그인의 업데이트 전 기록. CLI 는 끝나기 전에 설치 기록을 바꾸므로, 신뢰 판단이 끝날 때까지
   * 세션·카탈로그는 이 기록으로 읽는다 — 그 사이 열리는 세션이 확인 안 된 새 버전을 싣지 않는다.
   */
  const pinned = new Map<string, readonly InstallRecord[] | undefined>();
  const installed = (): Record<string, readonly InstallRecord[]> => {
    const rows = installedRaw();
    if (!pinned.size) return rows;
    const view: Record<string, readonly InstallRecord[]> = { ...rows };
    for (const [id, record] of pinned) { if (record) view[id] = record; else delete view[id]; }
    return view;
  };
  /** 업데이트 전 설치 기록 스냅샷 — 신뢰 없는 새 버전을 되돌릴 때 그대로 쓴다. */
  const snapshotInstalled = (id: string): unknown[] | undefined => {
    const raw = readJson(path.join(home, "plugins", "installed_plugins.json"));
    if (!isRecord(raw) || !isRecord(raw.plugins) || !Array.isArray(raw.plugins[id])) return undefined;
    return JSON.parse(JSON.stringify(raw.plugins[id])) as unknown[];
  };
  /** 설치 기록을 스냅샷으로 되돌린다 — 캐시에 남은 이전 버전 폴더가 다시 설치본이 된다. */
  const restoreInstalled = (id: string, snapshot: unknown[] | undefined): void => {
    const file = path.join(home, "plugins", "installed_plugins.json");
    const raw = readJson(file);
    if (!isRecord(raw) || !isRecord(raw.plugins)) return;
    const plugins = { ...(raw.plugins as Record<string, unknown>) };
    if (snapshot === undefined) delete plugins[id];
    else plugins[id] = snapshot;
    let mode: number | undefined;
    try { mode = fs.statSync(file).mode; } catch { mode = undefined; }
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    if (mode === undefined) fs.writeFileSync(tmp, `${JSON.stringify({ ...raw, plugins }, null, 2)}\n`);
    else fs.writeFileSync(tmp, `${JSON.stringify({ ...raw, plugins }, null, 2)}\n`, { mode });
    fs.renameSync(tmp, file);
  };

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
    // 표시 값은 그 서버의 plugin.json 이 가진다.
    if (marketplace === CUSTOM_MCP_MARKETPLACE) return customMcp.find(plugin) ? { name: plugin } : undefined;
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
   * 세션이 실을 디렉터리. 설치본에 plugin.json 이 있거나 marketplace 항목이 strict 이면 설치본 그대로다.
   * strict:false 이면 설치본을 `loaded/` 로 복사하고 항목의 구성 요소 선언을 plugin.json 으로 쓴다.
   */
  const loadDirOf = (id: string, install: InstallRecord | undefined = installed()[id]?.[0]): string | null => {
    if (isCustomMcp(id)) return customMcp.dirOf(splitPluginId(id).plugin);
    if (!install?.installPath || !fs.existsSync(install.installPath)) return null;
    const entry = entryOf(id);
    const ownManifest = fs.existsSync(path.join(install.installPath, ".claude-plugin", "plugin.json"));
    if (ownManifest || entry?.strict !== false) return install.installPath;
    const { plugin, marketplace } = splitPluginId(id);
    const target = path.join(loadedRoot, marketplace, plugin, path.basename(install.installPath));
    if (fs.existsSync(path.join(target, ".claude-plugin", "plugin.json")) && readText(path.join(target, ".claude-plugin", LOADED_COPY_MARKER)) === LOADED_COPY_FORMAT) return target;
    fs.rmSync(path.join(loadedRoot, marketplace, plugin), { recursive: true, force: true });
    fs.mkdirSync(path.dirname(target), { recursive: true });
    // 링크는 쓰인 그대로 옮긴다 — 상대 링크가 원본 캐시를 가리키는 절대 링크로 바뀌면 사본 밖을 가리키게 된다.
    fs.cpSync(install.installPath, target, { recursive: true, dereference: false, verbatimSymlinks: true, filter: (source) => path.basename(source) !== ".in_use" });
    const manifest: Record<string, unknown> = { name: plugin };
    if (typeof entry.version === "string") manifest.version = entry.version;
    if (typeof entry.description === "string") manifest.description = entry.description;
    for (const key of COMPONENT_KEYS) if (entry[key] !== undefined) manifest[key] = entry[key];
    const metaDir = path.join(target, ".claude-plugin");
    if (fs.lstatSync(metaDir, { throwIfNoEntry: false })?.isSymbolicLink()) fs.unlinkSync(metaDir);
    fs.mkdirSync(metaDir, { recursive: true });
    fs.rmSync(path.join(metaDir, "marketplace.json"), { force: true });
    fs.writeFileSync(path.join(metaDir, "plugin.json"), `${JSON.stringify(manifest, null, 2)}\n`, { flag: "wx" });
    fs.writeFileSync(path.join(metaDir, LOADED_COPY_MARKER), LOADED_COPY_FORMAT);
    return target;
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

  const hookCommands = (dir: string): string[][] => {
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
    const declared = manifestOf(dir).hooks;
    for (const item of Array.isArray(declared) ? declared : [declared]) {
      if (typeof item === "string") absorb(readInside(inside(dir, item)));
      else absorb(item);
    }
    absorb(readInside(path.join(dir, "hooks", "hooks.json")));
    return commands;
  };

  const describe = (id: string, dir: string): Pick<PluginCatalogEntry, "components" | "runs" | "version"> => {
    const manifest = manifestOf(dir);
    const hooks = hookCommands(dir);
    const mcp = mcpDeclarations(dir);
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
    const version = typeof manifest.version === "string" ? manifest.version : installed()[id]?.[0]?.version;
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
  const contentsOf = (dir: string): PluginContents => {
    const manifest = manifestOf(dir);
    const events: string[] = [];
    for (const [event] of hookCommands(dir)) {
      if (!event || events.includes(event) || events.length >= MAX_PLUGIN_PARTS) continue;
      events.push(event.slice(0, 120));
    }
    return {
      skills: partNames(dir, declaredDirs(dir, manifest.skills, "skills"), (_name, full) => fs.existsSync(path.join(full, "SKILL.md"))),
      commands: partNames(dir, declaredDirs(dir, manifest.commands, "commands"), (name) => name.endsWith(".md")),
      agents: partNames(dir, declaredDirs(dir, manifest.agents, "agents"), (name) => name.endsWith(".md")),
      hooks: events,
      mcp: Object.keys(mcpDeclarations(dir)).slice(0, MAX_PLUGIN_PARTS),
    };
  };
  /** 표시에 쓸 폴더 — 받은 것은 설치본, 아니면 마켓플레이스 안의 상대 경로 폴더. */
  const displayDirOf = (id: string, document: MarketplaceDocument, entry: MarketplaceEntry, installs: ReturnType<typeof installed>): string | null =>
    (installs[id] || isCustomMcp(id) ? loadDirOf(id) : null) ?? bundledDirOf(document, entry);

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
    const installedSha = installs[id]?.[0]?.gitCommitSha;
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
    for (const server of customMcp.list()) {
      const id = customMcpId(server.slug);
      const dir = loadDirOf(id);
      if (dir) plugins.push({ id, name: server.slug, marketplace: CUSTOM_MCP_MARKETPLACE, ...display({ name: server.slug }, dir), ...describe(id, dir), custom: customMcpView(server) });
    }
    const order = new Map<string, number>(PRESET_MARKETPLACES.map((preset, index) => [preset.name, index]));
    const marketplaces = [...registry.marketplaces].sort((a, b) => (a.preset === b.preset ? (order.get(a.name) ?? 0) - (order.get(b.name) ?? 0) : a.preset ? -1 : 1)).map(view);
    return { marketplaces, plugins };
  };

  /**
   * 플러그인 단위 업데이트 — `claude plugin update <id> --json` 으로 올린다. `-y`·`--accept-command` 는 쓰지 않는다.
   * 같은 플러그인의 동시 요청은 직렬로 줄 세운다. 실패하면 설치본은 그대로다(CLI 가 그렇게 남긴다).
   *
   * 신뢰(기준 6): 새 버전에 실행 명령이 있고 그 버전을 신뢰한 적이 없으면, 사람이 확인하기 전에 새 버전이 어떤 세션에도
   * 실리지 않게 거절한다(`trust_required`, details `{ version, runs }`). 상대 경로 출처는 업데이트 전에 번들 폴더로
   * 판단하므로 CLI 를 부르기 전에 거절한다. 미리 읽을 수 없으면(외부 출처·커밋도 확인하지 못한 상대 플러그인) 업데이트 뒤 새
   * 설치본으로 판단하고, 신뢰가 없으면 설치 기록을 이전 버전(캐시에 남아 있음)으로 되돌린 뒤 같은 거절을 낸다.
   * `trusted` 로 다시 오면 `trusted[id] = 새 버전` 을 기록하고 진행한다.
   */
  const updateOne = async (id: string, trustedFlag: boolean, reviewedVersion?: string, reviewedRuns?: PluginCatalogEntry["runs"]): Promise<PluginUpdateResult> => {
    const { marketplace } = splitPluginId(id);
    const row = requireRow(marketplace);
    if (!row.enabled) throw new CommodoreStoreError("disabled");
    const entry = entryOf(id);
    if (!entry) throw new CommodoreStoreError("plugin_not_found");
    // 신뢰는 사람이 본 그 버전과 그 명령에만 준다 — 확인한 뒤 출처가 바뀌었으면 받은 것으로 다시 묻는다.
    const approves = (version: string, runs: PluginCatalogEntry["runs"]) =>
      trustedFlag && reviewedVersion === version && JSON.stringify(reviewedRuns ?? null) === JSON.stringify(runs ?? []);
    const installs = installed();
    const before = installs[id]?.[0];
    const beforeDir = loadDirOf(id);
    const beforeDescribed = beforeDir ? describe(id, beforeDir) : undefined;
    const beforeVersion = beforeDescribed?.version ?? before?.version;
    const beforeRuns = JSON.stringify(beforeDescribed?.runs ?? []);
    // 상대 출처는 업데이트 전에 번들 폴더로 새 버전·실행 명령을 안다 — 신뢰 없으면 CLI 를 부르기 전에 거절한다.
    const document = documentOf(row.name);
    const bundled = bundledDirOf(document, entry);
    const candidate = bundled ? bundledVersion(id, document, entry, bundled) : undefined;
    const preRuns = bundled ? describe(id, bundled).runs ?? [] : [];
    if (bundled && candidate && beforeVersion && candidate !== beforeVersion && preRuns.length > 0 && readRegistry().trusted[id] !== candidate) {
      if (!approves(candidate, preRuns)) throw new CommodoreStoreError("trust_required", undefined, { version: candidate, runs: preRuns });
      update((registry) => ({ ...registry, trusted: { ...registry.trusted, [id]: candidate } }));
    }
    // 처음 교체하는 설치본의 이름만 남긴다. 이후 버전 번호는 명령으로 공개하지 않는다.
    if (beforeDir && pluginInstallOf(beforeDir)?.id === id && !fs.existsSync(path.join(beforeDir, ".claude-plugin", "plugin.json"))) {
      const previous = path.basename(beforeDir);
      const plugin = splitPluginId(id).plugin;
      if (segment.test(previous) && !Object.hasOwn(row.legacySkillNamespaces ?? {}, plugin)) {
        patchMarketplace(marketplace, { legacySkillNamespaces: { ...row.legacySkillNamespaces, [plugin]: previous } });
      }
    }
    const snapshot = snapshotInstalled(id);
    pinned.set(id, installedRaw()[id]);
    try {
      const result = await runCli(["update", id]);
      if (result.outcome !== "ok") {
        // CLI 가 명령 확인을 요구하면 신뢰 확인으로 돌려준다.
        if (result.failureCode === "trust_required" || result.failureCode === "confirmation_required" || result.failureCode === "accept_command" || result.failureCode === "command_confirmation" || /--accept-command/i.test(result.message ?? "")) {
          const version = candidate ?? (typeof result.newVersion === "string" && result.newVersion ? result.newVersion : undefined) ?? beforeVersion;
          throw new CommodoreStoreError("trust_required", undefined, { ...(version ? { version } : {}), runs: preRuns });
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
      const afterInstall = installedRaw()[id]?.[0];
      const moved = afterInstall?.installPath !== before?.installPath || afterInstall?.gitCommitSha !== before?.gitCommitSha;
      if (!moved && (result.updateOutcome === "up_to_date" || oldVersion === newVersion)) {
        pinned.delete(id);
        return { outcome: "up_to_date" as const, oldVersion, newVersion, view: catalog() };
      }
      // 새 설치본으로 신뢰를 판단한다(미리 읽은 상대 출처도 실제로 받은 것을 다시 본다).
      const afterDir = loadDirOf(id, afterInstall);
      if (!afterDir) throw new CommodoreStoreError("update_failed");
      const after = describe(id, afterDir);
      const key = text(manifestOf(afterDir).version, 128) ?? afterInstall?.version ?? newVersion;
      const runs = after.runs ?? [];
      // 신뢰는 실행 명령에 대한 것이다 — 표시 버전이 같아 기록이 맞아도, 바뀐 설치본의 명령이 달라졌으면 다시 묻는다.
      const commandsChanged = moved && JSON.stringify(runs) !== beforeRuns;
      if (runs.length > 0 && (readRegistry().trusted[id] !== key || commandsChanged)) {
        if (!approves(key, runs)) {
          restoreInstalled(id, snapshot);
          throw new CommodoreStoreError("trust_required", undefined, { version: key, runs });
        }
        update((registry) => ({ ...registry, trusted: { ...registry.trusted, [id]: key } }));
      }
      // 카탈로그는 고정을 푼 뒤에 읽어야 새 버전이 보인다.
      pinned.delete(id);
      return { outcome: "updated" as const, oldVersion, newVersion, view: catalog() };
    } finally {
      pinned.delete(id);
    }
  };
  /**
   * 마켓 갱신 뒤 그 마켓의 설치본 중 새 버전 후보가 보이는 것을 차례로 올린다. 사람의 확인 없이 도므로 신뢰는 주지 않는다 —
   * 새 버전에 신뢰하지 않은 실행 명령이 있으면 `updateOne` 이 거절·되돌리고 이전 버전에 머문다(개별 업데이트로 확인 후 올린다).
   * 하나의 실패가 갱신이나 다른 플러그인을 막지 않는다. 올린 플러그인 id 를 돌려준다.
   */
  const updateInstalledOf = async (name: string): Promise<string[]> => {
    const updated: string[] = [];
    const candidates = catalog().plugins.filter((plugin) => plugin.marketplace === name && plugin.latestVersion);
    for (const plugin of candidates) {
      try {
        const result = await updateOne(plugin.id, false);
        if (result.outcome === "updated") updated.push(plugin.id);
      } catch (error) {
        // 신뢰 필요·출처 없음 등은 그 플러그인만 건너뛴다 — 후보 표시가 남아 개별로 올릴 수 있다.
        if (error instanceof CommodoreStoreError && error.code === "trust_required") reviewVersions.set(plugin.id, plugin.latestVersion!);
      }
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
    // 직접 추가한 MCP 서버의 자리다 — 같은 이름의 마켓플레이스는 그 서버들과 id 가 겹친다.
    if (name.toLowerCase() === CUSTOM_MCP_MARKETPLACE) {
      await runCli(["marketplace", "remove", name]).catch(() => undefined);
      throw new CommodoreStoreError("name_taken");
    }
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

  /** 배경에서 다시 받을 때가 됐는가. 실패한 곳은 재시도 간격을 지키고, 한 번도 받지 못한 직접 추가 마켓은 「갱신」에 맡긴다. */
  const refreshDue = (row: RegistryMarketplace): boolean => {
    if (!row.enabled) return false;
    const fetched = Boolean(known()[row.name]);
    if (!fetched && !row.preset) return false;
    if (row.status === "syncing") return true;
    if (row.attemptedAt && now() - row.attemptedAt < MARKETPLACE_RETRY_MS && (!row.updatedAt || row.updatedAt < row.attemptedAt)) return false;
    return !(row.status === "ready" && row.updatedAt && now() - row.updatedAt < MARKETPLACE_REFRESH_MS && fetched);
  };
  /**
   * 켜진 기본 제공을 등록하고, 켜진 마켓플레이스 중 하루 지난 것은 새로 받는다. 꺼진 곳은 배경에서 받지 않는다 — 켜거나 「갱신」할 때 받는다.
   * 설치본은 올리지 않는다. 실패는 그 행의 상태로 남는다.
   */
  const ensureMarketplaces = (): Promise<void> => ensuring ??= serial(async () => {
    try {
      for (const preset of PRESET_MARKETPLACES) {
        const row = readRegistry().marketplaces.find((item) => item.name === preset.name);
        // 꺼진 곳은 받지 않으므로 받는 중으로 남은 표시(켰다가 바로 끈 경우 등)를 걷는다 — 남겨 두면 화면이 끝없이 다시 읽는다.
        if (row && !row.enabled) { if (row.status === "syncing") patchMarketplace(preset.name, { status: "ready" }); continue; }
        if (!row) update((registry) => ({ ...registry, marketplaces: [...registry.marketplaces, { name: preset.name, kind: "github", locator: preset.repo, preset: true, enabled: preset.enabled, status: preset.enabled ? "syncing" : "ready" }] }));
      }
      for (const { name } of readRegistry().marketplaces) {
        // 앞의 것을 받는 동안 꺼지거나 지워졌을 수 있다.
        const row = readRegistry().marketplaces.find((item) => item.name === name);
        if (!row || !refreshDue(row)) continue;
        patchMarketplace(name, { status: "syncing", attemptedAt: now() });
        if (known()[name]) {
          const result = await runCli(["marketplace", "update", name]);
          if (result.outcome === "ok") await refreshRevisions(name);
          // CLI 가 없으면 실패로 남긴다 — 받아 둔 이전 목록은 실패여도 그대로 보인다.
          const unavailable = result.failureCode === "cli_unavailable";
          patchMarketplace(name, result.outcome === "ok" ? { status: "ready", updatedAt: now() } : { status: known()[name] && !unavailable ? "ready" : "failed", ...(result.outcome === "ok" ? {} : { error: errorCode(result) }) }, result.outcome === "ok");
        } else {
          const preset = PRESET_MARKETPLACES.find((item) => item.name === name);
          if (preset) await fetchMarketplace({ kind: "github", locator: preset.repo, cliSource: preset.repo }, true, name).catch(() => undefined);
        }
      }
    } finally { ensuring = null; }
  });

  const requireRow = (name: string): RegistryMarketplace => {
    const row = readRegistry().marketplaces.find((item) => item.name === name);
    if (!row) throw new CommodoreStoreError("not_found");
    return row;
  };

  /** 받아 두고(Fleet 홈에 설치) 구성 요소와 실행 명령을 채운 항목. 꺼진 마켓플레이스는 거절한다. */
  const inspect = (id: string): Promise<PluginCatalogEntry> => serial(async () => {
    const { plugin, marketplace } = splitPluginId(id);
    const row = requireRow(marketplace);
    if (!row.enabled) throw new CommodoreStoreError("disabled");
    const entry = entryOf(id);
    if (!entry) throw new CommodoreStoreError("plugin_not_found");
    if (!installed()[id] || !loadDirOf(id)) {
      const result = await runCli(["install", id]);
      if (result.outcome !== "ok") throw new CommodoreStoreError(result.failureCode === "cli_unavailable" ? "cli_unavailable" : "install_failed");
    }
    const dir = loadDirOf(id);
    if (!dir) throw new CommodoreStoreError("install_failed");
    return { id, name: plugin, marketplace, ...display(entry, dir), ...describe(id, dir) };
  });

  /**
   * 상세. 받은 설치본이나 마켓 안 상대 경로 폴더가 있으면 그대로 읽고, 없으면 inspect 와 같이 Fleet 홈에 받은 뒤 읽는다.
   * README·구성 이름은 그 폴더 안에서만. 플러그인 코드는 실행하지 않는다.
   */
  const detail = (id: string): Promise<PluginDetail> => serial(async () => {
    const { plugin, marketplace } = splitPluginId(id);
    if (!isCustomMcp(id) && !requireRow(marketplace).enabled) throw new CommodoreStoreError("disabled");
    const entry = entryOf(id);
    if (!entry) throw new CommodoreStoreError("plugin_not_found");
    let dir = displayDirOf(id, documentOf(marketplace), entry, installed());
    if (!dir) {
      const result = await runCli(["install", id]);
      if (result.outcome !== "ok") throw new CommodoreStoreError(result.failureCode === "cli_unavailable" ? "cli_unavailable" : "install_failed");
      dir = loadDirOf(id);
      if (!dir) throw new CommodoreStoreError("install_failed");
    }
    const described = describe(id, dir);
    const version = described.version ?? (typeof entry.version === "string" ? entry.version : undefined);
    const readme = readmeOf(dir, [manifestOf(dir).readme, entry.readme]);
    return {
      id, name: plugin, marketplace, ...display(entry, dir, MAX_PLUGIN_DETAIL_DESCRIPTION), ...described,
      ...(version ? { version } : {}), contents: contentsOf(dir),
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
   * 사령관마다가 아니라 플러그인마다 하나다 — OAuth 토큰도 Claude Code 보안 저장소에 서버마다 하나다.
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

  /** 세션에 실을 수 있는 플러그인과 그 MCP 서버(`pluginMcpServers`). */
  const loadable = (all: readonly string[]) => {
    const ids = activeOf(all);
    const found: { readonly id: string; readonly dir: string; readonly name: string; readonly servers: readonly PluginMcpServer[] }[] = [];
    for (const id of ids) {
      let dir: string | null = null;
      try { dir = loadDirOf(id); } catch (error) { console.warn(`[commodore] plugin ${id} unavailable: ${error instanceof Error ? error.message : String(error)}`); }
      if (!dir) continue;
      const name = pluginNameOf(dir, splitPluginId(id).plugin);
      found.push({ id, dir, name, servers: pluginMcpServers(dir, name) });
    }
    return found;
  };

  const resolve = (ids: readonly string[]): readonly ResolvedPlugin[] => {
    const stored = readKeys();
    return loadable(ids).map(({ id, dir, name, servers }) => {
      const env: Record<string, string> = {};
      for (const { config } of servers) for (const key of keyNamesOf(config)) { const value = stored[id]?.[key]; if (value) env[key] = value; }
      return { id, name, path: dir, mcpServers: Object.fromEntries(servers.map((server) => [server.name, server.config])), env };
    });
  };

  /**
   * 기존 Codex·agy 홈의 Fleet 설치분 안전 이전·복원 및 중복 보고(`plugin-homes.ts`).
   * 플러그인은 이제 `commodore-plugins`에서 세션마다 주입하므로 설치·제거·갱신 시 계정 홈에 복사·등록하지 않는다.
   */
  const homes = createPluginHomes({
    managed: () => resolve(readGlobalRecord().plugins).map(({ id, name, path: dir }) => ({ id, name, path: dir })),
    listPluginHomes: options.listPluginHomes ?? (async () => []),
    mcpServersOf: (dir, name, manifest) => pluginMcpServers(dir, name, manifest),
    ...(options.env ? { env: options.env } : {}),
  });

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
      void ensureMarketplaces();
      return catalog();
    },
    /**
     * 전역 설치한 플러그인의 새 버전 — 화면이 떠 있는 동안 되풀이해 읽으므로 설치한 것만 본다. 때가 된 마켓플레이스는 배경에서
     * 다시 받는다. 설치한 것이 없으면 네트워크도 부르지 않는다.
     */
    updates(): PluginUpdatesView {
      const ids = readGlobalRecord().plugins;
      if (ids.length === 0) return { checking: false, updates: [] };
      const registry = readRegistry();
      if (registry.marketplaces.some(refreshDue)) void ensureMarketplaces();
      const installs = installed();
      const updates: PluginUpdateCandidate[] = [];
      for (const id of ids) {
        const { marketplace } = splitPluginId(id);
        const entry = registry.marketplaces.some((row) => row.name === marketplace && row.enabled) ? entryOf(id) : undefined;
        if (!entry || !installs[id]) continue;
        const document = documentOf(marketplace);
        const dir = displayDirOf(id, document, entry, installs);
        if (!dir) continue;
        const latest = latestOf(id, entry, document, describe(id, dir).version, installs, registry.trusted);
        if (!latest.latestVersion) continue;
        const review = Boolean(latest.latestRuns?.length) || reviewVersions.get(id) === latest.latestVersion;
        updates.push({ id, name: display(entry, dir).displayName ?? entry.name, version: latest.latestVersion, ...(review ? { review: true as const } : {}) });
      }
      return { checking: ensuring !== null, updates };
    },
    /** 전역 설치 목록 — 파일이 없거나 형식이 틀리면 빈 목록이다. 꺼 둔 사용자 지정 MCP 서버는 없다. */
    listGlobal(): readonly string[] {
      return activeOf(readGlobalRecord().plugins);
    },
    /** 목표 세션에서 뺀 전역 id. 필드가 없으면 빈 목록(모두 함께 싣기)이다. */
    listGlobalExcluded(): readonly string[] {
      return readGlobalRecord().objectiveExcluded;
    },
    /** 제독 세션에서 뺀 전역 id. 필드가 없으면 빈 목록(모두 싣기)이다. */
    listAdmiralExcluded(): readonly string[] {
      return readGlobalRecord().admiralExcluded;
    },
    /**
     * 전역 설치·제거 — 목록이 그대로면 쓰지 않고 `changed: false` 로 돌려준다(세션을 헛되이 교체하지 않는다).
     * 상한을 넘기는 추가는 `limit` 로 거절한다. 받는 것(CLI 설치)은 라우트가 `prepareInstall` 로 먼저 한다.
     * 뺀 목록은 그대로 두되, 제거된 id만 떨어뜨린다.
     */
    setGlobal(pluginId: string, installed: boolean): { readonly plugins: readonly string[]; readonly changed: boolean } {
      const current = readGlobalRecord();
      const next = installed
        ? (current.plugins.includes(pluginId) ? current.plugins : [...current.plugins, pluginId])
        : (current.plugins.includes(pluginId) ? current.plugins.filter((id) => id !== pluginId) : current.plugins);
      if (next === current.plugins) return { plugins: activeOf(current.plugins), changed: false };
      if (next.length > MAX_GLOBAL_PLUGINS) throw new CommodoreStoreError("limit");
      writeGlobal({ ...current, plugins: next });
      return { plugins: activeOf(next), changed: true };
    },
    /**
     * 사용자 지정 MCP 서버를 추가하거나(`pluginId` 없음) 고친다. 명령으로 여는 서버는 그 명령을 신뢰한 적이 없으면 저장하지 않고
     * trust_required 로 거절한다 — 추가하는 사람이 곧 신뢰하는 사람이고, 관문은 플러그인 설치와 같다.
     */
    saveCustom(input: CustomMcpInput, trusted: boolean, pluginId?: string): CustomMcpSaved {
      const servers = customMcp.list();
      const before = pluginId === undefined ? undefined : isCustomMcp(pluginId) ? customMcp.find(splitPluginId(pluginId).plugin) : undefined;
      if (pluginId !== undefined && !before) throw new CommodoreStoreError("plugin_not_found");
      const record = readGlobalRecord();
      if (!before && record.plugins.length >= MAX_GLOBAL_PLUGINS) throw new CommodoreStoreError("limit");
      if (servers.some((server) => server.slug !== before?.slug && server.name.toLowerCase() === input.name.toLowerCase())) throw new CommodoreStoreError("custom_name_taken");
      // 같은 이름의 플러그인이 있으면 세션이 먼저 고른 쪽만 싣는다 — 새 서버가 말없이 빠지지 않게 비킨다.
      const slug = before?.slug ?? customMcpSlug(input.name, new Set([...servers.map((server) => server.slug), ...loadable(record.plugins).map((plugin) => plugin.name.toLowerCase())]));
      const id = customMcpId(slug);
      const draft = draftCustomMcp(slug, input.connection);
      const keys = { ...readKeys() };
      const stored = movesOrigin(before?.config, draft.config) ? {} : keys[id] ?? {};
      if (draft.kept.some((key) => !stored[key])) throw new CommodoreStoreError("custom_value_required");
      const next = customMcpServer(slug, input, draft.config, before?.enabled ?? true);
      if (draft.config.type === "stdio") {
        const { command, args = [] } = draft.config;
        const approved = JSON.stringify([command, ...args]);
        if (readRegistry().trusted[id] !== approved) {
          if (!trusted) throw new CommodoreStoreError("trust_required", undefined, { runs: [{ kind: "mcp", label: input.name, command: [command, ...args].join(" ") }] });
          update((registry) => ({ ...registry, trusted: { ...registry.trusted, [id]: approved } }));
        }
      }
      // 새 선언이 가리키는 값만 남긴다. 값을 먼저 써 두면 선언만 있고 값이 없는 서버가 생기지 않는다.
      const own: Record<string, string> = {};
      for (const key of keyNamesOf(draft.config)) { const value = draft.values.get(key) ?? stored[key]; if (value) own[key] = value; }
      if (Object.keys(own).length) keys[id] = own; else delete keys[id];
      writeKeys(keys);
      customMcp.put(next);
      if (!record.plugins.includes(id)) writeGlobal({ ...record, plugins: [...record.plugins, id] });
      return { pluginId: id, view: catalog() };
    },
    /** 설정·값·토글은 두고 모든 세션에서 켜거나 끈다. 그대로면 `changed: false` 다. */
    enableCustom(pluginId: string, enabled: boolean): { readonly view: PluginCatalogView; readonly changed: boolean } {
      const server = isCustomMcp(pluginId) ? customMcp.find(splitPluginId(pluginId).plugin) : undefined;
      if (!server) throw new CommodoreStoreError("plugin_not_found");
      const changed = server.enabled !== enabled;
      if (changed) customMcp.put({ ...server, enabled });
      const record = readGlobalRecord();
      if (enabled && !record.plugins.includes(pluginId)) writeGlobal({ ...record, plugins: [...record.plugins, pluginId] });
      return { view: catalog(), changed };
    },
    /** 사용자 지정 MCP 서버의 주소 — 지우거나 고친 뒤 그 주소의 로그인을 정리할 때 쓴다. 명령으로 여는 서버는 없다. */
    customUrl(pluginId: string): string | undefined {
      const config = isCustomMcp(pluginId) ? customMcp.find(splitPluginId(pluginId).plugin)?.config : undefined;
      return config?.type === "http" ? config.url : undefined;
    },
    /** 사용자 지정 MCP 서버와 저장한 값·신뢰 기록을 지운다. 전역 목록에서는 `setGlobal` 이 뺀다. */
    removeCustom(pluginId: string): void {
      const { [pluginId]: _keys, ...keys } = readKeys();
      writeKeys(keys);
      const { [pluginId]: _trusted, ...trusted } = readRegistry().trusted;
      update((registry) => ({ ...registry, trusted }));
      customMcp.remove(splitPluginId(pluginId).plugin);
    },
    /**
     * 그 전역 설치를 목표·제독 세션에도 실을지. 값이 없는 쪽과 `plugins` 배열은 그대로 다시 쓴다.
     * 설치되지 않은 id는 `plugin_not_found`. 그대로면 쓰지 않는다.
     */
    setGlobalReach(pluginId: string, reach: GlobalPluginReach): { readonly changed: boolean; readonly admiralChanged: boolean } {
      const current = readGlobalRecord();
      if (!current.plugins.includes(pluginId)) throw new CommodoreStoreError("plugin_not_found");
      const apply = (excluded: readonly string[], on: boolean | undefined): readonly string[] =>
        on === undefined || on !== excluded.includes(pluginId) ? excluded
          : on ? excluded.filter((id) => id !== pluginId) : [...excluded, pluginId];
      const objectiveExcluded = apply(current.objectiveExcluded, reach.forObjectives);
      const admiralExcluded = apply(current.admiralExcluded, reach.forAdmiral);
      const admiralChanged = admiralExcluded !== current.admiralExcluded;
      const changed = admiralChanged || objectiveExcluded !== current.objectiveExcluded;
      if (changed) writeGlobal({ plugins: current.plugins, objectiveExcluded, admiralExcluded });
      return { changed, admiralChanged };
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
    /** 설치 전 확인 — 실행 명령이 있고 이 버전을 신뢰한 적이 없으면 trust_required. trusted 면 기록한다. */
    async prepareInstall(id: string, trusted: boolean): Promise<void> {
      const entry = await inspect(id);
      if (!entry.runs?.length) return;
      const version = entry.version ?? "unversioned";
      if (readRegistry().trusted[id] === version) return;
      if (!trusted) throw new CommodoreStoreError("trust_required");
      update((registry) => ({ ...registry, trusted: { ...registry.trusted, [id]: version } }));
    },
    /** 플러그인 단위 업데이트 — `updateOne` 을 다른 CLI 작업과 줄 세워 돈다. */
    async updatePlugin(id: string, trustedFlag: boolean, reviewedVersion?: string, reviewedRuns?: PluginCatalogEntry["runs"]): Promise<PluginUpdateResult> {
      return await serial(() => updateOne(id, trustedFlag, reviewedVersion, reviewedRuns));
    },
    /**
     * 세션을 여는 순간 고른 플러그인을 경로와 MCP 선언으로 푼다. 받지 않았거나 사라진 것은 건너뛴다 — 세션을 막지 않는다.
     * 마켓플레이스를 꺼도 이미 설치한 것은 실린다(끄기는 새 설치만 막는다).
     */
    resolve,
    /** 기존 Codex·agy 홈의 Fleet 설치분 이전·복원 및 중복 보고 포트(`plugin-homes.ts`). */
    homes,
    /** 설치된 플러그인의 사람용 표시 이름(카탈로그·설치본 plugin.json `displayName` 우선, 없으면 name). */
    displayName(id: string): string | undefined {
      const entry = catalog().plugins.find((plugin) => plugin.id === id);
      if (entry?.displayName?.trim()) return entry.displayName.trim();
      const dir = loadDirOf(id, installedRaw()[id]?.[0]);
      const manifestName = dir ? text(manifestOf(dir).displayName, 120) : undefined;
      return manifestName ?? entry?.name?.trim() ?? undefined;
    },
    /** 고른 플러그인의 서버 중 사람의 인증이 필요할 수 있는 것 — OAuth 원격 서버와 `${VAR}` 키를 받는 서버. */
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
     * 그 플러그인들의 MCP 선언이 가리키는 키 값 — 사령관·목표 세션과 인증 확인 자식의 환경에 얹는다. 선언이 가리키지 않는
     * 이름과 실행 환경 이름은 싣지 않는다. 같은 이름을 두 플러그인이 쓰면 먼저 고른 쪽이다.
     */
    pluginEnv(ids: readonly string[]): Readonly<Record<string, string>> {
      return mergePluginEnv(resolve(ids));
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

/** 여러 플러그인의 키를 한 환경으로. 같은 이름은 먼저 고른 플러그인 쪽이다. */
export function mergePluginEnv(plugins: readonly Pick<ResolvedPlugin, "env">[]): Record<string, string> {
  const env: Record<string, string> = {};
  for (const plugin of plugins) for (const [key, value] of Object.entries(plugin.env)) if (!(key in env)) env[key] = value;
  return env;
}

/** 사령관·제독의 공통 전역 플러그인 입력. 작업 폴더는 호스트가 별도로 정한다. */
export function residentPluginWorkspace(selected: readonly ResolvedPlugin[]): AgentWorkspace {
  // Fleet 관리 플러그인의 MCP는 실행 때 명시하고, 로컬 플러그인의 중복 탐색은 skipMcp로 막는다.
  // 사용자 설정·훅·스킬은 CLI가 자기 홈에서 직접 읽는다.
  const servers: Record<string, ClaudeExternalMcpServer> = {};
  // 이름이 같은 플러그인(마켓플레이스만 다름)이나 도구 이름으로 정규화해 겹치는 서버는 먼저 고른 쪽만 싣는다 — 목표 세션의 자식도 같다.
  // 서버 이름은 `plugin:<플러그인>:<서버>`로 전달한다. 실행기가 중계 대상과 Claude 전용 인증을 분리한다.
  // 키는 선언에 펼치지 않고 자식 환경에 얹는다 — 자식이 `${VAR}`를 펼친다.
  const taken = new Set<string>();
  for (const plugin of selected) for (const [name, config] of Object.entries(plugin.mcpServers)) {
    const prefix = name.replace(/[^a-zA-Z0-9_-]/g, "_");
    if (taken.has(prefix)) continue;
    taken.add(prefix);
    servers[name] = config;
  }
  const env = mergePluginEnv(selected);
  const plugins = selected.map((plugin) => ({ path: plugin.path, skipMcp: true }));
  const fleetPluginMcpServers = selected.flatMap((plugin) => {
    const prefix = `plugin:${plugin.name}:`;
    return Object.keys(plugin.mcpServers).map((name) => ({
      plugin: plugin.name,
      server: name.startsWith(prefix) ? name.slice(prefix.length) : name,
      name,
    }));
  });
  const contextProvenance = {
    fleetPlugins: selected.map((plugin) => plugin.name),
    fleetPluginDirs: selected.map((plugin) => plugin.path),
    fleetPluginMcpServers,
  };
  return {
    additionalDirectories: [],
    ...(Object.keys(servers).length ? { mcpServers: servers } : {}),
    ...(Object.keys(env).length ? { env } : {}),
    ...(plugins.length ? { plugins } : {}),
    contextProvenance,
  };
}

/** 플러그인 폴더의 plugin.json — 없거나 형식이 틀리면 빈 객체다. */
export function manifestOf(dir: string): Record<string, unknown> {
  const raw = readJson(path.join(dir, ".claude-plugin", "plugin.json"));
  return isRecord(raw) ? raw : {};
}

function readPluginRegistry(file: string): Registry {
  const raw = readJson(file);
  if (isRecord(raw) && raw.version === 1 && Array.isArray(raw.marketplaces)) {
    return { version: 1, marketplaces: raw.marketplaces.filter((row): row is RegistryMarketplace => isRecord(row) && typeof row.name === "string" && segment.test(row.name)), trusted: isRecord(raw.trusted) ? raw.trusted as Record<string, string> : {} };
  }
  return { version: 1, marketplaces: [], trusted: {} };
}

/** 세션에는 경로만 넘어온다. 설치 경로의 마지막 조각은 버전이다. */
export function pluginInstallOf(dir: string) {
  const container = path.resolve(dir, "../../..");
  const loaded = path.basename(container) === "loaded";
  const root = path.resolve(container, loaded ? ".." : "../../..");
  if (!loaded && container !== path.join(root, "claude", "plugins", "cache")) return undefined;
  const plugin = path.basename(path.dirname(dir));
  const marketplace = path.basename(path.resolve(dir, "../.."));
  if (!segment.test(marketplace) || !segment.test(plugin)) return undefined;
  return { id: `${plugin}@${marketplace}`, plugin, marketplace, root };
}

/** 자체 선언을 우선하고, 없으면 설치 이름을 쓴다. 일반 로컬 폴더만 폴더 이름으로 부른다. */
export function pluginNameOf(dir: string, fallback = pluginInstallOf(dir)?.plugin ?? path.basename(dir)): string {
  const declared = manifestOf(dir).name;
  return typeof declared === "string" && segment.test(declared) ? declared : fallback;
}

/** 이전 명령을 현재 스킬로 연결한다. 다른 버전의 폴더나 스킬은 탐색하지 않는다. */
export function legacySkillNamespace(dir: string): string | undefined {
  const install = pluginInstallOf(dir);
  if (!install) return undefined;
  const { root, plugin, marketplace } = install;
  const file = path.join(root, "registry.json");
  const row = staysInside(root, file) ? readPluginRegistry(file).marketplaces.find((item) => item.name === marketplace) : undefined;
  // 새 판에 plugin.json이 생겨도 그 전 설치본의 별칭은 유지한다.
  const previous = row?.legacySkillNamespaces?.[plugin]
    ?? (fs.existsSync(path.join(dir, ".claude-plugin", "plugin.json")) ? undefined : path.basename(dir));
  return typeof previous === "string" && segment.test(previous) && previous !== plugin ? previous : undefined;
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
  readonly config: ClaudeExternalMcpServer;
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
export function externalMcpServerOf(config: Record<string, unknown>, wrapHeadersHelper: (command: string) => string = (command) => command): ClaudeExternalMcpServer | null {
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
function placeholdersOf(config: ClaudeExternalMcpServer): string[] {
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
function keyNamesOf(config: ClaudeExternalMcpServer): string[] {
  return placeholdersOf(config).filter((name) => !RESERVED_KEY.test(name));
}
export type CommodorePlugins = ReturnType<typeof createCommodorePlugins>;
