import type { HttpSecurityPort } from "@fleet-console/infra/http/host-ports";
import type { HttpPort } from "@fleet-console/infra/http/host-ports";
import type { ApiCatalogEntry } from "@fleet-console/infra/http/catalog";
import type { RouteHandler } from "@fleet-console/infra/http/routing";

interface ExecutionSettingsContext {
  readonly host: {
    readonly http: Pick<HttpPort, "readJsonBody" | "writeJson">;
    readonly security: Pick<HttpSecurityPort, "isTerminalAuthorized" | "validateHost" | "expectedOrigin" | "isWriteAdmitted">;
    readonly requestLifetime?: (req: http.IncomingMessage) => { touch(): boolean; isLive(): boolean } | undefined;
  };
  registerRouter(path: string, handler: RouteHandler, catalog?: ApiCatalogEntry | readonly ApiCatalogEntry[]): void;
}
import type http from "node:http";
import type { AntigravityModels } from "../../ai-gateway/host/antigravity-models.js";
import type { CommodoreSystemPromptService } from "./agent-options.js";

import {
  buildAiGatewayCatalog,
  normalizeCompactCeiling,
  parseAiGatewayUpdate,
  DEFAULT_XAI_ENDPOINT_PREFERENCE,
  XAI_ENDPOINT_PREFERENCES,
  type AiGatewayCatalog,
  type AiGatewaySettingsStore,
  type AiGatewayStoredSettings,
  type AiGatewayUpdateValue,
  type CompactCeiling,
  type XaiEndpointPreference,
  type ProviderStatusMap,
} from "@fleet-console/ai-gateway";

interface TerminalSettingsRouteDeps {
  readonly commodoreSystemPrompts: CommodoreSystemPromptService;
  readonly aiGatewayStore: AiGatewaySettingsStore;
  /** Resolves Claude alias entries to the installed CLI's versions before the catalog is shown. */
  readonly ensureClaudeNativeModels?: () => Promise<void>;
  readonly wireLogRuntime: {
    readonly enabled: () => boolean;
    readonly apply: (stored: boolean | undefined) => void;
  };
  /** AI Gateway 설정을 쓴 직후. 모델 로스터가 그 파일에서 투영되므로 열린 화면에 다시 읽으라고 알린다. */
  readonly onAiGatewayChanged?: () => void;
  /** 공급자 로그인 상태. 없으면 화면은 미상(로그인 필요로 보지 않음)으로 그린다. */
  readonly readProviderStatuses?: () => ProviderStatusMap | undefined;
  readonly antigravityModels?: AntigravityModels;
}

interface TerminalSettingsBody {
  readonly aiGateway?: unknown;
  readonly antigravityAcpEnabled?: unknown;
  readonly wireLogEnabled?: unknown;
  readonly compactCeiling?: unknown;
  readonly xaiEndpoint?: unknown;
}

type TerminalSettingsUpdate =
  | { readonly aiGateway: AiGatewayUpdateValue | undefined }
  | { readonly antigravityAcpEnabled: boolean }
  | { readonly wireLogEnabled: boolean }
  | { readonly compactCeiling: CompactCeiling | undefined }
  | { readonly xaiEndpoint: XaiEndpointPreference };

export interface TerminalSettingsState {
  readonly aiGateway: AiGatewayUpdateValue | null;
  readonly aiGatewayCatalog: Omit<AiGatewayCatalog, "providers"> & {
    readonly providers: readonly (AiGatewayCatalog["providers"][number] | ReturnType<AntigravityModels["provider"]>)[];
  };
  readonly wireLogEnabled: boolean;
  readonly compactCeiling: CompactCeiling | null;
  readonly xaiEndpoint: XaiEndpointPreference;
  readonly antigravityAcp?: ReturnType<AntigravityModels["state"]>;
  /** 공급자별 로그인 상태. null은 아직 모름(숨기지 않음). */
  readonly aiGatewayLogin: Readonly<Record<string, string | null>>;
}

const CLAUDE_CATALOG_WAIT_MS = 5_000;

export function registerTerminalSettingsRoutes(ctx: ExecutionSettingsContext, deps: TerminalSettingsRouteDeps): void {
  const settingsState = (stored: AiGatewayStoredSettings) => toTerminalSettingsState(
    stored, deps.wireLogRuntime.enabled(), deps.readProviderStatuses, deps.antigravityModels,
  );
  ctx.registerRouter("agent/settings", async ({ req, res }) => {
    if (req.method === "GET") {
      // 첫 조회만 CLI를 띄운다. 느리면 기다리지 않고 지금 아는 표로 그린다.
      if (deps.ensureClaudeNativeModels) {
        let timer: ReturnType<typeof setTimeout> | undefined;
        await Promise.race([
          deps.ensureClaudeNativeModels(),
          new Promise<void>((resolve) => { timer = setTimeout(resolve, CLAUDE_CATALOG_WAIT_MS); }),
        ]);
        clearTimeout(timer);
      }
      // 세션 없는 요청은 상류가 이미 걷어냈다. 다만 상류가 보장하는 것은 loopback이 아니다 —
      // 원격 리스너에서 온 GET도 여기 닿고, 원격 세션은 이 콘솔의 설정 화면을 그리는 주체이므로
      // 그래야 한다. 플러그인 컨텍스트에는 콘솔 포트가 없어 여기서 Host를 다시 볼 수도 없다.
      ctx.host.http.writeJson(res, 200, settingsState(deps.aiGatewayStore.read()));
      return true;
    }
    if (req.method === "PUT") {
      if (!ctx.host.security.isTerminalAuthorized(req)) {
        ctx.host.http.writeJson(res, 401, { error: "unauthorized" });
        return true;
      }
      if (!isJsonRequest(req)) {
        ctx.host.http.writeJson(res, 415, { error: "unsupported_media_type" });
        return true;
      }
      const body = await ctx.host.http.readJsonBody<TerminalSettingsBody>(req);
      const antigravity = deps.antigravityModels;
      const update = parseTerminalSettingsBody(body, antigravity ? {
        confirmed: new Map(antigravity.provider().models.map(row => [row.id, row.effort?.levels ?? []])),
        stored: deps.aiGatewayStore.read().models ?? [],
      } : undefined);
      if (!update) {
        ctx.host.http.writeJson(res, 400, { error: "invalid_terminal_settings" });
        return true;
      }
      if ("antigravityAcpEnabled" in update) {
        const { security, http } = ctx.host;
        const origin = security.expectedOrigin(req);
        const lifetime = ctx.host.requestLifetime?.(req);
        if (res.destroyed) return true;
        if (!security.validateHost(req) || !security.isWriteAdmitted(req) || !origin
          || req.headers.origin !== origin || !lifetime?.touch()) {
          http.writeJson(res, 401, { error: "unauthorized" });
          return true;
        }
        if (!antigravity) {
          http.writeJson(res, 409, { error: "chat_runtime_unavailable" });
          return true;
        }
        const opening = new AbortController();
        const disconnected = () => opening.abort();
        res.once("close", disconnected);
        try {
          await antigravity.setEnabled(update.antigravityAcpEnabled, opening.signal);
          if (!res.destroyed && lifetime.isLive()) http.writeJson(res, 200, settingsState(deps.aiGatewayStore.read()));
        } finally { res.off("close", disconnected); }
        return true;
      }
      if ("aiGateway" in update) {
        // AI Gateway 선별은 Fleet 전역 옵션이 아니라 core-ai-gateway가 소유하는 자기 축이다.
        const stored = deps.aiGatewayStore.write(update.aiGateway);
        deps.onAiGatewayChanged?.();
        ctx.host.http.writeJson(res, 200, settingsState(stored));
        return true;
      }
      if ("wireLogEnabled" in update) {
        const previous = deps.aiGatewayStore.read();
        let stored: AiGatewayStoredSettings;
        try {
          stored = deps.aiGatewayStore.writeWireLogEnabled(update.wireLogEnabled);
          deps.wireLogRuntime.apply(stored.wireLogEnabled);
        } catch {
          // Durable state and the live target must move together. Restore the prior raw value
          // when applying the new target fails, including absence for env fallback.
          try {
            deps.aiGatewayStore.writeWireLogEnabled(previous.wireLogEnabled);
          } catch {
            // Preserve the original 500; the store's writer has already reported the failure.
          }
          ctx.host.http.writeJson(res, 500, { error: "wire_log_runtime_apply_failed" });
          return true;
        }
        ctx.host.http.writeJson(res, 200, settingsState(stored));
        return true;
      }
      if ("compactCeiling" in update) {
        const stored = deps.aiGatewayStore.writeCompactCeiling(update.compactCeiling);
        ctx.host.http.writeJson(res, 200, settingsState(stored));
        return true;
      }
      if ("xaiEndpoint" in update) {
        const stored = deps.aiGatewayStore.writeXaiEndpoint(update.xaiEndpoint);
        ctx.host.http.writeJson(res, 200, settingsState(stored));
        return true;
      }
      // 모든 필드가 위에서 처리된다 — 파서에 필드를 더하고 분기를 빠뜨리면 이 줄이 컴파일에서 막는다.
      const unhandled: never = update;
      throw new Error(`Unsupported settings update: ${JSON.stringify(unhandled)}`);
    }
    ctx.host.http.writeJson(res, 405, { error: "Method not allowed" });
    return true;
  }, [
    { method: "GET", path: "", summary: "Read Terminal plugin settings.", category: "Console Execution", gate: "loopback", transport: "http" },
    { method: "PUT", path: "", summary: "Save Terminal plugin settings.", category: "Console Execution", gate: "origin-write", transport: "http" },
  ]);

  ctx.registerRouter("agent/commodore-system-prompt", async ({ req, res }) => {
    if (req.method !== "GET" && req.method !== "PUT") {
      ctx.host.http.writeJson(res, 405, { error: "Method not allowed" });
      return true;
    }
    if (req.method === "PUT" && !ctx.host.security.isTerminalAuthorized(req)) {
      ctx.host.http.writeJson(res, 401, { error: "unauthorized" });
      return true;
    }
    const commodoreId = new URL(req.url ?? "/", "http://127.0.0.1").searchParams.get("commodoreId");
    if (!commodoreId || !deps.commodoreSystemPrompts.exists(commodoreId)) {
      ctx.host.http.writeJson(res, 404, { error: "commodore_not_found" });
      return true;
    }
    if (req.method === "GET") {
      ctx.host.http.writeJson(res, 200, { commodoreId, basePromptEnabled: deps.commodoreSystemPrompts.basePromptEnabled(commodoreId) });
      return true;
    }
    if (!isJsonRequest(req)) {
      ctx.host.http.writeJson(res, 415, { error: "unsupported_media_type" });
      return true;
    }
    const body = await ctx.host.http.readJsonBody<unknown>(req);
    const enabled = body && typeof body === "object" && !Array.isArray(body) && Object.keys(body).length === 1 ? (body as { basePromptEnabled?: unknown }).basePromptEnabled : undefined;
    if (typeof enabled !== "boolean") {
      ctx.host.http.writeJson(res, 400, { error: "invalid_commodore_system_prompt" });
      return true;
    }
    // readJsonBody yields: the Commodore may have been removed while the body was arriving.
    if (!deps.commodoreSystemPrompts.exists(commodoreId)) {
      ctx.host.http.writeJson(res, 404, { error: "commodore_not_found" });
      return true;
    }
    ctx.host.http.writeJson(res, 200, { commodoreId, basePromptEnabled: deps.commodoreSystemPrompts.setBasePromptEnabled(commodoreId, enabled) });
    return true;
  }, [
    { method: "GET", path: "", summary: "Read whether a Commodore's Claude Code sessions load Claude Code's base system prompt.", category: "Console Execution", gate: "loopback", transport: "http" },
    { method: "PUT", path: "", summary: "Choose whether a Commodore's Claude Code sessions load Claude Code's base system prompt.", category: "Console Execution", gate: "origin-write", transport: "http" },
  ]);

  ctx.registerRouter("agent/commodore-subagents", async ({ req, res }) => {
    if (req.method !== "GET" && req.method !== "PUT") {
      ctx.host.http.writeJson(res, 405, { error: "Method not allowed" });
      return true;
    }
    if (req.method === "PUT" && !ctx.host.security.isTerminalAuthorized(req)) {
      ctx.host.http.writeJson(res, 401, { error: "unauthorized" });
      return true;
    }
    const commodoreId = new URL(req.url ?? "/", "http://127.0.0.1").searchParams.get("commodoreId");
    const settings = deps.commodoreSystemPrompts;
    if (!commodoreId || !settings.exists(commodoreId)) {
      ctx.host.http.writeJson(res, 404, { error: "commodore_not_found" });
      return true;
    }
    if (req.method === "GET") {
      ctx.host.http.writeJson(res, 200, { commodoreId, subagentsKept: settings.subagentsKept(commodoreId) });
      return true;
    }
    if (!isJsonRequest(req)) {
      ctx.host.http.writeJson(res, 415, { error: "unsupported_media_type" });
      return true;
    }
    const body = await ctx.host.http.readJsonBody<unknown>(req);
    const kept = body && typeof body === "object" && !Array.isArray(body) && Object.keys(body).length === 1 ? (body as { subagentsKept?: unknown }).subagentsKept : undefined;
    if (typeof kept !== "boolean") {
      ctx.host.http.writeJson(res, 400, { error: "invalid_commodore_subagents" });
      return true;
    }
    if (!settings.exists(commodoreId)) {
      ctx.host.http.writeJson(res, 404, { error: "commodore_not_found" });
      return true;
    }
    ctx.host.http.writeJson(res, 200, { commodoreId, subagentsKept: settings.keepSubagents(commodoreId, kept) });
    return true;
  }, [
    { method: "GET", path: "", summary: "Read whether this Commodore allows Claude subagents on the next Commander launch.", category: "Console Execution", gate: "loopback", transport: "http" },
    { method: "PUT", path: "", summary: "Choose whether this Commodore allows Claude subagents on the next Commander launch.", category: "Console Execution", gate: "origin-write", transport: "http" },
  ]);
}

const AI_GATEWAY_LOGIN_PROVIDERS = ["anthropic", "claude", "codex", "gemini", "muse-code", "opencode", "xai"] as const;

function toTerminalSettingsState(
  aiGateway: AiGatewayStoredSettings,
  wireLogEnabled: boolean,
  readProviderStatuses?: () => ProviderStatusMap | undefined,
  antigravity?: AntigravityModels,
): TerminalSettingsState {
  const catalog = buildAiGatewayCatalog();
  const configured = (aiGateway.models?.length ?? 0) > 0
    || (aiGateway.providerPriority?.length ?? 0) > 0;
  return {
    aiGateway: configured
      ? {
        ...(aiGateway.models?.length ? { models: aiGateway.models } : {}),
        ...(aiGateway.providerPriority?.length ? { providerPriority: aiGateway.providerPriority } : {}),
      }
      : null,
    aiGatewayCatalog: antigravity ? { ...catalog, providers: [...catalog.providers, antigravity.provider()] } : catalog,
    ...(antigravity ? { antigravityAcp: antigravity.state() } : {}),
    wireLogEnabled,
    compactCeiling: aiGateway.compactCeiling ?? null,
    xaiEndpoint: aiGateway.xaiEndpoint ?? DEFAULT_XAI_ENDPOINT_PREFERENCE,
    aiGatewayLogin: aiGatewayLogin(readProviderStatuses),
  };
}

function aiGatewayLogin(read: (() => ProviderStatusMap | undefined) | undefined): Record<string, string | null> {
  let statuses: ProviderStatusMap | undefined;
  try {
    statuses = read?.();
  } catch {
    statuses = undefined;
  }
  return Object.fromEntries(AI_GATEWAY_LOGIN_PROVIDERS.map((id) => [id, statuses?.[id] ?? null]));
}

function parseTerminalSettingsBody(value: unknown, acp?: Parameters<typeof parseAiGatewayUpdate>[1]): TerminalSettingsUpdate | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  // 계약: 알려진 설정 키 중 정확히 하나만 허용한다(추가 키와 복수 키는 거부).
  const keys = Object.keys(value);
  if (keys.length !== 1) return null;
  const body = value as TerminalSettingsBody;
  if (keys[0] === "aiGateway") {
    const parsed = parseAiGatewayUpdate(body.aiGateway, acp);
    return parsed.ok ? { aiGateway: parsed.value } : null;
  }
  if (keys[0] === "antigravityAcpEnabled") {
    return typeof body.antigravityAcpEnabled === "boolean" ? { antigravityAcpEnabled: body.antigravityAcpEnabled } : null;
  }
  if (keys[0] === "wireLogEnabled") {
    return typeof body.wireLogEnabled === "boolean"
      ? { wireLogEnabled: body.wireLogEnabled }
      : null;
  }
  if (keys[0] === "compactCeiling") {
    if (body.compactCeiling === null) return { compactCeiling: undefined };
    const ceiling = normalizeCompactCeiling(body.compactCeiling);
    return ceiling === undefined ? null : { compactCeiling: ceiling };
  }
  if (keys[0] === "xaiEndpoint") {
    return typeof body.xaiEndpoint === "string"
      && XAI_ENDPOINT_PREFERENCES.includes(body.xaiEndpoint as XaiEndpointPreference)
      ? { xaiEndpoint: body.xaiEndpoint as XaiEndpointPreference }
      : null;
  }
  return null;
}

function isJsonRequest(req: http.IncomingMessage): boolean {
  const contentType = req.headers["content-type"];
  return typeof contentType === "string" && contentType.toLowerCase().split(";")[0]?.trim() === "application/json";
}
