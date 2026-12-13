import type { HelperAction, HelperElement, HelperHello, HelperVerify, HelperWindow, HelperWindows, SnapshotWindow } from "../runtime/fleet-helper.js";
import { FleetHelperError } from "../runtime/fleet-helper.js";
import { permissionHolderName, type ClipboardRestoration, type ComputerUseResult } from "../runtime/platform.js";
import type { ComputerUseOs } from "@fleet-console/protocol/features/computer-use/shared/status";
import { InvalidComputerUseParameters, isElementId, type ActionArgs, type Expectation } from "./computer-use-input.js";

export function quoteApp(value: string): string {
  return JSON.stringify(value).replace(/\\(?:\\|[bf])|[\u007f-\u009f\u2028\u2029]/gu, (token) => {
    if (token === "\\\\") return token;
    if (token === "\\b") return "\\u0008";
    if (token === "\\f") return "\\u000c";
    return `\\u${token.charCodeAt(0).toString(16).padStart(4, "0")}`;
  });
}

const hint: Record<string, string> = {
  stale_element: "That element id is no longer valid for this window. Call computer_state and use a current id.",
  coordinates_need_image: "Call computer_state with image:true. Read the coordinates from that new image and use its view id.",
  text_via_key: "key sends key codes that depend on the user's input source. Use type for text.",
  invalid_key: "Unknown key name. Use names like Return, Tab, Escape, Delete (⌫), ForwardDelete, Up, Down, Left, Right, Home, End, PageUp, PageDown, Space, F1–F12, with cmd/ctrl/alt/shift+.",
  no_editable_focus: "Editable focus was not confirmed in the target window. Check the intended field with computer_state.",
  not_settable: "This element does not support AX value replacement.",
  text_not_found: "That text was not found in the element.",
  invalid_name: "Use an action name exactly as listed for this element by computer_state.",
  invalid_params: "Check the documented parameters for this call.",
  self_check_failed: "No input sent to the target. Stop and tell the user; file the code once if not already reported.",
  helper_missing: "The Computer Use helper is unavailable on this Console's managing Fleet Desktop.",
  timeout: "The helper did not answer in time.",
  internal: "The Fleet Computer Use helper could not complete the request.",
  clipboard_prepare_failed: "The clipboard could not be prepared.",
  user_busy: "The user is typing or using the pointer. Retry shortly.",
  foreground_unavailable: "Could not confirm the requested front window. Stop and check computer_state.",
  foreground_required: "No safe background input path.",
  foreground_retry_unavailable: "Stop. No eligible unsent click on this window.",
  foreground_target_changed: "Stop. The target was not rechecked after activation or the window changed.",
  foreground_unsupported: "Keys cannot reach this sheet. Use its element ids from computer_state.",
};

// 권한 안내 문구(프롬프트 자문 확정, 결정 "permission_required 문구 v2"). 렌더러가 앞에 permission_required를 붙이므로 부족하다는 말은
// 반복하지 않는다. Fleet이 아는 것은 요청을 보냈는지뿐이라, 이력을 모르면 첫 문장을 뺀다. 앱 이름은 TCC 판정 대상이다.
const PERMISSION_REQUEST_LINE = {
  requested: "Fleet requested access from macOS.",
  recent: "Fleet recently requested access; no new request was sent.",
} as const;
const PERMISSION_HOLDER_FALLBACK = "the app that started Fleet";
const PERMISSION_LABELS = [["accessibility", "Accessibility"], ["screenRecording", "Screen Recording"]] as const;
// 화면 기록이 빠졌을 때만 붙인다. 갈림은 서명 종류가 아니라 사람이 목록에서 보는 상태(이미 켜짐·없음)다.
// 옛 빌드의 허용은 켜짐으로 남아도 거부되고, 껐다 켜도 되살아나지 않았다. −로 뺀 뒤 앱이 다시 요청하면 새로 허용할 수 있었다(macOS 26.5 실측).
const SCREEN_RECORDING_LIST = "If the app’s Screen Recording switch is on but access is still denied, have the user select its entry and click −. For a missing or removed entry, have them request access in Fleet and turn the switch on when the app appears.";
// 화면 기록을 켜면 macOS가 종료 및 다시 열기를 권하는데, 실측에서 앱이 다시 열리지 않았다. 그 앱이 이 Console을 띄워 지금 세션을
// 호스팅한다고 헬퍼가 확인했을 때만 세션이 끊길 수 있다고 먼저 알리게 한다. 자동 복귀·재시도는 약속하지 않는다.
const SCREEN_RECORDING_REOPEN = "If they choose Quit & Reopen and the app stays closed, have them reopen it manually.";
const SCREEN_RECORDING_REOPEN_HOSTING = "If they choose Quit & Reopen, warn them first that this session may be interrupted and that they may need to reopen the app manually.";
// 허용 뒤 첫 캡처에서 macOS(ScreenCaptureKit)가 따로 확인 창을 띄운다. 예고일 뿐 시험 캡처나 재승인 지시가 아니다.
const SCREEN_RECORDING_NEXT_CAPTURE = "On the next capture, macOS may ask the user to confirm Screen Recording for that app.";

function permissionHint(details: Record<string, unknown> | undefined): string {
  const missing = Array.isArray(details?.missing) ? details.missing : [];
  const names = PERMISSION_LABELS.filter(([key]) => missing.includes(key)).map(([, label]) => label).join(" and ") || "the required permissions";
  const holder = permissionHolderName(details?.holder);
  const request = details?.request === "requested" || details?.request === "recent" ? `${PERMISSION_REQUEST_LINE[details.request]} ` : "";
  const ask = `${request}Ask the user to enable ${names} for ${holder ?? PERMISSION_HOLDER_FALLBACK} in System Settings › Privacy & Security.`;
  if (!missing.includes("screenRecording")) return `${ask} Retry after the user confirms the change.`;
  const reopen = holder && details?.holderHostsSession === true ? SCREEN_RECORDING_REOPEN_HOSTING : SCREEN_RECORDING_REOPEN;
  return `${ask} ${SCREEN_RECORDING_LIST} ${reopen} Retry after the user confirms the change. ${SCREEN_RECORDING_NEXT_CAPTURE}`;
}

// Windows에서만 달라지는 안내. 나머지 코드는 두 OS가 같은 문구를 쓴다.
const windowsHint: Record<string, string> = {
  invalid_key: "Use a named key (e.g. Return, Backspace, Delete) or a ctrl/alt/shift shortcut; cmd is treated as ctrl. Windows key unsupported.",
  not_settable: "This element does not support value replacement.",
  background_unavailable: "This control cannot be driven in the background. If it is required, ask the user to perform it or choose an element that lists an action.",
};

function errorHint(error: FleetHelperError, os: ComputerUseOs = "darwin"): string {
  const { code, details } = error;
  const windows = os === "win32";
  if (code === "window_unavailable") {
    const reason = details?.reason;
    if (reason === "closed") return "This window is closed. If it is reopened, get its new id with computer_apps.";
    if (reason === "other_space") return windows ? "On another virtual desktop: screenshot only (computer_state with image:true). For control, ask the user to move the window to this desktop." : "Window is on another Space. For a screenshot, use computer_state with image:true. If you need to control this window, ask the user to bring it to the current Space.";
    if (reason === "hidden" || reason === "minimized") {
      return `Window unavailable: ${reason}. If needed, ask the user to make the intended window visible${windows ? " on the current virtual desktop" : " on the current Space"}.`;
    }
    return "Window unavailable.";
  }
  if (code === "needs_visible_window") {
    const state = details?.reason === "hidden" || details?.reason === "minimized" ? details.reason : "not on screen";
    return `Window is ${state}. If it achieves the same result, use set_value to replace a whole field or ax_action with a name computer_state lists for that element. If the blocked input is necessary, ask the user to show the window.`;
  }
  if (code === "drag_unsupported") {
    return "Fleet does not support background drag for this target." + (details?.settableSlider === true
      ? " To change the slider value, use set_value; app change events may not fire."
      : " If the drag itself is required, ask the user to perform it.");
  }
  if (code === "permission_required") return permissionHint(details);
  if (code === "menu_item_not_found") {
    // Windows 메뉴 경로(결정 9337a92a, 프롬프트 자문 반영): 그 단계(menu 배열 기준 1부터)에서 실제로 보인 이름만 인용한다.
    const step = typeof details?.step === "number" && Number.isInteger(details.step) && details.step > 0 ? details.step : 1;
    const seen = Array.isArray(details?.available) ? details.available.filter((item): item is string => typeof item === "string") : [];
    const total = typeof details?.availableCount === "number" && details.availableCount > seen.length ? details.availableCount : seen.length;
    const shown = seen.slice(0, 20);
    const more = total - shown.length;
    return shown.length ? `Step ${step}: no exact match. Visible items: ${shown.map(quoteApp).join(", ")}${more > 0 ? ` … (+${more} more)` : ""}.` : `Step ${step}: no items observed.`;
  }
  if (error instanceof InvalidComputerUseParameters) return error.detail;
  if (windows && Object.hasOwn(windowsHint, code)) return windowsHint[code]!;
  return Object.hasOwn(hint, code) ? hint[code]! : hint.internal!;
}

export function textResult(text: string, isError = false) {
  return { content: [{ type: "text" as const, text }], isError };
}
export function gateResult(error: string, hintText?: string, extra?: Record<string, unknown>) {
  return textResult(JSON.stringify({ error, ...(extra ?? {}), ...(hintText ? { hint: hintText } : {}) }), true);
}
/** UI Automation이 실제로 전경을 빌린 때만(foreground_borrowed 주석) 한 번씩 알린다. via uia만으로는 추정하지 않는다. */
function borrowedNotes(notes: unknown): string[] {
  if (!Array.isArray(notes)) return [];
  return notes.flatMap((note) => {
    const borrowed = typeof note === "string" ? /^foreground_borrowed:(\d{1,6})ms (restored|not_restored)$/u.exec(note) : null;
    return borrowed ? [`note: Focus borrowed (${borrowed[1]}ms); previous window ${borrowed[2] === "restored" ? "restored" : "NOT restored — tell the user"}.`] : [];
  });
}

export function renderError(error: FleetHelperError, action?: ActionArgs, clipboard?: ClipboardRestoration, os: ComputerUseOs = "darwin"): ComputerUseResult {
  const code = /^(?:[a-z][a-z_]{0,63})$/u.test(error.code) ? error.code : "internal";
  // 메뉴 경로는 앞 단계 메뉴가 이미 열렸을 수 있다. 최종 항목만 실행되지 않았음을 첫 줄에서 밝힌다.
  const outcome = code === "menu_item_not_found" ? "final item not invoked" : "not sent";
  const text = action
    ? `${actionTarget(action)}: ${error.uncertain ? "dispatch unknown: timeout — Check with computer_verify or computer_state; do not replay the action." : `${outcome}: ${code} — ${errorHint(error, os)}`}${borrowedNotes(error.details?.notes).map((line) => `\n${line}`).join("")}`
    : `${code === "invalid_params" ? "not sent: invalid_params —" : `error ${code}:`} ${errorHint(error, os)}`;
  return textResult(text + clipboardLine(clipboard), true);
}

const ACTION_ALIASES = new Map(Object.entries({ AXShowMenu: "menu", AXIncrement: "incr", AXDecrement: "decr", AXConfirm: "confirm", AXCancel: "cancel" }));
export function offeredAction(name: string): string | undefined {
  return name === "AXPress" || name === "AXRaise" ? undefined : ACTION_ALIASES.get(name) ?? name;
}
const ROLES = new Map(Object.entries({ AXStaticText: "text", AXTextField: "textfield", AXTextArea: "textarea", AXButton: "button", AXCheckBox: "checkbox", AXRadioButton: "radio", AXRadioGroup: "radiogroup", AXSlider: "slider", AXScrollArea: "scrollarea", AXGroup: "group", AXSplitter: "splitter", AXSplitGroup: "splitgroup", AXLink: "link", AXImage: "image", AXList: "list", AXRow: "row", AXCell: "cell", AXTable: "table", AXColumn: "column", AXOutline: "outline", AXComboBox: "combobox", AXSearchField: "searchfield", AXMenu: "menu", AXMenuBar: "menubar", AXMenuItem: "menuitem", AXPopUpButton: "popupbutton", AXTabGroup: "tabgroup", AXHeading: "heading", AXWebArea: "webarea", AXToolbar: "toolbar", AXDisclosureTriangle: "disclosure", AXProgressIndicator: "progress", AXLayoutArea: "layoutarea", AXScrollBar: "scrollbar" }));
export function nativeRole(role: string): string {
  for (const [key, alias] of ROLES) if (alias === role.toLowerCase()) return key;
  return role;
}
function renderValue(value: unknown): string {
  if (typeof value === "string") return quoteApp(value);
  return typeof value === "boolean" || typeof value === "number" ? String(value) : "unavailable";
}
function moreValue(n: number | undefined) { return n ? ` (+${n.toLocaleString("en-US")} chars)` : ""; }
function elementLine(item: HelperElement, expand = false): string {
  const id = isElementId(item.ref) ? item.ref : "element";
  const value = item.value === undefined ? "" : ` value=${renderValue(item.value)}${moreValue(item.valueMore)}`;
  if (expand) return id + (value || " value=unavailable");
  const role = ROLES.get(item.role) ?? "element";
  const actions = (item.actions ?? []).flatMap((raw) => {
    const action = offeredAction(raw);
    return action === undefined ? [] : [ACTION_ALIASES.has(raw) ? action : quoteApp(action)];
  });
  return `${id} ${role}${item.label === undefined ? "" : ` ${quoteApp(item.label)}`}${value}${item.focused ? " focused" : ""}${item.enabled === false ? " disabled" : ""}${item.selected ? " selected" : ""}${actions.length ? ` [${actions.join(",")}]` : ""}`;
}
const size = ({ w, h }: { w: number; h: number }) => `${Math.round(w)}×${Math.round(h)}`;
export function windowLine(id: string, window: HelperWindow, os: ComputerUseOs = "darwin"): string {
  const flags = [window.front && "front", window.hidden && "hidden", window.minimized && "minimized", !window.onCurrentSpace && !window.hidden && !window.minimized && (os === "win32" ? "other-desktop" : "other-space")].filter(Boolean);
  return `${id} ${quoteApp(window.title)} — ${quoteApp(window.app)} ${size(window.frame)}${flags.length ? ` ${flags.join(" ")}` : ""}`;
}
export function renderApps(lines: readonly string[], installed: HelperWindows["installed"]): ComputerUseResult {
  return textResult([...lines, ...(installed ?? []).map((app) => `installed: ${quoteApp(app.name)} ${quoteApp(app.path)}${app.bundleId ? ` ${quoteApp(app.bundleId)}` : ""}`)].join("\n") || "No matching apps or windows.");
}
export function renderState(id: string, window: SnapshotWindow, elements: HelperElement[], more: number, expand?: string, view?: string, viewOnly = false, os: ComputerUseOs = "darwin", imageNote?: string) {
  const lines = [`${id} ${quoteApp(window.title)} ${size(window.frame)}`];
  if (view) lines.push(`view ${view} ${size(window.frame)}`);
  if (viewOnly) lines.push(os === "win32" ? "view-only: another virtual desktop; no elements or input, even by coordinates. For control, ask the user to move the window here." : "view-only: screenshot from another Space. No element access or input, including coordinate clicks. If you need to control this window, ask the user to bring it to the current Space.");
  if (view && imageNote === "occluded_chromium_may_be_stale") lines.push(os === "win32"
    ? `note: Fully covered window; screenshot may be stale. ${viewOnly ? "If current pixels are needed, ask the user to uncover the window." : "Use available elements, or ask the user to uncover it if current pixels are needed."}`
    : "note: This Chromium/Electron window is fully covered, so its screenshot may be stale (the app stops rendering hidden windows). Read elements instead, or ask the user to uncover it if an exact image is needed.");
  if (expand) {
    const element = elements.find((item) => item.ref === expand);
    if (element) lines.push(elementLine(element, true));
  } else {
    const outside: { depth: number; count: number }[] = [];
    const flushOutside = (depth: number) => {
      while (outside.length && outside.at(-1)!.depth >= depth) {
        const item = outside.pop()!;
        lines.push(`${" ".repeat(item.depth + 1)}… ${item.count} more`);
      }
    };
    for (const item of elements) {
      const depth = Math.min(100, Math.max(0, item.depth));
      flushOutside(depth);
      lines.push(`${" ".repeat(depth)}${elementLine(item)}`);
      if (item.moreOutside) outside.push({ depth, count: item.moreOutside });
    }
    flushOutside(0);
    if (more > 0) lines.push(`truncated: ${more} more elements (use find or a larger limit)`);
  }
  return textResult(lines.join("\n"));
}
function actionTarget(args: ActionArgs): string {
  return `${args.action} ${args.target ?? (args.x !== undefined && args.y !== undefined ? `(${args.x},${args.y}) ${args.view ?? ""}`.trimEnd() : args.window)}`;
}
const clipboardLine = (result?: ClipboardRestoration) => result ? `\nclipboard: ${result === "restored" ? "restored" : result === "preserved_newer_contents" ? "kept newer contents" : "restore failed"}` : "";
export function renderAction(args: ActionArgs, reply: HelperAction, windowChanges: string[], clipboard?: ClipboardRestoration, os: ComputerUseOs = "darwin") {
  const verified = reply.verified === "value_contains_text" ? `${args.target ?? "editable field"} value contains the ${args.action === "paste" ? "pasted" : "typed"} text`
    : reply.verified === "value_equals" ? `${args.target ?? "editable field"} value equals the new value`
      : reply.verified === "selection_matches" && args.text !== undefined ? `selection matches ${quoteApp(args.text)}`
        : reply.verified === "selection_covers_all" ? `${args.target ?? "editable field"} selection covers all text` : null;
  const code = verified ? "verified" : reply.observation === "changes" ? "changes" : reply.observation === "none" ? "no_visible_change" : "effect_unknown";
  const verdict = verified ? `verified: ${verified}` : code === "changes" ? "sent; changes:" : code === "no_visible_change" ? "sent; no visible change" : "sent; effect unknown";
  const lines = [`${actionTarget(args)}${reply.via ? ` via ${reply.via}` : ""}: ${verdict}`];
  if (args.action === "click" && (code === "no_visible_change" || code === "effect_unknown")) lines.push("Verify with computer_state or computer_verify; do not replay the click.");
  const elementChanges = reply.changes.filter(({ op }) => op === "+" || op === "-" || op === "~");
  const changes = [...elementChanges.map(({ op, element }) => `${op} ${elementLine(element)}`), ...windowChanges];
  const shown = changes.slice(0, 30);
  lines.push(...shown);
  const exposed = elementChanges.slice(0, shown.length).filter(({ op }) => op !== "-").map(({ element }) => element);
  const more = Math.max(0, changes.length - 30) + (reply.changesMore ?? 0);
  if (more) lines.push(`… ${more} more changes; call computer_state`);
  if (args.action === "set_value" || reply.notes.includes("ax_value_set")) lines.push(os === "win32" ? "note: App change events may not fire." : "note: Setting an AX value may not fire app change events.");
  lines.push(...borrowedNotes(reply.notes));
  if (reply.via === "event+focus" || reply.notes.includes("focus_record_used")) lines.push("note: Focus signal sent only to the target; the app may treat its window as active. No foreground switch requested.");
  if (reply.notes.includes("app_took_focus")) lines.push(`note: The app brought itself to the front; ${reply.notes.includes("focus_not_restored") ? "focus was NOT returned to the user's app; tell the user." : "focus was returned."}`);
  if (reply.via === "foreground") lines.push(`note: App was brought to the front${reply.foregroundMs ? ` for ${reply.foregroundMs}ms` : ""}; ${reply.notes.includes("focus_not_restored") ? "focus was NOT returned to the user's app; tell the user." : reply.notes.includes("focus_restored") ? "focus returned to the user's app." : "it was already in front."}`);
  if (reply.notes.includes("menu_closed_on_restore")) lines.push("note: Menu closed when focus returned. To choose an item, use menu with the menu-bar item's ID as target.");
  if (reply.notes.includes("key_window_click")) lines.push("note: Sent a click to the target field before the shortcut; the app or page may react to the click.");
  return { result: textResult(lines.join("\n") + clipboardLine(clipboard)), code, exposed };
}

const verifyReasons: Record<string, string> = { ambiguous: "matches multiple elements", incomplete: "cannot be determined from an incomplete tree", window_unavailable: "window is unavailable", unobservable: "cannot be observed" };
export function renderVerify(reply: HelperVerify, expect: Expectation[]): ComputerUseResult {
  if (reply.status === "satisfied") return textResult(`satisfied (${expect.length}/${expect.length})`);
  const i = reply.index ?? 0;
  const condition = expect[i] ?? {};
  const label = `#${i + 1}${condition.target ? ` ${condition.target}` : ""}`;
  if (reply.status !== "unsatisfied") return textResult(`unknown: ${label} ${reply.reason === "stale_element" ? "is stale" : (reply.reason && Object.hasOwn(verifyReasons, reply.reason) ? verifyReasons[reply.reason] : "cannot be observed")}`);
  const actual = reply.actual;
  const field = typeof actual === "object" && actual !== null && "field" in actual ? actual.field : undefined;
  const value = typeof actual === "object" && actual !== null && "value" in actual ? actual.value : actual;
  if (field === "value" || field === "exists" || field === "enabled" || field === "selected") return textResult(`unsatisfied: ${label} ${field} ${renderValue(value)} ≠ ${renderValue(condition[field] ?? (field === "exists" ? true : undefined))} after ${reply.waitedMs}ms`);
  return textResult(`unsatisfied: ${label} after ${reply.waitedMs}ms`);
}
export function renderOpen(dispatched: boolean, error: boolean, app: string): ComputerUseResult {
  if (error || !dispatched) return textResult(dispatched ? "open: dispatch unknown; check computer_apps; do not replay" : "open: not sent", true);
  return textResult(`open ${quoteApp(app)}: request sent; check computer_apps`);
}
export function renderSessionStatus(enabled: boolean, hello: HelperHello | null, activity: string): ComputerUseResult {
  const permissions = !hello ? "permissions unchecked" : hello.permissions.accessibility && hello.permissions.screenRecording ? "permissions ok" : "permissions missing";
  return textResult(`status: ${enabled ? "enabled" : "disabled"} · ${!hello ? "helper not started" : hello.selfCheck.ok ? "helper ready" : "helper self-check failed"} · ${permissions} · ${activity}`);
}
export function renderSessionEnd(deviceReleased: boolean): ComputerUseResult {
  return textResult(deviceReleased ? "end: left; device released" : "end: left; others still use the device");
}
