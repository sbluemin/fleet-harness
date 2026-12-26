import type { IncomingMessage, ServerResponse, OutgoingHttpHeaders } from "node:http";
import type { RouteHandler } from "@fleet-console/infra/http/routing";
import { DESKTOP_BROWSER_OPEN_PATH, DESKTOP_BROWSER_VIEWER_EVENTS_PATH, DESKTOP_BROWSER_VIEWER_PATH, DESKTOP_BROWSER_VIEWER_QUALITY_PARAM, DESKTOP_BROWSER_VIEWER_STREAM_PATH, DESKTOP_BROWSER_FRAME_AT_HEADER, DESKTOP_BROWSER_FRAME_HEIGHT_HEADER, DESKTOP_BROWSER_FRAME_SEQ_HEADER, DESKTOP_BROWSER_FRAME_WIDTH_HEADER, commodoreOfBrowserSpace, isDesktopBrowserHandoffOutcome, isDesktopBrowserTabAlias, isFleetBrowserOpenTarget, viewerCaptureQualityOf, type BrowserExecutionHost, type BrowserSurfaceModeKind, type DesktopBrowserControl, type DesktopBrowserHandoffOutcome, type FleetBrowserOpenTarget } from "@fleet-console/protocol/desktop";
import { BrowserPolicyError, GLOBAL_BROWSER_OWNER_ID, type BrowserService } from "./service.js";
import { ViewerFrameClosedError, ViewerFrameDisconnectedError, ViewerFrameTimeoutError, type DesktopEngine } from "./desktop-engine.js";
import { serveViewerStream } from "./viewer-stream.js";
import { CHROME_PREVIEW_PATH } from "@fleet-console/protocol/features/browser/shared/chat-preview";
import { BROWSER_GLOBAL_ID } from "@fleet-console/protocol/features/browser/shared/browser-id";
import { DEFAULT_BROWSER_SUGGESTION_SETTINGS, suggestionSkipReason, type BrowserSuggestionSettings } from "@fleet-console/protocol/features/browser/shared/suggestions";
import type { BrowserPasswordShellCommand } from "@fleet-console/protocol/desktop/browser-passwords";
import { browserPasswordHttpError, browserPasswordId, browserPasswordOrigin, browserPasswordSecret, browserPasswordUsername } from "./passwords.js";

interface BrowserRouteDeps {
  readonly sharedNotice?: import("./chrome-mcp.js").ChromeMcpHost["sharedNotice"];
  readonly chrome?: Pick<ReturnType<typeof import("./chrome-relay.js").createChromeRelay>, "status" | "run" | "previewFrame">;
  readonly browserService: BrowserService;
  readonly desktopEngine: DesktopEngine;
  readonly suggestionSettings?: {
    read(): BrowserSuggestionSettings;
    write(settings: BrowserSuggestionSettings): void;
  };
  readonly logSuggestion?: (event: { readonly event: "browser.suggest"; readonly timestamp: string; readonly transmitted: boolean; readonly reason: string; readonly count: number }) => void;
  readonly browserMcp: {
    isSessionOwner?(id: string): boolean;
  };
  readonly objectiveRecords: { get(id: string): { id: string; commodoreId: string; [key: string]: unknown } | null };
  /** 자식 세션 → 브라우저의 주인(루트). 자식 세션은 자기 브라우저를 갖지 않고 루트의 것을 함께 쓴다. 없으면 자기 자신이다. */
  readonly browserOwnerOf?: (objectiveId: string) => string | null;
  readonly isWriteAdmitted: (req: IncomingMessage) => boolean;
  readonly isExactConsoleOrigin: (req: IncomingMessage) => boolean;
  /** 루프백 리스너로 들어왔는가. 원격 리스너의 같은 출처는 여기 해당하지 않는다. */
  readonly isLoopbackListener: (req: IncomingMessage) => boolean;
  /** 같은 출처 GET. Origin 이 없는 Chromium 읽기는 Sec-Fetch-Site 가 same-origin 일 때만 통과한다. */
  readonly isSameOriginConsoleRead: (req: IncomingMessage) => boolean;
  /** 이 요청의 창 표면. 원격 조작 자격의 Desktop 은 `remote`, 웹·모바일·그 밖은 `viewer`. */
  readonly surfaceMode: (req: IncomingMessage) => BrowserSurfaceModeKind;
  /** 관리 창 또는 락 토큰을 가진 관리 Desktop 메인 프로세스만 사람 조작을 쓴다. */
  readonly isNativeBrowserWrite: (req: IncomingMessage) => boolean;
  /**
   * 원격 Desktop 의 조작 자격. 유효한 full 원격 세션, exact console origin, Electron UA,
   * `browser-remote-control` 을 모두 가진 요청만 참이다. 없으면 원격 쓰기는 열리지 않는다.
   */
  readonly isRemoteBrowserControl?: (req: IncomingMessage) => boolean;
  /**
   * 원격 full 휴대폰 요청. 유효한 full 원격 세션, exact console origin, `X-Fleet-Presence` (`1/ios`·`1/android`)를
   * 모두 가진 요청만 참이며, 대화 미리보기 프레임(`preview-frame`)과 handoff 대기 시간 연장(`global/control` `extend`)만 연다.
   */
  readonly isRemoteFullMobile?: (req: IncomingMessage) => boolean;
  /** 이 요청의 원격 맞춤 소유자(세션 handle). 원격 Desktop 세션이 아니면 null. */
  readonly remoteFitOwner?: (req: IncomingMessage) => string | null;
  /** 락 토큰으로 증명된 관리 Desktop 메인 프로세스. Origin 이 없는 브라우저 액션을 이 경우에만 허용한다. */
  readonly isManagingDesktopProcess: (req: IncomingMessage) => boolean;
  /** 보기 전용 프레임을 읽을 수 있는 세션인가. 아니면 401/403. */
  readonly viewerFrameRead: (req: IncomingMessage) => "ok" | "unauthorized" | "forbidden";
  /** 보기·원격 셸의 투영 스트림을 연다 — 첫 프레임으로 지금 투영을 쓰고, 뒤따르는 변화는 조립하는 쪽이 흘린다. */
  readonly subscribeViewer?: (req: IncomingMessage, res: ServerResponse) => void;
  /**
   * 이 요청의 원격 Desktop 셸이 지금 투영 스트림을 듣고 있는가 — 곧 그 셸의 브라우저가 열려 있는가.
   * 원격 셸은 창 명령으로 여닫기만 하므로, 링크를 연 화면이 열린 셸을 닫지 않고 닫힌 셸만 열도록 이 값을 읽는다.
   */
  readonly remoteViewerOpen?: (req: IncomingMessage) => boolean;
  /** 루프백 웹에서 실행 중인 관리 Desktop으로 플릿 브라우저 열기 핸드오프를 전달한다. */
  readonly openDesktopBrowser?: (target: FleetBrowserOpenTarget) => boolean;
  readonly writeJson: (res: ServerResponse, status: number, body: unknown) => void;
  readonly readJsonBody: <T>(req: IncomingMessage, maxBytes?: number) => Promise<T | null>;
  readonly readUrl: (req: IncomingMessage) => URL;
  readonly withSecurityHeaders: (headers: OutgoingHttpHeaders) => OutgoingHttpHeaders;
}

const BROWSER_FILE_UPLOAD_MAX_BYTES = 72 * 1024 * 1024;

const VIEWER_FRAME_PATH = "/api/v1/browser/viewer/frame";
const VIEWER_UNWATCH_PATH = "/api/v1/browser/viewer/unwatch";
const DEFAULT_FRAME_WAIT_MS = 12_000;
const MAX_FRAME_WAIT_MS = 15_000;

export function createBrowserRouter(deps: BrowserRouteDeps): RouteHandler {
  const { browserService, desktopEngine, browserMcp, objectiveRecords, isWriteAdmitted, isExactConsoleOrigin, isLoopbackListener, isSameOriginConsoleRead, surfaceMode, isNativeBrowserWrite, isManagingDesktopProcess, viewerFrameRead, writeJson, readJsonBody, readUrl, withSecurityHeaders } = deps;
  const sendingChromeFrames = new Set<string>();
  const isRemoteBrowserControl = deps.isRemoteBrowserControl ?? (() => false);
  const isRemoteFullMobile = deps.isRemoteFullMobile ?? (() => false);
  const withSurface = <T extends object>(req: IncomingMessage, body: T) => ({ ...body, surfaceMode: surfaceMode(req) });
  const executionHost = (): BrowserExecutionHost => browserService.availability().executionHost;
  return async ({ req, res, pathname }) => {
    if (!isWriteAdmitted(req)) { writeJson(res, 404, { error: "not_found" }); return true; }
    if (pathname === VIEWER_FRAME_PATH || pathname === VIEWER_UNWATCH_PATH) return serveViewer(req, res, pathname);
    if (pathname === DESKTOP_BROWSER_VIEWER_STREAM_PATH) {
      return serveViewerStream(req, res, { desktopEngine, browserService, viewerFrameRead, executionHost, withSecurityHeaders, writeJson, readUrl });
    }
    if (pathname === DESKTOP_BROWSER_VIEWER_PATH || pathname === DESKTOP_BROWSER_VIEWER_EVENTS_PATH) {
      // 보기 전용 셸(이 Console 을 관리하지 않는 Desktop)이 읽는 투영 — 프레임 읽기와 같은 입장 규칙이다.
      const admission = viewerFrameRead(req);
      if (admission !== "ok") { writeJson(res, admission === "unauthorized" ? 401 : 403, { error: admission === "unauthorized" ? "unauthorized" : "forbidden" }); return true; }
      if (req.method !== "GET") { writeJson(res, 405, { error: "method_not_allowed" }); return true; }
      if (pathname === DESKTOP_BROWSER_VIEWER_PATH) { res.setHeader("Cache-Control", "no-store"); writeJson(res, 200, browserService.viewerSnapshot(BROWSER_GLOBAL_ID, { remoteControl: surfaceMode(req) === "remote" })); return true; }
      if (!deps.subscribeViewer) { writeJson(res, 404, { error: "not_found" }); return true; }
      deps.subscribeViewer(req, res);
      return true;
    }
    if (req.method === "GET" && pathname === "/api/v1/browser") {
      const body = withSurface(req, browserService.status());
      writeJson(res, 200, body.surfaceMode === "remote" ? { ...body, viewerOpen: deps.remoteViewerOpen?.(req) ?? false } : body);
      return true;
    }
    if (pathname === DESKTOP_BROWSER_OPEN_PATH) {
      res.setHeader("Cache-Control", "no-store");
      if (!isLoopbackListener(req)) { writeJson(res, 404, { error: "not_found" }); return true; }
      if (!isExactConsoleOrigin(req)) { writeJson(res, 401, { error: "unauthorized" }); return true; }
      if (req.method !== "POST") { writeJson(res, 405, { error: "method_not_allowed" }); return true; }
      const body = await readJsonBody<unknown>(req, 4096);
      if (!isFleetBrowserOpenTarget(body)) { writeJson(res, 400, { error: "invalid_request" }); return true; }
      const target: FleetBrowserOpenTarget = {
        ...(body.commodoreId !== undefined ? { commodoreId: body.commodoreId } : {}),
        ...(body.objectiveId !== undefined ? { objectiveId: body.objectiveId } : {}),
      };
      if (!deps.openDesktopBrowser?.(target)) {
        writeJson(res, 409, { error: "desktop_not_connected" });
        return true;
      }
      res.writeHead(204, withSecurityHeaders({})).end();
      return true;
    }
    if (pathname === CHROME_PREVIEW_PATH) {
      res.setHeader("Cache-Control", "no-store");
      if (!isLoopbackListener(req) || surfaceMode(req) !== "native" || !isNativeBrowserWrite(req) || !isSameOriginConsoleRead(req)) {
        writeJson(res, 403, { error: "forbidden" });
        return true;
      }
      if (req.method !== "GET") { writeJson(res, 405, { error: "method_not_allowed" }); return true; }
      const query = readUrl(req).searchParams;
      const tabId = query.get("tabId") ?? "";
      // 느린 수신자에게 프레임을 쌓지 않는다. 캡처 중 연결이 닫혀도 relay는 응답까지 직렬화를 유지한다.
      if (sendingChromeFrames.has(tabId)) { res.writeHead(204).end(); return true; }
      const frame = deps.chrome ? await deps.chrome.previewFrame(tabId, {
        mode: query.get("mode"), maxWidth: query.get("w"), maxHeight: query.get("h"),
      }) : null;
      if (res.destroyed) return true;
      if (frame === null) { writeJson(res, 404, { error: "browser_preview_not_current" }); return true; }
      if (!frame) { res.writeHead(204).end(); return true; }
      sendingChromeFrames.add(tabId);
      const done = () => {
        sendingChromeFrames.delete(tabId);
        res.off("close", done);
        res.off("finish", done);
      };
      res.once("close", done);
      res.once("finish", done);
      res.writeHead(200, withSecurityHeaders({ "Content-Type": "image/jpeg", "Content-Length": String(frame.length), "Cache-Control": "no-store" }));
      res.end(frame);
      return true;
    }
    if (pathname === "/api/v1/browser/chrome/shared-notice") {
      res.setHeader("Cache-Control", "no-store");
      if (!isLoopbackListener(req) || !isSameOriginConsoleRead(req) || !isNativeBrowserWrite(req)) {
        writeJson(res, 403, { error: "forbidden" });
        return true;
      }
      if (req.method !== "GET") { writeJson(res, 405, { error: "method_not_allowed" }); return true; }
      const query = readUrl(req).searchParams;
      const scope = query.get("scope");
      const at = Number(query.get("at"));
      if (!scope || scope.length > 256 || !Number.isSafeInteger(at) || at <= 0 || at > Date.now()) {
        writeJson(res, 400, { error: "invalid_request" });
        return true;
      }
      const available = deps.sharedNotice?.(scope, at);
      if (available == null) res.writeHead(410).end();
      else writeJson(res, 200, { available });
      return true;
    }
    if (pathname === "/api/v1/browser/chrome/status" || pathname === "/api/v1/browser/chrome/setup" || pathname === "/api/v1/browser/chrome/copy") {
      res.setHeader("Cache-Control", "no-store");
      const setup = !pathname.endsWith("/status");
      if (!isLoopbackListener(req) || !isNativeBrowserWrite(req) ||
          !(isExactConsoleOrigin(req) || (!setup && isSameOriginConsoleRead(req)) || isManagingDesktopProcess(req))) {
        writeJson(res, 403, { error: "forbidden" });
        return true;
      }
      if (req.method !== (setup ? "POST" : "GET")) { writeJson(res, 405, { error: "method_not_allowed" }); return true; }
      const status = deps.chrome?.status();
      if (!deps.chrome || !status) { writeJson(res, 503, { error: "chrome_host_unavailable" }); return true; }
      if (!setup) { writeJson(res, 200, status); return true; }
      const body = await readJsonBody<unknown>(req, 4096);
      if (!body || typeof body !== "object" || Array.isArray(body) || Object.keys(body).length) {
        writeJson(res, 400, { error: "invalid_request" }); return true;
      }
      const result = await deps.chrome.run({ action: pathname.endsWith("/copy") ? "copy" : "setup", owner: "settings", participant: "settings", input: {} });
      if (result.error) writeJson(res, 503, { error: "chrome_setup_failed" });
      else writeJson(res, 200, result.value ?? deps.chrome.status());
      return true;
    }
    if (pathname === "/api/v1/browser/suggestion-settings") return serveSuggestionSettings(req, res);
    if (pathname === "/api/v1/browser/passwords" || pathname.startsWith("/api/v1/browser/passwords/")) return servePasswords(req, res, pathname);
    if (!pathname.startsWith("/api/v1/browser/objectives/") && !isNativeBrowserWrite(req) && !(isRemoteBrowserControl(req) && REMOTE_GLOBAL_BROWSER_PATHS.has(pathname))) { writeJson(res, 403, { error: "browser_viewer_read_only" }); return true; }
    if (req.method === "GET" && pathname === "/api/v1/browser/import-sources") {
      if (!browserService.available()) { writeJson(res, 409, { error: "browser_unavailable", ...browserService.availability() }); return true; }
      try { writeJson(res, 200, await browserService.importSources()); }
      catch (error) { writeJson(res, 500, { error: "browser_request_failed", message: error instanceof Error ? error.message : "browser_request_failed" }); }
      return true;
    }
    if (pathname === "/api/v1/browser/suggest") {
      if (req.method !== "POST") { writeJson(res, 405, { error: "method_not_allowed" }); return true; }
      if (!isExactConsoleOrigin(req) && !isManagingDesktopProcess(req)) { writeJson(res, 403, { error: "unauthorized" }); return true; }
      res.setHeader("Cache-Control", "no-store");
      const finish = (transmitted: boolean, reason: string, suggestions: string[] = []) => {
        // 입력 원문·URL·예외 본문은 기록하지 않는다. 판정과 결과 개수만 남긴다.
        deps.logSuggestion?.({ event: "browser.suggest", timestamp: new Date().toISOString(), transmitted, reason, count: suggestions.length });
        writeJson(res, 200, { suggestions });
        return true;
      };
      if (!deps.suggestionSettings?.read().enabled) return finish(false, "disabled");
      if (!browserService.available()) return finish(false, "browser_unavailable");
      const body = await readJsonBody<Record<string, unknown>>(req, 4096);
      const query = typeof body?.query === "string" ? body.query.trim() : "";
      const skip = suggestionSkipReason(query);
      if (skip) return finish(false, skip);
      // 본문을 기다리는 동안 설정이 바뀌었을 수 있다. 외부 호출 직전에 다시 확인한다.
      if (!deps.suggestionSettings.read().enabled) return finish(false, "disabled");
      try {
        const url = new URL("https://suggestqueries.google.com/complete/search");
        url.searchParams.set("client", "firefox");
        url.searchParams.set("q", query);
        const response = await fetch(url, { signal: AbortSignal.timeout(1500), redirect: "error" });
        if (!response.ok) return finish(true, "http_error");
        const text = await response.text();
        let data: unknown;
        try { data = JSON.parse(text); }
        catch { return finish(true, "invalid_response"); }
        if (!Array.isArray(data) || !Array.isArray(data[1]) || !data[1].every((item: unknown) => typeof item === "string")) return finish(true, "invalid_response");
        const suggestions = [...new Set<string>(data[1])].filter((item) => item.trim() && item.length <= 256).slice(0, 5);
        return finish(true, "ok", suggestions);
      } catch {
        // 제안 실패는 탐색 실패가 아니다. 예외에 포함될 수 있는 검색어도 로그에 남기지 않는다.
        return finish(true, "request_failed");
      }
    }
    if (pathname === "/api/v1/browser/default-profile") {
      // Console 전체의 설정이라 Objective 아래가 아니다. 엔진이 없어도 정할 수 있다 — 다음 Objective 을 위한 값이다.
      if (req.method !== "POST") { writeJson(res, 405, { error: "method_not_allowed" }); return true; }
      if (!isExactConsoleOrigin(req) && !isManagingDesktopProcess(req)) { writeJson(res, 403, { error: "unauthorized" }); return true; }
      const body = await readJsonBody<Record<string, unknown>>(req);
      if (!body || (body.profile !== null && typeof body.profile !== "string")) { writeJson(res, 400, { error: "invalid_request" }); return true; }
      try { writeJson(res, 200, { defaultProfile: browserService.setDefaultProfile(body.profile) }); }
      catch (error) {
        if (error instanceof BrowserPolicyError) writeJson(res, 400, { error: error.code, message: error.message });
        else writeJson(res, 500, { error: "browser_request_failed" });
      }
      return true;
    }
    const match = /^\/api\/v1\/browser\/objectives\/([^/]+)\/(state|screenshot|preview-frame|tabs|navigate|viewport|inspect|favicon|history|import|profile|clear-profile|surface|control|input|select-popup|permission|password-action|file-chooser)$/u.exec(pathname);
    if (!match) { writeJson(res, 404, { error: "not_found" }); return true; }
    const requestedId = decodeURIComponent(match[1] ?? "");
    const action = match[2] ?? "";
    const fail = (error: unknown) => {
      if (error instanceof BrowserPolicyError && error.code === "browser_remote_input_unavailable") { writeJson(res, 503, { error: error.code, message: error.message }); return; }
      if (error instanceof BrowserPolicyError) { writeJson(res, 400, { error: error.code, message: error.message, ...error.detail }); return; }
      const message = error instanceof Error ? error.message : "browser_request_failed";
      writeJson(res, 500, { error: message.startsWith("browser_") ? message : "browser_request_failed" });
    };
    // 전역 id 는 Objective 로 해석하지 않는다. 문맥별 별칭도 모두 같은 브라우저를 연다.
    const global = requestedId === GLOBAL_BROWSER_OWNER_ID;
    const requested = global ? null : objectiveRecords.get(requestedId);
    const rootId = requested ? deps.browserOwnerOf?.(requested.id) ?? requested.id : null;
    const objectiveRecord = rootId ? objectiveRecords.get(rootId) : null;
    const sessionOwner = !requested && !global && browserMcp.isSessionOwner?.(requestedId) === true;
    const nativeWrite = isNativeBrowserWrite(req);
    const remoteControl = isRemoteBrowserControl(req);
    const remoteFullMobile = !nativeWrite && !remoteControl && isRemoteFullMobile(req);
    if (action === "preview-frame") {
      if (!nativeWrite && !remoteFullMobile) { writeJson(res, 403, { error: "browser_viewer_read_only" }); return true; }
      if (req.method !== "GET") { writeJson(res, 405, { error: "method_not_allowed" }); return true; }
      if (!sessionOwner || !commodoreOfBrowserSpace(requestedId)) { writeJson(res, 404, { error: "browser_preview_not_current" }); return true; }
      if (!browserService.available()) { writeJson(res, 409, { error: "browser_unavailable", ...browserService.availability() }); return true; }
      if (!isSameOriginConsoleRead(req)) { writeJson(res, 403, { error: "forbidden" }); return true; }
      const params = readUrl(req).searchParams;
      const controller = new AbortController();
      const onClose = () => controller.abort();
      res.once("close", onClose);
      try {
        const frame = await browserService.chatFrame(requestedId, params.get("participantId") ?? "", params.get("tabId") ?? "", controller.signal);
        if (res.destroyed) return true;
        if (!frame) { writeJson(res, 404, { error: "browser_preview_not_current" }); return true; }
        res.writeHead(200, withSecurityHeaders({ "Content-Type": "image/jpeg", "Content-Length": String(frame.length), "Cache-Control": "no-store", [DESKTOP_BROWSER_FRAME_SEQ_HEADER]: String(Date.now()) }));
        res.end(frame);
      } catch (error) { if (!res.destroyed) fail(error); }
      finally { res.off("close", onClose); }
      return true;
    }
    if (!global && !objectiveRecord && !sessionOwner) { writeJson(res, 404, { error: "objectiveRecord_not_found" }); return true; }
    const objectiveId = BROWSER_GLOBAL_ID;
    // 사람이 보고 있는 스페이스는 셸이 안다 — 표시 탭이 없을 때의 새 탭·뷰포트 요청에 실어 보낸다.
    const spaceId = (body: Record<string, unknown>): string | undefined => typeof body.spaceId === "string" && body.spaceId && body.spaceId.length <= 256 ? body.spaceId : undefined;
    // 상태는 쓸 수 없을 때도 답한다 — 패널이 왜 닫혀 있는지 그 답으로 듣는다.
    const canWrite = admitsBrowserWrite(nativeWrite, remoteControl, action);
    const mobileControlExtendOnly = !canWrite && global && req.method === "POST" && action === "control" && remoteFullMobile;
    if (!isHumanRead(req.method ?? "GET", pathname, action) && !canWrite && !mobileControlExtendOnly) { writeJson(res, 403, { error: "browser_viewer_read_only" }); return true; }
    if (!mobileControlExtendOnly && action !== "state" && action !== "surface" && !browserService.available()) { writeJson(res, 409, { error: "browser_unavailable", ...browserService.availability() }); return true; }
    if (req.method === "GET" && action === "state") {
      // 뒤따르는 변화는 Objective 스트림의 browser:state 로 간다 — 이 답은 그 스트림에 붙는 화면의 출발점이다.
      writeJson(res, 200, withSurface(req, browserService.state(objectiveId)));
      return true;
    }
    if (req.method === "GET" && action === "favicon") {
      const params = readUrl(req).searchParams;
      const historyId = params.get("historyId");
      const icon = await (historyId && /^[a-f0-9]{64}$/u.test(historyId)
        ? browserService.historyFavicon(objectiveId, historyId)
        : browserService.favicon(objectiveId, params.get("tabId") ?? "")).catch(() => null);
      if (!icon) { writeJson(res, 404, { error: "not_found" }); return true; }
      res.writeHead(200, { ...withSecurityHeaders({ "Content-Type": icon.type, "Cache-Control": "no-store", "Content-Length": String(icon.body.byteLength) }), "Content-Security-Policy": "default-src 'none'; sandbox" });
      res.end(icon.body);
      return true;
    }
    if (req.method === "GET" && action === "screenshot") {
      const controller = new AbortController();
      const onClose = () => { if (!res.writableEnded) controller.abort(); };
      res.on("close", onClose);
      try {
        writeJson(res, 200, await browserService.screenshot(objectiveId, { includeSource: true, format: "png", signal: controller.signal }));
      } catch (error) {
        if (!res.writableEnded && !res.destroyed) fail(error);
      } finally {
        res.off("close", onClose);
      }
      return true;
    }
    if (req.method !== "POST") { writeJson(res, 405, { error: "method_not_allowed" }); return true; }
    if (!isExactConsoleOrigin(req) && !isManagingDesktopProcess(req)) { writeJson(res, 403, { error: "unauthorized" }); return true; }
    const body = await readJsonBody<Record<string, unknown>>(req, action === "file-chooser" ? BROWSER_FILE_UPLOAD_MAX_BYTES : undefined);
    if (!body) { writeJson(res, 400, { error: "invalid_request" }); return true; }
    if (mobileControlExtendOnly) {
      if (body.action !== "extend") { writeJson(res, 403, { error: "browser_viewer_read_only" }); return true; }
      if (!browserService.available()) { writeJson(res, 409, { error: "browser_unavailable", ...browserService.availability() }); return true; }
    }
    try {
      if (action === "history") {
        if (typeof body.query !== "string" || body.query.length > 2048) { writeJson(res, 400, { error: "invalid_request" }); return true; }
        res.setHeader("Cache-Control", "no-store");
        writeJson(res, 200, { history: await browserService.historySuggestions(objectiveId, body.query) }); return true;
      }
      if (action === "import") {
        if (typeof body.profileId !== "string") { writeJson(res, 400, { error: "invalid_request" }); return true; }
        writeJson(res, 200, await browserService.importFromChrome(objectiveId, body.profileId)); return true;
      }
      if (action === "profile") {
        if (body.profile !== null && typeof body.profile !== "string") { writeJson(res, 400, { error: "invalid_request" }); return true; }
        writeJson(res, 200, await browserService.setProfile(objectiveId, body.profile)); return true;
      }
      if (action === "clear-profile") {
        if (typeof body.profile !== "string") { writeJson(res, 400, { error: "invalid_request" }); return true; }
        await browserService.clearProfile(body.profile);
        writeJson(res, 200, { cleared: body.profile }); return true;
      }
      if (action === "tabs") {
        const tabId = typeof body.tabId === "string" ? body.tabId : null;
        if (body.action === "create") { const space = spaceId(body); const tab = await browserService.createTab(objectiveId, typeof body.url === "string" ? body.url : null, "user", space ? { spaceId: space } : {}); writeJson(res, 200, { tab }); return true; }
        if (body.action === "alias" && tabId && isDesktopBrowserTabAlias(body.alias)) {
          browserService.setTabAlias(objectiveId, tabId, body.alias.trim());
          writeJson(res, 200, { updated: tabId });
          return true;
        }
        if (body.action === "close" && tabId) { await browserService.closeTab(objectiveId, tabId); writeJson(res, 200, { closed: tabId }); return true; }
        // 사람이 탭줄에서 직접 고른 표시 탭이다 — 삽입 관계를 잊는 크롬 규칙을 적용하는 유일한 제스처 경로다.
        if (body.action === "select" && tabId) { await browserService.selectTab(objectiveId, tabId, true); writeJson(res, 200, { selected: tabId }); return true; }
        // 크롬 표시줄의 확인·취소 — 그 탭의 alert·confirm·prompt 에 답한다.
        if (body.action === "dialog" && tabId && typeof body.accept === "boolean" && typeof body.dialogId === "string") {
          const promptText = typeof body.promptText === "string" ? body.promptText.slice(0, 2000) : undefined;
          await browserService.answerDialog(objectiveId, body.accept, body.dialogId, tabId, "user", promptText);
          writeJson(res, 200, { answered: body.dialogId });
          return true;
        }
        // 셸이 탭 없는 스페이스를 띄운다 — 표시 탭만 내리고 탭은 그대로 둔다.
        if (body.action === "deselect") { browserService.deselectTab(objectiveId); writeJson(res, 200, { selected: null }); return true; }
        writeJson(res, 400, { error: "invalid_request" }); return true;
      }
      if (action === "navigate") {
        if (typeof body.url !== "string") { writeJson(res, 400, { error: "invalid_request" }); return true; }
        writeJson(res, 200, await browserService.navigate(objectiveId, body.url, "user", typeof body.tabId === "string" ? body.tabId : null, undefined, spaceId(body))); return true;
      }
      if (action === "viewport") {
        const preset = body.preset === "responsive" || body.preset === "mobile" || body.preset === "tablet" ? body.preset : undefined;
        const displayScale = body.displayScale === "fit" || body.displayScale === "actual" ? body.displayScale : undefined;
        const colorScheme = body.colorScheme === "light" || body.colorScheme === "dark" ? body.colorScheme : body.colorScheme === null ? null : undefined;
        const reducedMotion = body.reducedMotion === "reduce" || body.reducedMotion === "no-preference" ? body.reducedMotion : body.reducedMotion === null ? null : undefined;
        const targetTabId = typeof body.tabId === "string" && body.tabId ? body.tabId : undefined;
        // 원격 시청 셸의 요청은 두 가지다 — 스테이지 크기 선언(전이 맞춤)과 맞춤 해제. 그 밖의 프리셋·표시 배율·색 구성은 로컬과 같다.
        const remoteFit = isRemoteBrowserControl(req) && displayScale === undefined
          ? (typeof body.width === "number" && typeof body.height === "number" ? "set" : "clear" as const)
          : undefined;
        const remoteFitOwner = remoteFit !== undefined ? (deps.remoteFitOwner?.(req) ?? undefined) : undefined;
        writeJson(res, 200, { viewport: await browserService.setViewport(objectiveId, { preset, width: typeof body.width === "number" ? body.width : undefined, height: typeof body.height === "number" ? body.height : undefined, displayScale, colorScheme, reducedMotion }, "user", spaceId(body), { remoteFit, ...(remoteFitOwner ? { remoteFitOwner } : {}), ...(targetTabId ? { tabId: targetTabId } : {}) }) }); return true;
      }
      if (action === "surface") {
        if ((body.action !== "open" && body.action !== "close" && body.action !== "focus" && body.action !== "mode")
          || (body.action !== "open" && typeof body.id !== "string") || (body.mode !== undefined && body.mode !== "pane" && body.mode !== "window") || (body.action === "mode" && body.mode === undefined)) { writeJson(res, 400, { error: "invalid_request" }); return true; }
        if (!browserService.available()) { writeJson(res, 409, { error: "browser_unavailable", ...browserService.availability() }); return true; }
        browserService.surface(objectiveId, body.action, typeof body.id === "string" ? body.id : undefined, body.mode as "pane" | "window" | undefined);
        writeJson(res, 200, { surface: browserService.state(objectiveId).surface }); return true;
      }
      if (action === "control") {
        // 사람의 제어 동작 — 셸이 그린 알약의 가져오기·돌려주기·중지·시간 연장이 이 길로 온다. 원격 Desktop 도 같은 setControl 이다.
        const space = spaceId(body);
        if (!space || (body.action !== "take" && body.action !== "return" && body.action !== "stop" && body.action !== "extend")) { writeJson(res, 400, { error: "invalid_request" }); return true; }
        const extendMs = typeof body.extendMs === "number" && Number.isFinite(body.extendMs) ? body.extendMs : undefined;
        if (body.outcome !== undefined && !isDesktopBrowserHandoffOutcome(body.outcome)) { writeJson(res, 400, { error: "invalid_request" }); return true; }
        const rawParticipantId = body.participantId;
        if (rawParticipantId !== undefined && (body.action !== "stop" || typeof rawParticipantId !== "string" || !/^[A-Za-z0-9._:-]{1,128}$/u.test(rawParticipantId))) {
          writeJson(res, 400, { error: "invalid_request" }); return true;
        }
        const participantId = typeof rawParticipantId === "string" ? rawParticipantId : undefined;
        const outcome: DesktopBrowserHandoffOutcome | undefined = body.action === "return" ? body.outcome : undefined;
        const setControl = browserService.setControl as (
          objectiveId: string,
          spaceId: string,
          action: "take" | "return" | "stop" | "extend",
          extendMs?: number,
          outcome?: DesktopBrowserHandoffOutcome,
          participantId?: string,
        ) => DesktopBrowserControl;
        const control = setControl.call(browserService, objectiveId, space, body.action, extendMs, outcome, participantId);
        writeJson(res, 200, body.action === "return" ? { spaceId: space, control, outcome: outcome ?? "unknown" } : { spaceId: space, control, ...(participantId ? { participantId } : {}) }); return true;
      }
      if (action === "input") { writeJson(res, 200, { accepted: true, ...await browserService.dispatchRemoteInput(objectiveId, body) }); return true; }
      if (action === "select-popup") { await browserService.selectPopup(objectiveId, body); writeJson(res, 200, { accepted: true }); return true; }
      if (action === "permission") { await browserService.answerPermission(objectiveId, body); writeJson(res, 200, { accepted: true }); return true; }
      if (action === "password-action") { await browserService.passwordAction(objectiveId, body); writeJson(res, 200, { accepted: true }); return true; }
      if (action === "file-chooser") { writeJson(res, 200, await browserService.answerFileChooser(objectiveId, body)); return true; }
      if (action === "inspect") {
        if (typeof body.x !== "number" || typeof body.y !== "number") { writeJson(res, 400, { error: "invalid_request" }); return true; }
        writeJson(res, 200, { element: await browserService.inspectAt(objectiveId, body.x, body.y, typeof body.tabId === "string" ? body.tabId : null) }); return true;
      }
      if (action === "file-chooser") { writeJson(res, 200, await browserService.answerFileChooser(objectiveId, body)); return true; }
      if (action === "inspect") {
        if (typeof body.x !== "number" || typeof body.y !== "number") { writeJson(res, 400, { error: "invalid_request" }); return true; }
        writeJson(res, 200, { element: await browserService.inspectAt(objectiveId, body.x, body.y, typeof body.tabId === "string" ? body.tabId : null) }); return true;
      }
      writeJson(res, 404, { error: "not_found" });
    } catch (error) { fail(error); }
    return true;

    async function serveSuggestionSettings(req: IncomingMessage, res: ServerResponse): Promise<boolean> {
      res.setHeader("Cache-Control", "no-store");
      // 원격 리스너는 설정 '브라우저'를 숨긴다. 루프백은 publishShellHome 이 managingShellProven 을
      // 세우기 전(isNativeBrowserWrite 가 아직 거짓)에도 같은 출처면 제안 설정을 읽고 쓴다.
      if (!isLoopbackListener(req)) { writeJson(res, 403, { error: "browser_viewer_read_only" }); return true; }
      if (req.method === "GET") {
        if (!isSameOriginConsoleRead(req) && !isExactConsoleOrigin(req) && !isManagingDesktopProcess(req)) { writeJson(res, 403, { error: "unauthorized" }); return true; }
        writeJson(res, 200, deps.suggestionSettings?.read() ?? DEFAULT_BROWSER_SUGGESTION_SETTINGS);
        return true;
      }
      if (req.method !== "POST") { writeJson(res, 405, { error: "method_not_allowed" }); return true; }
      if (!isExactConsoleOrigin(req) && !isManagingDesktopProcess(req)) { writeJson(res, 403, { error: "unauthorized" }); return true; }
      const body = await readJsonBody<Record<string, unknown>>(req, 4096);
      if (!body || typeof body.enabled !== "boolean") { writeJson(res, 400, { error: "invalid_request" }); return true; }
      if (!deps.suggestionSettings) { writeJson(res, 503, { error: "settings_unavailable" }); return true; }
      // 켜기·끄기·안내 닫기 모두 사람의 명시적 선택이다. 프로필 등 다른 설정은 저장 포트가 보존한다.
      const settings = { enabled: body.enabled, prompted: true };
      deps.suggestionSettings.write(settings);
      writeJson(res, 200, settings);
      return true;
    }

    async function servePasswords(req: IncomingMessage, res: ServerResponse, pathname: string): Promise<boolean> {
      res.setHeader("Cache-Control", "no-store");
      // 비밀번호는 루프백의 관리 Desktop 만 다룬다. Chromium 은 같은 출처 GET 에 Origin 을 싣지 않으므로
      // 읽기는 Sec-Fetch-Site 로 보고, 쓰기만 Origin 또는 관리 프로세스 증명을 요구한다.
      const read = req.method === "GET" || req.method === "HEAD";
      const trusted = read ? isSameOriginConsoleRead(req) || isManagingDesktopProcess(req) : isExactConsoleOrigin(req) || isManagingDesktopProcess(req);
      if (!isLoopbackListener(req) || !isNativeBrowserWrite(req) || !trusted) {
        writeJson(res, 403, { error: !isLoopbackListener(req) || !isNativeBrowserWrite(req) ? "browser_viewer_read_only" : "unauthorized" });
        return true;
      }
      const route = browserPasswordRoute(pathname);
      if (!route) { writeJson(res, 404, { error: "not_found" }); return true; }
      try {
        if (route === "favicon") {
          if (req.method !== "GET") { writeJson(res, 405, { error: "method_not_allowed" }); return true; }
          const origin = browserPasswordOrigin(readUrl(req).searchParams.get("origin"));
          if (!origin) { writeJson(res, 400, { error: "invalid_request" }); return true; }
          const vault = await browserService.browserPasswords({ action: "state" });
          const known = vault.kind === "state" && vault.body.entries.some((entry) => entry.origin === origin);
          if (!known) { writeJson(res, 404, { error: "not_found" }); return true; }
          const icon = await browserService.originFavicon(BROWSER_GLOBAL_ID, origin, true).catch(() => null);
          if (!icon) { writeJson(res, 404, { error: "not_found" }); return true; }
          res.writeHead(200, { ...withSecurityHeaders({ "Content-Type": icon.type, "Cache-Control": "no-store", "Content-Length": String(icon.body.byteLength) }), "Content-Security-Policy": "default-src 'none'; sandbox" });
          res.end(icon.body);
          return true;
        }
        if (route === "list" || (route === "settings" && req.method === "GET") || (route === "never-save" && req.method === "GET")) {
          if (req.method !== "GET") { writeJson(res, 405, { error: "method_not_allowed" }); return true; }
          const result = await browserService.browserPasswords({ action: "state" });
          if (result.kind !== "state") { writeJson(res, 500, { error: "browser_request_failed", message: "The password vault request failed." }); return true; }
          if (route === "settings") writeJson(res, 200, { available: result.body.available, reason: result.body.reason, offerToSave: result.body.offerToSave, osAuthSupported: result.body.osAuthSupported });
          else if (route === "never-save") writeJson(res, 200, { neverSaveOrigins: result.body.neverSaveOrigins });
          else writeJson(res, 200, result.body);
          return true;
        }
        if (route === "settings") {
          if (req.method !== "POST") { writeJson(res, 405, { error: "method_not_allowed" }); return true; }
          const body = await readJsonBody<Record<string, unknown>>(req, 4096);
          if (!body || typeof body.enabled !== "boolean") { writeJson(res, 400, { error: "invalid_request" }); return true; }
          const result = await browserService.browserPasswords({ action: "set-offer-to-save", enabled: body.enabled });
          if (result.kind !== "offer") { writeJson(res, 500, { error: "browser_request_failed", message: "The password vault request failed." }); return true; }
          writeJson(res, 200, result.body);
          return true;
        }
        if (route === "never-save") {
          if (req.method !== "POST" && req.method !== "DELETE") { writeJson(res, 405, { error: "method_not_allowed" }); return true; }
          const body = await readJsonBody<Record<string, unknown>>(req, 4096);
          const origin = browserPasswordOrigin(body?.origin);
          if (!origin) { writeJson(res, 400, { error: "invalid_request" }); return true; }
          const result = await browserService.browserPasswords({ action: req.method === "POST" ? "add-never-save" : "remove-never-save", origin });
          if (result.kind !== "never") { writeJson(res, 500, { error: "browser_request_failed", message: "The password vault request failed." }); return true; }
          writeJson(res, 200, result.body);
          return true;
        }
        if (req.method !== "POST") { writeJson(res, 405, { error: "method_not_allowed" }); return true; }
        const body = await readJsonBody<Record<string, unknown>>(req, 16 * 1024);
        if (!body) { writeJson(res, 400, { error: "invalid_request" }); return true; }
        const command = passwordCommand(route, body);
        if (!command) { writeJson(res, 400, { error: "invalid_request" }); return true; }
        const result = await browserService.browserPasswords(command);
        if (result.kind === "state" || result.kind === "offer" || result.kind === "never") { writeJson(res, 500, { error: "browser_request_failed", message: "The password vault request failed." }); return true; }
        writeJson(res, 200, result.body);
        return true;
      } catch (error) {
        const mapped = browserPasswordHttpError(error);
        writeJson(res, mapped.status, mapped.body);
        return true;
      }
    }

    async function serveViewer(req: IncomingMessage, res: ServerResponse, pathname: string): Promise<boolean> {
      const admission = viewerFrameRead(req);
      if (admission !== "ok") { writeJson(res, admission === "unauthorized" ? 401 : 403, { error: admission === "unauthorized" ? "unauthorized" : "forbidden" }); return true; }
      const params = readUrl(req).searchParams;
      const tabId = params.get("tabId") ?? "";
      if (!/^[A-Za-z0-9._:-]{1,128}$/u.test(tabId)) { writeJson(res, 400, { error: "invalid_request" }); return true; }
      if (req.method === "POST" && pathname === VIEWER_UNWATCH_PATH) {
        const viewId = browserService.viewIdOfTab(BROWSER_GLOBAL_ID, tabId);
        if (viewId) desktopEngine.releaseWatchLease(viewId);
        res.writeHead(204, withSecurityHeaders({ "Cache-Control": "no-store" }));
        res.end();
        return true;
      }
      if (req.method !== "GET" || pathname !== VIEWER_FRAME_PATH) { writeJson(res, 405, { error: "method_not_allowed" }); return true; }
      const host = executionHost();
      if (host.status !== "connected") { writeJson(res, 409, { error: "browser_unavailable", executionHost: host }); return true; }
      const viewId = browserService.viewIdOfTab(BROWSER_GLOBAL_ID, tabId);
      if (!viewId) { writeJson(res, 404, { error: "tab_not_found" }); return true; }
      const afterSeq = Number(params.get("afterSeq") ?? "0");
      const requestedWait = params.has("waitMs") ? Number(params.get("waitMs")) : DEFAULT_FRAME_WAIT_MS;
      const waitMs = Number.isFinite(requestedWait) ? Math.min(MAX_FRAME_WAIT_MS, Math.max(0, requestedWait)) : DEFAULT_FRAME_WAIT_MS;
      const quality = viewerCaptureQualityOf(params.get(DESKTOP_BROWSER_VIEWER_QUALITY_PARAM));
      const release = desktopEngine.acquireWatch(viewId, quality ? { quality } : {});
      const abort = new AbortController();
      let settled = false;
      const finish = (lease: boolean) => { if (settled) return; settled = true; release(lease); };
      const onClose = () => { if (!res.writableEnded) { abort.abort(); finish(false); } };
      res.on("close", onClose);
      try {
        const frame = await desktopEngine.waitForFrame(viewId, Number.isFinite(afterSeq) ? afterSeq : 0, waitMs, abort.signal);
        if (res.writableEnded || res.destroyed) { finish(false); return true; }
        res.writeHead(200, withSecurityHeaders({
          "Content-Type": "image/jpeg",
          "Cache-Control": "no-store",
          "Content-Length": String(frame.bytes.length),
          [DESKTOP_BROWSER_FRAME_SEQ_HEADER]: String(frame.seq),
          [DESKTOP_BROWSER_FRAME_WIDTH_HEADER]: String(frame.width),
          [DESKTOP_BROWSER_FRAME_HEIGHT_HEADER]: String(frame.height),
          [DESKTOP_BROWSER_FRAME_AT_HEADER]: String(frame.at),
        }));
        res.end(frame.bytes);
        finish(true);
      } catch (error) {
        if (res.writableEnded || res.destroyed) { finish(false); return true; }
        if (error instanceof ViewerFrameTimeoutError || abort.signal.aborted) {
          if (abort.signal.aborted) { finish(false); return true; }
          res.writeHead(204, withSecurityHeaders({ "Cache-Control": "no-store" }));
          res.end();
          finish(true);
          return true;
        }
        if (error instanceof ViewerFrameClosedError) { writeJson(res, 404, { error: "tab_not_found" }); finish(false); return true; }
        if (error instanceof ViewerFrameDisconnectedError) { writeJson(res, 409, { error: "browser_unavailable", executionHost: executionHost() }); finish(false); return true; }
        writeJson(res, 500, { error: "browser_request_failed" });
        finish(false);
      } finally {
        res.off("close", onClose);
      }
      return true;
    }
  };
}

function browserPasswordRoute(pathname: string): "list" | "favicon" | "reveal" | "copy" | "save" | "update" | "delete" | "settings" | "never-save" | null {
  const root = "/api/v1/browser/passwords";
  if (pathname === root) return "list";
  if (!pathname.startsWith(`${root}/`)) return null;
  const rest = pathname.slice(root.length + 1);
  if (rest === "favicon" || rest === "reveal" || rest === "copy" || rest === "save" || rest === "update" || rest === "delete" || rest === "settings" || rest === "never-save") return rest;
  return null;
}

function passwordCommand(route: "reveal" | "copy" | "save" | "update" | "delete", body: Record<string, unknown>): BrowserPasswordShellCommand | null {
  if (route === "reveal" || route === "copy" || route === "delete") {
    const id = browserPasswordId(body.id);
    return id ? { action: route, id } : null;
  }
  if (route === "save") {
    const origin = browserPasswordOrigin(body.origin);
    const username = browserPasswordUsername(body.username);
    const password = browserPasswordSecret(body.password);
    if (!origin || username === null || password === null) return null;
    return { action: "save", origin, username, password };
  }
  const id = browserPasswordId(body.id);
  const username = browserPasswordUsername(body.username);
  if (!id || username === null) return null;
  const command: { action: "update"; id: string; username: string; origin?: string; password?: string } = { action: "update", id, username };
  if (body.origin !== undefined) {
    const origin = browserPasswordOrigin(body.origin);
    if (!origin) return null;
    command.origin = origin;
  }
  if (body.password !== undefined) {
    const password = browserPasswordSecret(body.password);
    if (!password) return null;
    command.password = password;
  }
  return command;
}

/** 원격 조작이 열 수 있는 전역·objective 동작. 제안 설정·비밀번호 금고·가져오기는 여기 없다. */
const REMOTE_GLOBAL_BROWSER_PATHS = new Set(["/api/v1/browser/suggest", "/api/v1/browser/default-profile"]);
const REMOTE_BROWSER_CONTROL_ACTIONS = new Set(["navigate", "tabs", "control", "viewport", "inspect", "screenshot", "history", "profile", "clear-profile", "input", "select-popup", "permission", "password-action", "file-chooser"]);

function admitsBrowserWrite(native: boolean, remote: boolean, action: string | null): boolean {
  if (native) return true;
  return remote && action !== null && REMOTE_BROWSER_CONTROL_ACTIONS.has(action);
}

function isHumanRead(method: string, pathname: string, action: string | null): boolean {
  if (method === "GET" && (pathname === "/api/v1/browser" || pathname === VIEWER_FRAME_PATH || pathname === DESKTOP_BROWSER_VIEWER_STREAM_PATH)) return true;
  if (method === "POST" && pathname === VIEWER_UNWATCH_PATH) return true;
  return method === "GET" && (action === "state" || action === "favicon");
}
