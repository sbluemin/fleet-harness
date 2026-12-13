import { isDesktopRecordCommand, type DesktopRecordCommand } from "./record.js";

/**
 * 관리 Desktop 브라우저 뷰의 짧은 UI 녹화 명령(`Fleet.browserRecord`).
 * 대상 식별(`viewId`)은 브라우저 전용 래퍼에만 두고, 공통 녹화 명령(`DesktopRecordCommand`)·응답(`DesktopRecordReply`)은
 * `record.ts`의 계약을 그대로 따른다.
 */
export const DESKTOP_BROWSER_RECORD = "Fleet.browserRecord";
/** 셸이 SSE 구독 시 `Fleet.browserRecord` 지원을 알리는 capability 토큰(`x-fleet-browser-capabilities`). */
export const DESKTOP_BROWSER_RECORD_CAPABILITY = "browser-record";

export type DesktopBrowserRecordParams =
  | {
    readonly viewId: string;
    readonly command: Extract<DesktopRecordCommand, { readonly action: "start" }>;
  }
  | {
    readonly viewId?: string;
    readonly command: Extract<DesktopRecordCommand, { readonly action: "stop" | "cancel" }>;
  };

const SAFE_VIEW_ID = /^[A-Za-z0-9._:-]{1,128}$/u;

export function isDesktopBrowserRecordParams(value: unknown): value is DesktopBrowserRecordParams {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (key !== "viewId" && key !== "command") return false;
  }
  if (!isDesktopRecordCommand(record.command)) return false;
  if (record.command.action === "start") {
    return typeof record.viewId === "string" && SAFE_VIEW_ID.test(record.viewId);
  }
  return record.viewId === undefined || (typeof record.viewId === "string" && SAFE_VIEW_ID.test(record.viewId));
}
