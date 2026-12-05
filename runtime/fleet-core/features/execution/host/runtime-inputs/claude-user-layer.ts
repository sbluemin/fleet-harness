import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { staysInside } from "../../../commodore/host/contained-path.js";
import { COMPONENT_KEYS, manifestOf, pluginMcpServers, pluginNameOf } from "../../../commodore/host/plugins.js";

/**
 * 사람의 실제 Claude 홈 좌표 해석과, 컨텍스트 창 출처 분류를 위한 읽기 전용 이름 조회.
 * 홈 설정을 다른 런타임으로 변환하거나 선별해 주입하지 않는다.
 */

/** 사람의 실제 Claude 홈 — 설정 폴더와 전역 설정 파일(`.claude.json`). */
export interface ClaudeHomeLocation {
  readonly configDir: string;
  readonly configFile: string;
}

/** 터미널의 Claude Code 가 쓰는 그 홈. 규칙은 자격증명 해석·Theater 신뢰 쓰기와 같다. */
export function userClaudeHome(env: NodeJS.ProcessEnv = process.env, homedir: string = os.homedir()): ClaudeHomeLocation {
  const configured = env.CLAUDE_CONFIG_DIR?.trim();
  const configDir = configured || path.join(homedir, ".claude");
  const legacy = path.join(configDir, ".config.json");
  return { configDir, configFile: fs.existsSync(legacy) ? legacy : path.join(configured || homedir, ".claude.json") };
}

/** 사용자 Claude 홈에서 판별된 플러그인·MCP 이름 목록(값·경로·비밀 미포함). */
export interface ClaudeHomeProvenance {
  readonly homePlugins: readonly string[];
  readonly homeMcpServers: readonly string[];
  readonly homePluginMcpServers: readonly { readonly plugin: string; readonly server: string; readonly name: string }[];
}

const INSTALL_SCHEMA_VERSION = 2;
const MAX_PLUGINS = 50;
const MAX_MCP_SERVERS = 50;
const segment = /^[A-Za-z0-9](?:[A-Za-z0-9._-]{0,126}[A-Za-z0-9_-])?$/;
const MCP_NAME = /^[a-zA-Z0-9_.:-]+$/;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const fold = (name: string) => name.toLowerCase();

/** 없는 파일은 `undefined`, 읽었지만 JSON 이 아니면 `null`. */
function readJson(file: string): unknown {
  let text: string;
  try { text = fs.readFileSync(file, "utf8"); } catch { return undefined; }
  try { return JSON.parse(text) as unknown; } catch { return null; }
}

function isDirectory(file: string): boolean {
  try { return fs.statSync(file).isDirectory(); } catch { return false; }
}

/** 두 구성 요소 선언을 합친다 — 표는 키 단위로, 경로는 목록으로. */
function combine(base: unknown, extra: unknown): unknown {
  if (base === undefined) return extra;
  if (isRecord(base) && isRecord(extra)) return { ...base, ...extra };
  const list = (value: unknown) => (Array.isArray(value) ? value : [value]);
  return [...new Set([...list(base), ...list(extra)])];
}

/**
 * 홈 marketplace 의 그 플러그인 항목. strict:false 항목은 설치본 대신 구성 요소를 선언하고, 그 밖의 항목도 plugin.json 과
 * 함께 읽힌다. 찾지 못하면 null.
 */
function marketplaceEntry(configDir: string, plugin: string, marketplace: string): Record<string, unknown> | null {
  const known = readJson(path.join(configDir, "plugins", "known_marketplaces.json"));
  const location = isRecord(known) && isRecord(known[marketplace]) ? known[marketplace].installLocation : undefined;
  if (typeof location !== "string" || !path.isAbsolute(location)) return null;
  const document = readJson(path.join(location, ".claude-plugin", "marketplace.json"));
  const entries = isRecord(document) && Array.isArray(document.plugins) ? document.plugins : [];
  return entries.find((entry): entry is Record<string, unknown> => isRecord(entry) && entry.name === plugin) ?? null;
}

/**
 * 사람의 Claude 홈에서 켜 둔 플러그인·MCP 서버 **이름만** 읽기 전용으로 수집한다(지휘관·구성원 컨텍스트 창 출처 판별용).
 * 값·헤더·환경·경로는 절대 반환하지 않으며, 손상되거나 없는 파일은 조용히 건너뛴다.
 */
export function readUserClaudeHomeProvenance(home: ClaudeHomeLocation): ClaudeHomeProvenance {
  const homePlugins: string[] = [];
  const homePluginMcpServers: { readonly plugin: string; readonly server: string; readonly name: string }[] = [];
  const seenPlugins = new Set<string>();
  const settings = readJson(path.join(home.configDir, "settings.json"));
  const installs = readJson(path.join(home.configDir, "plugins", "installed_plugins.json"));
  const enabled = isRecord(settings) && isRecord(settings.enabledPlugins)
    ? Object.entries(settings.enabledPlugins).filter(([, on]) => on === true).map(([id]) => id)
    : [];
  if (enabled.length && isRecord(installs) && installs.version === INSTALL_SCHEMA_VERSION && isRecord(installs.plugins)) {
    const records = installs.plugins;
    let count = 0;
    for (const id of enabled) {
      const [plugin, marketplace, ...rest] = id.split("@");
      if (!plugin || !marketplace || rest.length || !segment.test(plugin) || !segment.test(marketplace)) continue;
      if (++count > MAX_PLUGINS) break;
      const record = (Array.isArray(records[id]) ? records[id] as unknown[] : [])
        .find((row): row is Record<string, unknown> => isRecord(row) && row.scope === "user" && typeof row.installPath === "string" && path.isAbsolute(row.installPath));
      if (!record) continue;
      const dir = record.installPath as string;
      if (!isDirectory(dir)) continue;
      const manifestFile = path.join(dir, ".claude-plugin", "plugin.json");
      const manifestInside = staysInside(dir, manifestFile);
      const own = manifestInside ? manifestOf(dir) : {};
      const name = manifestInside ? pluginNameOf(dir, plugin) : plugin;
      if (seenPlugins.has(fold(name))) continue;
      seenPlugins.add(fold(name));
      homePlugins.push(name);
      const entry = marketplaceEntry(home.configDir, plugin, marketplace);
      const manifest: Record<string, unknown> = { ...own, name };
      for (const key of COMPONENT_KEYS) if (entry && entry[key] !== undefined) manifest[key] = combine(manifest[key], entry[key]);
      for (const server of pluginMcpServers(dir, name, manifest)) {
        homePluginMcpServers.push({ plugin: name, server: server.server, name: server.name });
      }
    }
  }
  const config = readJson(home.configFile);
  const declared = isRecord(config) && isRecord(config.mcpServers) ? config.mcpServers : {};
  const homeMcpServers = Object.keys(declared).filter((name) => MCP_NAME.test(name)).slice(0, MAX_MCP_SERVERS);
  return { homePlugins, homeMcpServers, homePluginMcpServers };
}
