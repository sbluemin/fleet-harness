import { randomUUID } from "node:crypto";
import { createEmbeddedMcpServer, defineTool, type ClaudeMcpServer } from "@fleet-console/agent-runtime/claude";
import { createExecutorSessionManager, createServedMcpEndpoint, type McpHttpTransport } from "@fleet-console/agent-runtime/mcp";
import { createMcpToolRegistry, createMcpToolSnapshotStore } from "@fleet-console/agent-runtime/tools";
import {
  FLEET_CHROME_LIMIT, isDesktopRecordReply,
  commodoreBrowserSpaceId,
  commodoreOfBrowserSpace,
  type FleetChromeCommand,
  type FleetChromeResult,
  type FleetChromeUpload,
} from "@fleet-console/protocol/desktop";
import { ADMIRAL_BROWSER_SCOPE_ID } from "@fleet-console/protocol/features/admiral/shared/contracts";
import { FLEET_CHROME_TUNNEL } from "@fleet-console/protocol/desktop/home-use";
import { z } from "zod";
import type { ConsoleMcpTool } from "../../execution/shared/tools.js";
import { objectiveIdFromSessionLabel } from "../../computer-use/host/mcp.js";
import { closedObject } from "./tool-schema.js";
import { BROWSER_SCREENSHOT_KEEP_LIMIT } from "./screenshot-store.js";
import { BrowserPolicyError, GLOBAL_BROWSER_OWNER_ID, validateBrowserUploadFiles } from "./service.js";
import {
  SESSION_BROWSER_OWNER_PREFIX,
  describeArgumentIssue,
  normalizeBrowserToolArgs,
  type ChromeRecording,
  type BrowserMcpConnection,
  type BrowserMcpDeps,
  type BrowserPluginConnection,
  type BrowserPluginOptions,
} from "./mcp.js";
import type { ChromePreviewContext } from "./chrome-preview.js";
import { createChromeSharedGroup } from "./chrome-shared-group.js";
import { createTunnelTabs, openDevServers, remoteInstructions, remoteRefusal, remoteRefusalResult, STALE_TUNNEL_TAB, TunnelFailedError, tunnelRefusal } from "./home-use.js";
import { runWithTabReuse } from "./chrome-tab-reuse.js";
import type { BrowserCondition } from "./semantic.js";

export const FLEET_CHROME_MCP_SERVER = "fleet-chrome";
export const SESSION_CHROME_OWNER_PREFIX = "plugin-chrome:";

export interface FleetChromeBridge {
  connected(): boolean;
  /** The managing Desktop holds its Chrome channel open and has said how Chrome is, connected or not. */
  attached(): boolean;
  readonly uploads: {
    delivery(): "path" | "transfer" | "unsupported";
    offer(file: string): FleetChromeUpload;
    withdraw(files: readonly FleetChromeUpload[]): void;
  };
  run(cmd: FleetChromeCommand, signal?: AbortSignal, context?: ChromePreviewContext): Promise<FleetChromeResult>;
}

export interface ChromeMcpDeps extends BrowserMcpDeps {
  readonly chrome: FleetChromeBridge;
  readonly commodoreLabel?: (id: string) => string | undefined;
  /** Stable across restarts. One Desktop can connect several Consoles to the same Chrome. */
  readonly consoleId: () => string;
}

interface ChromeUploads {
  readonly paths: string[];
  readonly offered: FleetChromeUpload[];
}

interface ChromeCaller extends Pick<FleetChromeCommand, "owner" | "participant" | "groupLabel"> {
  spaceId: string;
  groupKey: string;
  restrictToGroup: boolean;
}

/**
 * First line pairs fleet-chrome with fleet-browser for model selection.
 * Tool descriptions only state differences from fleet-browser to minimize token overhead.
 */
export const CHROME_MCP_INSTRUCTIONS = [
  "Use fleet-chrome alone for external Chrome tabs and logins. Use fleet-browser for fresh or public browsing and existing Fleet Browser logins. Never switch browsers on disconnect.",
  "By default, Commodores share a group with their Commanders and members, who are limited to that group. Other AI groups are private.",
  "Use the Console-wide shared group only when opening the same resource separately could disrupt another participant's session. Leave its tabs open by default so the next participant can resume the session.",
  "Before opening a tab in any group, check tabs_context and continue in a matching tab with tabs_select.",
  "Work and capture in the background. If content is missing, retry capture with render:true. Use show:true only when the user asks to see the tab.",
  "Omit tabId to use your selected tab. Selection resets each turn. Parallel subagents share one selection, so each must pass its own tabId. On chrome_tab_outside_group, call tabs_context for permitted tabs.",
  "groupTitle is the task only. Cleanup preserves user tabs. Login, 2FA and CAPTCHA require the person.",
].join("\n");

const TAB_ID = { type: "string" } as const;
const GROUP_TITLE = { type: "string", maxLength: 80 } as const;

function targetProperties() {
  return {
    ref: { type: "string" },
    selector: { type: "string" },
    role: { type: "string" },
    name: { type: "string" },
    exact: { type: "boolean" },
  } as const;
}

const COMPACT_SCOPE = closedObject(targetProperties());

const COMPACT_TARGET = closedObject({
  ...targetProperties(),
  within: closedObject({
    ...COMPACT_SCOPE.properties,
    cells: { type: "array", minItems: 1, maxItems: 10, items: { type: "string", minLength: 1 } },
  }),
});

const COMPACT_CONDITION = closedObject({
  target: COMPACT_TARGET,
  state: { type: "string", enum: ["visible", "hidden", "enabled", "disabled", "checked", "unchecked"] },
  attribute: { type: "string" },
  equals: { type: "string" },
  value: { type: "string" },
  text: { type: "string" },
  text_contains: { type: "string" },
  url: { type: "string" },
  url_prefix: { type: "string" },
  url_contains: { type: "string" },
});

const COMPACT_WAIT_CONDITION = closedObject({
  ...COMPACT_CONDITION.properties,
  network_url_contains: { type: "string" },
  status_min: { type: "integer", minimum: 100, maximum: 599 },
  status_max: { type: "integer", minimum: 100, maximum: 599 },
  network_idle_ms: { type: "integer", minimum: 0, maximum: 10000 },
});

interface ChromeToolSpec {
  readonly id: string;
  readonly description: string;
  readonly parameters: Readonly<Record<string, unknown>>;
}

/**
 * 20 Chrome-applicable tools reusing fleet-browser names and compact schemas.
 * handoff is omitted because the user directly controls their own Chrome window.
 */
export const CHROME_TOOL_SPECS: readonly ChromeToolSpec[] = [
  {
    id: "observe",
    description: "Same as fleet-browser observe (snapshot/delta via since/element state/form_errors) on Chrome tab.",
    parameters: closedObject({
      target: COMPACT_TARGET,
      within: COMPACT_TARGET,
      since: { type: "string" },
      form_errors: { type: "boolean" },
      filter: { type: "string", enum: ["interactive", "all"] },
      max_depth: { type: "integer", minimum: 0, maximum: 100 },
      max_chars: { type: "integer", minimum: 200, maximum: 50000 },
      attributes: { type: "array", maxItems: 20, items: { type: "string" } },
      tabId: TAB_ID,
    }),
  },
  {
    id: "act",
    description: "Same as fleet-browser act on Chrome tab. Re-observe changed rows. Enter in a textarea inserts a line break on Fleet Chrome 0.1.13+. Use fill with submit_key for explicit submission. Local upload requires Chrome file-URL access.",
    parameters: closedObject({
      action: { type: "string", enum: ["click", "fill", "select", "check", "uncheck", "hover", "press", "upload"] },
      target: COMPACT_TARGET,
      value: { type: "string" },
      submit_key: { type: "string" },
      files: { type: "array", minItems: 1, maxItems: 10, items: { type: "string" } },
      expect: COMPACT_CONDITION,
      timeout_ms: { type: "integer", minimum: 0, maximum: 30000 },
      observe: { type: "string", enum: ["none", "snapshot", "delta", "screenshot"] },
      observe_within: COMPACT_SCOPE,
      observe_max_chars: { type: "integer", minimum: 200, maximum: 50000 },
      tabId: TAB_ID,
    }, ["action", "target"]),
  },
  {
    id: "wait_for",
    description: "Same as fleet-browser wait_for on Chrome tab. Element checks require target.",
    parameters: closedObject({
      condition: COMPACT_WAIT_CONDITION,
      timeout_ms: { type: "integer", minimum: 0, maximum: 30000 },
      require_match: { type: "boolean" },
      tabId: TAB_ID,
    }, ["condition"]),
  },
  {
    id: "capture",
    description: `JPEG screenshot (optional [x,y,w,h] region in viewport CSS pixels). Fleet Chrome 0.1.13+ hides the cursor and controls by default. Set hideOverlay:false to include them, or true to hide them on 0.1.10-12. For missing background content, render:true briefly emulates focus without activating the tab. The page can receive visibilitychange, focus and blur events. File captures retain the latest ${BROWSER_SCREENSHOT_KEEP_LIMIT} files per objective and remove older ones.`,
    parameters: closedObject({
      tabId: TAB_ID,
      render: { type: "boolean" },
      hideOverlay: { type: "boolean" },
      region: { type: "array", items: { type: "number" }, minItems: 4, maxItems: 4 },
    }),
  },
  {
    id: "navigate",
    description: "Navigate the target tab, keeping its document at the same URL. Ask before refreshing and use url 'reload' explicitly. Without a target or selection, reuse a free group tab at that URL or open a grouped tab. relatedTabs lists tabs already open on that site.",
    parameters: closedObject({
      url: { type: "string" },
      groupTitle: GROUP_TITLE,
      tabId: TAB_ID,
    }, ["url"]),
  },
  {
    id: "computer",
    description: "Same as fleet-browser computer on Chrome tab via CDP. Scroll defaults to the viewport center. deltaX/Y are requested pixels, actual reports observed movement when available.",
    parameters: closedObject({
      action: { type: "string", enum: ["screenshot", "left_click", "right_click", "double_click", "triple_click", "type", "key", "scroll", "scroll_to", "left_click_drag", "hover", "wait", "zoom", "accept_dialog", "dismiss_dialog"] },
      coordinate: { type: "array", items: { type: "number" }, minItems: 2, maxItems: 2 },
      start_coordinate: { type: "array", items: { type: "number" }, minItems: 2, maxItems: 2 },
      text: { type: "string" },
      scroll_direction: { type: "string", enum: ["up", "down", "left", "right"] },
      scroll_amount: { type: "number" },
      ref: { type: "string" },
      duration: { type: "number" },
      region: { type: "array", items: { type: "number" }, minItems: 4, maxItems: 4 },
      prompt_text: { type: "string" },
      tabId: TAB_ID,
    }, ["action"]),
  },
  {
    id: "read_page",
    description: "Same as fleet-browser read_page on Chrome tab.",
    parameters: closedObject({
      filter: { type: "string", enum: ["interactive", "all"] },
      since: { type: "string" },
      max_chars: { type: "number" },
      tabId: TAB_ID,
    }),
  },
  {
    id: "find",
    description: "Same as fleet-browser find (query or ref) on Chrome tab.",
    parameters: closedObject({
      query: { type: "string", minLength: 1, maxLength: 400 },
      ref: { type: "string", minLength: 1, maxLength: 128 },
      tabId: TAB_ID,
    }),
  },
  {
    id: "form_input",
    description: "Same as fleet-browser form_input on Chrome tab.",
    parameters: closedObject({
      ref: { type: "string" },
      value: { type: "string" },
      tabId: TAB_ID,
    }, ["ref", "value"]),
  },
  {
    id: "get_page_text",
    description: "Same as fleet-browser get_page_text on Chrome tab.",
    parameters: closedObject({ tabId: TAB_ID }),
  },
  {
    id: "read_console_messages",
    description: "Same as fleet-browser read_console_messages (captures after debugger attach).",
    parameters: closedObject({
      pattern: { type: "string" },
      limit: { type: "number" },
      tabId: TAB_ID,
    }),
  },
  {
    id: "read_network_requests",
    description: "Same as fleet-browser read_network_requests (captures after debugger attach).",
    parameters: closedObject({
      pattern: { type: "string" },
      resourceType: { type: "string" },
      errors_only: { type: "boolean" },
      includeDataUrls: { type: "boolean" },
      limit: { type: "number" },
      requestId: { type: "string" },
      tabId: TAB_ID,
    }),
  },
  {
    id: "javascript_tool",
    description: "Same as fleet-browser javascript_tool on Chrome tab. Background tabs pause requestAnimationFrame; avoid awaiting paint frames here.",
    parameters: closedObject({
      code: { type: "string", minLength: 1, maxLength: 20_000 },
      tabId: TAB_ID,
    }, ["code"]),
  },
  {
    id: "resize_window",
    description: "Emulate viewport/colorScheme on one Chrome tab via CDP. Fleet Chrome 0.1.13+ restores settings on returning to that tab in the same turn. Compare device width/height with page CSS dimensions. Chrome recordings split when captured pixel dimensions change.",
    parameters: closedObject({
      preset: { type: "string", enum: ["mobile", "tablet", "desktop"] },
      width: { type: "number" },
      height: { type: "number" },
      colorScheme: { type: "string", enum: ["light", "dark", "system"] },
      tabId: TAB_ID,
    }),
  },
  {
    id: "tabs_context",
    description: "List group tabs. Omit shared to stay in the current group. shared:true claims the shared group for you alone and confines all your fleet-chrome calls to it across turns. When done, use shared:false to release it and return to your default group. all:true includes other permitted user tabs for unrestricted sessions. Use tabs_select before acting on a user tab.",
    parameters: closedObject({ all: { type: "boolean" }, shared: { type: "boolean" } }),
  },
  {
    id: "tabs_create",
    description: "Always open a new background tab in your Chrome group, even if the page is already open. relatedTabs lists tabs already open on that site.",
    parameters: closedObject({
      url: { type: "string" },
      groupTitle: GROUP_TITLE,
    }),
  },
  {
    id: "tabs_close",
    description: "Close an accessible Chrome tab. Refuses user tabs unless force:true.",
    parameters: closedObject({
      tabId: { type: "string" },
      force: { type: "boolean" },
    }, ["tabId"]),
  },
  {
    id: "tabs_select",
    description: "Select a Chrome tab privately for control and capture. show:true activates it only for a user-requested handoff. groupTitle updates the task.",
    parameters: closedObject({
      tabId: { type: "string" },
      show: { type: "boolean" },
      groupTitle: GROUP_TITLE,
    }, ["tabId"]),
  },
  {
    id: "compare_tabs",
    description: "Same as fleet-browser compare_tabs on two Chrome tabs.",
    parameters: closedObject({
      left_tab_id: { type: "string", minLength: 1 },
      right_tab_id: { type: "string", minLength: 1 },
      kind: { type: "string", enum: ["element_state", "page_dimensions"] },
      target: COMPACT_TARGET,
      attributes: { type: "array", maxItems: 20, items: { type: "string" } },
      fields: { type: "array", maxItems: 20, items: { type: "string" } },
      expect: { type: "string", enum: ["equal", "different"] },
    }, ["left_tab_id", "right_tab_id", "kind"]),
  },
  {
    id: "browser_batch",
    description: "Run [{name,input}] sequentially on Chrome in one round trip; stops on first error. Optional compact_tabs.",
    parameters: closedObject({
      actions: {
        type: "array",
        minItems: 1,
        maxItems: 20,
        items: closedObject({
          name: { type: "string" },
          input: { type: "object" },
        }, ["name"]),
      },
      compact_tabs: { type: "boolean" },
    }, ["actions"]),
  },
];

type ChromeRefusal = "tab_in_use" | "tab_discarded" | "chrome_restricted_url" | "chrome_dialog_closed" | "chrome_eval_timeout" | "chrome_eval_timeout_background" | "caller_unresolved" | "chrome_disconnected" | "tab_closed" | "tab_not_found" | "tab_required" | "chrome_shared_in_use" | "chrome_shared_lost";
type ContentBlock = { type: "text"; text: string } | { type: "image"; data: string; mimeType: "image/jpeg" };
type ToolResult = { content: ContentBlock[]; isError?: boolean };
type BatchStep = { readonly index: number; readonly name: string; readonly value?: unknown };

const REFUSAL_INSTRUCTION: Record<ChromeRefusal, string> = {
  caller_unresolved: "This session has no active Console binding, so fleet-chrome cannot answer. Do not retry.",
  tab_discarded: "Ask the user to open the sleeping tab. After loading, call tabs_context, confirm the intended tab, reselect it and verify earlier results before continuing.",
  chrome_restricted_url: "Chrome blocks access to this page. Ask the user to check the relevant information directly. Do not retry or bypass the restriction.",
  chrome_dialog_closed: "The dialog is already closed. Check the page for the outcome. Do not repeat the click.",
  chrome_eval_timeout: "JavaScript evaluation timed out before its promise settled. The tab is still usable, but the timed-out script was not cancelled in the page and may still finish later and overlap with subsequent calls. Check current page state before retrying so side effects are not repeated, and avoid awaiting unbounded promises (add a timeout or wait with wait_for instead).",
  chrome_eval_timeout_background: "JavaScript evaluation timed out in a background tab. The tab is still usable, but the timed-out script was not cancelled in the page and may still finish later and overlap with subsequent calls. Background tabs pause requestAnimationFrame and throttle timers; do not await requestAnimationFrame or paint ticks in javascript_tool. Use observe, wait_for, or capture with render:true instead, or bound async waits with a timeout. Check current page state before retrying so side effects are not repeated.",
  chrome_disconnected: "Fleet Chrome is not connected. Do NOT switch to fleet-browser or retry automatically; show the user the setup or reconnection instructions in message.",
  tab_in_use: "Another participant is using this tab. Wait until tabs_context shows busy:false for that tab, then retry tabs_select. Do not repeat earlier actions.",
  tab_closed: "The tab closed during the call; Chrome is still connected. The action may already have run. Call tabs_context, confirm the intended target and the earlier result, and do not repeat the action in another tab.",
  tab_not_found: "Fleet Chrome does not recognize this tabId; Chrome is still connected. Call tabs_context and confirm the intended tab before acting. Do not substitute another tab.",
  tab_required: "No tab is selected; Chrome is still connected. Selection resets each turn and when the selected tab closes. Call tabs_context, confirm the intended target and any earlier result, then pass its id as tabId or call tabs_select. Do not repeat an action already done.",
  chrome_shared_in_use: "Your mode is unchanged. Do not open a competing session elsewhere. Coordinate with the participant named in holder or wait before retrying tabs_context with shared:true. There is no queue. retryAfterSeconds is only the minimum wait for takeover due to inactivity. Each call by the holder restarts the 10-minute timer. A turn ending does not release the claim. Ask the holder to call tabs_context with shared:false when done. Release or session end can allow an earlier claim. A notice does not reserve the group; recheck with shared:true.",
  chrome_shared_lost: "To unblock fleet-chrome, call tabs_context with shared:true to reclaim the shared group or shared:false to return to your default group if you no longer need the shared session. Check the returned tabs and current page state before acting.",
};

/** Exact transport codes only: tab, debugger and page-script errors can also contain "closed" or "disconnected". */
const DISCONNECT_CODES: ReadonlySet<string> = new Set(["chrome_disconnected", "disconnected", "not_connected"]);

function refusalForError(error: string): ChromeRefusal | null {
  if (DISCONNECT_CODES.has(error)) return "chrome_disconnected";
  if (error === "chrome_eval_timeout_background" || error.startsWith("chrome_eval_timeout_background:")) return "chrome_eval_timeout_background";
  if (error === "chrome_eval_timeout" || error.startsWith("chrome_eval_timeout:")) return "chrome_eval_timeout";
  if (error === "tab_discarded" || error === "chrome_restricted_url" || error === "chrome_dialog_closed") return error;
  return error === "tab_in_use" || error === "tab_closed" || error === "tab_not_found" || error === "tab_required" ? error : null;
}

const REFUSAL_MESSAGE: Record<ChromeRefusal, Record<"en" | "ko", string>> = {
  caller_unresolved: {
    en: "This session has no active Console binding for Fleet Chrome.",
    ko: "이 세션에는 활성 Fleet Chrome 연결이 없습니다.",
  },
  chrome_disconnected: {
    en: "Open Fleet Desktop → Settings → Browser → Fleet Chrome. Choose Set up for the first connection or Reconnect for an existing one.",
    ko: "Fleet Desktop → 설정 → 브라우저 → 플릿 크롬에서 처음이라면 ‘설정 시작’을, 연결한 적이 있다면 ‘다시 연결’을 누르세요.",
  },
  tab_discarded: {
    en: "This tab is sleeping. Open it once. After it loads, reselect it and check the previous result.",
    ko: "절전 중인 탭을 한 번 열어 주세요. 로드가 끝나면 탭을 다시 선택하고 이전 결과부터 확인하세요.",
  },
  chrome_restricted_url: {
    en: "Chrome restricts access to this page. Please check the relevant details directly in Chrome.",
    ko: "Chrome에서 접근을 제한한 페이지입니다. 필요한 내용을 Chrome에서 직접 확인해 주세요.",
  },
  chrome_dialog_closed: {
    en: "The dialog has already closed. Check the page for the result before continuing.",
    ko: "대화 상자가 이미 닫혔습니다. 다시 누르지 말고 페이지에서 결과를 확인하세요.",
  },
  chrome_eval_timeout: {
    en: "JavaScript evaluation timed out. The tab is still usable, though the earlier script may still finish in the page.",
    ko: "JavaScript 실행이 시간 초과되었습니다. 탭은 계속 사용할 수 있지만, 이전 스크립트가 페이지 안에서 늦게 끝날 수 있습니다.",
  },
  chrome_eval_timeout_background: {
    en: "JavaScript evaluation timed out in a background tab. The tab is still usable, though the earlier script may still finish in the page.",
    ko: "배경 탭에서 JavaScript 실행이 시간 초과되었습니다. 탭은 계속 사용할 수 있지만, 이전 스크립트가 페이지 안에서 늦게 끝날 수 있습니다.",
  },
  tab_in_use: {
    en: "Another participant is using this tab. Select it again when the busy indicator clears in the tab list.",
    ko: "다른 참여자가 사용 중입니다. 탭 목록에서 사용 중 표시가 사라지면 다시 선택하세요.",
  },
  tab_closed: {
    en: "The tab closed while Fleet Chrome was working. Check the open tabs and what was already done.",
    ko: "작업 중에 탭이 닫혔습니다. 열린 탭과 앞서 한 작업의 결과를 확인하세요.",
  },
  tab_not_found: {
    en: "Fleet Chrome couldn't find that tab. Check the open tabs again.",
    ko: "지정한 탭을 찾을 수 없습니다. 열린 탭을 다시 확인하세요.",
  },
  tab_required: {
    en: "No Fleet Chrome tab is selected. Check the open tabs and the intended target.",
    ko: "선택한 탭이 없습니다. 열린 탭과 작업할 대상을 확인하세요.",
  },
  chrome_shared_in_use: {
    en: "Another participant is using the shared Chrome group.",
    ko: "다른 참가자가 Chrome 공용 그룹을 사용 중입니다.",
  },
  chrome_shared_lost: {
    en: "Another participant took over the shared Chrome group. The requested action did not run.",
    ko: "Chrome 공용 그룹이 다른 참가자에게 넘어갔습니다. 요청한 작업은 실행되지 않았습니다.",
  },
};

const SHARED_IN_BATCH = "No batch actions ran. Call tabs_context with shared outside browser_batch, then check the returned tabs before resubmitting actions.";

function refuse(reason: ChromeRefusal, language: "en" | "ko", details?: { readonly holder?: string; readonly retryAfterSeconds: number }): ToolResult {
  return {
    content: [{
      type: "text",
      text: JSON.stringify({
        error: reason,
        reason,
        retryable: reason === "tab_in_use" || details !== undefined,
        ...details,
        agentInstruction: REFUSAL_INSTRUCTION[reason],
        message: REFUSAL_MESSAGE[reason][language],
      }),
    }],
    isError: true,
  };
}

function stripCallerFields(input: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(input)) {
    if (["owner", "participant", "groupKey", "groupLabel", "restrictToGroup", "spaceId"].includes(k)) continue;
    out[k] = v;
  }
  return out;
}

// Only the validators are static. Each connection binds its own handlers and caller checks.
const CHROME_TOOLS = CHROME_TOOL_SPECS.map((spec) => ({
  spec,
  schema: z.fromJSONSchema(spec.parameters as Parameters<typeof z.fromJSONSchema>[0]) as z.ZodObject,
}));
const SINGLE_CHROME_SCHEMAS = new Map<string, z.ZodType>(
  CHROME_TOOLS.filter(({ spec }) => spec.id !== "browser_batch").map(({ spec, schema }) => [spec.id, schema]),
);

/**
 * The extension skips condition fields it cannot apply and then reports a match,
 * so an incomplete condition is refused here before any page action runs.
 */
function assertChromeCondition(toolId: string, input: Record<string, unknown>): void {
  const condition = (toolId === "wait_for" ? input.condition : toolId === "act" ? input.expect : undefined) as BrowserCondition | undefined;
  if (condition === undefined) return;
  const refuseCondition = (message: string): never => {
    throw new BrowserPolicyError("chrome_condition_invalid", `${message} No action was sent.`);
  };
  if ((condition.attribute !== undefined) !== (condition.equals !== undefined) || condition.attribute === "") {
    refuseCondition("attribute and equals must be supplied together, with a non-empty attribute name.");
  }
  if ((condition.status_min !== undefined || condition.status_max !== undefined) && condition.network_url_contains === undefined) {
    refuseCondition("status_min and status_max require network_url_contains.");
  }
  if (condition.target) return;
  const elementFields = (["state", "attribute", "value", "text", "text_contains"] as const).filter((field) => condition[field] !== undefined);
  if (elementFields.length > 0) {
    refuseCondition(`${elementFields.join(", ")} requires target, the element to check.`);
  }
  if (Object.values(condition).every((value) => value === undefined)) {
    refuseCondition("The condition is empty. Supply a URL, element or network condition.");
  }
}

/** `uploads` collects every file the whole call offers, so a batch keeps to the same limits as one upload. */
async function sanitizeUploadInput(
  deps: ChromeMcpDeps,
  caller: ChromeCaller,
  input: Record<string, unknown>,
  uploads: ChromeUploads,
): Promise<Record<string, unknown>> {
  const delivery = deps.chrome.uploads.delivery();
  if (delivery === "unsupported") {
    throw new BrowserPolicyError("chrome_upload_desktop_outdated", "Uploading from this machine needs a newer Fleet Desktop. Ask the person to update it.");
  }
  const files = Array.isArray(input.files) ? input.files : [];
  const allowedRoots = typeof deps.service.allowedUploadRoots === "function"
    ? deps.service.allowedUploadRoots({ participantId: caller.participant, spaceId: caller.spaceId, ownerId: caller.owner })
    : [];
  const canonicalFiles = await validateBrowserUploadFiles(files as readonly string[], allowedRoots);
  if (delivery === "path") return { ...input, files: canonicalFiles };
  if (uploads.paths.length > 0) await validateBrowserUploadFiles([...uploads.paths, ...canonicalFiles], allowedRoots);
  const offered = canonicalFiles.map((file) => deps.chrome.uploads.offer(file));
  uploads.paths.push(...canonicalFiles);
  uploads.offered.push(...offered);
  return { ...input, files: offered.map(({ id }) => id) };
}

async function sanitizeChromeInput(
  deps: ChromeMcpDeps,
  caller: ChromeCaller,
  toolId: string,
  rawInput: Record<string, unknown>,
  uploads: ChromeUploads,
): Promise<Record<string, unknown>> {
  const input = stripCallerFields(rawInput);
  assertChromeCondition(toolId, input);
  if (toolId === "act" && input.action === "upload") {
    return sanitizeUploadInput(deps, caller, input, uploads);
  }
  if (toolId === "browser_batch") {
    const actions = Array.isArray(input.actions) ? input.actions : [];
    const sanitizedActions: Array<{ name: string; input: Record<string, unknown> }> = [];
    for (let i = 0; i < actions.length; i += 1) {
      const entry = actions[i] as { name?: unknown; input?: unknown } | null;
      const name = typeof entry?.name === "string" ? entry.name : "";
      const schema = SINGLE_CHROME_SCHEMAS.get(name);
      if (!schema) {
        throw new BrowserPolicyError("chrome_arguments_invalid", `Step ${i + 1}: unknown or disallowed batch action ${name || "(empty)"}.`);
      }
      const normalized = normalizeBrowserToolArgs(name, entry?.input ?? {});
      const parsed = schema.safeParse(normalized);
      if (!parsed.success) {
        const issues = parsed.error.issues.map((issue) => describeArgumentIssue(normalized, issue));
        throw new BrowserPolicyError("chrome_arguments_invalid", `Step ${i + 1} (${name}): ${issues.join("; ")}`);
      }
      let nestedInput = stripCallerFields(parsed.data as Record<string, unknown>);
      // The whole batch runs in the group chosen when it was sent.
      if (nestedInput.shared !== undefined) throw new BrowserPolicyError("chrome_shared_in_batch", SHARED_IN_BATCH);
      try {
        assertChromeCondition(name, nestedInput);
      } catch (error) {
        if (error instanceof BrowserPolicyError) throw new BrowserPolicyError(error.code, `Step ${i + 1} (${name}): ${error.message}`);
        throw error;
      }
      if (name === "act" && nestedInput.action === "upload") {
        nestedInput = await sanitizeUploadInput(deps, caller, nestedInput, uploads);
      }
      sanitizedActions.push({ name, input: nestedInput });
    }
    return { ...input, actions: sanitizedActions };
  }
  return input;
}

// Read the JPEG frame header, including for older extensions that only return CSS geometry.
function jpegGeometry(data: string): string {
  const bytes = Buffer.from(data.slice(0, 65536), "base64");
  for (let i = 2; i + 9 <= bytes.length && bytes[i] === 0xff;) {
    const marker = bytes[i + 1];
    if (marker === 0xc0 || marker === 0xc2) return ` JPEG ${bytes.readUInt16BE(i + 7)}x${bytes.readUInt16BE(i + 5)} px.`;
    if (marker === 0xda) break;
    i += 2 + bytes.readUInt16BE(i + 2);
  }
  return "";
}

function formatChromeValue(
  deps: ChromeMcpDeps,
  toolId: string,
  owner: string,
  value: unknown,
  screenshotDelivery: "file" | "inline",
  signal?: AbortSignal,
): ToolResult {
  if (
    (toolId === "capture" || toolId === "computer")
    && value
    && typeof value === "object"
    && !Array.isArray(value)
    && typeof (value as { data?: unknown }).data === "string"
  ) {
    const shot = value as { data: string; background?: boolean; mimeType?: string; width?: number; height?: number; viewport?: { width: number; height: number }; offset?: [number, number] };
    const hint = shot.background ? " Background tab. If content is missing, retry capture with render:true to let it paint without switching tabs." : "";
    const geometry = `Chrome screenshot ${shot.width ?? 0}x${shot.height ?? 0} CSS px. Viewport ${shot.viewport?.width ?? 0}x${shot.viewport?.height ?? 0}. Offset [${shot.offset?.[0] ?? 0}, ${shot.offset?.[1] ?? 0}].${jpegGeometry(shot.data)}${hint}`;
    if (signal?.aborted) return { content: [{ type: "text", text: geometry }], isError: false };
    if (screenshotDelivery === "inline") {
      return { content: [{ type: "text", text: geometry }, { type: "image", data: shot.data, mimeType: "image/jpeg" }], isError: false };
    }
    try {
      const bytes = Buffer.from(shot.data, "base64");
      const saved = deps.screenshots.saveWithMeta
        ? deps.screenshots.saveWithMeta(owner, bytes, "jpg")
        : { filePath: deps.screenshots.save(owner, bytes, "jpg"), retainedCount: 0, keepLimit: deps.screenshots.keepLimit ?? BROWSER_SCREENSHOT_KEEP_LIMIT, pruned: [] as readonly string[] };
      const retentionLine = saved.pruned.length > 0
        ? `\nRetention notice: keeps up to ${saved.keepLimit} captures per objective (${saved.retainedCount} of ${saved.keepLimit}); removed oldest capture(s): ${saved.pruned.join(", ")}. Copy earlier files elsewhere if you need to keep them.`
        : saved.retainedCount > 0
          ? `\nRetention: ${saved.retainedCount} of ${saved.keepLimit} captures retained for this objective (oldest are removed past ${saved.keepLimit}).`
          : "";
      return { content: [{ type: "text", text: `${geometry}\nSaved locally: ${saved.filePath}${retentionLine}` }], isError: false };
    } catch {
      return { content: [{ type: "text", text: `${geometry}\nCould not write image file locally.` }], isError: false };
    }
  }

  if (toolId === "act" && value && typeof value === "object" && "screenshot" in value) {
    const { screenshot, ...rest } = value;
    const shot = formatChromeValue(deps, "capture", owner, screenshot, screenshotDelivery, signal);
    return { ...shot, content: [{ type: "text", text: JSON.stringify(rest) }, ...shot.content] };
  }
  const images: ContentBlock[] = [];
  let output = value;
  if (toolId === "browser_batch" && value && typeof value === "object" && Array.isArray((value as { results?: unknown }).results)) {
    // Deliver each step's screenshot as a single call would. Base64 in the JSON would exceed the caller's result limit.
    const deliver = (step: BatchStep, screenshot: unknown) => {
      const [text, image] = formatChromeValue(deps, "capture", owner, screenshot, screenshotDelivery, signal).content;
      if (image) images.push({ type: "text", text: `Step ${step.index + 1} (${step.name}):` }, image);
      return text?.type === "text" ? text.text : "";
    };
    const results = (value as { results: readonly BatchStep[] }).results.map((step) => {
      const { value: result } = step;
      if (!result || typeof result !== "object") return step;
      if ((step.name === "capture" || step.name === "computer") && typeof (result as { data?: unknown }).data === "string") {
        return { ...step, value: deliver(step, result) };
      }
      if (step.name !== "act" || !("screenshot" in result)) return step;
      return { ...step, value: { ...result, screenshot: deliver(step, result.screenshot) } };
    });
    output = { ...value, results };
  }
  const encoded = typeof output === "string" ? output : JSON.stringify(output ?? null);
  if (Buffer.byteLength(encoded, "utf8") > FLEET_CHROME_LIMIT) {
    return {
      content: [{ type: "text", text: JSON.stringify({ error: "response_too_large", limitBytes: FLEET_CHROME_LIMIT }) }],
      isError: true,
    };
  }
  return { content: [{ type: "text", text: encoded }, ...images], isError: false };
}

function scopeOf(deps: ChromeMcpDeps, objectiveId: string): { readonly contextId: string; readonly participantId: string } {
  return deps.useContext?.(objectiveId) ?? { contextId: objectiveId, participantId: objectiveId };
}

function resolveObjectiveCaller(deps: ChromeMcpDeps, sessionLabel: string | undefined): ChromeCaller | null {
  const id = objectiveIdFromSessionLabel(sessionLabel);
  if (!id || id === GLOBAL_BROWSER_OWNER_ID || id.startsWith(SESSION_BROWSER_OWNER_PREFIX) || id.startsWith(SESSION_CHROME_OWNER_PREFIX)) {
    return null;
  }
  const objective = deps.resolveObjective?.(id) ?? deps.objectiveRecords().find((op) => op.id === id);
  if (!objective) return null;
  const scope = scopeOf(deps, objective.id);
  const root = scope.contextId === objective.id
    ? objective
    : deps.resolveObjective?.(scope.contextId) ?? deps.objectiveRecords().find((op) => op.id === scope.contextId);
  if (!root) return null;
  const commodoreId = typeof root.commodoreId === "string" && root.commodoreId ? root.commodoreId : null;
  const valid = commodoreId !== null && deps.commodoreExists?.(commodoreId) === true;
  const spaceId = valid ? commodoreBrowserSpaceId(commodoreId) : "default";
  return {
    owner: root.id, participant: scope.participantId, spaceId,
    groupKey: valid ? spaceId : `objective:${root.id}`,
    groupLabel: valid ? deps.commodoreLabel?.(commodoreId) : undefined,
    restrictToGroup: true,
  };
}

/**
 * Separate MCP host for the user's own Chrome via Fleet Chrome extension.
 * Never falls back to Fleet Browser on disconnect or error.
 */
export function createChromeMcpHost(deps: ChromeMcpDeps) {
  const connections = new Set<BrowserMcpConnection>();
  const pluginOwners = new Map<string, string>();
  const pluginConnections = new Map<string, BrowserPluginConnection>();
  const activeCalls = new Map<AbortController, ChromeCaller>();
  const sharedGroup = createChromeSharedGroup();
  const runOverTunnel = createTunnelTabs();
  // Claims are per Console, so the group is too. As the tabs' owner, it also keeps them out of an Objective's cleanup.
  const sharedKey = () => `fleet:shared:${deps.consoleId()}`;
  const ownerKey = (pluginId: string, scopeId: string) => JSON.stringify([pluginId, scopeId]);
  const language = () => deps.language?.() ?? "en";

  function abortCalls(matches: (caller: ChromeCaller) => boolean) {
    for (const [call, caller] of activeCalls) {
      if (!matches(caller)) continue;
      call.abort();
      activeCalls.delete(call);
    }
  }

  // Older extensions clear the selection only after removing the overlay. Keep
  // the next turn behind all outstanding releases for this participant.
  const pendingReleases = new Map<string, Promise<unknown>>();
  const releaseTabs = async (owner: string, participant: string, reason: string) => {
    if (!deps.chrome.connected()) return;
    const release = deps.chrome.run({ action: "release", input: { reason }, owner, participant }).catch(() => undefined);
    const pending = Promise.all([pendingReleases.get(participant), release]);
    pendingReleases.set(participant, pending);
    await pending;
    if (pendingReleases.get(participant) === pending) pendingReleases.delete(participant);
  };

  const fireRelease = (owner: string, participant: string, reason = "turn") => {
    abortCalls((caller) => caller.owner === owner && caller.participant === participant);
    // A turn end stops operating shared tabs but keeps the claim, so a person can sign in between turns.
    if (sharedGroup.holds(participant)) void releaseTabs(sharedKey(), participant, reason);
    void releaseTabs(owner, participant, reason);
  };

  const endSession = (owner: string, participant: string, reason = "released") => {
    fireRelease(owner, participant, reason);
    sharedGroup.expire(participant);
  };

  const returnShared = (owner: string, participant: string) => {
    if (sharedGroup.holds(participant)) {
      abortCalls((caller) => caller.owner === owner && caller.participant === participant);
      void releaseTabs(sharedKey(), participant, "returned");
    }
    sharedGroup.giveBack(participant);
  };

  const forgetShared = (id: string) => {
    const participant = sharedGroup.forget(id);
    if (participant) void releaseTabs(sharedKey(), participant, "released");
  };

  const remote = () => deps.remote?.() ?? null;
  const instructions = () => remoteInstructions("fleet-chrome", CHROME_MCP_INSTRUCTIONS, remote());

  /** On an SSH or WSL machine, Chrome can also be turned off for it or its Desktop can be away. Neither is mended in Chrome's own settings. */
  function refuseUnreachable(): ToolResult | null {
    const refusal = remoteRefusal("fleet-chrome", remote(), deps.chrome.attached());
    if (refusal) return remoteRefusalResult(refusal, language());
    return deps.chrome.connected() ? null : refuse("chrome_disconnected", language());
  }

  const executeTool = async (
    spec: ChromeToolSpec,
    parsedArgs: Record<string, unknown>,
    caller: ChromeCaller,
    screenshotDelivery: "file" | "inline",
    signal?: AbortSignal,
  ): Promise<ToolResult> => {
    const { shared, ...args } = parsedArgs;
    const actorLabel = deps.service.resolveActorLabel(caller.participant);
    if (shared === false) returnShared(caller.owner, caller.participant);
    const unreachable = refuseUnreachable();
    if (unreachable) return unreachable;
    if (shared === true && !signal?.aborted) {
      const label = [...new Set([caller.groupLabel, actorLabel])].filter(Boolean).join(" · ");
      const claim = sharedGroup.claim({ owner: caller.owner, participant: caller.participant, label });
      if (!claim.held) {
        return refuse("chrome_shared_in_use", language(), {
          ...(claim.holder ? { holder: claim.holder } : {}), retryAfterSeconds: claim.retryAfterSeconds,
        });
      }
      if (claim.previous) await releaseTabs(sharedKey(), claim.previous, "taken_over");
      // Its own group's tab would stay busy for others while every call goes to the shared group.
      if (claim.entered) await releaseTabs(caller.owner, caller.participant, "shared");
    }
    if (sharedGroup.lost(caller.participant)) return refuse("chrome_shared_lost", language());
    sharedGroup.renew(caller.participant);
    const call = new AbortController();
    activeCalls.set(call, caller);
    const uploads: ChromeUploads = { paths: [], offered: [] };
    const combinedSignal = signal ? AbortSignal.any([call.signal, signal]) : call.signal;
    try {
      const pending = pendingReleases.get(caller.participant);
      if (pending) await pending;
      combinedSignal.throwIfAborted();
      let sanitizedInput: Record<string, unknown>;
      try {
        sanitizedInput = await sanitizeChromeInput(deps, caller, spec.id, args, uploads);
      } catch (error) {
        if (error instanceof BrowserPolicyError) {
          return {
            content: [{ type: "text", text: JSON.stringify({ error: error.code, message: error.message, retryable: false }) }],
            isError: true,
          };
        }
        return {
          content: [{ type: "text", text: JSON.stringify({ error: "chrome_arguments_invalid", message: error instanceof Error ? error.message : String(error), retryable: false }) }],
          isError: true,
        };
      }
      combinedSignal.throwIfAborted();
      const inShared = sharedGroup.holds(caller.participant);
      // Restricted for everyone, so an agent cannot move a user tab where other commodores reach it.
      const group = commandGroup(caller, inShared);
      let preserved = false;
      // A tab is compared by the address the home computer opens, so that is settled first.
      const opened = await openDevServers(remote(), spec.id, sanitizedInput, async (port) => {
        const reply = await deps.chrome.run({ action: FLEET_CHROME_TUNNEL, input: { port }, owner: caller.owner, participant: caller.participant }, combinedSignal);
        return reply.error ? null : reply.value;
      });
      combinedSignal.throwIfAborted();
      const run = async (action: string, input: Record<string, unknown>) => {
        combinedSignal.throwIfAborted();
        const reply = await deps.chrome.run({
          action, input, participant: caller.participant, ...group,
          ...(action === spec.id && uploads.offered.length > 0 ? { uploads: uploads.offered } : {}),
        },
          combinedSignal, { spaceId: caller.spaceId, actorLabel, ownerId: caller.owner });
        if (reply.recordingPreserved === true) preserved = true;
        return reply;
      };
      const result = opened.tunnelled.length > 0 ? await runOverTunnel(run, spec.id, opened.input, opened.tunnelled) : await runWithTabReuse(run, spec.id, opened.input);
      if (!combinedSignal.aborted) sharedGroup.renew(caller.participant);
      if (call.signal.aborted || signal?.aborted) {
        return {
          content: [{ type: "text", text: JSON.stringify({ error: "chrome_call_interrupted", retryable: false }) }],
          isError: true,
        };
      }
      const notice = language() === "ko"
        ? "이전 탭의 녹화를 전환 직전까지 보존했습니다. 녹화 종료 후 2분 안에 stop으로 파일을 받으세요. 돌아가도 녹화가 재개되지 않습니다."
        : "Recording of the previous tab was preserved up to this switch. Call stop within two minutes of capture ending to save it. Returning will not resume recording.";
      if (result.error === STALE_TUNNEL_TAB.error) return remoteRefusalResult(STALE_TUNNEL_TAB, language());
      if (result.error) {
        const refusal = refusalForError(result.error);
        if (refusal) {
          const denied = refusal === "chrome_disconnected" ? refuseUnreachable() ?? refuse(refusal, language()) : refuse(refusal, language());
          if (preserved) denied.content.push({ type: "text", text: notice });
          return denied;
        }
        return {
          content: [{ type: "text", text: JSON.stringify({ error: result.error, retryable: false, ...(preserved ? { recording: notice } : {}) }) }],
          isError: true,
        };
      }
      const value = opened.explain(inShared && spec.id === "tabs_context" && result.value && typeof result.value === "object"
        ? { ...result.value, shared: true } : result.value, language());
      const formatted = formatChromeValue(deps, spec.id, caller.owner, value, screenshotDelivery, combinedSignal);
      if (preserved) formatted.content.push({ type: "text", text: notice });
      return formatted;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (DISCONNECT_CODES.has(message)) return refuseUnreachable() ?? refuse("chrome_disconnected", language());
      if (call.signal.aborted || signal?.aborted || /abort/i.test(message)) {
        return {
          content: [{ type: "text", text: JSON.stringify({ error: "chrome_call_interrupted", retryable: false }) }],
          isError: true,
        };
      }
      // The tunnel also fails when its way to the home computer does. That is the cause to name then.
      if (error instanceof TunnelFailedError) return refuseUnreachable() ?? remoteRefusalResult(tunnelRefusal(error), language());
      return {
        content: [{ type: "text", text: JSON.stringify({ error: "chrome_tool_failed", message, retryable: false }) }],
        isError: true,
      };
    } finally {
      activeCalls.delete(call);
      deps.chrome.uploads.withdraw(uploads.offered);
    }
  };

  function commandGroup(caller: ChromeCaller, inShared: boolean) {
    return inShared
      ? { owner: sharedKey(), groupKey: sharedKey(), groupLabel: language() === "ko" ? "공용" : "Shared", restrictToGroup: true }
      : { owner: caller.owner, groupKey: caller.groupKey, groupLabel: caller.groupLabel, restrictToGroup: caller.restrictToGroup };
  }

  // Pin the same trusted group as ordinary actions. Entering/leaving shared
  // mode releases live control, so the extension also invalidates the frame source.
  function recording(caller: ChromeCaller | null, tabId?: string): ChromeRecording {
    if (!caller || sharedGroup.lost(caller.participant)) throw new Error("record_chrome_access_required");
    const { participant } = caller;
    const shared = sharedGroup.holds(participant);
    const group = commandGroup(caller, shared);
    return async (command, signal, render) => {
      if (command.action !== "cancel" && (sharedGroup.lost(participant) || sharedGroup.holds(participant) !== shared)) {
        throw new Error("record_chrome_access_required");
      }
      const result = await deps.chrome.run({
        ...group, participant, action: "record", input: { command, tabId, render },
      }, signal);
      if (result.error) throw new Error(result.error);
      if (!isDesktopRecordReply(result.value)) throw new Error("record_invalid_result");
      return result.value;
    };
  }

  let disposed = false;

  function connectPluginSession(options: BrowserPluginOptions, admiral: boolean): BrowserPluginConnection {
    if (disposed) throw new Error("Chrome MCP host is disposed");
    if (!options.pluginId || !options.scopeId || options.scopeId.length > 256) throw new Error("chrome_scope_invalid");
    if (admiral ? options.scopeId !== ADMIRAL_BROWSER_SCOPE_ID : options.pluginId === "admiral") {
      throw new Error("chrome_scope_invalid");
    }
    const key = ownerKey(options.pluginId, options.scopeId);
    const commodoreId = options.pluginId === "commodore" ? commodoreOfBrowserSpace(options.scopeId) : null;
    if (options.pluginId === "commodore" && (!commodoreId || !deps.commodoreExists?.(commodoreId))) {
      throw new Error("chrome_scope_invalid");
    }
    const commodore = commodoreId ? commodoreBrowserSpaceId(commodoreId) : null;
    const owner = commodore ?? pluginOwners.get(key) ?? `${SESSION_CHROME_OWNER_PREFIX}${randomUUID()}`;
    const spaceId = commodore ?? "default";
    const groupKey = admiral ? ADMIRAL_BROWSER_SCOPE_ID : owner;
    const participant = admiral || commodore ? `${options.pluginId}-session:${groupKey}` : owner;
    const enabled = () => options.enabled() && (!commodoreId || deps.commodoreExists?.(commodoreId));
    if (pluginConnections.has(participant)) throw new Error("chrome_scope_in_use");

    const controller = new AbortController();
    let closed = false;
    let closing: Promise<void> | null = null;
    const endTurn = () => { fireRelease(owner, participant, "turn"); };

    const handlers = CHROME_TOOLS.map(({ spec, schema }) => {
      const run = async (args: unknown, context?: { readonly signal?: AbortSignal }): Promise<ToolResult> => {
        if (closed || controller.signal.aborted || context?.signal?.aborted || !enabled()) {
          return refuse("caller_unresolved", language());
        }
        const normalized = normalizeBrowserToolArgs(spec.id, args);
        const parsed = schema.safeParse(normalized);
        if (!parsed.success) {
          return {
            content: [{
              type: "text",
              text: JSON.stringify({
                error: "chrome_arguments_invalid",
                issues: parsed.error.issues.map((issue) => describeArgumentIssue(normalized, issue)),
              }),
            }],
            isError: true,
          };
        }
        const signals = [controller.signal, ...(context?.signal ? [context.signal] : [])];
        const groupLabel = admiral ? (language() === "ko" ? "제독" : "Admiral")
          : commodoreId ? deps.commodoreLabel?.(commodoreId) : undefined;
        return executeTool(spec, parsed.data as Record<string, unknown>, {
          owner, participant, spaceId, groupKey, groupLabel, restrictToGroup: false,
        }, "inline", AbortSignal.any(signals));
      };
      return { spec, schema, run };
    });

    const connection: BrowserPluginConnection = {
      chromeRecording: (tabId) => recording(!closed && enabled()
        ? { owner, participant, spaceId, groupKey, restrictToGroup: false } : null, tabId),
      recordCaller: () => (!closed && enabled() && deps.chrome.connected()
        ? { browserId: FLEET_CHROME_MCP_SERVER, participantId: participant, spaceId, ownerId: owner }
        : null),
      embeddedServer: createEmbeddedMcpServer({
        name: FLEET_CHROME_MCP_SERVER,
        tools: handlers.map(({ spec, schema, run }) => defineTool(spec.id, spec.description, schema.shape, (args) => run(args))),
        instructions: instructions(),
      }) as ClaudeMcpServer,
      tools: handlers.map(({ spec, run }): ConsoleMcpTool => ({
        name: spec.id,
        description: spec.description,
        inputSchema: spec.parameters,
        execute: (args, context) => run(args, context) as Promise<{ content: readonly Readonly<Record<string, unknown>>[]; isError?: boolean }>,
      })),
      toolNames: CHROME_TOOL_SPECS.map((spec) => spec.id),
      instructions: instructions(),
      endTurn,
      dispose() {
        if (closing) return closing;
        closed = true;
        controller.abort();
        endSession(owner, participant);
        if (commodore) {
          pluginConnections.delete(participant);
          closing = Promise.resolve();
          return closing;
        }
        deps.screenshots?.release(owner);
        closing = deps.chrome.connected()
          ? deps.chrome.run({ action: "cleanup", input: {}, owner, participant, groupKey }).catch(() => undefined).then(() => { pluginConnections.delete(participant); })
          : Promise.resolve().then(() => { pluginConnections.delete(participant); });
        return closing;
      },
    };
    if (!commodore) pluginOwners.set(key, owner);
    pluginConnections.set(participant, connection);
    return connection;
  }

  return {
    connect(): BrowserMcpConnection {
      if (disposed) throw new Error("Chrome MCP host is disposed");
      const controller = new AbortController();
      const callers = new Map<string, { owner: string; participant: string }>();
      const registry = createMcpToolRegistry();
      const snapshotStore = createMcpToolSnapshotStore();
      for (const { spec, schema } of CHROME_TOOLS) {
        registry.registerAgentTool({
          ...spec,
          tag: spec.id,
          title: spec.id,
          promptSnippet: "",
          whenToUse: [],
          whenNotToUse: [],
          usageGuidelines: [],
          execute: (args, context) => {
            const normalized = normalizeBrowserToolArgs(spec.id, args);
            const parsed = schema.safeParse(normalized);
            if (!parsed.success || !context.sessionLabel || controller.signal.aborted) {
              return Promise.resolve({
                content: [{
                  type: "text",
                  text: JSON.stringify({
                    error: "chrome_arguments_invalid",
                    issues: parsed.success ? [] : parsed.error.issues.map((issue) => describeArgumentIssue(normalized, issue)),
                  }),
                }],
                isError: true,
              });
            }
            const caller = resolveObjectiveCaller(deps, context.sessionLabel);
            if (!caller) return Promise.resolve(refuse("caller_unresolved", language()));
            callers.set(context.sessionLabel, caller);
            const signals = [controller.signal, ...(context.signal ? [context.signal] : [])];
            return executeTool(spec, parsed.data as Record<string, unknown>, caller, deps.screenshotDelivery ?? "file", AbortSignal.any(signals));
          },
        });
      }
      const server = createServedMcpEndpoint({
        transport: deps.transport as McpHttpTransport | undefined,
        serverInfo: { name: FLEET_CHROME_MCP_SERVER },
        instructions,
        toolSnapshotStore: snapshotStore,
      });
      const manager = createExecutorSessionManager({
        runtimes: [{ name: FLEET_CHROME_MCP_SERVER, runtime: { registry, snapshotStore, server, onFailure: deps.onFailure } }],
      });
      let closed = false;
      let closing: Promise<void> | null = null;
      const releaseCaller = (label: string, reason: string) => {
        const caller = callers.get(label);
        callers.delete(label);
        const scope = caller ? null : scopeOf(deps, objectiveIdFromSessionLabel(label));
        const release = reason === "cancelled" ? fireRelease : endSession;
        release(caller?.owner ?? scope!.contextId, caller?.participant ?? scope!.participantId, reason);
      };
      const cleanup = () => {
        for (const label of callers.keys()) releaseCaller(label, "released");
        manager.cleanup();
      };
      const connection: BrowserMcpConnection = {
        chromeRecording: (label, tabId) => recording(closed ? null : resolveObjectiveCaller(deps, label), tabId),
        recordCaller: (label) => {
          if (closed || !deps.chrome.connected()) return null;
          const caller = resolveObjectiveCaller(deps, label);
          return caller ? { browserId: FLEET_CHROME_MCP_SERVER, spaceId: caller.spaceId, ownerId: caller.owner, participantId: caller.participant } : null;
        },
        getEndpoint: async () => {
          if (closed) throw new Error("Chrome MCP disposed");
          return manager.getEndpoint();
        },
        issueSessionToken: (request) => {
          if (closed) throw new Error("Chrome MCP disposed");
          // The runtime keeps its launch-time tool list. Check the live relay in executeTool.
          return manager.issueSessionToken(request);
        },
        cancelSession: (label) => releaseCaller(label, "cancelled"),
        releaseSessionToken: (label) => {
          releaseCaller(label, "released");
          manager.releaseSessionToken(label);
        },
        cleanup,
        dispose: () => {
          if (closing) return closing;
          closed = true;
          controller.abort();
          cleanup();
          connections.delete(connection);
          closing = server.stop();
          return closing;
        },
      };
      connections.add(connection);
      return connection;
    },

    connectPlugin(options: BrowserPluginOptions): BrowserPluginConnection {
      return connectPluginSession(options, false);
    },

    connectAdmiralPlugin(options: Omit<BrowserPluginOptions, "pluginId">): BrowserPluginConnection {
      return connectPluginSession({ ...options, pluginId: "admiral" }, true);
    },

    async revokeCommodore(commodoreId: string): Promise<void> {
      const groupKey = commodoreBrowserSpaceId(commodoreId);
      const participant = `commodore-session:${groupKey}`;
      await pluginConnections.get(participant)?.dispose();
      abortCalls((caller) => caller.groupKey === groupKey);
      forgetShared(participant);
      if (!deps.chrome.connected()) return;
      await deps.chrome.run({ action: "cleanup", input: { scope: "group" }, owner: groupKey, participant, groupKey }).catch(() => undefined);
    },

    async revokeObjective(objectiveId: string): Promise<void> {
      abortCalls((caller) => caller.owner === objectiveId);
      forgetShared(objectiveId);
      deps.screenshots?.release(objectiveId);
      if (!deps.chrome.connected()) return;
      await deps.chrome.run({ action: "cleanup", input: {}, owner: objectiveId, participant: objectiveId }).catch(() => undefined);
    },

    endAgentSession(objectiveId: string): void {
      const scope = scopeOf(deps, objectiveId);
      fireRelease(scope.contextId, scope.participantId, "turn");
    },

    sharedNotice(scope: string, at: number) {
      if (disposed || !deps.chrome.connected()) return null;
      if (scope === "admiral") return sharedGroup.notice(`admiral-session:${ADMIRAL_BROWSER_SCOPE_ID}`, at);
      if (scope.startsWith("commodore:")) return sharedGroup.notice(`commodore-session:${scope}`, at);
      if (!scope.startsWith("objective:")) return null;
      const caller = resolveObjectiveCaller(deps, `chat:${scope.slice("objective:".length)}`);
      return caller ? sharedGroup.notice(caller.participant, at) : null;
    },

    toolNames: CHROME_TOOL_SPECS.map((spec) => spec.id),

    async dispose(): Promise<void> {
      disposed = true;
      await Promise.all([...connections, ...pluginConnections.values()].map((connection) => connection.dispose()));
      pluginOwners.clear();
      activeCalls.clear();
    },
  };
}

export type ChromeMcpHost = ReturnType<typeof createChromeMcpHost>;
