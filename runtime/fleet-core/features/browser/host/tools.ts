import type { AgentToolCtx, AgentToolSpec } from "@fleet-console/agent-runtime/tools";
import { DESKTOP_BROWSER_DEFAULT_SPACE_ID } from "@fleet-console/protocol/desktop";
import { BROWSER_HANDOFF_MAX_MS, BrowserPolicyError, HANDOFF_OBSERVE_ALLOWED_ATTRIBUTES, SCROLLING_GEOMETRY, invalidTargetMessage, type BrowserCaller, type BrowserService, type HandoffObserveSpec } from "./service.js";
import { PageDialogOpenError, type BrowserPageDialog } from "./desktop-engine.js";
import { z } from "zod";
import { actOnBrowser, batchStepConditionFailure, compareActionSnapshots, readActionSnapshot, compareTabsInBrowser, findInBrowser, waitForBrowser, type BrowserCompareExpect, type BrowserCompareKind, type BrowserCondition, type BrowserTarget } from "./semantic.js";
import { remoteRefusal, remoteRefusalResult, spoken, TunnelFailedError, tunnelNote, tunnelRefusal } from "./home-use.js";
import type { RemoteMachine } from "./remote-copy.js";
import { closedObject } from "./tool-schema.js";
import { BROWSER_SCREENSHOT_KEEP_LIMIT, type BrowserScreenshotStore } from "./screenshot-store.js";

const css = z.string().trim().min(1).max(200);
const comparePlan = z.strictObject({
  scope: css,
  rows: css,
  key: css,
  fields: z.array(css).min(1).max(12),
  summary: z.array(css).max(5).optional(),
});
const compareSchema = z.toJSONSchema(comparePlan, { target: "draft-7" });
delete compareSchema.$schema;

export type BrowserHandoffOutcome = "completed" | "incomplete" | "unknown";
export type BrowserHandoffKind = "login" | "general";

export interface BrowserToolDeps {
  readonly service: BrowserService;
  /** CLI에 파일로 건네는 캡처가 놓이는 자리. */
  readonly screenshots: BrowserScreenshotStore;
  /** 파일 읽기 도구가 없는 플러그인 세션은 MCP 이미지 블록으로 받는다. CLI는 기존 파일 전달을 유지한다. */
  readonly screenshotDelivery?: "file" | "inline";
  /** 신뢰할 수 있는 호스트의 실제 제독 연결에만 true — 도구 설명을 실제 기본 스페이스 협업 정책과 일치시킨다. */
  readonly defaultSpaceUserTabCollaboration?: boolean;
  /** SSH·WSL 머신의 Console 만 값이 있다. 브라우저가 다른 컴퓨터에서 돈다는 것을 응답에 덧붙인다. */
  readonly remote?: () => RemoteMachine | null;
  readonly language?: () => "en" | "ko" | null;
}

/**
 * 에이전트에 노출되는 Session Browser 도구면 — Fleet 의 브라우저 어휘. 탭·항해·컴퓨터 조작·페이지 읽기·
 * 폼 입력·콘솔·네트워크·자바스크립트·뷰포트·배치를 한 벌로 묶고, 정책(호출자 Objective 판정, 로컬 전용)은
 * 도구가 아니라 MCP 호스트가 감싼다.
 *
 * 세션 라벨은 MCP 호스트가 Console 전역 브라우저 id 로 바꿔서 넘기고, 호출자의 스페이스는 별도로 싣는다.
 */

/**
 * MCP 호스트가 도구에 싣는 문맥 — 브라우저의 주인(`sessionLabel`)과 별개로 실제로 부른 참가자를 함께 싣는다. 자식 세션이
 * 루트의 브라우저를 함께 쓰므로, 턴 종료·중단은 이 참가자의 호출만 끊는다. 없으면 주인 자신이다.
 */
export type BrowserToolCtx = AgentToolCtx & {
  readonly participantId?: string;
  readonly spaceId?: string;
  readonly ownerId?: string;
  readonly defaultSpaceUserTabCollaboration?: boolean;
};
const participantOf = (context: AgentToolCtx): string | undefined => (context as BrowserToolCtx).participantId;
/** 호출자 — 작업 탭의 주인(participantId), 그 스페이스, 그 묶음. MCP 호스트가 싣지 않으면 디폴트 스페이스에 선 자기 혼자의 묶음이다. */
type Caller = BrowserCaller;
const callerOf = (context: AgentToolCtx, browserId: string): Caller => {
  const ctx = context as BrowserToolCtx;
  const participantId = ctx.participantId ?? browserId;
  const spaceId = ctx.spaceId ?? DESKTOP_BROWSER_DEFAULT_SPACE_ID;
  return {
    participantId,
    spaceId,
    ownerId: ctx.ownerId ?? participantId,
    ...(ctx.defaultSpaceUserTabCollaboration === true && spaceId === DESKTOP_BROWSER_DEFAULT_SPACE_ID
      ? { defaultSpaceUserTabCollaboration: true as const }
      : {}),
  };
};
/**
 * 대상 탭을 어떻게 고르는가. read·write 는 tabId 가 없으면 작업 탭이고, 다른 스페이스의 탭은 read 만 된다.
 * open 은 작업 탭이 없을 때 새 탭을 여는 navigate 의 몫이고, change 와 none 은 도구가 스스로 고른다(tabs_*).
 *
 * write·open·change 는 **조작 호출**이다 — 사람이 그 스페이스의 제어를 가져간 동안에는 거절된다. change 는 탭을 고르지 않지만
 * 스페이스를 바꾸는 호출(탭 열기·닫기·고르기, 뷰포트)이고, read 와 none 은 읽기라 그동안에도 된다.
 */
type Access = "read" | "write" | "open" | "change" | "none";

type TextBlock = { type: "text"; text: string };
type BrowserCaptureFormat = "jpeg" | "png";
type BrowserContent = TextBlock | { type: "image"; data: string; mimeType: "image/jpeg" | "image/png" };
type ToolResult = { content: BrowserContent[]; isError: boolean };

function parseCaptureFormat(value: unknown): BrowserCaptureFormat {
  if (value === undefined) return "jpeg";
  if (value === "jpeg" || value === "png") return value;
  throw new BrowserPolicyError("browser_capture_format_invalid", 'format must be "jpeg" or "png".');
}

function text(value: unknown, isError = false): ToolResult {
  return { content: [{ type: "text", text: typeof value === "string" ? value : JSON.stringify(value) }], isError };
}

function failure(error: unknown): ToolResult {
  if (error instanceof BrowserPolicyError) return text({ error: error.code, message: error.message, ...error.detail }, true);
  const message = error instanceof Error ? error.message : "browser_tool_failed";
  if (/\bdesktop_command_timeout\b/.test(message)) return text({ error: "desktop_command_timeout", message }, true);
  const aborted = /abort|interrupted|browser_engine_closed/i.test(message);
  return text({ error: aborted ? "browser_call_interrupted" : "browser_tool_failed", message: aborted ? "The call was interrupted (the user stopped the agent or the tab closed). Do not retry automatically; read the page again if you continue." : message }, true);
}

const TAB_ID = { type: "string" };

/**
 * 서버 instructions — 공유·스페이스·작업 탭·제어권 원칙을 한 번만 말한다. 도구 설명은 각 도구의 고유 동작만 말하고 이 원칙을 되풀이하지 않는다.
 * 다른 스페이스와, 디폴트 스페이스에서 남이 연 탭은 읽기만 된다.
 */
export const BROWSER_MCP_INSTRUCTIONS = [
  "Use fleet-browser for fresh or public browsing and existing Fleet Browser logins. Use fleet-chrome alone for external Chrome tabs and logins. Never switch browsers on disconnect.",
  "All spaces share cookies and logins. Each commodore shares tabs with its objectives. Omit tabId for your private selection (last opened, navigated or selected; closing falls back only to another tab you own, else clears). Only tabs_select(show:true) reveals it.",
  "Tabs in other spaces and others' default-space tabs require explicit tabId and are read-only (no JS). Others' tabs in your space block writes. Only override ownership deliberately via force on tabs_close or resize_window.",
  "Check tabs_context for writesBlocked. Human control blocks writes and JS on the handoff tab or the whole space for login/manual control. Manual takeover interrupts wait_for. After control returns or a row changes, refresh refs with observe before acting.",
].join("\n");

export const ADMIRAL_BROWSER_MCP_INSTRUCTIONS = [
  "Use fleet-browser for fresh or public browsing, existing Fleet Browser logins and collaboration on the user's default-space tabs. Use fleet-chrome alone for external Chrome tabs and logins. Never switch browsers on disconnect.",
  "All spaces share cookies and logins. In the default space, user-opened tabs (owner: \"user\") appear in tabs_context without all:true and can be selected, revealed, navigated, interacted with, resized, and closed without force, while keeping user ownership on session cleanup. Omit tabId for your private selection (last opened, navigated or selected; closing falls back only to another tab you own, else clears). Only tabs_select(show:true) reveals it.",
  "Tabs in other spaces and other sessions' default-space tabs require explicit tabId and are read-only (no JS). Other active participants' tabs block writes. Only override another participant's ownership deliberately via force on tabs_close or resize_window.",
  "Check tabs_context for writesBlocked. Explicit human control blocks writes, JS, and close on the handoff tab or the whole space for login/manual control; ordinary user tab selection does not lock. Manual takeover interrupts wait_for. After control returns or a row changes, refresh refs with observe before acting.",
].join("\n");

export function browserMcpInstructions(defaultSpaceUserTabCollaboration = false): string {
  return defaultSpaceUserTabCollaboration ? ADMIRAL_BROWSER_MCP_INSTRUCTIONS : BROWSER_MCP_INSTRUCTIONS;
}

/** 열린 대화상자가 막는 호출인가 — 대화상자에 답하는 동작, 페이지에 닿지 않는 기다림, 이미 모아 둔 기록 읽기는 그대로 간다. */
function touchesPage(id: string, args: Record<string, any>): boolean {
  if (id === "computer") return args.action !== "accept_dialog" && args.action !== "dismiss_dialog" && args.action !== "wait";
  if (id === "read_network_requests") return typeof args.requestId === "string";
  return id !== "read_console_messages";
}

function summarizeActionLabel(tool: string, args: Record<string, any>): string {
  switch (tool) {
    case "navigate": return `navigate ${String(args.url ?? "").slice(0, 60)}`;
    case "tabs_create": return args.url ? `tabs_create ${String(args.url).slice(0, 60)}` : "tabs_create";
    case "act": {
      const target = args.target && typeof args.target === "object"
        ? (args.target.name || args.target.selector || args.target.role || args.target.ref || "")
        : "";
      return `${String(args.action ?? "act")}${target ? ` ${String(target).slice(0, 48)}` : ""}`;
    }
    case "computer": return `${String(args.action ?? "computer")}${args.ref ? ` ${String(args.ref)}` : ""}`;
    case "form_input": return `form_input ${String(args.ref ?? "")}`;
    case "wait_for": return args.condition?.network_url_contains ? "wait_for network" : args.condition?.network_idle_ms !== undefined ? "wait_for network_idle" : args.condition?.url || args.condition?.url_prefix || args.condition?.url_contains ? "wait_for url" : `wait_for ${String(args.condition?.state ?? (args.condition?.text !== undefined || args.condition?.text_contains !== undefined ? "text" : "condition"))}`;
    case "observe": return args.target ? "observe element" : "observe page";
    case "read_page": return "read_page";
    case "find": return `find "${String(args.query ?? "").slice(0, 32)}"`;
    case "get_page_text": return "get_page_text";
    case "capture": return "capture";
    case "resize_window": return `resize_window ${String(args.preset ?? `${args.width ?? ""}x${args.height ?? ""}`)}`;
    case "handoff": return `handoff ${String(args.action ?? "")}`;
    case "compare_tabs": return `compare_tabs ${String(args.kind ?? "")}`;
    default: return tool;
  }
}

function stripNullKeys(value: unknown): unknown {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    if (item === null) continue;
    if (key === "actions" && Array.isArray(item)) {
      out[key] = item.map((entry) => stripNullKeys(entry));
      continue;
    }
    out[key] = key === "within" || key === "target" || key === "condition" || key === "expect" || key === "observe" || key === "observe_within" || key === "only_if" || key === "input"
      ? stripNullKeys(item)
      : item;
  }
  return out;
}

/**
 * 평탄 스키마(A2·고칠 것 1)에서 엄격 모드 모델이 빈 선택 필드에 `null`을 실거나 `act`/`form_input`의
 * `value`에 boolean/number를 직접 보낼 때 호출을 깨지 않도록 검증 직전에 정규화한다.
 */
export function normalizeBrowserToolArgs(toolId: string, raw: unknown): unknown {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return raw;
  const cleaned = stripNullKeys(raw) as Record<string, unknown>;
  if ((toolId === "act" || toolId === "form_input") && (typeof cleaned.value === "boolean" || typeof cleaned.value === "number")) {
    cleaned.value = String(cleaned.value);
  }
  return cleaned;
}

/**
 * 대상의 모든 갈래가 어긋나면 zod 는 그 자리에 「Invalid input」만 남긴다. 모델이 무엇을 섞었는지 알도록
 * 받은 필드를 담은 문구로 바꾼다. 거부 여부는 그대로다.
 */
export function describeArgumentIssue(args: unknown, issue: { code: string; path: PropertyKey[]; message: string }): string {
  const path = issue.path.map(String);
  const last = path.at(-1);
  if ((issue.code === "invalid_union" || issue.code === "unrecognized_keys") && (last === "target" || last === "within" || last === "observe_within")) {
    let value: unknown = args;
    for (const key of issue.path) value = typeof value === "object" && value !== null ? (value as Record<PropertyKey, unknown>)[key] : undefined;
    return `${path.join(".")}: ${invalidTargetMessage(value, last === "within" && path.at(-2) === "target")}`;
  }
  return `${path.join(".")}: ${issue.message}`;
}

function selectorProperties() {
  return {
    selector: { type: "string" },
    role: { type: "string" },
    name: { type: "string" },
    exact: { type: "boolean" },
  };
}

/** 세션마다 도구 설명과 실행 권한은 달라도 입력 형식은 같다. 한 호스트 안에서 검증기만 공유한다. */
export function createBrowserToolSchemaCache() {
  const schemas = new Map<string, z.ZodObject>();
  return (tool: AgentToolSpec) => {
    let schema = schemas.get(tool.id);
    if (!schema) {
      schema = z.fromJSONSchema(tool.parameters as Parameters<typeof z.fromJSONSchema>[0]) as z.ZodObject;
      schemas.set(tool.id, schema);
    }
    return schema;
  };
}

export function createBrowserToolSpecs(deps: BrowserToolDeps, schemaFor = createBrowserToolSchemaCache()): AgentToolSpec[] {
  const { service } = deps;
  const spec = (id: string, description: string, parameters: Record<string, unknown>, access: Access | ((args: Record<string, any>) => Access), run: (args: Record<string, any>, objectiveId: string, signal: AbortSignal, caller: Caller) => Promise<ToolResult>): AgentToolSpec => ({
    id, tag: id, title: id, promptSnippet: "", whenToUse: [], whenNotToUse: [], usageGuidelines: [], description, parameters,
    execute: async (args, context) => {
      const objectiveId = context.sessionLabel ?? "";
      if (!objectiveId) return text({ error: "browser_caller_unresolved" }, true);
      const caller = callerOf(context, objectiveId);
      let target: string | null = null;
      let requestedTabId: string | null = null;
      const dialogOpen = (dialog: BrowserPageDialog, dispatched: boolean): ToolResult => text({
        error: "browser_dialog_open",
        message: service.pageDialogNotice(objectiveId, caller.spaceId, target, dialog, dispatched),
        dialog_id: dialog.id,
        dialog_type: dialog.type,
        ...(dialog.defaultPrompt !== undefined ? { default_prompt: dialog.defaultPrompt } : {}),
      }, true);
      try {
        return await service.agentCall(objectiveId, context.signal, async (signal) => {
          const input = { ...(args ?? {}) } as Record<string, any>;
          requestedTabId = typeof input.tabId === "string" && input.tabId ? input.tabId : null;
          const mode = typeof access === "function" ? access(input) : access;
          // 사람이 제어 중이면 조작 호출은 대상 탭을 정하기도 전에 멈춘다 — 페이지에도 탭에도 아무것도 가지 않는다.
          // C1: 비로그인 인계는 요청 탭만 잠그고, 수동 전체 제어·로그인 보호는 스페이스 전체를 잠근다.
          if (mode === "write") {
            const controlTabId = requestedTabId ?? service.currentTabOf?.(objectiveId, caller.participantId) ?? null;
            service.assertAgentControl(objectiveId, caller.spaceId, { tabId: controlTabId });
          } else if (mode === "open") {
            const controlTabId = requestedTabId ?? service.currentTabOf?.(objectiveId, caller.participantId) ?? null;
            service.assertAgentControl(objectiveId, caller.spaceId, controlTabId ? { tabId: controlTabId } : { newTab: true });
          } else if (mode === "change") {
            if (id === "tabs_create") {
              service.assertAgentControl(objectiveId, caller.spaceId, { newTab: true });
            } else if (id === "tabs_close") {
              service.assertAgentControl(objectiveId, caller.spaceId, { tabId: requestedTabId });
            } else if (id === "tabs_select") {
              service.assertAgentControl(objectiveId, caller.spaceId, { tabId: requestedTabId, spaceWide: input.show === true });
            } else if (id === "resize_window") {
              service.assertAgentControl(objectiveId, caller.spaceId, requestedTabId ? { tabId: requestedTabId } : { spaceWide: true });
            } else {
              service.assertAgentControl(objectiveId, caller.spaceId, { tabId: requestedTabId, spaceWide: !requestedTabId });
            }
          }
          // 대상 탭은 여기서 한 번 정한다 — 이후 서비스 호출은 늘 명시 tabId 를 받으므로 사람이 띄운 탭으로 새지 않는다.
          if (mode === "read" || mode === "write") input.tabId = service.agentTab(objectiveId, caller, input.tabId, mode);
          else if (mode === "open") input.tabId = input.tabId || service.currentTabOf(objectiveId, caller.participantId) ? service.agentTab(objectiveId, caller, input.tabId, "write") : null;
          target = typeof input.tabId === "string" ? input.tabId : null;
          // 네트워크 진단은 자기 스페이스·쓰기 가능 탭으로만 제한한다(사람 제어 중 읽기는 허용).
          if (id === "read_network_requests" && target !== null) service.assertOwnTab(objectiveId, caller, target);
          // 대화상자가 이미 떠 있으면 페이지에 닿는 호출은 시작하지 않는다 — 「보내지 않았다」고 말할 수 있는 것은 이 자리뿐이다.
          const needsPage = touchesPage(id, input)
            && !(id === "read_network_requests" && typeof input.requestId === "string" && target !== null
              && service.networkDetailNeedsPage?.(objectiveId, target, input.requestId, input.include_previous_navigation === true) === false);
          if (target !== null && mode !== "none" && mode !== "change" && needsPage) { const open = service.tabDialog(objectiveId, target); if (open) return dialogOpen(open, false); }
          const actionToken = service.beginActiveAction?.(objectiveId, caller, id, target, summarizeActionLabel(id, input)) ?? 0;
          if (mode === "write" || mode === "open") service.recordAgentAction?.(objectiveId, target);
          try {
            return await run(input, objectiveId, signal, caller);
          } finally {
            service.endActiveAction?.(objectiveId, caller, actionToken);
          }
        }, caller);
      }
      // 호출 도중에 뜬 대화상자 — 이 호출의 입력이 어디까지 갔는지는 알 수 없다.
      catch (error) {
        if (error instanceof PageDialogOpenError) return dialogOpen(error.dialog, true);
        if (error instanceof BrowserPolicyError && error.code === "browser_user_in_control") {
          const tabRelation = service.tabRelation(objectiveId, caller, target ?? requestedTabId);
          return text({ error: error.code, message: error.message, ...error.detail, tabRelation }, true);
        }
        if (error instanceof BrowserPolicyError && error.code === "browser_ref_stale_after_user_control") {
          const currentTabId = typeof service.currentTabOf === "function" ? service.currentTabOf(objectiveId, caller.participantId) : (error.detail.currentTabId ?? null);
          return text({ error: error.code, message: error.message, ...error.detail, currentTabId }, true);
        }
        // 홈 컴퓨터로 가는 길이 호출 도중에 끊기거나 꺼졌으면 그것이 까닭이다. 터널도 그때 함께 실패한다.
        const remote = context.signal?.aborted ? null : deps.remote?.() ?? null;
        const away = remote && remoteRefusal("fleet-browser", remote, service.availability().available);
        if (away) return remoteRefusalResult(away, deps.language?.() ?? "en");
        if (error instanceof TunnelFailedError) return remoteRefusalResult(tunnelRefusal(error), deps.language?.() ?? "en");
        return failure(error);
      }
    },
  });

  const tabsContext = (objectiveId: string, caller: Caller, all = false) => service.agentTabs(objectiveId, caller, all);

  /**
   * 한 장의 스크린샷. 화질은 JPEG 압축으로 줄이되 **해상도는 건드리지 않는다** — 줄인 해상도는 UI 의 작은
   * 글자, 특히 획이 조밀한 한글을 뭉개서 에이전트가 문구를 잘못 읽는 쪽으로 실패한다.
   *
   * CLI 캡처는 도구 결과에 싣지 않고 **파일로 건넨다**. 결과에 실린 base64 는 이미지가 아니라 텍스트로
   * 값이 매겨져 한 장이 수만 토큰을 먹고, 그러고도 호출한 CLI 의 상한을 넘기면 결과가 통째로 흘러가
   * 모델은 이미지를 아예 보지 못한다. 경로는 몇 십 토큰이고 에이전트가 제 손으로 읽을 때 비로소 이미지로
   * 들어가니, 같은 장이 스무 배 넘게 싸면서 더 확실히 닿는다.
   */
  const screenshotBlock = async (objectiveId: string, tabId: string | null | undefined, signal: AbortSignal, clip?: { x: number; y: number; width: number; height: number }, caller?: Caller, format: BrowserCaptureFormat = "jpeg"): Promise<BrowserContent[]> => {
    const shot = await service.screenshot(objectiveId, { tabId, clip, format, signal });
    const mimeType = format === "png" ? "image/png" : "image/jpeg";
    const ext = format === "png" ? "png" : "jpg";
    const scrolling = shot.geometryVersion === SCROLLING_GEOMETRY;
    const guidance = scrolling
      ? "Page scrolled during capture. Image only. Do not use these coordinates. Capture again after scrolling stops."
      : "Pass as geometry_version for coordinate input. Recapture after scrolling.";
    const pixelLine = shot.pixels ? `Image ${shot.pixels.width}x${shot.pixels.height} pixels; pixel-to-CSS scale [${shot.width / shot.pixels.width}, ${shot.height / shot.pixels.height}]. Geometry ${shot.geometryVersion}. ${guidance}` : "";
    const viewportLine = `Reported viewport ${shot.viewport.width}x${shot.viewport.height} (${shot.viewport.preset}${shot.viewport.followsPane ? ", follows pane" : ", emulated"}).`;
    const layoutLine = shot.layout ? `Page layout metrics ${shot.layout.width}x${shot.layout.height}.` : "Page layout metrics unavailable.";
    const stale = shot.staleViewport
      ? " WARNING: stored viewport disagreed with page layout before this capture — prior screenshot coordinates may be stale; take a fresh screenshot before clicking by coordinate."
      : "";
    const origin = clip ? `Capture offset in the viewport is [${clip.x}, ${clip.y}]; add this offset to points measured in the cropped image.` : "Capture offset in the viewport is [0, 0].";
    const coordinates = scrolling ? "" : ` ${origin} Coordinates for computer actions are CSS pixels relative to the top-left of the viewport, not the crop.`;
    const geometry = `Screenshot capture ${shot.width}x${shot.height} CSS px. ${pixelLine} ${viewportLine} ${layoutLine}${stale}${coordinates}`;
    // 끊긴 호출은 파일을 남기지 않는다 — 브라우저를 거두면 이 호출은 그 자리에서 끊기고 회수도 이미 지나갔으므로,
    // 여기서 쓰면 사람이 거둔 페이지의 사본이 디렉터리를 되살리며 남는다. 결과 자체도 어차피 버려진다.
    if (signal.aborted) return [{ type: "text", text: geometry }];
    if (deps.screenshotDelivery === "inline") return [{ type: "text", text: geometry }, { type: "image", data: shot.data, mimeType }];
    try {
      // 사본은 부른 쪽 묶음의 자리에 둔다 — Objective 를 거둘 때 그 Objective 가 찍은 장만 함께 거둔다.
      const ownerKey = caller?.ownerId ?? objectiveId;
      const bytes = Buffer.from(shot.data, "base64");
      const saved = deps.screenshots.saveWithMeta
        ? deps.screenshots.saveWithMeta(ownerKey, bytes, ext)
        : { filePath: deps.screenshots.save(ownerKey, bytes, ext), retainedCount: 0, keepLimit: deps.screenshots.keepLimit ?? BROWSER_SCREENSHOT_KEEP_LIMIT, pruned: [] as readonly string[] };
      const retentionLine = saved.pruned.length > 0
        ? `\nRetention notice: keeps up to ${saved.keepLimit} captures per objective (${saved.retainedCount} of ${saved.keepLimit}); removed oldest capture(s): ${saved.pruned.join(", ")}. Copy earlier files elsewhere if you need to keep them.`
        : saved.retainedCount > 0
          ? `\nRetention: ${saved.retainedCount} of ${saved.keepLimit} captures retained for this objective (oldest are removed past ${saved.keepLimit}).`
          : "";
      return [{ type: "text", text: `${geometry}\nThe image was written to this machine — the same machine you are running on. Read the image file to see it: ${saved.filePath}${retentionLine}` }];
    } catch {
      // 앞선 조작은 이미 일어났다 — 실패로 되돌리면 에이전트가 같은 클릭을 되풀이한다. 이 장만 포기하고
      // 그 사실을 알린다. base64 로 되돌아가지는 않는다.
      return [{ type: "text", text: `${geometry}\nThe image could not be written to this machine, so there is no picture of this call. Take a screenshot again to see the page.` }];
    }
  };

  /**
   * 평탄 단일 타입 스키마(A2·고칠 것 1) — 중첩 `anyOf`와 배열 `type`을 제거해 Antigravity(Gemini)·Claude·OpenAI
   * 전 런타임에서 `act`/`observe`/`wait_for`/`form_input`이 누락·속성 소실 없이 온전히 노출되게 한다.
   * 방식 혼합 금지(ref/selector/role 중 하나, within 중첩 금지)는 서비스의 `targetShapeValid`와 MCP 인자 정규화가 강제한다.
   * 인자 주석이 생략되는 런타임에서도 각 도구만 보고 부를 수 있게 대상 규칙은 본문에 한 번씩 싣는다.
   */
  const rowScope = 'Only within.role="row" takes cells instead of name/exact (all distinct texts, exact match).';
  const targetUsage = `Use a ref alone or a unique CSS selector or role (optional name, exact by default). Only selector/role allow within for a unique ancestor. ${rowScope}`;
  const refFreeTargetUsage = `a unique CSS selector or accessible role (optional name, exact by default), optionally within a unique ancestor of either form. Omit refs. ${rowScope}`;
  const elementChecks = "Element checks require target. Pair attribute with equals. text matches trimmed text exactly.";
  const sinceUsage = 'since: "last" or observe/read_page observationId for delta, refs and alerts (full fallback).';
  const scopeSchema = closedObject({ ref: { type: "string" }, ...selectorProperties() });
  const targetSchema = closedObject({
    ref: { type: "string" },
    ...selectorProperties(),
    within: closedObject({
      ...scopeSchema.properties,
      cells: { type: "array", minItems: 1, maxItems: 10, items: { type: "string", minLength: 1 } },
    }),
  });
  const handoffObserveTargetSchema = closedObject({
    ...selectorProperties(),
    within: closedObject({
      ...selectorProperties(),
      cells: { type: "array", minItems: 1, maxItems: 10, items: { type: "string", minLength: 1 } },
    }),
  });
  const handoffObserveSchema = closedObject({
    target: handoffObserveTargetSchema,
    attributes: {
      type: "array",
      maxItems: 10,
      items: { type: "string", minLength: 1, maxLength: 64 },
      description: `Only ${HANDOFF_OBSERVE_ALLOWED_ATTRIBUTES.join(", ")}. URLs expose origin and path only.`,
    },
  }, ["target"]);
  const conditionSchema = closedObject({ target: targetSchema, state: { type: "string", enum: ["visible", "hidden", "enabled", "disabled", "checked", "unchecked"] }, attribute: { type: "string" }, equals: { type: "string" }, value: { type: "string" }, text: { type: "string" }, text_contains: { type: "string" }, url: { type: "string" }, url_prefix: { type: "string" }, url_contains: { type: "string" } });
  const waitConditionSchema = closedObject({
    ...conditionSchema.properties,
    network_url_contains: { type: "string" },
    status_min: { type: "integer", minimum: 100, maximum: 599 },
    status_max: { type: "integer", minimum: 100, maximum: 599 },
    network_idle_ms: { type: "integer", minimum: 0, maximum: 10000 },
  });
  const observation = async (mode: string | undefined, objectiveId: string, tabId: string | null | undefined, signal: AbortSignal, caller?: Caller, options?: { within?: BrowserTarget; maxChars?: number }): Promise<BrowserContent[]> => {
    if (!mode || mode === "none") return [];
    // 입력 이후 관측 실패는 입력 실패가 아니다. 재전송을 유도하지 않는다.
    try {
      if (mode === "screenshot") return await screenshotBlock(objectiveId, tabId, signal, undefined, caller);
      return [{ type: "text", text: JSON.stringify(await service.readPage(objectiveId, { tabId, within: options?.within, filter: "interactive", maxChars: options?.maxChars ?? 6000, ...(mode === "delta" ? { delta: true } : {}) })) }];
    } catch (error) { return [{ type: "text", text: JSON.stringify({ observationError: error instanceof Error ? error.message : "unavailable", retryInput: false }) }]; }
  };
  const observe = spec("observe", `Accessibility snapshot with refs (interactive, 12000 chars by default). ${sinceUsage} Choose at most one of since, target (state and attributes) or form_errors (invalid fields and reasons). Scope snapshots/errors with within, elements with target.within. ${targetUsage}`, closedObject({
    target: targetSchema, within: targetSchema, since: { type: "string" }, form_errors: { type: "boolean" }, filter: { type: "string", enum: ["interactive", "all"] }, max_depth: { type: "integer", minimum: 0, maximum: 100 }, max_chars: { type: "integer", minimum: 200, maximum: 50000 }, attributes: { type: "array", maxItems: 20, items: { type: "string" } }, tabId: TAB_ID,
  }), "read", async (args, objectiveId) => {
    const since = typeof args.since === "string" && args.since.trim() ? args.since.trim() : undefined;
    if (args.form_errors === true) {
      if (args.target) throw new BrowserPolicyError("browser_target_invalid", "Use within, not target, with form_errors.");
      if (since) throw new BrowserPolicyError("browser_target_invalid", "since cannot be combined with form_errors.");
      return text(await service.formErrors(objectiveId, args.within, args.tabId));
    }
    if (args.target) {
      if (since) throw new BrowserPolicyError("browser_target_invalid", "since cannot be combined with target.");
      const ref = await service.targetRef(objectiveId, args.target as BrowserTarget, args.tabId);
      return text({ ref, ...await service.elementState(objectiveId, ref, args.attributes ?? [], args.tabId) });
    }
    return text(await service.readPage(objectiveId, { tabId: args.tabId, within: args.within, filter: args.filter ?? "interactive", maxDepth: args.max_depth, maxChars: args.max_chars, ...(since ? { since } : {}) }));
  });
  const waitFor = spec("wait_for", `Wait for URL, element or network conditions separately. ${elementChecks} Status bounds require network_url_contains (finished requests). network_idle_ms measures continuous inactivity. Timeout returns matched=false or errors with require_match. ${targetUsage}`, closedObject({
    condition: waitConditionSchema, timeout_ms: { type: "integer", minimum: 0, maximum: 30000 }, require_match: { type: "boolean" }, tabId: TAB_ID,
  }, ["condition"]), "read", async (args, objectiveId, signal) => {
    const result = await waitForBrowser(service, objectiveId, args.condition as BrowserCondition, args.tabId, signal, args.timeout_ms);
    if (args.require_match === true && !result.matched) {
      return text({ error: "browser_condition_unmet", ...result, retryInput: false }, true);
    }
    return text(result);
  });
  const act = spec("act", `Act once on a control. ${targetUsage} Supply value for fill, select or press (key chord). Only fill takes submit_key. Optional input.browserValidity reports local HTML constraints before submission, not server acceptance. For upload, target a file input or a button that opens a file chooser. Use files within allowed Theater/Objective roots. The button is clicked once even if no chooser opens. Verify via expect (URL or element) or observe (delta since last snapshot). ${elementChecks} Fleet Browser compare tracks visible non-form text via CSS selectors (unique scope, 1–200 rows, stable unique key and unique fields per row, optional summary in scope). Use expect for async updates.`, closedObject({
    action: { type: "string", enum: ["click", "fill", "select", "check", "uncheck", "hover", "press", "upload"] }, target: targetSchema, value: { type: "string" }, submit_key: { type: "string" }, files: { type: "array", minItems: 1, maxItems: 10, items: { type: "string" } }, compare: compareSchema, expect: conditionSchema, timeout_ms: { type: "integer", minimum: 0, maximum: 30000 }, observe: { type: "string", enum: ["none", "snapshot", "delta", "screenshot"] }, observe_within: scopeSchema, observe_max_chars: { type: "integer", minimum: 200, maximum: 50000 }, tabId: TAB_ID,
  }, ["action", "target"]), "write", async (args, objectiveId, signal, caller) => {
    // 배치 안에서도 입력을 보내기 전에 비교 범위를 검증한다.
    const parsed = args.compare === undefined ? undefined : comparePlan.safeParse(args.compare);
    if (parsed && !parsed.success) throw new BrowserPolicyError("browser_compare_invalid", "Pass scope, rows, key and fields as CSS selectors.");
    const plan = parsed?.data;
    const before = plan ? await readActionSnapshot(service, objectiveId, args.tabId, plan) : null;
    const baseline = service.captureSideEffectBaseline?.(objectiveId, caller.spaceId, args.tabId ?? null);
    const dispatch = await actOnBrowser(service, objectiveId, {
      action: args.action,
      target: args.target,
      value: args.value,
      submitKey: typeof args.submit_key === "string" ? args.submit_key : undefined,
      files: Array.isArray(args.files) ? args.files.map(String) : undefined,
      caller,
      tabId: args.tabId,
    }, signal);
    let verification: unknown = { requested: false };
    if (args.expect) {
      try { verification = await waitForBrowser(service, objectiveId, args.expect, args.tabId, signal, args.timeout_ms); }
      catch (error) { verification = { matched: false, error: error instanceof Error ? error.message : "unavailable", retryInput: false }; }
    }
    const sideEffects = baseline ? await service.collectSideEffects?.(objectiveId, caller.spaceId, args.tabId ?? null, baseline, signal) : undefined;
    const beforeOk = before !== null && (!("ok" in before) || before.ok);
    const after = plan && beforeOk && !signal.aborted
      ? await readActionSnapshot(service, objectiveId, args.tabId, plan).catch((err) => ({ ok: false as const, reason: err instanceof Error ? err.message : "snapshot failed" }))
      : null;
    const comparison = plan ? compareActionSnapshots(plan, before, after) : undefined;
    return { content: [{ type: "text", text: JSON.stringify({ input: dispatch, verification, retryInput: false, comparison, ...(sideEffects ? { sideEffects } : {}) }) }, ...await observation(args.observe, objectiveId, args.tabId, signal, caller, { within: args.observe_within as BrowserTarget | undefined, maxChars: typeof args.observe_max_chars === "number" ? args.observe_max_chars : undefined })], isError: false };
  });
  const screenshotKeepLimit = deps.screenshots?.keepLimit ?? BROWSER_SCREENSHOT_KEEP_LIMIT;
  const capture = spec("capture", deps.screenshotDelivery === "inline"
    ? "Capture an image with scale, offset and geometry. Region [x,y,width,height] in viewport CSS pixels."
    : `Capture a local image file with scale, offset and geometry (retains the latest ${screenshotKeepLimit} captures per objective; older files are removed as new ones are saved). Region [x,y,width,height] in viewport CSS pixels.`, closedObject({
      tabId: TAB_ID, region: { type: "array", items: { type: "number" }, minItems: 4, maxItems: 4 }, format: { type: "string", enum: ["jpeg", "png"], description: 'Image format ("jpeg" default; "png" for lossless capture).' },
    }), "read", async (args, objectiveId, signal, caller) => ({ content: await screenshotBlock(objectiveId, args.tabId, signal, args.region ? { x: args.region[0], y: args.region[1], width: args.region[2], height: args.region[3] } : undefined, caller, parseCaptureFormat(args.format)), isError: false }));

  const navigate = spec("navigate", "Open an absolute HTTP(S) URL in Fleet Browser, or pass back, forward or reload. A URL creates a tab if none targeted or selected.", closedObject({
    url: { type: "string" }, tabId: TAB_ID,
  }, ["url"]), "open", async (args, objectiveId, _signal, caller) => {
    const result = await service.navigate(objectiveId, String(args.url), "agent", args.tabId ?? null, caller);
    const httpFailed = result.ok && typeof result.status === "number" && result.status >= 400;
    const ok = result.ok && !httpFailed;
    // 로드 중에 뜬 대화상자로 끝났다 — 항해는 이미 페이지에 갔다.
    const error = !result.ok && result.tab.dialog
      ? service.pageDialogNotice(objectiveId, caller.spaceId, result.tab.id, result.tab.dialog, true)
      : httpFailed
        ? `HTTP ${result.status}`
        : result.error;
    return text({
      ok,
      error,
      ...(typeof result.status === "number" ? { status: result.status } : {}),
      ...(result.timedOut ? { timedOut: true, loading: result.tab.loading } : {}),
      tab: { tabId: result.tab.id, url: result.tab.url, title: result.tab.title },
      ...tabsContext(objectiveId, caller),
      ...spoken(result.note ?? null, deps.language?.() ?? "en"),
    }, !ok);
  });

  const computer = spec("computer", "Click/tap/hover by observed ref or coordinate, scroll_to by ref. Use viewport CSS [x,y] from capture, applying scale then crop offset. Drag from start_coordinate to coordinate. Pass text for type (newline presses Enter) or key (xdotool chord). Only Fleet Browser requires dialog_id from tabs_context or refusal to accept/dismiss dialogs.", closedObject({
    observe: { type: "string", enum: ["none", "snapshot", "delta", "screenshot"] },
    action: { type: "string", enum: ["screenshot", "left_click", "right_click", "double_click", "triple_click", "tap", "type", "key", "scroll", "scroll_to", "left_click_drag", "hover", "wait", "zoom", "accept_dialog", "dismiss_dialog"] },
    coordinate: { type: "array", items: { type: "number" }, minItems: 2, maxItems: 2 },
    geometry_version: { type: "string", description: "Pass Geometry from capture to reject changes in size, scale or top-level scroll. Frame and nested scrolling are not tracked." },
    start_coordinate: { type: "array", items: { type: "number" }, minItems: 2, maxItems: 2 },
    text: { type: "string" },
    scroll_direction: { type: "string", enum: ["up", "down", "left", "right"] },
    scroll_amount: { type: "number", description: "Wheel notches (default 3)." },
    ref: { type: "string" },
    duration: { type: "number", description: "Wait seconds (max 10)." },
    region: { type: "array", items: { type: "number" }, minItems: 4, maxItems: 4, description: "Zoom [x,y,width,height]." },
    dialog_id: { type: "string" },
    prompt_text: { type: "string", description: "For accept_dialog on prompts." },
    tabId: TAB_ID,
  }, ["action"]), (args) => args.action === "screenshot" || args.action === "zoom" || args.action === "wait" ? "read" : "write", async (args, objectiveId, signal, caller) => {
    const tabId = args.tabId ?? null;
    const xy = (value: unknown): { x: number; y: number } => { if (!Array.isArray(value) || value.length !== 2 || !value.every((n) => typeof n === "number" && Number.isFinite(n))) throw new BrowserPolicyError("browser_coordinate_invalid", "coordinate must be [x, y] numbers from the latest screenshot."); return { x: value[0], y: value[1] }; };
    if (args.geometry_version && (args.coordinate || args.start_coordinate) && args.geometry_version !== await service.geometryVersion(objectiveId, tabId)) throw new BrowserPolicyError("browser_viewport_stale", "Viewport or top-level scroll changed since capture. Capture again before using coordinates. No input was dispatched.");
    const trackSideEffects = !["screenshot", "zoom", "wait", "hover", "scroll", "scroll_to"].includes(String(args.action));
    const baseline = trackSideEffects ? service.captureSideEffectBaseline?.(objectiveId, caller.spaceId, tabId) : undefined;
    let dispatchSummary: string | null = null;
    switch (args.action) {
      case "screenshot": return { content: await screenshotBlock(objectiveId, tabId, signal, undefined, caller), isError: false };
      case "zoom": { const r = args.region; if (!Array.isArray(r) || r.length !== 4) throw new BrowserPolicyError("browser_region_invalid", "region must be [x, y, width, height]."); return { content: await screenshotBlock(objectiveId, tabId, signal, { x: r[0], y: r[1], width: r[2], height: r[3] }, caller), isError: false }; }
      case "left_click": case "right_click": case "double_click": case "triple_click": {
        const button = args.action === "right_click" ? "right" as const : "left" as const;
        const clickCount = args.action === "double_click" ? 2 : args.action === "triple_click" ? 3 : 1;
        const hasRef = typeof args.ref === "string" && args.ref.length > 0;
        const hasCoordinate = Array.isArray(args.coordinate);
        if (hasRef && hasCoordinate) throw new BrowserPolicyError("browser_click_target_ambiguous", "Pass either ref or coordinate for click actions, not both.");
        if (!hasRef && !hasCoordinate) throw new BrowserPolicyError("browser_click_target_required", "Click actions require ref (from read_page/find) or coordinate from the latest screenshot.");
        const dispatched = hasRef
          ? await service.clickRef(objectiveId, String(args.ref), { button, clickCount, signal }, tabId)
          : await service.clickAt(objectiveId, xy(args.coordinate).x, xy(args.coordinate).y, { button, clickCount, signal }, tabId);
        const hit = dispatched.hit ? ` hit=${dispatched.hit.selector || dispatched.hit.tag}${dispatched.hit.disabled ? " disabled=true" : ""}${dispatched.hit.text ? ` text=${JSON.stringify(dispatched.hit.text)}` : ""}` : " hit=(none)";
        dispatchSummary = `${args.action}: input dispatched at [${dispatched.x}, ${dispatched.y}]${dispatched.ref ? ` ref=${dispatched.ref}` : ""}${hit}.${dispatched.note ? ` ${dispatched.note}` : ""} This reports pointer dispatch only — confirm with the screenshot or page state; do not assume the control activated.`;
        break;
      }
      case "tap": {
        const hasRef = typeof args.ref === "string" && args.ref.length > 0;
        const hasCoordinate = Array.isArray(args.coordinate);
        if (hasRef && hasCoordinate) throw new BrowserPolicyError("browser_click_target_ambiguous", "Pass either ref or coordinate for tap, not both.");
        if (!hasRef && !hasCoordinate) throw new BrowserPolicyError("browser_click_target_required", "tap requires ref (from observe/read_page/find) or coordinate from the latest screenshot.");
        const dispatched = hasRef
          ? await service.tapRef(objectiveId, String(args.ref), { signal }, tabId)
          : await service.tapAt(objectiveId, xy(args.coordinate).x, xy(args.coordinate).y, { signal }, tabId);
        const hit = dispatched.hit ? ` hit=${dispatched.hit.selector || dispatched.hit.tag}${dispatched.hit.disabled ? " disabled=true" : ""}${dispatched.hit.text ? ` text=${JSON.stringify(dispatched.hit.text)}` : ""}` : " hit=(none)";
        dispatchSummary = `tap: touch input dispatched at [${dispatched.x}, ${dispatched.y}]${dispatched.ref ? ` ref=${dispatched.ref}` : ""}${hit}.${dispatched.note ? ` ${dispatched.note}` : ""} This reports touch dispatch only — confirm with the screenshot or page state; do not assume the control activated.`;
        break;
      }
      case "hover": {
        const hasRef = typeof args.ref === "string" && args.ref.length > 0;
        const hasCoordinate = Array.isArray(args.coordinate);
        if (hasRef && hasCoordinate) throw new BrowserPolicyError("browser_hover_target_ambiguous", "Pass either ref or coordinate for hover, not both.");
        if (!hasRef && !hasCoordinate) throw new BrowserPolicyError("browser_hover_target_required", "hover requires ref or coordinate.");
        if (hasRef) {
          const hovered = await service.hoverRef(objectiveId, String(args.ref), { signal }, tabId);
          dispatchSummary = `hover: pointer moved to [${hovered.x}, ${hovered.y}] ref=${hovered.ref}. Confirm with the screenshot or page state; do not assume success.`;
        } else {
          const { x, y } = xy(args.coordinate);
          await service.mouse(objectiveId, { type: "move", x, y }, tabId);
        }
        break;
      }
      case "left_click_drag": { await service.drag(objectiveId, xy(args.start_coordinate), xy(args.coordinate), tabId); break; }
      case "type": { if (typeof args.text !== "string") throw new BrowserPolicyError("browser_text_required", "text is required for type."); await service.typeText(objectiveId, args.text, tabId); break; }
      case "key": { if (typeof args.text !== "string") throw new BrowserPolicyError("browser_text_required", "text (key chord) is required for key."); await service.keyChord(objectiveId, args.text, tabId); break; }
      case "scroll": {
        const { x, y } = args.coordinate ? xy(args.coordinate) : (() => {
          const info = service.agentTabs(objectiveId, caller, false);
          const targetId = tabId ?? info.currentTabId;
          const targetTab = targetId && Array.isArray(info.tabs) ? info.tabs.find((t) => t.tabId === targetId) : undefined;
          const viewport = targetTab?.viewportOverride ?? info.viewport;
          return { x: viewport.width / 2, y: viewport.height / 2 };
        })();
        const amount = (typeof args.scroll_amount === "number" ? args.scroll_amount : 3) * 100;
        const direction = args.scroll_direction ?? "down";
        await service.mouse(objectiveId, { type: "wheel", x, y, deltaX: direction === "left" ? -amount : direction === "right" ? amount : 0, deltaY: direction === "up" ? -amount : direction === "down" ? amount : 0 }, tabId);
        break;
      }
      case "scroll_to": { if (typeof args.ref !== "string") throw new BrowserPolicyError("browser_ref_required", "ref is required for scroll_to."); await service.scrollToRef(objectiveId, args.ref, tabId); break; }
      case "accept_dialog": case "dismiss_dialog": {
        const accept = args.action === "accept_dialog";
        // 필수로 둔다 — 선택이면 id 없는 답이 늦은 답을 막는 대조를 건너뛴다.
        if (typeof args.dialog_id !== "string" || !args.dialog_id) throw new Error("dialog_id is required for accept_dialog and dismiss_dialog. Read it from tabs_context or the refusal message.");
        const promptText = accept && typeof args.prompt_text === "string" ? args.prompt_text : undefined;
        const dialog = await service.answerDialog(objectiveId, accept, args.dialog_id, tabId, "agent", promptText);
        // 페이지가 쓴 글은 결과에 다시 싣지 않는다 — 대화상자는 id 로만 가리킨다.
        dispatchSummary = dialog?.type === "alert"
          ? `${args.action}: closed the page's alert dialog ${JSON.stringify(args.dialog_id)}. Check the page state; do not assume task success.`
          : dialog?.type === "prompt"
            ? `${args.action}: answered the page's prompt dialog ${JSON.stringify(args.dialog_id)} with ${accept ? "OK" : "Cancel"}. Check the page state; do not assume task success.`
            : `${args.action}: answered the page's confirm dialog ${JSON.stringify(args.dialog_id)} with ${accept ? "OK" : "Cancel"}. Check the page state; do not assume task success.`;
        break;
      }
      case "wait": { const seconds = Math.min(10, Math.max(0, Number(args.duration ?? 1))); await new Promise<void>((resolve) => { const timer = setTimeout(resolve, seconds * 1000); signal.addEventListener("abort", () => { clearTimeout(timer); resolve(); }, { once: true }); }); return text(`Waited for ${seconds} seconds`); }
      default: throw new BrowserPolicyError("browser_action_invalid", `Unknown action ${String(args.action)}.`);
    }
    const summary = dispatchSummary ?? `${args.action}: input dispatched. Confirm with the screenshot or page state; do not assume success.`;
    const sideEffects = baseline ? await service.collectSideEffects?.(objectiveId, caller.spaceId, tabId, baseline, signal) : undefined;
    return { content: [{ type: "text", text: summary }, ...(sideEffects ? [{ type: "text" as const, text: JSON.stringify({ sideEffects }) }] : []), ...await observation(args.observe, objectiveId, tabId, signal, caller)], isError: false };
  });

  const readPage = spec("read_page", `Accessibility tree text with interactive refs (50000 chars by default). ${sinceUsage}`, closedObject({
    filter: { type: "string", enum: ["interactive", "all"] }, since: { type: "string" }, max_chars: { type: "number" }, tabId: TAB_ID,
  }), "read", async (args, objectiveId) => {
    const since = typeof args.since === "string" && args.since.trim() ? args.since.trim() : undefined;
    const page = await service.readPage(objectiveId, { tabId: args.tabId ?? null, filter: args.filter ?? (since ? "interactive" : undefined), maxChars: typeof args.max_chars === "number" ? args.max_chars : 50_000, ...(since ? { since } : {}) });
    const body = page.text || "(empty page)";
    if (!page.delta && page.observationId) {
      const meta = `[observationId: ${page.observationId}${page.fallbackReason ? `; fallback=full (${page.fallbackReason})` : ""}]`;
      return text(`${meta}\n${body}`);
    }
    return text(body);
  });

  const find = spec("find", "Pass exactly one of query (role/name words only) or ref (exact ID). Preserves observe refs.", closedObject({
    query: { type: "string", minLength: 1, maxLength: 400 }, ref: { type: "string", minLength: 1, maxLength: 128 }, tabId: TAB_ID,
  }), "read", async (args, objectiveId) => text(await findInBrowser(service, objectiveId, { query: typeof args.query === "string" ? args.query : undefined, ref: typeof args.ref === "string" ? args.ref : undefined, tabId: args.tabId ?? null })));

  const formInput = spec("form_input", "Set an observed ref and fire input/change. Optional browserValidity reports local HTML constraints, not server acceptance. Use strings for text, option value or label for selects, \"true\"/\"false\" for checkboxes/radios.", closedObject({
    ref: { type: "string" }, value: { type: "string" }, tabId: TAB_ID,
  }, ["ref", "value"]), "write", async (args, objectiveId, signal, caller) => {
    const baseline = service.captureSideEffectBaseline?.(objectiveId, caller.spaceId, args.tabId ?? null);
    const outcome = await service.formInput(objectiveId, String(args.ref), args.value, args.tabId ?? null);
    if (!/^(set|selected |checked$|unchecked$)/.test(outcome.result)) {
      throw new BrowserPolicyError("browser_control_invalid", outcome.result, { ref: args.ref });
    }
    const sideEffects = baseline ? await service.collectSideEffects?.(objectiveId, caller.spaceId, args.tabId ?? null, baseline, signal) : undefined;
    return text({ ref: args.ref, ...outcome, ...(sideEffects ? { sideEffects } : {}) });
  });

  const getPageText = spec("get_page_text", "Read visible article/main text or body, including open shadow DOM and same-origin frames.", closedObject({
    tabId: TAB_ID,
  }), "read", async (args, objectiveId) => text(await service.pageText(objectiveId, args.tabId ?? null)));

  const consoleMessages = spec("read_console_messages", "Console and uncaught errors, newest last (default 100). pattern filters text or level by case-insensitive regex. Invalid regex disables filtering.", closedObject({
    pattern: { type: "string" }, limit: { type: "number" }, tabId: TAB_ID,
  }), "read", async (args, objectiveId) => text(service.consoleMessages(objectiveId, { tabId: args.tabId ?? null, pattern: args.pattern, limit: args.limit }).map((entry) => `${new Date(entry.at).toISOString()} [${entry.level}] ${entry.text}${entry.url ? ` (${entry.url}:${entry.line ?? 0})` : ""}`).join("\n") || "(no console messages)"));

  const network = spec("read_network_requests", "List requests since navigation by regex pattern or comma-separated resourceType. errors_only keeps failures and HTTP 400+. include_previous_navigation adds only previous navigation failures. Use requestId for sanitized diagnostics and body (64 KB max).", closedObject({
    pattern: { type: "string" },
    resourceType: { type: "string" },
    errors_only: { type: "boolean" },
    include_previous_navigation: { type: "boolean" },
    includeDataUrls: { type: "boolean" },
    limit: { type: "number" },
    requestId: { type: "string" },
    tabId: TAB_ID,
  }), "read", async (args, objectiveId) => {
    const includePreviousNavigation = args.include_previous_navigation === true;
    if (typeof args.requestId === "string") {
      return text(await service.networkRequestDetail(objectiveId, args.requestId, { tabId: args.tabId ?? null, includePreviousNavigation }));
    }
    return text(
      service.networkRequests(objectiveId, {
        tabId: args.tabId ?? null,
        pattern: args.pattern,
        resourceType: typeof args.resourceType === "string" ? args.resourceType : undefined,
        includeDataUrls: args.includeDataUrls === true,
        errorsOnly: args.errors_only === true,
        includePreviousNavigation,
        limit: args.limit,
      }).map((entry) => `${entry.navigation === "previous" ? "[prev-nav] " : ""}${entry.requestId} ${entry.method} ${entry.status ?? (entry.failed ? "FAILED" : "…")} ${entry.type} ${entry.url}${entry.failed ? ` (${entry.failed})` : ""}${entry.size ? ` ${entry.size}B` : ""}${entry.durationMs !== null ? ` ${entry.durationMs}ms` : ""}`).join("\n") || "(no requests recorded)",
    );
  });

  const javascript = spec("javascript_tool", "Run page JavaScript and return the awaited JSON result. Accepts expressions, statements, top-level await or return.", closedObject({
    code: { type: "string", minLength: 1, maxLength: 20_000 }, tabId: TAB_ID,
  }, ["code"]), "write", async (args, objectiveId) => { const result = await service.evaluate(objectiveId, String(args.code), args.tabId ?? null); return result.error ? text({ error: "javascript_failed", message: result.error }, true) : text(result.value === undefined ? "undefined" : result.value); });

  const defaultCollab = deps.defaultSpaceUserTabCollaboration === true;

  const resizeWindow = spec("resize_window", defaultCollab
    ? "Resize the entire space unless tabId targets one tab (including a user-opened default-space tab without force). Use mobile (375x812, touch), tablet (768x1024, touch), desktop (native) or explicit CSS width and height (explicit dimensions override preset defaults), plus optional touch emulation, colorScheme or reducedMotion. force overrides another participant's tab ownership."
    : "Resize the entire space unless tabId targets one tab. Use mobile (375x812, touch), tablet (768x1024, touch), desktop (native) or explicit CSS width and height (explicit dimensions override preset defaults), plus optional touch emulation, colorScheme or reducedMotion. force overrides others' tab ownership.", closedObject({
      preset: { type: "string", enum: ["mobile", "tablet", "desktop"] }, width: { type: "number" }, height: { type: "number" }, touch: { type: "boolean", description: "Enable or disable touch emulation (defaults to true for mobile/tablet presets, false for desktop/custom)." }, colorScheme: { type: "string", enum: ["light", "dark", "system"] }, reducedMotion: { type: "string", enum: ["reduce", "no-preference", "system"] }, tabId: TAB_ID, force: { type: "boolean" },
    }), "change", async (args, objectiveId, _signal, caller) => {
    const preset = args.preset === "desktop" ? "responsive" : args.preset;
    const targetTabId = typeof args.tabId === "string" && args.tabId ? args.tabId : undefined;
    if (targetTabId) service.assertOwnTab(objectiveId, caller, targetTabId, { checkOwnership: true, force: args.force === true, action: "resize" });
    else service.assertSpaceResizeAllowed?.(objectiveId, caller, { force: args.force === true });
    const viewport = await service.setViewport(objectiveId, { preset, width: typeof args.width === "number" ? args.width : undefined, height: typeof args.height === "number" ? args.height : undefined, touch: typeof args.touch === "boolean" ? args.touch : undefined, colorScheme: args.colorScheme === "system" ? null : args.colorScheme, reducedMotion: args.reducedMotion === "system" ? null : args.reducedMotion }, "agent", caller.spaceId, targetTabId ? { tabId: targetTabId } : undefined);
    return text({ viewport, ...(targetTabId ? { tabId: targetTabId, scope: "tab" } : { scope: "space" }) });
  });

  const tabsContextTool = spec("tabs_context", defaultCollab
    ? "List Fleet tabs (including the user's default-space tabs), selection, owners and locks. all:true adds other spaces and other sessions' read-only tabs."
    : "List Fleet tabs, selection, owners and locks. all:true adds other spaces and read-only default-space tabs.", closedObject({ all: { type: "boolean" } }), "none", async (args, objectiveId, _signal, caller) => text({ ...tabsContext(objectiveId, caller, args.all === true), ...spoken(tunnelNote(deps.remote?.() ?? null), "en") }));
  const tabsCreate = spec("tabs_create", "Open a new Fleet tab, optionally navigating directly to an absolute HTTP(S) URL.", closedObject({
    url: { type: "string" },
  }), "change", async (args, objectiveId, _signal, caller) => {
    const rawUrl = typeof args.url === "string" ? args.url.trim() : "";
    if (!rawUrl) {
      const tab = await service.createTab(objectiveId, null, "agent", { caller });
      return text({ tabId: tab.id });
    }
    if (rawUrl === "back" || rawUrl === "forward" || rawUrl === "reload") {
      throw new BrowserPolicyError("browser_url_invalid", "That address couldn't be opened here.", { url: rawUrl });
    }
    const result = await service.navigate(objectiveId, rawUrl, "agent", null, caller);
    const httpFailed = result.ok && typeof result.status === "number" && result.status >= 400;
    const ok = result.ok && !httpFailed;
    const error = !result.ok && result.tab.dialog
      ? service.pageDialogNotice(objectiveId, caller.spaceId, result.tab.id, result.tab.dialog, true)
      : httpFailed
        ? `HTTP ${result.status}`
        : result.error;
    return text({
      tabId: result.tab.id,
      url: result.tab.url,
      title: result.tab.title,
      ok,
      error,
      ...(typeof result.status === "number" ? { status: result.status } : {}),
      ...(result.timedOut ? { timedOut: true, loading: result.tab.loading } : {}),
      ...spoken(result.note ?? null, deps.language?.() ?? "en"),
    }, !ok);
  });
  const tabsClose = spec("tabs_close", defaultCollab
    ? "Close your tab or a user-opened tab in the default space without force (blocked only under active user control). force overrides another participant's ownership or active use."
    : "Close a tab in your space. force overrides another participant's ownership or use.", closedObject({ tabId: { type: "string" }, force: { type: "boolean" } }, ["tabId"]), "change", async (args, objectiveId, _signal, caller) => {
    const tabId = String(args.tabId);
    service.assertOwnTab(objectiveId, caller, tabId, { checkOwnership: true, force: args.force === true, action: "close" });
    await service.closeTab(objectiveId, tabId);
    return text({ closed: tabId, ...tabsContext(objectiveId, caller) });
  });
  const tabsSelect = spec("tabs_select", defaultCollab
    ? "Select your tab or a user-opened tab in the default space privately. show reveals it to the user."
    : "Select a tab in your space privately. show reveals it to the user.", closedObject({ tabId: { type: "string" }, show: { type: "boolean" } }, ["tabId"]), "change", async (args, objectiveId, _signal, caller) => {
    const tabId = String(args.tabId);
    service.setCurrentTab(objectiveId, caller, tabId);
    if (args.show === true) await service.selectTab(objectiveId, tabId);
    return text(tabsContext(objectiveId, caller));
  });

  const compareTabs = spec("compare_tabs", defaultCollab
    ? `Compare selected fields across two distinct writable tabs in your space (including user-opened default-space tabs; non-atomic, default expect="equal"). page_dimensions excludes target and attributes. element_state requires target and allows nonsensitive attributes. Use ${refFreeTargetUsage}`
    : `Compare selected fields across two distinct owned tabs in your space (non-atomic, default expect="equal"). page_dimensions excludes target and attributes. element_state requires target and allows nonsensitive attributes. Use ${refFreeTargetUsage}`, closedObject({
    left_tab_id: { type: "string", minLength: 1 },
    right_tab_id: { type: "string", minLength: 1 },
    kind: { type: "string", enum: ["element_state", "page_dimensions"] },
    target: targetSchema,
    attributes: { type: "array", maxItems: 20, items: { type: "string" } },
    fields: { type: "array", maxItems: 20, items: { type: "string" } },
    expect: { type: "string", enum: ["equal", "different"] },
  }, ["left_tab_id", "right_tab_id", "kind"]), "none", async (args, objectiveId, _signal, caller) => {
    const leftTabId = String(args.left_tab_id ?? "").trim();
    const rightTabId = String(args.right_tab_id ?? "").trim();
    if (!leftTabId || !rightTabId || leftTabId === rightTabId) {
      throw new BrowserPolicyError("browser_compare_invalid", "Pass two distinct owned tab IDs (left_tab_id and right_tab_id).");
    }
    service.assertOwnTab(objectiveId, caller, leftTabId);
    service.assertOwnTab(objectiveId, caller, rightTabId);
    for (const tabId of [leftTabId, rightTabId]) {
      const open = service.tabDialog(objectiveId, tabId);
      if (open) return text({ error: "browser_dialog_open", message: service.pageDialogNotice(objectiveId, caller.spaceId, tabId, open, false), dialog_id: open.id, tabId }, true);
    }
    return text(await compareTabsInBrowser(service, objectiveId, {
      leftTabId,
      rightTabId,
      kind: args.kind as BrowserCompareKind,
      target: args.target as BrowserTarget | undefined,
      attributes: Array.isArray(args.attributes) ? args.attributes.map(String) : undefined,
      fields: Array.isArray(args.fields) ? args.fields.map(String) : undefined,
      expect: args.expect as BrowserCompareExpect | undefined,
    }));
  });

  /**
   * 제어권 주고받기. 결과의 note 는 상황마다 다음 행동 하나를 말한다 — 돌아왔으면 다시 읽고, 아직이면 다시 기다린다.
   * 이 도구의 설명·note 는 '프롬프트 자문'을 거친 문구다.
   */
  const handoff = spec("handoff", `request gives the user control and waits. Provide a reason describing their step without selectors or private values. Set kind="login" for sign-in/2FA. Use wait to keep waiting without changing the request (default timeout ${BROWSER_HANDOFF_MAX_MS} ms). Only general requests allow ref (current nonsensitive field) and observe (read one public non-form element on return in the same tab/document). For observe.target use ${refFreeTargetUsage} Control return, targetChange and reported outcome never prove login or payment. Recheck before resuming.`, closedObject({
    action: { type: "string", enum: ["wait", "request"] }, reason: { type: "string", maxLength: 200 }, ref: { type: "string" }, kind: { type: "string", enum: ["login", "general"] }, observe: handoffObserveSchema, timeout_ms: { type: "integer", minimum: 0, maximum: BROWSER_HANDOFF_MAX_MS },
  }, ["action"]), "none", async (args, objectiveId, signal, caller) => {
    if (args.action !== "wait" && args.action !== "request") throw new BrowserPolicyError("browser_action_invalid", `Unknown action ${String(args.action)}.`);
    const kind: BrowserHandoffKind | undefined = args.kind === "login" || args.kind === "general" ? args.kind : undefined;
    const handoffInput = {
      action: args.action as "wait" | "request",
      reason: args.reason,
      timeoutMs: typeof args.timeout_ms === "number" ? args.timeout_ms : undefined,
      ...(kind ? { kind } : {}),
      ...(args.action === "request" && typeof args.ref === "string" && args.ref.trim() ? { ref: args.ref.trim() } : {}),
      ...(args.observe !== undefined ? { observe: args.observe as HandoffObserveSpec } : {}),
    };
    const result = await service.handoff(objectiveId, caller, handoffInput, signal);
    const rawOutcome = (result as { outcome?: unknown }).outcome;
    if (!result.returned) {
      const outcome: BrowserHandoffOutcome | null = rawOutcome === "completed" || rawOutcome === "incomplete" || rawOutcome === "unknown" ? rawOutcome : null;
      return text({ ...result, outcome, note: 'The person still has control. Call handoff with action "wait" again.' });
    }
    const outcome: BrowserHandoffOutcome = rawOutcome === "completed" || rawOutcome === "incomplete" || rawOutcome === "unknown" ? rawOutcome : "unknown";
    const baseNote = outcome === "completed"
      ? "You have control. The person self-reported the step as completed, which is not proof of authentication, payment, or page state — read the page again to verify before resuming."
      : outcome === "incomplete"
        ? "You have control. The person marked the requested step incomplete (cancelled or deferred). Do not assume it succeeded; read the page before deciding next steps."
        : "You have control, but the step outcome is unknown (no completion choice recorded). Read the page again before resuming; control return is not task completion or approval.";
    const obs = (result as { observation?: { status?: string; reason?: string } }).observation;
    const note = obs?.status === "observed"
      ? `${baseNote} The separate observation field reflects only the requested public element on the same tab/document, distinct from the person's outcome.`
      : obs?.status === "skipped"
        ? `${baseNote} Post-return observation was skipped (${obs.reason ?? "unavailable"}); read the page before resuming.`
        : baseNote;
    return text({ ...result, outcome, note });
  });

  const singles = [observe, act, waitFor, capture, navigate, computer, readPage, find, formInput, getPageText, consoleMessages, network, javascript, resizeWindow, tabsContextTool, tabsCreate, tabsClose, tabsSelect, compareTabs];
  // handoff 는 배치에 넣지 않는다 — 제어가 돌아온 뒤 페이지를 다시 읽지 않고 뒤 스텝이 이어지면 안 된다.
  const byName = new Map(singles.map((tool) => [tool.id, { tool, schema: schemaFor(tool) }]));

  const readBatchTabs = (objectiveId: string, caller: Caller) => {
    if (!objectiveId || typeof service.agentTabs !== "function") return null;
    try { return service.agentTabs(objectiveId, caller, false); } catch { return null; }
  };
  const compactBatchNavigateTabs = (content: BrowserContent[], indices: number[], latest: ReturnType<typeof tabsContext> | null) => {
    for (const idx of indices.slice(0, -1)) {
      const block = content[idx];
      if (!block || block.type !== "text") continue;
      try {
        const { tabs: _tabs, viewport: _viewport, userControl: _userControl, ...rest } = JSON.parse(block.text) as Record<string, unknown>;
        content[idx] = { type: "text", text: JSON.stringify(rest) };
      } catch { /* leave original */ }
    }
    if (!latest) return;
    const lastIdx = indices[indices.length - 1]!;
    const lastBlock = content[lastIdx];
    if (!lastBlock || lastBlock.type !== "text") return;
    try {
      const parsed = JSON.parse(lastBlock.text) as Record<string, unknown>;
      content[lastIdx] = { type: "text", text: JSON.stringify({ ...parsed, ...latest }) };
    } catch { /* leave original */ }
  };

  const batch: AgentToolSpec = {
    id: "browser_batch", tag: "browser_batch", title: "browser_batch", promptSnippet: "", whenToUse: [], whenNotToUse: [], usageGuidelines: [],
    description: `Run {name,input} steps sequentially, excluding handoff and nested batches. Use coordinates from the pre-batch screenshot. Stop without retry on error, failed only_if (immediate URL or element check before step) or failed require_match (wait_for, act with expect or compare_tabs only). ${elementChecks} ${targetUsage}`,
    parameters: closedObject({
      actions: {
        type: "array",
        minItems: 1,
        maxItems: 20,
        items: closedObject({
          name: { type: "string" },
          input: { type: "object" },
          require_match: { type: "boolean" },
          only_if: conditionSchema,
        }, ["name"]),
      },
      compact_tabs: {
        type: "boolean",
        description: "Keep only the final tabs list across routine navigations.",
      },
    }, ["actions"]),
    execute: async (args, context) => {
      const batchArgs = args as { actions?: { name: string; input?: Record<string, unknown>; require_match?: boolean; only_if?: BrowserCondition }[]; compact_tabs?: boolean };
      const actions = batchArgs.actions ?? [];
      const compactTabs = batchArgs.compact_tabs !== false;
      const content: BrowserContent[] = [];
      // 스텝마다 새 호출이 열리므로 「중단」은 세대로 이어 본다 — 한 번 눌렸으면 남은 스텝은 시작하지 않는다.
      const objectiveId = context.sessionLabel ?? "";
      const participantId = participantOf(context) ?? objectiveId;
      const serial = service.interruptSerial(objectiveId, participantId);
      const caller = callerOf(context, objectiveId);
      let prevTabs = compactTabs ? readBatchTabs(objectiveId, caller) : null;
      let compactSafe = compactTabs && prevTabs !== null;
      const navPayloadIndices: number[] = [];
      let tabAddedAfterLastNav = false;
      for (const [index, action] of actions.entries()) {
        if (service.interruptSerial(objectiveId, participantId) !== serial) { content.push({ type: "text", text: `Step ${index + 1}: batch stopped — the user interrupted the browser. Do not retry automatically; read the page again if you continue.` }); return { content, isError: true }; }
        const step = byName.get(action.name);
        if (!step || action.name === "browser_batch") { content.push({ type: "text", text: `Step ${index + 1}: unknown tool ${action.name}; batch stopped.` }); return { content, isError: true }; }
        const { tool, schema } = step;
        const normalized = normalizeBrowserToolArgs(action.name, action.input ?? {});
        const parsed = schema.safeParse(normalized);
        if (!parsed.success) {
          content.push({
            type: "text",
            text: JSON.stringify({
              error: "browser_arguments_invalid",
              step: index + 1,
              tool: action.name,
              issues: parsed.error.issues.map((issue) => describeArgumentIssue(normalized, issue)),
            }),
          });
          return { content, isError: true };
        }
        const stepInput = parsed.data as Record<string, unknown>;
        if (action.require_match === true && action.name !== "wait_for" && action.name !== "compare_tabs" && !(action.name === "act" && stepInput.expect)) {
          content.push({ type: "text", text: JSON.stringify({ error: "browser_condition_invalid", step: index + 1, message: "require_match needs wait_for, act with expect, or compare_tabs. No action sent for this step." }) });
          return { content, isError: true };
        }
        if (action.only_if) {
          const guardInput: Record<string, unknown> = {
            condition: action.only_if,
            timeout_ms: 0,
            require_match: true,
            ...(typeof stepInput.tabId === "string" ? { tabId: stepInput.tabId } : {}),
          };
          const guard = await waitFor.execute(guardInput, context) as ToolResult;
          if (guard.isError) {
            content.push({ type: "text", text: `— step ${index + 1}: ${action.name} (skipped: only_if condition not met)` }, ...guard.content);
            return { content, isError: true };
          }
        }
        const result = await tool.execute(stepInput, context) as ToolResult;
        const payloadIdx = content.length + 1;
        content.push({ type: "text", text: `— step ${index + 1}: ${action.name}` }, ...result.content);
        if (result.isError) return { content, isError: true };
        if (compactSafe) {
          if (action.name === "tabs_context" || action.name === "tabs_select" || action.name === "tabs_close") {
            compactSafe = false;
          } else {
            const nextTabs = readBatchTabs(objectiveId, caller);
            const prevIds = new Set(prevTabs!.tabs.map((t) => t.tabId));
            const nextIds = nextTabs ? new Set(nextTabs.tabs.map((t) => t.tabId)) : null;
            const added = nextIds ? [...nextIds].filter((id) => !prevIds.has(id)) : [];
            const removed = nextIds ? [...prevIds].filter((id) => !nextIds.has(id)) : [];
            const allowAdd = added.length === 1 && (action.name === "tabs_create" || (action.name === "navigate" && typeof stepInput.tabId !== "string" && prevTabs!.currentTabId === null));
            if (!nextTabs || nextTabs.tabs.some((t) => t.dialog !== undefined) || removed.length > 0 || (added.length > 0 && !allowAdd)) {
              compactSafe = false;
            } else {
              if (action.name === "navigate") {
                if (result.content.length === 1 && result.content[0]?.type === "text") navPayloadIndices.push(payloadIdx);
                tabAddedAfterLastNav = false;
              } else if (added.length > 0 && navPayloadIndices.length > 0) {
                tabAddedAfterLastNav = true;
              }
              prevTabs = nextTabs;
            }
          }
        }
        if (action.require_match === true) {
          const firstText = result.content.find((block): block is TextBlock => block.type === "text")?.text ?? "";
          const failed = batchStepConditionFailure(action.name, firstText);
          if (failed) {
            content.push({ type: "text", text: JSON.stringify({ error: "browser_condition_unmet", step: index + 1, tool: action.name, matched: false, reason: failed.reason, retryInput: false }) });
            return { content, isError: true };
          }
        }
      }
      if (compactSafe && navPayloadIndices.length > 1) {
        compactBatchNavigateTabs(content, navPayloadIndices, tabAddedAfterLastNav ? prevTabs : null);
      }
      return { content, isError: false };
    },
  };

  return [...singles, handoff, batch];
}
