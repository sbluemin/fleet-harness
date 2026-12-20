import type http from "node:http";
import { z } from "zod";
import { commodoreBrowserSpaceId, DESKTOP_BROWSER_DEFAULT_SPACE_ID } from "@fleet-console/protocol/desktop";
import type { ComputerUseSettingsStatus } from "@fleet-console/protocol/features/computer-use/shared/status";
import type { ComposerToolReference } from "@fleet-console/protocol/features/execution/shared/conversation/references";

export const toolReferenceSchema = z.object({ kind: z.literal("tool"), id: z.enum(["browser", "chrome", "computer"]) }).strict();
export const tabReferenceSchema = z.object({ kind: z.literal("tab"), id: z.string().min(1).max(128) }).strict();

/** 전송 시 읽기 전용으로 판정한다. 탭 조작이나 컴퓨터 사용 허가를 내리는 포트는 없다. */
export interface ComposerTools {
  browserAvailable(): boolean;
  chromeAvailable?(): boolean;
  tab(id: string): { readonly spaceId: string; readonly title: string; readonly documentId?: string } | null;
  computerStatus(req: http.IncomingMessage): Promise<ComputerUseSettingsStatus | null>;
}

/** 컴퓨터 상태는 로컬 설정과 같은 요청 경계에서, 한 번만 읽는다. */
export async function computerReferenceAllowed(tools: ComposerTools | undefined, req: http.IncomingMessage): Promise<boolean> {
  const status = await tools?.computerStatus(req).catch(() => null);
  return !!status && status.enabled && status.supported && status.helperAvailable && status.selfCheckFailed === false
    && (status.host === undefined || status.host === "connected")
    && (status.os === "win32" || status.missingPermissions?.length === 0);
}

/** 비동기 권한 확인 이후 현재 탭을 검증한다. 제목은 표시용이며 모델에게 전달하지 않는다. */
export function toolReferenceTitle(tools: ComposerTools | undefined, commodoreId: string | null, ref: ComposerToolReference & { readonly sourceDocumentId?: string }): string | null {
  if (!tools) return null;
  if (ref.kind === "tool" && ref.id === "computer") return "Fleet Computer";
  if (ref.kind === "tool" && ref.id === "chrome") return tools.chromeAvailable?.() ? "Fleet Chrome" : null;
  if (!tools.browserAvailable()) return null;
  if (ref.kind === "tool") return "Fleet Browser";
  const tab = tools.tab(ref.id);
  const spaceId = commodoreId === null ? DESKTOP_BROWSER_DEFAULT_SPACE_ID : commodoreBrowserSpaceId(commodoreId);
  if (tab?.spaceId !== spaceId) return null;
  if (ref.sourceDocumentId !== undefined && tab.documentId !== ref.sourceDocumentId) return null;
  return tab.title.trim().slice(0, 200) || "Fleet Browser";
}

export function toolReferencePrompt(ref: ComposerToolReference): string {
  return JSON.stringify(ref.kind === "tab" ? { tool: "fleet-browser", tabId: ref.id }
    : { tool: ref.id === "browser" ? "fleet-browser" : ref.id === "chrome" ? "fleet-chrome" : "fleet-computer-use" });
}
