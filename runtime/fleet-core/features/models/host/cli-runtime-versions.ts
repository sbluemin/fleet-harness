import { isCliRuntimeVersion, type CliRuntimeId, type CliRuntimeVersion, type CliRuntimesSnapshotDto } from "@fleet-console/protocol/features/models/shared/cli-runtimes";
import { readTextWithByteLimit } from "../../updates/runtime/release-source.js";

type Platform = CliRuntimesSnapshotDto["platform"];
type Version = CliRuntimeVersion | null;

function sources(id: CliRuntimeId, platform: Platform, arch: string): string[] {
  if (id === "claude") return ["https://downloads.claude.ai/claude-code-releases/latest"];
  if (id === "codex") return [
    "https://releases.openai.com/codex/channels/latest",
    "https://api.github.com/repos/openai/codex/releases/latest",
    "https://registry.npmjs.org/@openai/codex/latest",
  ];
  if (platform === "other" || (arch !== "arm64" && arch !== "x64")) return [];
  const target = `${platform === "win32" ? "windows" : platform}_${arch === "x64" ? "amd64" : arch}`;
  return [`https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests/${target}.json`];
}

function parseRelease(text: string): Version {
  let value: unknown = text.trim();
  if (text.trimStart().startsWith("{")) {
    const release = JSON.parse(text);
    value = release.version ?? release.tag_name ?? release.latestVersion;
  }
  const version = typeof value === "string" ? value.trim().replace(/^(?:rust-)?v/, "") : null;
  return isCliRuntimeVersion(version) ? version : null;
}

/** Only fixed release endpoints. Never follow a manifest URL or a redirect into another origin. */
export function createCliVersionLookup(platform: Platform, arch: string, lifetime: AbortSignal, request: typeof fetch) {
  const cache = new Map<CliRuntimeId, { expires: number; value: Version }>();
  const pending = new Map<CliRuntimeId, Promise<Version>>();
  async function lookup(id: CliRuntimeId): Promise<Version> {
    const urls = sources(id, platform, arch);
    for (const url of urls) {
      if (lifetime.aborted) break;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5_000 / urls.length);
      try {
        const response = await request(url, {
          method: "GET", redirect: "error", signal: AbortSignal.any([controller.signal, lifetime]),
        });
        if (!response.ok) continue;
        const text = await readTextWithByteLimit(response, 256 * 1024, controller);
        const version = text && parseRelease(text);
        if (version) return version;
      } catch { /* A failed lookup cannot invalidate the installed CLI. */ }
      finally {
        clearTimeout(timer);
        controller.abort();
      }
    }
    return null;
  }

  return (id: CliRuntimeId, refresh: boolean): Promise<Version> => {
    const running = pending.get(id);
    if (running) return running;
    const entry = cache.get(id);
    if (!refresh && entry && entry.expires > Date.now()) return Promise.resolve(entry.value);
    const reading = lookup(id).then((value) => {
      cache.set(id, { expires: Date.now() + 10 * 60_000, value });
      return value;
    }).finally(() => pending.delete(id));
    pending.set(id, reading);
    return reading;
  };
}
