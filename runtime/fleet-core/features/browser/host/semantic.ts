import { BrowserPolicyError, type BrowserCaller, type BrowserService } from "./service.js";

/** 대상은 정확히 한 가지 방식으로 고른다. 범위도 유일해야 하며 첫 일치로 추측하지 않는다. */
export interface BrowserTarget { ref?: string; role?: string; name?: string; exact?: boolean; selector?: string; cells?: readonly string[]; within?: Omit<BrowserTarget, "within"> }
export interface BrowserCondition {
  target?: BrowserTarget;
  state?: "visible" | "hidden" | "enabled" | "disabled" | "checked" | "unchecked";
  attribute?: string;
  equals?: string;
  value?: string;
  text?: string;
  text_contains?: string;
  url?: string;
  url_prefix?: string;
  url_contains?: string;
  network_url_contains?: string;
  status_min?: number;
  status_max?: number;
  network_idle_ms?: number;
}
export interface BrowserElementState {
  tag: string;
  type: string | null;
  editable: boolean;
  connected: boolean;
  visible: boolean;
  enabled: boolean;
  checked: boolean | null;
  value: string | null;
  text: string;
  attributes: Record<string, string | null>;
  /** 내부 전량 비교 결과(2,000자 절단 전). 외부 actual 응답에는 싣지 않는다. */
  textMatches?: boolean;
  textContainsMatches?: boolean;
}

/** `act` 직후 호출된 `wait_for(network_url_contains)`가 방금 완료된 요청을 놓치지 않도록 허용하는 최근 회고 창. */
const RECENT_NETWORK_WINDOW_MS = 2_000;

function isPersistentStreamRequest(entry: { readonly type?: string; readonly mimeType?: string | null }): boolean {
  const type = (entry.type ?? "").toLowerCase();
  if (type === "eventsource" || type === "websocket") return true;
  const mime = (entry.mimeType ?? "").toLowerCase();
  return mime.includes("text/event-stream");
}

/** 조건 대기는 관측만 반복한다. 시간 초과나 후속 관측 실패 때문에 입력을 다시 보내지 않는다. */
export async function waitForBrowser(service: BrowserService, objectiveId: string, condition: BrowserCondition, tabId: string | null | undefined, signal: AbortSignal, timeoutMs = 5000) {
  if ((condition.attribute !== undefined) !== (condition.equals !== undefined) || condition.attribute === "") throw new BrowserPolicyError("browser_condition_invalid", "attribute and equals must be supplied together, with a non-empty attribute name.");
  const hasUrl = condition.url !== undefined || condition.url_prefix !== undefined || condition.url_contains !== undefined;
  const hasNetworkUrl = condition.network_url_contains !== undefined;
  const hasNetworkIdle = condition.network_idle_ms !== undefined;
  const hasStatusBounds = condition.status_min !== undefined || condition.status_max !== undefined;
  if (hasStatusBounds && !hasNetworkUrl) throw new BrowserPolicyError("browser_condition_invalid", "status_min and status_max require network_url_contains.");
  if (hasNetworkUrl && condition.network_url_contains === "") throw new BrowserPolicyError("browser_condition_invalid", "network_url_contains must be a non-empty string.");
  if (condition.status_min !== undefined && condition.status_max !== undefined && condition.status_min > condition.status_max) {
    throw new BrowserPolicyError("browser_condition_invalid", "status_min cannot exceed status_max.");
  }
  if (hasNetworkIdle && (typeof condition.network_idle_ms !== "number" || !Number.isFinite(condition.network_idle_ms) || condition.network_idle_ms < 0 || condition.network_idle_ms > 10_000)) {
    throw new BrowserPolicyError("browser_condition_invalid", "network_idle_ms must be an integer between 0 and 10000.");
  }
  const hasNetwork = hasNetworkUrl || hasNetworkIdle;
  const hasElement = Boolean(condition.target || condition.state || condition.attribute || condition.value !== undefined || condition.text !== undefined || condition.text_contains !== undefined);
  if (hasNetwork && (hasUrl || hasElement)) {
    throw new BrowserPolicyError("browser_condition_invalid", "Network condition cannot be combined with URL or element conditions.");
  }
  const started = Date.now();
  const deadline = started + Math.min(30000, Math.max(0, timeoutMs));
  let last: unknown = null;
  let idleSince: number | null = null;
  let controlError: BrowserPolicyError | null = null;
  let wakeSleep: (() => void) | null = null;
  const unsubscribeControl = service.onControlLocked?.(objectiveId, tabId, (error) => {
    if (!controlError) controlError = error;
    wakeSleep?.();
  });
  try {
    do {
      if (controlError) throw controlError;
      if (signal.aborted) throw new Error("browser_call_interrupted");
      try {
        if (hasNetwork) {
          const entries = service.networkRequests(objectiveId, { tabId, includeDataUrls: false, limit: 400 });
          const lastActionAt = typeof service.lastActionAt === "function" ? service.lastActionAt(objectiveId, tabId) : null;
          const lookbackSince = lastActionAt !== null ? lastActionAt - 50 : started - RECENT_NETWORK_WINDOW_MS;
          let matchedRequest: { requestId: string; method: string; url: string; status: number | null; failed?: string } | null = null;
          if (hasNetworkUrl) {
            for (let i = entries.length - 1; i >= 0; i -= 1) {
              const entry = entries[i]!;
              if (!entry.finished) continue;
              if ((entry.finishedAt ?? entry.at) < lookbackSince) continue;
              const urlMatched = typeof service.networkUrlMatches === "function"
                ? service.networkUrlMatches(objectiveId, tabId, entry.requestId, condition.network_url_contains!)
                : entry.url.includes(condition.network_url_contains!);
              if (!urlMatched) continue;
              if (condition.status_min !== undefined && (entry.status === null || entry.status < condition.status_min)) continue;
              if (condition.status_max !== undefined && (entry.status === null || entry.status > condition.status_max)) continue;
              matchedRequest = {
                requestId: entry.requestId,
                method: entry.method,
                url: entry.url,
                status: entry.status,
                ...(entry.failed ? { failed: entry.failed } : {}),
              };
              break;
            }
          }
          let idleOk = !hasNetworkIdle;
          let currentIdleMs = 0;
          const pendingEntries = entries.filter((entry) => !entry.finished && !isPersistentStreamRequest(entry));
          const pendingCount = pendingEntries.length;
          const pendingUrls = pendingEntries.slice(0, 5).map((entry) => entry.url);
          if (hasNetworkIdle) {
            const now = Date.now();
            if (pendingCount > 0) {
              idleSince = null;
            } else {
              let latestFinish = 0;
              for (const entry of entries) {
                if (entry.finishedAt && entry.finishedAt > latestFinish) latestFinish = entry.finishedAt;
              }
              if (idleSince === null) idleSince = Math.max(started, latestFinish);
              else if (latestFinish > idleSince) idleSince = latestFinish;
              currentIdleMs = Math.max(0, now - idleSince);
              idleOk = currentIdleMs >= condition.network_idle_ms!;
            }
          }
          last = {
            pendingCount,
            ...(pendingUrls.length > 0 ? { pendingUrls } : {}),
            ...(hasNetworkIdle ? { idleMs: currentIdleMs } : {}),
            ...(matchedRequest ? { request: matchedRequest } : {}),
          };
          if ((!hasNetworkUrl || matchedRequest !== null) && idleOk) {
            return {
              matched: true,
              elapsedMs: Date.now() - started,
              ...(matchedRequest ? { request: matchedRequest } : {}),
              ...(hasNetworkIdle ? { idleMs: currentIdleMs, pendingCount } : {}),
            };
          }
        } else if (hasUrl) {
          if (hasElement) throw new BrowserPolicyError("browser_condition_invalid", "URL condition cannot be combined with an element condition.");
          const result = await service.evaluate<string>(objectiveId, "location.href", tabId);
          if (controlError) throw controlError;
          last = result.value;
          const href = typeof result.value === "string" ? result.value : "";
          const urlOk = !result.error && typeof result.value === "string"
            && (condition.url === undefined || href === condition.url)
            && (condition.url_prefix === undefined || href.startsWith(condition.url_prefix))
            && (condition.url_contains === undefined || href.includes(condition.url_contains));
          if (urlOk) return { matched: true, elapsedMs: Date.now() - started, actual: last };
        } else {
          if (!condition.target) throw new BrowserPolicyError("browser_condition_invalid", "An element condition requires target.");
          const ref = await service.targetRef(objectiveId, condition.target, tabId);
          if (controlError) throw controlError;
          const textCheck = condition.text !== undefined || condition.text_contains !== undefined
            ? { ...(condition.text !== undefined ? { text: condition.text } : {}), ...(condition.text_contains !== undefined ? { textContains: condition.text_contains } : {}) }
            : undefined;
          const rawState = await service.elementState(objectiveId, ref, condition.attribute ? [condition.attribute] : [], tabId, textCheck);
          if (controlError) throw controlError;
          const { textMatches: fullTextMatches, textContainsMatches: fullTextContainsMatches, ...state } = rawState;
          last = state;
          const hasOtherCheck = condition.attribute !== undefined || condition.value !== undefined || condition.text !== undefined || condition.text_contains !== undefined;
          const expected = condition.state ?? (hasOtherCheck ? undefined : "visible");
          const stateMatches = expected === undefined || ({ visible: state.visible, hidden: !state.visible, enabled: state.enabled, disabled: !state.enabled, checked: state.checked === true, unchecked: state.checked === false })[expected];
          const attrMatches = condition.attribute === undefined || state.attributes[condition.attribute] === condition.equals;
          const valueMatches = condition.value === undefined || state.value === condition.value;
          const textMatches = condition.text === undefined || (fullTextMatches !== undefined ? fullTextMatches : state.text.trim() === condition.text.trim());
          const textContainsMatches = condition.text_contains === undefined || (fullTextContainsMatches !== undefined ? fullTextContainsMatches : state.text.includes(condition.text_contains));
          if (stateMatches && attrMatches && valueMatches && textMatches && textContainsMatches) return { matched: true, elapsedMs: Date.now() - started, actual: state };
        }
      } catch (error) {
        if (controlError) throw controlError;
        if (!(error instanceof BrowserPolicyError) || !["browser_target_missing", "browser_ref_unknown"].includes(error.code)) throw error;
        last = { error: error.code };
        if (condition.state === "hidden" && condition.attribute === undefined && condition.value === undefined && condition.text === undefined && condition.text_contains === undefined) return { matched: true, elapsedMs: Date.now() - started, actual: last };
      }
      if (controlError) throw controlError;
      const remaining = deadline - Date.now();
      if (remaining <= 0) break;
      const pollStep = hasNetwork ? 25 : 100;
      await new Promise<void>((resolve) => {
        const done = () => { clearTimeout(timer); signal.removeEventListener("abort", done); if (wakeSleep === done) wakeSleep = null; resolve(); };
        wakeSleep = done;
        const timer = setTimeout(done, Math.min(pollStep, remaining));
        signal.addEventListener("abort", done, { once: true });
        if (signal.aborted || controlError) done();
      });
    } while (Date.now() <= deadline);
    if (controlError) throw controlError;
    if (signal.aborted) throw new Error("browser_call_interrupted");
    return { matched: false, elapsedMs: Date.now() - started, actual: last, reason: "timeout" };
  } finally {
    wakeSleep = null;
    unsubscribeControl?.();
  }
}

export async function actOnBrowser(
  service: BrowserService,
  objectiveId: string,
  input: {
    action: string;
    target: BrowserTarget;
    value?: string | number | boolean;
    submitKey?: string;
    files?: readonly string[];
    caller?: BrowserCaller;
    tabId?: string | null;
  },
  signal: AbortSignal,
) {
  let ref: string;
  let state: BrowserElementState;
  try {
    ref = await service.targetRef(objectiveId, input.target, input.tabId);
    if (signal.aborted) throw new Error("browser_call_interrupted");
    state = await service.elementState(objectiveId, ref, [], input.tabId);
    if (!state.connected) throw new BrowserPolicyError("browser_ref_unknown", "Element was detached; observe again.");
  } catch (error) {
    if (input.action !== "click" || !input.target.ref || !(error instanceof BrowserPolicyError) || error.code !== "browser_ref_unknown") throw error;
    const fresh = await service.redrawnButtonRef?.(objectiveId, input.target.ref, input.tabId);
    if (!fresh) throw error;
    ref = fresh;
    state = await service.elementState(objectiveId, ref, [], input.tabId);
    if (!state.connected) throw error;
  }
  const verifyTarget = (input.action === "click" && input.target.within?.selector) ||
    (input.target.within?.role === "row" && Array.isArray(input.target.within.cells) && input.target.within.cells.length > 0)
    ? input.target
    : undefined;
  const reverifyTarget = async () => {
    if (!verifyTarget) return;
    if (signal.aborted) throw new Error("browser_call_interrupted");
    const freshRef = await service.targetRef(objectiveId, verifyTarget, input.tabId);
    if (freshRef !== ref) {
      throw new BrowserPolicyError("browser_ref_unknown", "Target changed before action dispatch; observe again and retry.", { ref });
    }
  };
  if (input.action === "upload") {
    if (!state.enabled) throw new BrowserPolicyError("browser_ref_disabled", "Element is disabled.");
    if (!Array.isArray(input.files) || input.files.length === 0) {
      throw new BrowserPolicyError("browser_upload_invalid", "files is required for upload (1 to 10 file paths).");
    }
    if (!input.caller) {
      throw new BrowserPolicyError("browser_upload_path_denied", "Upload caller context is unavailable.");
    }
    await reverifyTarget();
    if (signal.aborted) throw new Error("browser_call_interrupted");
    return service.uploadFiles(objectiveId, input.caller, ref, input.files, input.tabId, signal);
  }
  // 고칠 것 #2: click·hover 경로에서도 DOM.getBoxModel 호출 전에 가시성을 검사해 display:none 요소에 구조화 오류를 반환한다.
  if (!state.visible) throw new BrowserPolicyError("browser_ref_not_visible", "Element is not visible.", { ref });
  if (input.action === "click") return service.clickRef(objectiveId, ref, { signal, ...(verifyTarget ? { verifyTarget } : {}) }, input.tabId);
  if (input.action === "hover") {
    await reverifyTarget();
    return service.hoverRef(objectiveId, ref, { signal }, input.tabId);
  }
  if (!state.enabled) throw new BrowserPolicyError("browser_ref_disabled", "Element is disabled.", { ref, dispatched: false });
  if (input.action === "press") {
    const key = typeof input.value === "string" ? input.value.trim() : "";
    if (!key) throw new BrowserPolicyError("browser_value_required", "value (key name or chord, e.g. Enter) is required for press.");
    await reverifyTarget();
    if (signal.aborted) throw new Error("browser_call_interrupted");
    await service.focusRef(objectiveId, ref, input.tabId);
    if (signal.aborted) throw new Error("browser_call_interrupted");
    await service.keyChord(objectiveId, key, input.tabId);
    return { dispatched: true, ref, method: "press", key };
  }
  if (input.action === "check" || input.action === "uncheck") {
    if (state.checked === null) throw new BrowserPolicyError("browser_control_invalid", "check/uncheck requires a checkbox or radio control.");
    const desired = input.action === "check";
    if (!desired && state.type === "radio" && state.checked) throw new BrowserPolicyError("browser_control_invalid", "A radio cannot be unchecked by clicking it; choose another option.");
    if (state.checked === desired) {
      await service.verifyRefRowContext?.(objectiveId, ref, input.tabId);
      return { dispatched: false, unchanged: true, ref };
    }
    return service.clickRef(objectiveId, ref, { signal, ...(verifyTarget ? { verifyTarget } : {}) }, input.tabId);
  }
  if (input.action !== "fill" && input.action !== "select") throw new BrowserPolicyError("browser_action_invalid", "Use click, fill, select, check, uncheck, hover, press, or upload.");
  if (input.action === "select" && state.tag !== "select") throw new BrowserPolicyError("browser_control_invalid", "select requires a select element.");
  if (input.action === "fill" && !(state.editable || state.tag === "textarea" || (state.tag === "input" && !["checkbox", "radio", "file", "button", "submit", "reset", "image"].includes(state.type ?? "")))) throw new BrowserPolicyError("browser_control_invalid", "fill requires an editable text control.");
  if (input.value === undefined) throw new BrowserPolicyError("browser_value_required", "value is required.");
  await reverifyTarget();
  if (signal.aborted) throw new Error("browser_call_interrupted");
  const outcome = await service.formInput(objectiveId, ref, input.value, input.tabId);
  if (!/^(set|selected )/.test(outcome.result)) throw new BrowserPolicyError("browser_control_invalid", outcome.result);
  const submitKey = input.action === "fill" && typeof input.submitKey === "string" ? input.submitKey.trim() : "";
  if (submitKey) {
    if (signal.aborted) throw new Error("browser_call_interrupted");
    await service.keyChord(objectiveId, submitKey, input.tabId);
    return { dispatched: true, ref, method: "form_input", ...outcome, submittedWith: submitKey };
  }
  return { dispatched: true, ref, method: "form_input", ...outcome };
}

/** A2: 접근성 트리 한 줄에서 role·name·ref를 분리한다. 이름/역할 검색이 ref 번호에 오일치하지 않게 한다. */
export function parseAccessibilityLine(line: string): { readonly role: string; readonly name: string; readonly ref: string | null } | null {
  const trimmed = line.trim();
  if (!trimmed.startsWith("- ")) return null;
  const body = trimmed.slice(2);
  const roleMatch = /^([A-Za-z0-9_-]+)/.exec(body);
  if (!roleMatch) return null;
  const role = roleMatch[1]!;
  if (role === "InlineTextBox" || role === "StaticText") return null;
  let rest = body.slice(role.length);
  const refMatch = / \[(ref_[^\]]+)\]/.exec(rest);
  const ref = refMatch ? refMatch[1]! : null;
  // name 은 role 직후의 큰따옴표 구간만 취한다 — [ref_...], value="...", {...} 는 검색 대상에서 제외한다.
  let name = "";
  if (rest.startsWith(' "')) {
    const afterOpen = rest.slice(2);
    const tailCut = afterOpen.search(/"(?: \[ref_[^\]]+\]| value="| \{|$)/);
    name = tailCut >= 0 ? afterOpen.slice(0, tailCut) : afterOpen.replace(/"$/, "");
  }
  return { role, name, ref };
}

/** A2/A7: role·표시 이름만을 대상으로 검색하며 전체 일치 건수를 함께 계산한다. */
export function filterAccessibilityLinesWithTotal(treeText: string, query: string, limit = 40): { readonly hits: string[]; readonly total: number } {
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!terms.length) return { hits: [], total: 0 };
  const matchers = terms.map((term) => (/^\d+$/.test(term)
    ? { test: (haystack: string) => new RegExp(`(?<!\\d)${term}(?!\\d)`).test(haystack) }
    : { test: (haystack: string) => haystack.includes(term) }));
  const hits: string[] = [];
  let total = 0;
  for (const line of treeText.split("\n")) {
    const parsed = parseAccessibilityLine(line);
    if (!parsed) continue;
    const haystack = `${parsed.role} ${parsed.name}`.toLowerCase();
    if (matchers.every((matcher) => matcher.test(haystack))) {
      total += 1;
      if (hits.length < limit) hits.push(line.trim());
    }
  }
  return { hits, total };
}

/** A2: role·표시 이름만을 대상으로 검색한다. 순수 숫자 토큰은 앞뒤 숫자 경계를 지켜 42가 142나 ref_o1_42에 걸리지 않게 한다. */
export function filterAccessibilityLines(treeText: string, query: string, limit = 40): string[] {
  return filterAccessibilityLinesWithTotal(treeText, query, limit).hits;
}

/** A2: 이름·역할 검색(query)과 ref 조회(ref)를 분리해 실행한다. ref 조회는 폼 값·본문 없이 최소 안전한 식별/상태만 돌려준다. */
export interface BrowserRefSummary {
  readonly ref: string;
  readonly tag: string;
  readonly type: string | null;
  readonly connected: boolean;
  readonly visible: boolean;
  readonly enabled: boolean;
  readonly checked: boolean | null;
}

export async function findInBrowser(
  service: BrowserService,
  objectiveId: string,
  input: { readonly query?: string; readonly ref?: string; readonly tabId?: string | null },
): Promise<string | BrowserRefSummary> {
  const hasQuery = typeof input.query === "string" && input.query.trim().length > 0;
  const hasRef = typeof input.ref === "string" && input.ref.trim().length > 0;
  if (hasQuery === hasRef) {
    throw new BrowserPolicyError(
      "browser_find_invalid",
      hasQuery
        ? "Pass either query (role/name search) or ref (ref lookup), not both."
        : "Pass either query (role/name search) or ref (ref lookup).",
    );
  }
  if (hasRef) {
    const ref = input.ref!.trim();
    const resolvedRef = await service.targetRef(objectiveId, { ref }, input.tabId);
    const state = await service.elementState(objectiveId, resolvedRef, [], input.tabId);
    return {
      ref: resolvedRef,
      tag: state.tag,
      type: state.type,
      connected: state.connected,
      visible: state.visible,
      enabled: state.enabled,
      checked: state.checked,
    };
  }
  const query = input.query!.trim();
  const page = await service.readPage(objectiveId, { tabId: input.tabId, filter: "all", maxChars: 400_000, preserveRefs: true, deferRefs: true });
  const { hits, total } = filterAccessibilityLinesWithTotal(page.text, query);
  if (hits.length > 0 && page.commitRefs) {
    const returnedRefs = new Set<string>();
    for (const line of hits) {
      const parsed = parseAccessibilityLine(line);
      if (parsed?.ref) returnedRefs.add(parsed.ref);
    }
    page.commitRefs(returnedRefs);
  }
  if (!hits.length) {
    return `No elements match "${query}" by role/name. Use observe or read_page to see the tree, or pass ref to look up a specific ref ID.`;
  }
  return total > hits.length
    ? `${hits.join("\n")}\n…(showing ${hits.length} of ${total} matches for "${query}"; narrow your query or use observe with within)`
    : hits.join("\n");
}

/** A3: 모호한 타깃 후보 요약. 동일하게 보이는 후보에만 주변 영역명(region)·행 대표 문맥(row)과 구별 가능한 경우 검증 가능한 ref를 붙인다. */
export interface BrowserAmbiguousCandidate {
  readonly role: string;
  readonly name: string;
  readonly selector: string;
  readonly visible: boolean;
  readonly region?: string;
  readonly row?: string;
  readonly ref?: string;
}

/** A3: DOM 요소의 가장 가까운 영역·제목·행 문맥을 추출하는 페이지 내 헬퍼 함수 문자열. Shadow Root 경계도 따라 올라간다. */
export const CANDIDATE_REGION_HELPER = `const parentStep = (node) => {
  if (!node) return null;
  if (node.parentElement) return node.parentElement;
  const root = node.getRootNode && node.getRootNode();
  return root && root.host ? root.host : null;
};
const rowOf = (el) => {
  const clean = (s) => (s || "").replace(/\\s+/g, " ").trim().slice(0, 80);
  const ownText = clean(el.innerText || el.value || (el.getAttribute && el.getAttribute("aria-label")) || "");
  for (let cur = parentStep(el); cur; cur = parentStep(cur)) {
    const tag = cur.tagName || "";
    const role = (cur.getAttribute && cur.getAttribute("role")) || "";
    if (tag === "TR" || role === "row" || tag === "LI" || role === "listitem") {
      const cells = tag === "TR" ? Array.from(cur.querySelectorAll(":scope > th, :scope > td")) : Array.from(cur.querySelectorAll(":scope > [role='gridcell'], :scope > [role='cell'], :scope > [role='rowheader']"));
      if (cells.length > 0) {
        const parts = [];
        for (const cell of cells) {
          if (cell.contains(el)) continue;
          const t = clean(cell.innerText || cell.textContent || "");
          if (t && t !== ownText && !parts.includes(t)) parts.push(t);
          if (parts.length >= 3) break;
        }
        const joined = clean(parts.join(" · "));
        if (joined) return joined;
      }
      const raw = clean((cur.innerText || cur.textContent || "").replace(ownText, ""));
      if (raw) return raw;
    }
  }
  return "";
};
const regionOf = (el) => {
  const doc = el.ownerDocument || document;
  const clean = (s) => (s || "").replace(/\\s+/g, " ").trim().slice(0, 80);
  const labelledBy = (node) => {
    const ids = (node.getAttribute && node.getAttribute("aria-labelledby") || "").trim().split(/\\s+/).filter(Boolean);
    if (!ids.length) return "";
    return clean(ids.map((id) => { const target = doc.getElementById(id); return target ? (target.innerText || target.textContent || "") : ""; }).join(" "));
  };
  const LANDMARK_TAGS = new Set(["SECTION", "ARTICLE", "ASIDE", "NAV", "MAIN", "HEADER", "FOOTER", "FORM", "DIALOG", "FIELDSET", "TR", "LI"]);
  const LANDMARK_ROLES = new Set(["region", "dialog", "alertdialog", "form", "navigation", "main", "complementary", "article", "listitem", "row", "group", "tabpanel"]);
  const ownText = clean(el.innerText || el.value || (el.getAttribute && el.getAttribute("aria-label")) || "");
  for (let cur = parentStep(el); cur && cur !== doc.body && cur !== doc.documentElement; cur = parentStep(cur)) {
    const ariaLabel = clean(cur.getAttribute && cur.getAttribute("aria-label"));
    if (ariaLabel) return ariaLabel;
    const byId = labelledBy(cur);
    if (byId) return byId;
    const tag = cur.tagName || "";
    const role = (cur.getAttribute && cur.getAttribute("role")) || "";
    const isContainer = LANDMARK_TAGS.has(tag) || LANDMARK_ROLES.has(role);
    if (tag === "FIELDSET") {
      const legend = cur.querySelector(":scope > legend");
      if (legend) { const t = clean(legend.innerText || legend.textContent); if (t) return t; }
    }
    const heading = cur.querySelector(":scope > h1, :scope > h2, :scope > h3, :scope > h4, :scope > h5, :scope > h6, :scope > [role='heading'], :scope > header h1, :scope > header h2, :scope > header h3");
    if (heading) { const t = clean(heading.innerText || heading.textContent); if (t) return t; }
    if (isContainer) {
      const anyHeading = cur.querySelector("h1, h2, h3, h4, h5, h6, [role='heading']");
      if (anyHeading) { const t = clean(anyHeading.innerText || anyHeading.textContent); if (t) return t; }
      if (tag === "TR" || tag === "LI" || role === "row" || role === "listitem") {
        const rText = rowOf(el);
        if (rText) return rText;
        const cloneText = clean((cur.innerText || "").replace(ownText, ""));
        if (cloneText) return cloneText;
      }
      if (cur.id) return clean(cur.id);
    }
  }
  return "";
};`;

function candidateAppearanceKey(candidate: BrowserAmbiguousCandidate): string {
  return JSON.stringify([candidate.role, candidate.name, candidate.selector, candidate.visible]);
}

export function hasIdenticalCandidates(candidates: readonly BrowserAmbiguousCandidate[]): boolean {
  const seen = new Set<string>();
  for (const candidate of candidates) {
    const key = candidateAppearanceKey(candidate);
    if (seen.has(key)) return true;
    seen.add(key);
  }
  return false;
}

/**
 * A3: 동일하게 보이는 후보가 있을 때만 주변 영역명(region)·행 문맥(row)으로 구별 가능 여부를 판정하고,
 * 문맥이 충분하고 전체 후보가 잘리지 않았을 때만 검증 가능한 후보별 ref를 발급한다.
 * 구별 불가이거나 후보 목록이 잘려 검증할 수 없으면 ref를 발급하지 않아 근거 없는 클릭을 막는다.
 */
export function finalizeAmbiguousCandidates(
  candidates: readonly (BrowserAmbiguousCandidate & { readonly backendNodeId?: number })[],
  registerRef?: (backendNodeId: number, index: number) => string,
  options: { readonly totalMatches?: number } = {},
): { readonly candidates: BrowserAmbiguousCandidate[]; readonly distinguishable: boolean; readonly truncated: boolean; readonly message: string } {
  const totalMatches = options.totalMatches ?? candidates.length;
  const truncated = totalMatches > candidates.length;
  if (!hasIdenticalCandidates(candidates)) {
    return {
      candidates: candidates.map(({ role, name, selector, visible }) => ({ role, name, selector, visible })),
      distinguishable: !truncated,
      truncated,
      message: "More than one element matches; narrow the target with within or a more specific selector/role/name.",
    };
  }
  if (truncated) {
    return {
      candidates: candidates.map(({ role, name, selector, visible, region, row }) => ({
        role,
        name,
        selector,
        visible,
        ...(region ? { region } : {}),
        ...(row ? { row } : {}),
      })),
      distinguishable: false,
      truncated: true,
      message: "More than one element matches and the candidate list is truncated; cannot verify uniqueness across all matches. Narrow the target with within before acting.",
    };
  }
  const contextKeys = new Set<string>();
  let distinguishable = true;
  for (const candidate of candidates) {
    const key = JSON.stringify([candidate.role, candidate.name, candidate.selector, candidate.visible, (candidate.region ?? "").trim(), (candidate.row ?? "").trim()]);
    if (contextKeys.has(key)) { distinguishable = false; break; }
    contextKeys.add(key);
  }
  if (!distinguishable) {
    return {
      candidates: candidates.map(({ role, name, selector, visible, region, row }) => ({
        role,
        name,
        selector,
        visible,
        ...(region ? { region } : {}),
        ...(row ? { row } : {}),
      })),
      distinguishable: false,
      truncated: false,
      message: "More than one element matches and candidates remain indistinguishable by surrounding context; do not guess-click. Inspect the page or narrow the target before acting.",
    };
  }
  return {
    candidates: candidates.map((candidate, index) => {
      const ref = candidate.ref ?? (candidate.backendNodeId !== undefined && registerRef ? registerRef(candidate.backendNodeId, index) : undefined);
      return {
        role: candidate.role,
        name: candidate.name,
        selector: candidate.selector,
        visible: candidate.visible,
        ...(candidate.region ? { region: candidate.region } : {}),
        ...(candidate.row ? { row: candidate.row } : {}),
        ...(ref ? { ref } : {}),
      };
    }),
    distinguishable: true,
    truncated: false,
    message: "More than one element matches. Identical candidates are distinguished by surrounding region/row context and verifiable ref; pick the matching candidate ref on your next call, or narrow with within.",
  };
}

/** F1: 두 소유 탭 상태·치수 비교 항목과 판정. 원자적 동시성·쿠키 원문·민감 속성·타 스페이스는 제외한다. */
/** 한 번의 act 안에서만 보관한다. 행 번호가 아니라 지정한 표시 이름으로 짝을 맞춘다. */
export interface ActionComparison {
  scope: string;
  rows: string;
  key: string;
  fields: string[];
  summary?: string[];
}

type ActionSnapshot = {
  document: number;
  rows: { key: string; values: (string | null)[] }[];
  summary: (string | null)[];
};

export type ActionSnapshotResult =
  | { readonly ok: true; readonly snapshot: ActionSnapshot }
  | { readonly ok: false; readonly reason: string };

export async function readActionSnapshot(service: BrowserService, objectiveId: string, tabId: string, plan: ActionComparison): Promise<ActionSnapshotResult> {
  // 입력칸 및 이를 포함하는 영역은 페이지 안에서 제외한다. 잘린 이름·값으로는 비교하지 않는다.
  const { value, error } = await service.evaluate<ActionSnapshotResult>(objectiveId, `(() => {
    const { scope, rows, key, fields, summary = [] } = ${JSON.stringify(plan)};
    const fail = (reason) => ({ ok: false, reason });
    const one = (root, selector, label) => {
      let matches;
      try { matches = root.querySelectorAll(selector); } catch { throw new Error(label + ' selector "' + selector + '" is invalid'); }
      if (matches.length !== 1) throw new Error(label + ' selector "' + selector + '" matched ' + matches.length + ' elements (must match exactly 1)');
      return matches[0];
    };
    const controls = 'input,textarea,select,[contenteditable],[role="textbox"],[role="searchbox"],[role="combobox"],[role="spinbutton"]';
    let remaining = 24000;
    const read = (root, selector, label) => {
      const el = one(root, selector, label);
      if (el.closest(controls) || el.querySelector(controls)) return null;
      const innerText = el.checkVisibility({ visibilityProperty: true }) ? el.innerText : null;
      if (typeof innerText !== 'string') throw new Error(label + ' selector "' + selector + '" is not visible');
      const text = innerText.trim();
      remaining -= text.length;
      if (remaining < 0 || text.length > 1000) throw new Error(label + ' selector "' + selector + '" text exceeds size limit');
      return text;
    };
    try {
      const region = one(document, scope, 'scope');
      let items;
      try { items = region.querySelectorAll(rows); } catch { return fail('rows selector "' + rows + '" is invalid'); }
      if (!items.length || items.length > 200) return fail('rows selector "' + rows + '" matched ' + items.length + ' elements inside scope (expected 1-200)');
      const seen = new Set();
      const result = [];
      for (const row of items) {
        const name = read(row, key, 'key');
        if (!name) return fail('row key selector "' + key + '" produced empty or form-control text');
        if (name.length > 120) return fail('row key exceeds 120 chars');
        if (seen.has(name)) return fail('duplicate row key "' + name + '"');
        seen.add(name);
        result.push({ key: name, values: fields.map(field => read(row, field, 'field')) });
      }
      return { ok: true, snapshot: { document: performance.timeOrigin, rows: result, summary: summary.map(field => read(region, field, 'summary (inside scope)')) } };
    } catch (err) {
      return fail(err && err.message ? String(err.message) : 'snapshot failed');
    }
  })()`, tabId);
  if (!value) return { ok: false, reason: error || "snapshot evaluation failed" };
  if ("ok" in value) return value;
  return { ok: true, snapshot: value as unknown as ActionSnapshot };
}

function unwrapSnapshot(input: ActionSnapshot | ActionSnapshotResult | null): { snapshot: ActionSnapshot | null; reason: string | null } {
  if (!input) return { snapshot: null, reason: "snapshot unavailable" };
  if ("ok" in input) return input.ok ? { snapshot: input.snapshot, reason: null } : { snapshot: null, reason: input.reason };
  return { snapshot: input, reason: null };
}

export function compareActionSnapshots(
  plan: ActionComparison,
  beforeInput: ActionSnapshot | ActionSnapshotResult | null,
  afterInput: ActionSnapshot | ActionSnapshotResult | null,
) {
  const beforeWrap = unwrapSnapshot(beforeInput);
  if (!beforeWrap.snapshot) return { comparable: false, reason: `before: ${beforeWrap.reason ?? "snapshot unavailable"}` } as const;
  const afterWrap = unwrapSnapshot(afterInput);
  if (!afterWrap.snapshot) return { comparable: false, reason: `after: ${afterWrap.reason ?? "snapshot unavailable"}` } as const;
  const before = beforeWrap.snapshot;
  const after = afterWrap.snapshot;
  if (before.document !== after.document) return { comparable: false, reason: "document navigated during action" } as const;
  if (before.rows.length !== after.rows.length) return { comparable: false, reason: `row count changed (${before.rows.length} -> ${after.rows.length})` } as const;
  const prior = new Map(before.rows.map(row => [row.key, row.values]));
  const changes: { row?: string; field: string; before: string; after: string }[] = [];
  const compare = (fields: string[], left: (string | null)[], right: (string | null)[], row?: string) => {
    fields.forEach((field, i) => {
      const a = left[i], b = right[i];
      if (typeof a === 'string' && typeof b === 'string' && a !== b) changes.push({ row, field, before: a, after: b });
    });
  };
  for (const row of after.rows) {
    const values = prior.get(row.key);
    if (!values) return { comparable: false, reason: `row keys changed (new or missing key "${row.key}")` } as const;
    compare(plan.fields, values, row.values, row.key);
  }
  compare(plan.summary ?? [], before.summary, after.summary);
  return { comparable: true, changes } as const;
}

export type BrowserCompareKind = "element_state" | "page_dimensions";
export type BrowserCompareExpect = "equal" | "different";

export const ELEMENT_COMPARE_FIELDS = ["present", "visible", "enabled", "checked", "text", "attributes"] as const;
const DEFAULT_ELEMENT_COMPARE_FIELDS = ["present", "visible", "enabled", "checked"] as const;
export const DIMENSION_COMPARE_FIELDS = ["innerWidth", "innerHeight", "devicePixelRatio", "documentWidth", "documentHeight"] as const;
const DEFAULT_DIMENSION_COMPARE_FIELDS = ["innerWidth", "innerHeight", "devicePixelRatio"] as const;
const SENSITIVE_COMPARE_ATTR = /^(value|autocomplete)$|(cookie|token|secret|password|passwd|pwd|auth|session|csrf|xsrf|nonce|credential|api[-_]?key)/i;

export interface BrowserTabComparisonResult {
  readonly kind: BrowserCompareKind;
  readonly expect: BrowserCompareExpect;
  readonly fields: readonly string[];
  readonly atomic: false;
  readonly left: { readonly tabId: string; readonly observedAt: string; readonly value: Record<string, unknown> };
  readonly right: { readonly tabId: string; readonly observedAt: string; readonly value: Record<string, unknown> };
  readonly equal: boolean;
  readonly matched: boolean;
  readonly differences: readonly string[];
  readonly reason?: string;
  readonly warning?: string;
}

const PAGE_DIMENSIONS_EXPRESSION = `(() => ({
  innerWidth: window.innerWidth,
  innerHeight: window.innerHeight,
  devicePixelRatio: window.devicePixelRatio,
  documentWidth: document.documentElement ? document.documentElement.clientWidth : null,
  documentHeight: document.documentElement ? document.documentElement.clientHeight : null,
}))()`;

function stableEqual(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (!left || !right || typeof left !== "object" || typeof right !== "object") return false;
  if (Array.isArray(left) || Array.isArray(right)) {
    return Array.isArray(left) && Array.isArray(right) && left.length === right.length && left.every((item, idx) => stableEqual(item, right[idx]));
  }
  const leftKeys = Object.keys(left as Record<string, unknown>).sort();
  const rightKeys = Object.keys(right as Record<string, unknown>).sort();
  if (leftKeys.length !== rightKeys.length) return false;
  return leftKeys.every((key, idx) => key === rightKeys[idx] && stableEqual((left as Record<string, unknown>)[key], (right as Record<string, unknown>)[key]));
}

function projectFields(source: Record<string, unknown>, fields: readonly string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const field of fields) {
    if (field in source) out[field] = source[field];
  }
  return out;
}

export function compareTabObservations(
  kind: BrowserCompareKind,
  leftValue: Record<string, unknown>,
  rightValue: Record<string, unknown>,
  options: { readonly fields?: readonly string[]; readonly expect?: BrowserCompareExpect; readonly hasAttributes?: boolean } = {},
): { readonly fields: readonly string[]; readonly expect: BrowserCompareExpect; readonly equal: boolean; readonly matched: boolean; readonly differences: readonly string[]; readonly reason?: string; readonly warning?: string } {
  const allowed: readonly string[] = kind === "element_state" ? ELEMENT_COMPARE_FIELDS : DIMENSION_COMPARE_FIELDS;
  const defaultFields: readonly string[] = kind === "element_state"
    ? (options.hasAttributes ? [...DEFAULT_ELEMENT_COMPARE_FIELDS, "attributes"] : DEFAULT_ELEMENT_COMPARE_FIELDS)
    : DEFAULT_DIMENSION_COMPARE_FIELDS;
  const fields = options.fields && options.fields.length > 0 ? [...new Set(options.fields)] : defaultFields;
  const unknown = fields.filter((field) => !allowed.includes(field));
  if (unknown.length > 0) {
    throw new BrowserPolicyError("browser_compare_invalid", `Unknown or disallowed ${kind} compare field(s): ${unknown.join(", ")}. Allowed: ${allowed.join(", ")}.`);
  }
  const expect: BrowserCompareExpect = options.expect ?? "equal";
  if (kind === "element_state" && leftValue.present === false && rightValue.present === false) {
    return {
      fields,
      expect,
      equal: false,
      matched: false,
      differences: [],
      reason: "target_missing_in_both_tabs",
      warning: "Target element was not found in either tab.",
    };
  }
  const differences = fields.filter((field) => !stableEqual(leftValue[field], rightValue[field]));
  const equal = differences.length === 0;
  const matched = expect === "equal" ? equal : !equal;
  return { fields, expect, equal, matched, differences };
}

export async function compareTabsInBrowser(
  service: BrowserService,
  objectiveId: string,
  input: {
    readonly leftTabId: string;
    readonly rightTabId: string;
    readonly kind: BrowserCompareKind;
    readonly target?: BrowserTarget;
    readonly attributes?: readonly string[];
    readonly fields?: readonly string[];
    readonly expect?: BrowserCompareExpect;
  },
): Promise<BrowserTabComparisonResult> {
  if (!input.leftTabId || !input.rightTabId || input.leftTabId === input.rightTabId) {
    throw new BrowserPolicyError("browser_compare_invalid", "Pass two distinct owned tab IDs (left_tab_id and right_tab_id).");
  }
  if (input.kind === "element_state") {
    if (!input.target) throw new BrowserPolicyError("browser_compare_invalid", 'kind "element_state" requires target.');
    if (input.target.ref) throw new BrowserPolicyError("browser_compare_invalid", "target.ref is scoped to one tab and cannot be compared across two tabs; use selector or role/name.");
  } else if (input.kind === "page_dimensions") {
    if (input.target) throw new BrowserPolicyError("browser_compare_invalid", 'kind "page_dimensions" does not accept target.');
    if (input.attributes && input.attributes.length > 0) throw new BrowserPolicyError("browser_compare_invalid", 'kind "page_dimensions" does not accept attributes.');
  } else {
    throw new BrowserPolicyError("browser_compare_invalid", `Unknown compare kind ${String(input.kind)}.`);
  }

  const attributes = input.attributes ? [...input.attributes].slice(0, 20) : [];
  const blockedAttrs = attributes.filter((attr) => SENSITIVE_COMPARE_ATTR.test(attr.trim()));
  if (blockedAttrs.length > 0) {
    throw new BrowserPolicyError("browser_compare_invalid", `Sensitive attribute(s) cannot be compared: ${blockedAttrs.join(", ")}.`);
  }
  // Validate fields early and determine exact projected fields before touching either tab.
  const plan = compareTabObservations(input.kind, {}, {}, { fields: input.fields, expect: input.expect, hasAttributes: attributes.length > 0 });
  const wantsAttributes = plan.fields.includes("attributes");
  const readAttributes = wantsAttributes ? attributes : [];

  const readOne = async (tabId: string): Promise<{ readonly tabId: string; readonly observedAt: string; readonly value: Record<string, unknown> }> => {
    if (input.kind === "element_state") {
      try {
        const ref = await service.targetRef(objectiveId, input.target!, tabId);
        const state = await service.elementState(objectiveId, ref, readAttributes, tabId);
        const observedAt = new Date().toISOString();
        const full: Record<string, unknown> = {
          present: true,
          visible: state.visible,
          enabled: state.enabled,
          checked: state.checked,
          ...(plan.fields.includes("text") ? { text: state.type === "password" ? null : state.text } : {}),
          ...(wantsAttributes ? { attributes: state.attributes } : {}),
        };
        return { tabId, observedAt, value: projectFields(full, plan.fields) };
      } catch (error) {
        if (error instanceof BrowserPolicyError && error.code === "browser_target_missing") {
          return { tabId, observedAt: new Date().toISOString(), value: { present: false } };
        }
        throw error;
      }
    }
    const evaluated = await service.evaluate<Record<string, unknown>>(objectiveId, PAGE_DIMENSIONS_EXPRESSION, tabId);
    const observedAt = new Date().toISOString();
    if (evaluated.error || !evaluated.value) {
      throw new BrowserPolicyError("browser_compare_failed", evaluated.error ?? `Could not read page dimensions for tab ${tabId}.`, { tabId });
    }
    return { tabId, observedAt, value: projectFields(evaluated.value, plan.fields) };
  };

  const left = await readOne(input.leftTabId);
  const right = await readOne(input.rightTabId);
  const verdict = compareTabObservations(
    input.kind,
    left.value,
    right.value,
    { fields: plan.fields, expect: plan.expect, hasAttributes: wantsAttributes },
  );
  return {
    kind: input.kind,
    expect: verdict.expect,
    fields: verdict.fields,
    atomic: false,
    left,
    right,
    equal: verdict.equal,
    matched: verdict.matched,
    differences: verdict.differences,
    ...(verdict.reason ? { reason: verdict.reason } : {}),
    ...(verdict.warning ? { warning: verdict.warning } : {}),
  };
}

/** A1: browser_batch의 require_match 스텝이 조건 불충족으로 끝났는지 판별한다. */
export function batchStepConditionFailure(toolName: string, resultText: string): { readonly matched: false; readonly reason: string } | null {
  try {
    const parsed = JSON.parse(resultText) as Record<string, unknown>;
    const verification = toolName === "act" ? parsed.verification : parsed;
    if (verification && typeof verification === "object" && "matched" in verification) {
      if (verification.matched === true) return null;
      if ("reason" in verification && typeof verification.reason === "string") return { matched: false, reason: verification.reason };
      return { matched: false, reason: toolName === "compare_tabs" ? "comparison_mismatch" : "unmet" };
    }
  } catch { /* 확인할 수 없는 결과를 조건 충족으로 보지 않는다. */ }
  return { matched: false, reason: "missing_verification" };
}
