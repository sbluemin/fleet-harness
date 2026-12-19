import type { AgentToolCtx, AgentToolSpec } from "@fleet-console/agent-runtime/tools";
import { DESKTOP_BROWSER_DEFAULT_SPACE_ID } from "@fleet-console/protocol/desktop";
import { BROWSER_HANDOFF_MAX_MS, BrowserPolicyError, HANDOFF_OBSERVE_ALLOWED_ATTRIBUTES, type BrowserCaller, type BrowserService, type HandoffObserveSpec } from "./service.js";
import { PageDialogOpenError, type BrowserPageDialog } from "./desktop-engine.js";
import { z } from "zod";
import { actOnBrowser, batchStepConditionFailure, compareActionSnapshots, readActionSnapshot, compareTabsInBrowser, findInBrowser, waitForBrowser, type BrowserCompareExpect, type BrowserCompareKind, type BrowserCondition, type BrowserTarget } from "./semantic.js";
import type { BrowserScreenshotStore } from "./screenshot-store.js";

const css = z.string().trim().min(1).max(200);
const comparePlan = z.strictObject({
  scope: css.describe("Unique region CSS selector in the main document."),
  rows: css.describe("Row CSS selector inside scope (1–200 rows)."),
  key: css.describe("CSS selector for a stable, unique visible name in each row."),
  fields: z.array(css).min(1).max(12).describe("Visible text selectors, each unique in each row. Form controls are excluded."),
  summary: z.array(css).max(5).optional().describe("Additional visible text selectors, each unique inside scope, e.g. a completion status."),
}).describe("Compare text before and after this action only. Returns changed fields or comparable:false if rows cannot be paired. Use expect for async updates.");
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
export type BrowserToolCtx = AgentToolCtx & { readonly participantId?: string; readonly spaceId?: string; readonly ownerId?: string };
const participantOf = (context: AgentToolCtx): string | undefined => (context as BrowserToolCtx).participantId;
/** 호출자 — 작업 탭의 주인(participantId), 그 스페이스, 그 묶음. MCP 호스트가 싣지 않으면 디폴트 스페이스에 선 자기 혼자의 묶음이다. */
type Caller = BrowserCaller;
const callerOf = (context: AgentToolCtx, browserId: string): Caller => {
  const participantId = participantOf(context) ?? browserId;
  return { participantId, spaceId: (context as BrowserToolCtx).spaceId ?? DESKTOP_BROWSER_DEFAULT_SPACE_ID, ownerId: (context as BrowserToolCtx).ownerId ?? participantId };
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
type BrowserContent = TextBlock | { type: "image"; data: string; mimeType: "image/jpeg" };
type ToolResult = { content: BrowserContent[]; isError: boolean };

function text(value: unknown, isError = false): ToolResult {
  return { content: [{ type: "text", text: typeof value === "string" ? value : JSON.stringify(value) }], isError };
}

function failure(error: unknown): ToolResult {
  if (error instanceof BrowserPolicyError) return text({ error: error.code, message: error.message, ...error.detail }, true);
  const message = error instanceof Error ? error.message : "browser_tool_failed";
  const aborted = /abort|interrupted|browser_engine_closed/i.test(message);
  return text({ error: aborted ? "browser_call_interrupted" : "browser_tool_failed", message: aborted ? "The call was interrupted (the user stopped the agent or the tab closed). Do not retry automatically; read the page again if you continue." : message }, true);
}

const TAB_ID = { type: "string", description: "Target tab ID." };

/**
 * 서버 instructions — 공유·스페이스·작업 탭·제어권 원칙을 한 번만 말한다. 도구 설명은 각 도구의 고유 동작만 말하고 이 원칙을 되풀이하지 않는다.
 * 다른 스페이스와, 디폴트 스페이스에서 남이 연 탭은 읽기만 된다.
 */
export const BROWSER_MCP_INSTRUCTIONS = [
  "Use fleet-browser for isolated browsing without the user's Chrome profile; use fleet-chrome for the user's logged-in Chrome tabs. Never switch browsers on disconnect.",
  "Fleet Browser is shared Console-wide and divided into spaces. All spaces share cookies and login state in one browser profile. Each commodore has one space, shared by that commodore and the commanders and members of its objectives. Sessions that belong to no commodore, and the person's own tabs, are in the default space.",
  "Your current-tab selection is private; tabs are shared. For tab-targeted calls, omitted tabId uses your current-tab selection: the tab in your space that you last opened, navigated, or chose with tabs_select. Other agents and the person never change it. Closing the selected tab clears it.",
  "Calls do not switch the displayed tab; tabs_select(show:true) reveals a tab.",
  "tabs_context(all:true) lists the other spaces. Tabs in other spaces, and tabs in the default space that you did not open, are read-only and require explicit tabId; JavaScript is refused there.",
  "Within a shared space, tabs owned or occupied by another participant are protected from writes, tabs_close, and space-wide resize_window (tab_owned_by_other). Use your own tab, pass explicit tabId for single-tab resize, or pass force:true on tabs_close/resize_window when overriding is intended.",
  "The person can take control of your space (or hold the requested tab during a non-login handoff, while login handoffs and explicit manual control lock the whole space). tabs_context reports active human control scope (userControl and per-tab writesBlocked) using the same control state as Console so you can wait only on blocked writes while continuing allowed reads and unlocked-tab work. While locked, calls that change the locked tab/space state, all JavaScript calls, and in-flight wait_for on manual takeover are refused with browser_user_in_control. When control returns to the agent, prior element refs are invalidated (browser_ref_stale_after_user_control); re-observe with observe, read_page, or find before acting, or pass handoff.observe (selector or role/name only) on a non-login request to re-read one narrow public element on the same tab/document immediately after return.",
  "Row-scoped refs (inside table rows or list items) record their row context at observation time; if the row's content changes before dispatch, input is blocked with browser_ref_row_changed (dispatched: false) — re-observe with observe({ since: \"<observationId>\" }) or observe({ since: \"last\" }) before retrying. For initial observation or change checks on large pages/tables, prefer observe and observe({ since: \"last\" }) (or read_page({ since: \"last\" })), which work across prior observe and read_page calls, or act/computer({ observe: \"delta\" }) to receive only changed rows, fresh refs, alerts, and changed page text without full-snapshot truncation.",
].join("\n\n");

/** 열린 대화상자가 막는 호출인가 — 대화상자에 답하는 동작, 페이지에 닿지 않는 기다림, 이미 모아 둔 기록 읽기는 그대로 간다. */
function touchesPage(id: string, args: Record<string, any>): boolean {
  if (id === "computer") return args.action !== "accept_dialog" && args.action !== "dismiss_dialog" && args.action !== "wait";
  if (id === "read_network_requests") return typeof args.requestId === "string";
  return id !== "read_console_messages";
}

function summarizeActionLabel(tool: string, args: Record<string, any>): string {
  switch (tool) {
    case "navigate": return `navigate ${String(args.url ?? "").slice(0, 60)}`;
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

export function createBrowserToolSpecs(deps: BrowserToolDeps): AgentToolSpec[] {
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
  const screenshotBlock = async (objectiveId: string, tabId: string | null | undefined, signal: AbortSignal, clip?: { x: number; y: number; width: number; height: number }, caller?: Caller): Promise<BrowserContent[]> => {
    const shot = await service.screenshot(objectiveId, { tabId, clip, format: "jpeg", signal });
    const pixelLine = shot.pixels ? `Image ${shot.pixels.width}x${shot.pixels.height} pixels; pixel-to-CSS scale [${shot.width / shot.pixels.width}, ${shot.height / shot.pixels.height}]. Geometry ${shot.geometryVersion}.` : "";
    const viewportLine = `Reported viewport ${shot.viewport.width}x${shot.viewport.height} (${shot.viewport.preset}${shot.viewport.followsPane ? ", follows pane" : ", emulated"}).`;
    const layoutLine = shot.layout ? `Page layout metrics ${shot.layout.width}x${shot.layout.height}.` : "Page layout metrics unavailable.";
    const stale = shot.staleViewport
      ? " WARNING: stored viewport disagreed with page layout before this capture — prior screenshot coordinates may be stale; take a fresh screenshot before clicking by coordinate."
      : "";
    const origin = clip ? `Capture offset in the viewport is [${clip.x}, ${clip.y}]; add this offset to points measured in the cropped image.` : "Capture offset in the viewport is [0, 0].";
    const geometry = `Screenshot capture ${shot.width}x${shot.height} CSS px. ${pixelLine} ${viewportLine} ${layoutLine}${stale} ${origin} Coordinates for computer actions are CSS pixels relative to the top-left of the viewport, not the crop.`;
    // 끊긴 호출은 파일을 남기지 않는다 — 브라우저를 거두면 이 호출은 그 자리에서 끊기고 회수도 이미 지나갔으므로,
    // 여기서 쓰면 사람이 거둔 페이지의 사본이 디렉터리를 되살리며 남는다. 결과 자체도 어차피 버려진다.
    if (signal.aborted) return [{ type: "text", text: geometry }];
    if (deps.screenshotDelivery === "inline") return [{ type: "text", text: geometry }, { type: "image", data: shot.data, mimeType: "image/jpeg" }];
    try {
      // 사본은 부른 쪽 묶음의 자리에 둔다 — Objective 를 거둘 때 그 Objective 가 찍은 장만 함께 거둔다.
      const filePath = deps.screenshots.save(caller?.ownerId ?? objectiveId, Buffer.from(shot.data, "base64"), "jpg");
      return [{ type: "text", text: `${geometry}\nThe image was written to this machine — the same machine you are running on. Read the image file to see it: ${filePath}` }];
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
   */
  const scopeSchema = {
    type: "object",
    description: "Unique ancestor scope: pass exactly one of ref, selector, or role (+ optional name/exact). Never combine modes.",
    properties: {
      ref: { type: "string", description: "Element ref from observe/read_page/find." },
      selector: { type: "string", description: "Unique CSS selector." },
      role: { type: "string", description: "Accessible role (e.g. button, textbox, link)." },
      name: { type: "string", description: "Accessible name." },
      exact: { type: "boolean", description: "Exact name match. Default true." },
    },
    additionalProperties: false,
  };
  const targetSchema = {
    type: "object",
    description: "Exactly one of ref, selector, or role/name; never combine them. selector and role/name take an optional within: a unique ancestor in one of the same forms. A ref is already unique and takes no within.",
    properties: {
      ref: { type: "string", description: "Exactly as observe/read_page/find printed it; never invent or edit." },
      selector: { type: "string", description: "Unique CSS selector." },
      role: { type: "string", description: "Accessible role (e.g. button, textbox, link)." },
      name: { type: "string", description: "Accessible name." },
      exact: { type: "boolean", description: "Exact name match. Default true." },
      within: { ...scopeSchema, properties: { ...scopeSchema.properties,
        cells: { type: "array", minItems: 1, maxItems: 10, items: { type: "string", minLength: 1 }, description: "With role:'row' only, instead of name/exact. Match a single row containing all distinct exact cell texts." },
      } },
    },
    additionalProperties: false,
  };
  const handoffObserveScopeSchema = {
    type: "object",
    description: "Unique ancestor scope for post-return public observation: pass exactly one of selector or role (+ optional name/exact, or cells with role:'row'). Never pass ref.",
    properties: {
      selector: { type: "string", description: "Unique CSS selector." },
      role: { type: "string", description: "Accessible role (e.g. main, region, row)." },
      name: { type: "string", description: "Accessible name." },
      exact: { type: "boolean", description: "Exact name match. Default true." },
      cells: { type: "array", minItems: 1, maxItems: 10, items: { type: "string", minLength: 1 }, description: "With role:'row' only, instead of name/exact. Match a single row containing all distinct exact cell texts." },
    },
    additionalProperties: false,
  };
  const handoffObserveTargetSchema = {
    type: "object",
    description: "Narrow public element to re-read after return: pass exactly one of selector or role/name, optionally with within. Never pass ref (refs are invalidated on user control return).",
    properties: {
      selector: { type: "string", description: "Unique CSS selector." },
      role: { type: "string", description: "Accessible role (e.g. link, heading, status)." },
      name: { type: "string", description: "Accessible name." },
      exact: { type: "boolean", description: "Exact name match. Default true." },
      within: handoffObserveScopeSchema,
    },
    additionalProperties: false,
  };
  const handoffObserveSchema = {
    type: "object",
    description: "Optional narrow public element to re-read on the same tab and same document immediately after control returns (action:'request' only; excluded for login handoffs, changed documents, ambiguous targets, and form/sensitive inputs). Observed URL/href strip userinfo, query, and hash; skipped responses omit URLs. Read-only; never chains follow-up actions.",
    properties: {
      target: handoffObserveTargetSchema,
      attributes: {
        type: "array",
        maxItems: 10,
        items: { type: "string", minLength: 1, maxLength: 64 },
        description: `Optional allowlisted public DOM attributes only (${HANDOFF_OBSERVE_ALLOWED_ATTRIBUTES.join(", ")}). href returns public origin+pathname only (no userinfo, query, or hash); arbitrary/data/input attributes are rejected.`,
      },
    },
    required: ["target"],
    additionalProperties: false,
  };
  const conditionSchema = { type: "object", properties: { target: targetSchema, state: { type: "string", enum: ["visible", "hidden", "enabled", "disabled", "checked", "unchecked"] }, attribute: { type: "string" }, equals: { type: "string" }, value: { type: "string" }, text: { type: "string", description: "Exact trimmed text content match on target." }, text_contains: { type: "string", description: "Substring match on target text content." }, url: { type: "string", description: "Exact URL match." }, url_prefix: { type: "string", description: "URL prefix match (startsWith)." }, url_contains: { type: "string", description: "URL substring match (includes)." } }, additionalProperties: false };
  const waitConditionSchema = {
    type: "object",
    properties: {
      ...conditionSchema.properties,
      network_url_contains: { type: "string", description: "Match finished request URL substring." },
      status_min: { type: "integer", minimum: 100, maximum: 599, description: "Min HTTP status for network_url_contains." },
      status_max: { type: "integer", minimum: 100, maximum: 599, description: "Max HTTP status for network_url_contains." },
      network_idle_ms: { type: "integer", minimum: 0, maximum: 10000, description: "Wait until no in-flight requests for this many ms." },
    },
    additionalProperties: false,
  };
  const observation = async (mode: string | undefined, objectiveId: string, tabId: string | null | undefined, signal: AbortSignal, caller?: Caller, options?: { within?: BrowserTarget; maxChars?: number }): Promise<BrowserContent[]> => {
    if (!mode || mode === "none") return [];
    // 입력 이후 관측 실패는 입력 실패가 아니다. 재전송을 유도하지 않는다.
    try {
      if (mode === "screenshot") return await screenshotBlock(objectiveId, tabId, signal, undefined, caller);
      return [{ type: "text", text: JSON.stringify(await service.readPage(objectiveId, { tabId, within: options?.within, filter: "interactive", maxChars: options?.maxChars ?? 6000, ...(mode === "delta" ? { delta: true } : {}) })) }];
    } catch (error) { return [{ type: "text", text: JSON.stringify({ observationError: error instanceof Error ? error.message : "unavailable", retryInput: false }) }]; }
  };
  const observe = spec("observe", 'Observe without images. Omit target for a bounded accessibility snapshot (default 12000 chars) with observation-scoped refs; prefer this for initial observation and change checks on large pages/tables. Pass since ("last" or a prior observationId, e.g. "o11") to return only added/removed/changed lines (with fresh refs), new alerts, and changed page text across prior observe/read_page calls, safely falling back to a full snapshot on navigation, scope mismatch, or large diffs. Use within/max_depth/max_chars to narrow it. Supply target for a small state result (visible, enabled, checked, value, text, requested attributes). Targets are unique ref, role/name (exact by default), or CSS selector, optionally within a unique scope. No match and ambiguous matches are distinct errors.', {
    type: "object", properties: { target: targetSchema, within: targetSchema, since: { type: "string", description: 'Previous observationId (e.g. "o11") or "last" to return only changed/added/removed lines (with fresh refs), new alerts/status, and changed page text. Works across prior observe and read_page calls.' }, form_errors: { type: "boolean", description: "Return only invalid field labels and reason codes, optionally within a scope. Omit target." }, filter: { type: "string", enum: ["interactive", "all"] }, max_depth: { type: "integer", minimum: 0, maximum: 100 }, max_chars: { type: "integer", minimum: 200, maximum: 50000 }, attributes: { type: "array", maxItems: 20, items: { type: "string" } }, tabId: TAB_ID }, additionalProperties: false,
  }, "read", async (args, objectiveId) => {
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
  const waitFor = spec("wait_for", "Wait for a URL, element, or network condition without sending input. Supports url/url_prefix/url_contains, element state/attribute/value/text/text_contains, network_url_contains (+ status_min/status_max), and network_idle_ms. Timeouts return matched=false unless require_match=true. Prefer this to sleeps.", {
    type: "object", properties: { condition: waitConditionSchema, timeout_ms: { type: "integer", minimum: 0, maximum: 30000 }, require_match: { type: "boolean", description: "When true, return an error (browser_condition_unmet) on timeout so browser_batch stops before subsequent steps. Default false." }, tabId: TAB_ID }, required: ["condition"], additionalProperties: false,
  }, "read", async (args, objectiveId, signal) => {
    const result = await waitForBrowser(service, objectiveId, args.condition as BrowserCondition, args.tabId, signal, args.timeout_ms);
    if (args.require_match === true && !result.matched) {
      return text({ error: "browser_condition_unmet", ...result, retryInput: false }, true);
    }
    return text(result);
  });
  const act = spec("act", 'Act on a unique element: click, fill, select, check, uncheck, hover, press, upload. Use ref or role/name/selector with optional within. fill accepts optional submit_key (e.g. Enter); upload takes files within allowed roots. Optional expect or observe ("delta" for changes since the last observation without snapshot truncation, "snapshot", or "screenshot") check state after input without retrying.', {
    type: "object", properties: { action: { type: "string", enum: ["click", "fill", "select", "check", "uncheck", "hover", "press", "upload"] }, target: targetSchema, value: { type: "string", description: 'Value for fill, select, or press key (booleans/numbers accepted for fill/check).' }, submit_key: { type: "string", description: 'Optional key to press after fill (e.g. "Enter").' }, files: { type: "array", minItems: 1, maxItems: 10, items: { type: "string" }, description: "Local file paths for upload (within allowed Theater/Objective shared roots)." }, compare: compareSchema, expect: conditionSchema, timeout_ms: { type: "integer", minimum: 0, maximum: 30000 }, observe: { type: "string", enum: ["none", "snapshot", "delta", "screenshot"], description: 'Optional post-action observation: "delta" returns only changes since the last observation (falls back to full snapshot if none); default "none".' }, observe_within: scopeSchema, observe_max_chars: { type: "integer", minimum: 200, maximum: 50000, description: "Max chars for post-action snapshot or delta (default 6000)." }, tabId: TAB_ID }, required: ["action", "target"], additionalProperties: false,
  }, "write", async (args, objectiveId, signal, caller) => {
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
    const after = plan && before && !signal.aborted ? await readActionSnapshot(service, objectiveId, args.tabId, plan).catch(() => null) : null;
    const comparison = plan ? compareActionSnapshots(plan, before, after) : undefined;
    return { content: [{ type: "text", text: JSON.stringify({ input: dispatch, verification, retryInput: false, comparison, ...(sideEffects ? { sideEffects } : {}) }) }, ...await observation(args.observe, objectiveId, args.tabId, signal, caller, { within: args.observe_within as BrowserTarget | undefined, maxChars: typeof args.observe_max_chars === "number" ? args.observe_max_chars : undefined })], isError: false };
  });
  const capture = spec("capture", `Explicit screenshot only. Waits for native pane/layout readiness. Returns ${deps.screenshotDelivery === "inline" ? "an image" : "a local image file"} with actual pixel size, CSS capture area, offset and geometry version. Never infer page-action success from capture. Input coordinates remain viewport CSS pixels.`, {
    type: "object", properties: { tabId: TAB_ID, region: { type: "array", items: { type: "number" }, minItems: 4, maxItems: 4 } }, additionalProperties: false,
  }, "read", async (args, objectiveId, signal, caller) => ({ content: await screenshotBlock(objectiveId, args.tabId, signal, args.region ? { x: args.region[0], y: args.region[1], width: args.region[2], height: args.region[3] } : undefined, caller), isError: false }));

  const navigate = spec("navigate", "Navigate a tab to a URL, or go back/forward/reload in its history. With neither tabId nor a current tab, a URL opens a new tab in your space. A tab in your space becomes your current tab. Any http(s) URL is allowed.", {
    type: "object", properties: { url: { type: "string", description: "Absolute URL, or one of \"back\", \"forward\", \"reload\"." }, tabId: TAB_ID }, required: ["url"], additionalProperties: false,
  }, "open", async (args, objectiveId, _signal, caller) => {
    const result = await service.navigate(objectiveId, String(args.url), "agent", args.tabId ?? null, caller);
    // 로드 중에 뜬 대화상자로 끝났다 — 항해는 이미 페이지에 갔다.
    const error = !result.ok && result.tab.dialog ? service.pageDialogNotice(objectiveId, caller.spaceId, result.tab.id, result.tab.dialog, true) : result.error;
    return text({ ok: result.ok, error, tab: { tabId: result.tab.id, url: result.tab.url, title: result.tab.title }, ...tabsContext(objectiveId, caller) }, !result.ok);
  });

  const computer = spec("computer", "Use a mouse and keyboard on a Fleet Browser tab and take screenshots. Coordinates are CSS pixels relative to the viewport origin. For zoom crops, add the reported capture offset to image points. Actions: screenshot, left_click, right_click, double_click, triple_click, type, key, scroll, scroll_to, left_click_drag, hover, wait, zoom, accept_dialog, dismiss_dialog. Prefer element refs from read_page/find for clicks and scroll_to before coordinate clicks. Click actions accept ref or coordinate; ref scrolls into view, hit-tests, then dispatches a real pointer. Replies report input dispatched (not page success) plus hit diagnostics. type inserts text (Unicode ok; newlines press Enter). key uses xdotool names (Return, Tab, Escape, cmd+a). accept_dialog/dismiss_dialog close an open alert or answer a confirm with OK/Cancel respectively. No automatic screenshot. Use act for ordinary controls, capture for images, or the observe option (delta/snapshot/screenshot) for optional post-action observation.", {
    type: "object", properties: {
      observe: { type: "string", enum: ["none", "snapshot", "delta", "screenshot"], description: 'Optional post-action observation ("delta" returns only changes since the last observation); default none.' },
      action: { type: "string", enum: ["screenshot", "left_click", "right_click", "double_click", "triple_click", "type", "key", "scroll", "scroll_to", "left_click_drag", "hover", "wait", "zoom", "accept_dialog", "dismiss_dialog"] },
      coordinate: { type: "array", items: { type: "number" }, minItems: 2, maxItems: 2, description: "[x, y] in viewport CSS pixels. Add the capture offset when using a zoom crop." },
      geometry_version: { type: "string", description: "Geometry from capture; reject coordinate input if viewport changed. Recommended for coordinates." },
      start_coordinate: { type: "array", items: { type: "number" }, minItems: 2, maxItems: 2, description: "Drag start for left_click_drag." },
      text: { type: "string", description: "Text for type, or the key chord for key." },
      scroll_direction: { type: "string", enum: ["up", "down", "left", "right"] },
      scroll_amount: { type: "number", description: "Wheel notches (default 3)." },
      ref: { type: "string", description: "Element ref (ref_N) for scroll_to, hover, or click actions." },
      duration: { type: "number", description: "Seconds for wait (max 10)." },
      region: { type: "array", items: { type: "number" }, minItems: 4, maxItems: 4, description: "[x, y, width, height] for zoom." },
      dialog_id: { type: "string", description: "Required for accept_dialog/dismiss_dialog: the open dialog's id from tabs_context or the refusal message." },
      prompt_text: { type: "string", description: "Optional text to submit on accept_dialog for a prompt dialog." },
      tabId: TAB_ID,
    }, required: ["action"], additionalProperties: false,
  }, (args) => args.action === "screenshot" || args.action === "zoom" || args.action === "wait" ? "read" : "write", async (args, objectiveId, signal, caller) => {
    const tabId = args.tabId ?? null;
    const xy = (value: unknown): { x: number; y: number } => { if (!Array.isArray(value) || value.length !== 2 || !value.every((n) => typeof n === "number" && Number.isFinite(n))) throw new BrowserPolicyError("browser_coordinate_invalid", "coordinate must be [x, y] numbers from the latest screenshot."); return { x: value[0], y: value[1] }; };
    if (args.geometry_version && (args.coordinate || args.start_coordinate) && args.geometry_version !== await service.geometryVersion(objectiveId, tabId)) throw new BrowserPolicyError("browser_viewport_stale", "Viewport changed since capture. Capture again; no input was dispatched.");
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
        const { x, y } = args.coordinate ? xy(args.coordinate) : (() => { const viewport = service.agentTabs(objectiveId, caller, false).viewport; return { x: viewport.width / 2, y: viewport.height / 2 }; })();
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

  const readPage = spec("read_page", 'Get an accessibility-tree representation of the page as an indented list. Interactive elements carry observation-scoped ref ids for form_input, computer clicks/scroll_to and find. filter "interactive" keeps only buttons/links/inputs. Pass since ("last" or a prior observationId) to return only changed interactive lines with row context, fresh refs, alerts, and changed page text instead of the full tree. Prefer observe / observe({ since: "last" }) for structured observations on large pages/tables. Output is capped (default 50000 chars); pass max_chars to change it.', {
    type: "object", properties: { filter: { type: "string", enum: ["interactive", "all"] }, since: { type: "string", description: 'Previous observationId (e.g. "o11") or "last" to return only changed interactive lines (with row context and fresh refs), alerts, and changed page text.' }, max_chars: { type: "number" }, tabId: TAB_ID }, additionalProperties: false,
  }, "read", async (args, objectiveId) => {
    const since = typeof args.since === "string" && args.since.trim() ? args.since.trim() : undefined;
    const page = await service.readPage(objectiveId, { tabId: args.tabId ?? null, filter: args.filter ?? (since ? "interactive" : undefined), maxChars: typeof args.max_chars === "number" ? args.max_chars : 50_000, ...(since ? { since } : {}) });
    return text(page.text || "(empty page)");
  });

  const find = spec("find", "Search the page's accessibility tree by role and display name (query), or look up a specific element by ref ID (ref). Name/role search never matches ref IDs. Pass either query or ref, not both. Preserves prior observe refs.", {
    type: "object", properties: { query: { type: "string", minLength: 1, maxLength: 400, description: "Search words matched against element role and accessible name only (never ref IDs)." }, ref: { type: "string", minLength: 1, maxLength: 128, description: "Exact element ref ID to look up separately from role/name search." }, tabId: TAB_ID }, additionalProperties: false,
  }, "read", async (args, objectiveId) => text(await findInBrowser(service, objectiveId, { query: typeof args.query === "string" ? args.query : undefined, ref: typeof args.ref === "string" ? args.ref : undefined, tabId: args.tabId ?? null })));

  const formInput = spec("form_input", "Set a form control's value by element ref from observe, read_page, or find. Pass \"true\"/\"false\" (or boolean) for checkboxes/radios, option value or text for selects, strings for text inputs and editable areas. Fires input/change events.", {
    type: "object", properties: { ref: { type: "string" }, value: { type: "string", description: 'Value to set: string for text/select, or "true"/"false" for checkboxes/radios (booleans and numbers are also accepted).' }, tabId: TAB_ID }, required: ["ref", "value"], additionalProperties: false,
  }, "write", async (args, objectiveId, signal, caller) => {
    const baseline = service.captureSideEffectBaseline?.(objectiveId, caller.spaceId, args.tabId ?? null);
    const result = await service.formInput(objectiveId, String(args.ref), args.value, args.tabId ?? null);
    const sideEffects = baseline ? await service.collectSideEffects?.(objectiveId, caller.spaceId, args.tabId ?? null, baseline, signal) : undefined;
    return text({ ref: args.ref, result, ...(sideEffects ? { sideEffects } : {}) });
  });

  const getPageText = spec("get_page_text", 'Extract the visible text of the page (article/main content first, falling back to body), including open Shadow DOM and same-origin iframes. Ideal for reading static docs and long articles; for checking changes since a prior observation or acting on rows/controls, prefer observe({ since: "last" }).', {
    type: "object", properties: { tabId: TAB_ID }, additionalProperties: false,
  }, "read", async (args, objectiveId) => text(await service.pageText(objectiveId, args.tabId ?? null)));

  const consoleMessages = spec("read_console_messages", "Get console output (log, info, warn, error, debug) and uncaught exceptions from the tab, newest last. pattern is a case-insensitive regex matched against each line's text or level; an invalid pattern is ignored and every line is returned. limit keeps the newest N lines (default 100). Pass a pattern when you are looking for something specific.", {
    type: "object", properties: { pattern: { type: "string" }, limit: { type: "number" }, tabId: TAB_ID }, additionalProperties: false,
  }, "read", async (args, objectiveId) => text(service.consoleMessages(objectiveId, { tabId: args.tabId ?? null, pattern: args.pattern, limit: args.limit }).map((entry) => `${new Date(entry.at).toISOString()} [${entry.level}] ${entry.text}${entry.url ? ` (${entry.url}:${entry.line ?? 0})` : ""}`).join("\n") || "(no console messages)"));

  const network = spec("read_network_requests", "List network requests made by the tab since last navigation, or inspect one request's sanitized diagnostic metadata and response body by requestId (max 64 KB). Supports pattern (regex), resourceType, errors_only (status >= 400 or failed), include_previous_navigation (failed requests from the immediately preceding navigation only, default false), and includeDataUrls.", {
    type: "object",
    properties: {
      pattern: { type: "string" },
      resourceType: { type: "string", description: "Filter by resource type (e.g. XHR, Fetch, Document); comma-separated allowed." },
      errors_only: { type: "boolean", description: "Keep only failed requests or status >= 400." },
      include_previous_navigation: { type: "boolean", description: "Include failed requests (status >= 400 or network error) from the immediately preceding navigation (default false)." },
      includeDataUrls: { type: "boolean", description: "Include inline data: URIs (default false)." },
      limit: { type: "number" },
      requestId: { type: "string" },
      tabId: TAB_ID,
    },
    additionalProperties: false,
  }, "read", async (args, objectiveId) => {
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

  const javascript = spec("javascript_tool", "Execute JavaScript in the page and return the awaited, JSON-serialized result. Its effects live only in this page session and are never written to source files, so it serves inspection and debugging; a UI change is made in source code.", {
    type: "object", properties: { code: { type: "string", minLength: 1, maxLength: 20_000 }, tabId: TAB_ID }, required: ["code"], additionalProperties: false,
  }, "write", async (args, objectiveId) => { const result = await service.evaluate(objectiveId, String(args.code), args.tabId ?? null); return result.error ? text({ error: "javascript_failed", message: result.error }, true) : text(result.value === undefined ? "undefined" : result.value); });

  const resizeWindow = spec("resize_window", "Set the viewport of your space's tabs, or only one tab when tabId is provided. Presets: mobile (375x812), tablet (768x1024), or desktop (clears emulation and follows the native pane size). Arbitrary width/height emulates that CSS size (not the previous preset). Optionally emulate prefers-color-scheme. Space-wide resize is refused with tab_owned_by_other if other participants hold tabs in your space unless force:true is passed (prefer explicit tabId). The person sees the same size and a “set by agent” mark.", {
    type: "object", properties: { preset: { type: "string", enum: ["mobile", "tablet", "desktop"] }, width: { type: "number", description: "CSS px width to emulate. With desktop/responsive, this locks an emulated size instead of the native pane." }, height: { type: "number", description: "CSS px height to emulate." }, colorScheme: { type: "string", enum: ["light", "dark", "system"] }, tabId: TAB_ID, force: { type: "boolean", description: "Allow space-wide resize (or resizing another participant's tab) when other participants hold tabs in your space. Default false." } }, additionalProperties: false,
  }, "change", async (args, objectiveId, _signal, caller) => {
    const preset = args.preset === "desktop" ? "responsive" : args.preset;
    const targetTabId = typeof args.tabId === "string" && args.tabId ? args.tabId : undefined;
    if (targetTabId) service.assertOwnTab(objectiveId, caller, targetTabId, { checkOwnership: true, force: args.force === true, action: "resize" });
    else service.assertSpaceResizeAllowed?.(objectiveId, caller, { force: args.force === true });
    const viewport = await service.setViewport(objectiveId, { preset, width: typeof args.width === "number" ? args.width : undefined, height: typeof args.height === "number" ? args.height : undefined, colorScheme: args.colorScheme === "system" ? null : args.colorScheme }, "agent", caller.spaceId, targetTabId ? { tabId: targetTabId } : undefined);
    return text({ viewport, ...(targetTabId ? { tabId: targetTabId, scope: "tab" } : { scope: "space" }) });
  });

  const tabsContextTool = spec("tabs_context", "List your space's tabs with ids, URLs, titles, ownership/activity metadata (owner, ownedByYou, activeActor, busy), per-tab viewportOverride, and active human control scope/write restrictions (userControl and per-tab writesBlocked, matching Console without duplicating request reason or countdown), marking your current tab and the displayed tab, plus the space viewport. all lists every space.", { type: "object", properties: { all: { type: "boolean" } }, additionalProperties: false }, "none", async (args, objectiveId, _signal, caller) => text(tabsContext(objectiveId, caller, args.all === true)));
  const tabsCreate = spec("tabs_create", "Open a blank tab in your space as your current tab and return its tabId. Prefer navigate with a url when you know the destination.", { type: "object", properties: {}, additionalProperties: false }, "change", async (_args, objectiveId, _signal, caller) => { const tab = await service.createTab(objectiveId, null, "agent", { caller }); return text({ tabId: tab.id }); });
  const tabsClose = spec("tabs_close", "Close one tab in your space. Refuses tabs owned or occupied by another participant (tab_owned_by_other) unless force:true is passed.", { type: "object", properties: { tabId: { type: "string" }, force: { type: "boolean", description: "Allow closing a tab owned or occupied by another participant in your space. Default false." } }, required: ["tabId"], additionalProperties: false }, "change", async (args, objectiveId, _signal, caller) => {
    const tabId = String(args.tabId);
    service.assertOwnTab(objectiveId, caller, tabId, { checkOwnership: true, force: args.force === true, action: "close" });
    await service.closeTab(objectiveId, tabId);
    return text({ closed: tabId, ...tabsContext(objectiveId, caller) });
  });
  const tabsSelect = spec("tabs_select", "Make a tab in your space your current tab. show reveals it on the person's screen.", { type: "object", properties: { tabId: { type: "string" }, show: { type: "boolean" } }, required: ["tabId"], additionalProperties: false }, "change", async (args, objectiveId, _signal, caller) => {
    const tabId = String(args.tabId);
    service.setCurrentTab(objectiveId, caller, tabId);
    if (args.show === true) await service.selectTab(objectiveId, tabId);
    return text(tabsContext(objectiveId, caller));
  });

  const compareTabs = spec("compare_tabs", "Compare element state or page dimensions across two distinct owned tabs in your space in one call. Returns both observed values, each observation timestamp, and the equality verdict. Does not guarantee atomic simultaneity and refuses foreign-space or read-only tabs.", {
    type: "object",
    properties: {
      left_tab_id: { type: "string", minLength: 1, description: "First owned tab ID in your space." },
      right_tab_id: { type: "string", minLength: 1, description: "Second distinct owned tab ID in your space." },
      kind: { type: "string", enum: ["element_state", "page_dimensions"], description: 'Comparison item: "element_state" (requires target) or "page_dimensions" (innerWidth, innerHeight, devicePixelRatio, documentWidth, documentHeight).' },
      target: targetSchema,
      attributes: { type: "array", maxItems: 20, items: { type: "string" }, description: 'Optional DOM attributes to include when kind is "element_state".' },
      fields: { type: "array", maxItems: 20, items: { type: "string" }, description: "Optional subset of fields to compare for equality." },
      expect: { type: "string", enum: ["equal", "different"], description: 'Declared verdict criterion: "equal" (default) or "different".' },
    },
    required: ["left_tab_id", "right_tab_id", "kind"],
    additionalProperties: false,
  }, "none", async (args, objectiveId, _signal, caller) => {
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
  const handoff = spec("handoff", `action "wait": wait for control without changing the existing request. action "request": when you have control, give the person control and display reason for a step that requires them, then wait. Optional kind ("login" or "general") marks login/2FA requests. For a general request, an optional ref identifies one field to show by label (targetChange is only a hint), and an optional observe specifies one narrow public element (selector or role/name, never ref) to re-read on the same tab/document immediately after return. Post-return observation is returned separately from the person's self-reported outcome, excludes login handoffs, form/sensitive inputs, changed documents, and ambiguous targets, and never chains follow-up actions. Returns when you have control or timeout_ms expires (default and maximum ${BROWSER_HANDOFF_MAX_MS}). When control returns, outcome is "completed", "incomplete", or "unknown" (null while still waiting); never treat control return or self-reported completion as proof of authentication or payment.`, {
    type: "object", properties: { action: { type: "string", enum: ["wait", "request"] }, reason: { type: "string", maxLength: 200, description: "The person's next step, without selectors or values to keep private. Required for request." }, ref: { type: "string", description: "Optional current-tab field ref from observe. Omit for login or sensitive fields." }, kind: { type: "string", enum: ["login", "general"], description: 'Optional request kind: "login" for sign-in/2FA steps (shows same-site scope notice) or "general".' }, observe: handoffObserveSchema, timeout_ms: { type: "integer", minimum: 0, maximum: BROWSER_HANDOFF_MAX_MS } }, required: ["action"], additionalProperties: false,
  }, "none", async (args, objectiveId, signal, caller) => {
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
  const byName = new Map(singles.map((tool) => [tool.id, tool]));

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
    description: "Execute a sequence of browser tool calls in ONE round trip. Each item is {name, input, require_match?, only_if?}. Actions run sequentially and stop on the first error, unmet only_if guard, or unmet require_match step without retrying prior actions. Coordinates you write in the batch refer to the screenshot taken BEFORE this call. Optional compact_tabs:true drops repeated tabs lists from earlier navigate steps in a normal multi-navigate batch while keeping the final tabs context once. browser_batch cannot be nested.",
    parameters: {
      type: "object",
      properties: {
        actions: {
          type: "array",
          minItems: 1,
          maxItems: 20,
          items: {
            type: "object",
            properties: {
              name: { type: "string" },
              input: { type: "object" },
              require_match: { type: "boolean", description: "When true on wait_for, act (with expect), or compare_tabs, stop the batch with browser_condition_unmet if the declared condition did not match. Never retries prior actions." },
              only_if: conditionSchema,
            },
            required: ["name"],
            additionalProperties: false,
          },
        },
        compact_tabs: {
          type: "boolean",
          description: "When true, omit repeated tabs lists from earlier navigate steps in a normal multi-navigate batch (preserving ok, tab/url/title, space, and the final tabs list once). Errors, unexpected tab changes, and explicit tabs_* calls keep full detail. Default false.",
        },
      },
      required: ["actions"],
      additionalProperties: false,
    },
    execute: async (args, context) => {
      const batchArgs = args as { actions?: { name: string; input?: Record<string, unknown>; require_match?: boolean; only_if?: BrowserCondition }[]; compact_tabs?: boolean };
      const actions = batchArgs.actions ?? [];
      const compactTabs = batchArgs.compact_tabs === true;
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
        const tool = byName.get(action.name);
        if (!tool || action.name === "browser_batch") { content.push({ type: "text", text: `Step ${index + 1}: unknown tool ${action.name}; batch stopped.` }); return { content, isError: true }; }
        if (action.require_match === true && action.name !== "wait_for" && action.name !== "compare_tabs" && !(action.name === "act" && action.input?.expect)) {
          content.push({ type: "text", text: JSON.stringify({ error: "browser_condition_invalid", step: index + 1, message: "require_match needs wait_for, act with expect, or compare_tabs. No action sent for this step." }) });
          return { content, isError: true };
        }
        if (action.only_if) {
          const guardInput: Record<string, unknown> = {
            condition: action.only_if,
            timeout_ms: 0,
            require_match: true,
            ...(typeof action.input?.tabId === "string" ? { tabId: action.input.tabId } : {}),
          };
          const guard = await waitFor.execute(guardInput, context) as ToolResult;
          if (guard.isError) {
            content.push({ type: "text", text: `— step ${index + 1}: ${action.name} (skipped: only_if condition not met)` }, ...guard.content);
            return { content, isError: true };
          }
        }
        const result = await tool.execute(action.input ?? {}, context) as ToolResult;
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
            const allowAdd = added.length === 1 && (action.name === "tabs_create" || (action.name === "navigate" && typeof action.input?.tabId !== "string" && prevTabs!.currentTabId === null));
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
