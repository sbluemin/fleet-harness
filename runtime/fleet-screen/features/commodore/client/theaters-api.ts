import type { CommodoreTranscriptEntry } from "@fleet-console/protocol/features/commodore/shared/contracts/types";
import { issueTheaterFolderGrant } from "../../../core/client/src/integration/api.js";
import { getActiveServer, requestServer } from "../../../core/client/src/runtime/server-bucket.js";
import type { ServerStore } from "../../../core/client/src/runtime/server-store.js";
import type { CommodoreDeletePreview, CommodoreDeleteResult } from "@fleet-console/protocol/features/commodore/shared/contracts/deletion";
import type { CommodoreSidebarCommand } from "@fleet-console/protocol/features/commodore/shared/contracts/sidebar-layout";
import type { CommodoreSidebarResponse } from "@fleet-console/protocol/features/commodore/shared/contracts/theaters";
export const updateCommodoreSidebar = (input: CommodoreSidebarCommand, targetStore?: ServerStore | null): Promise<CommodoreSidebarResponse> => post("/api/v1/commodore/sidebar", input, undefined, targetStore);
import { COMMODORE_ROUTES, type CommodoreCreateInput, type CommodoreCreateResponse, type CommodoreListResponse, type CommodoreOrderInput, type CommodoreOrderResponse, type CommodoreTheaterAddInput, type CommodoreTheaterInput, type CommodoreTheaterResponse, type CommodoreWorldInput, type CommodoreWorldResponse } from "@fleet-console/protocol/features/commodore/shared/contracts/theaters";

async function post<T>(route: string, body: unknown, signal?: AbortSignal, targetStore?: ServerStore | null): Promise<T> {
  const response = await requestServer(route, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal }, targetStore);
  const result = await response.json();
  if (!response.ok) throw Object.assign(new Error(result?.error ?? "commodore_failed"), { status: response.status });
  return result as T;
}
export const previewCommodoreDeletion = (input: { readonly commodoreId: string; readonly language: "en" | "ko" }, signal?: AbortSignal, targetStore?: ServerStore | null): Promise<CommodoreDeletePreview> => post("/api/v1/commodore/delete-preview", input, signal, targetStore);
export const deleteCommodore = (input: { readonly commodoreId: string; readonly language: "en" | "ko"; readonly alias: string; readonly confirm: true }, targetStore?: ServerStore | null): Promise<CommodoreDeleteResult> => post("/api/v1/commodore/delete", input, undefined, targetStore);
export const fetchCommodores = (signal?: AbortSignal, targetStore?: ServerStore | null): Promise<CommodoreListResponse> => post(COMMODORE_ROUTES.list, {}, signal, targetStore);
export const createCommodore = (input: CommodoreCreateInput, signal?: AbortSignal, targetStore?: ServerStore | null): Promise<CommodoreCreateResponse> => post(COMMODORE_ROUTES.create, input, signal, targetStore);
export const addCommodoreTheater = (input: CommodoreTheaterAddInput, signal?: AbortSignal, targetStore?: ServerStore | null): Promise<CommodoreTheaterResponse & { readonly theaterId: string }> => post(COMMODORE_ROUTES.addTheater, input, signal, targetStore);
export async function addCommodoreTheaterFromPath(commodoreId: string, path: string, targetStore?: ServerStore | null): Promise<string> {
  const originStore = targetStore ?? getActiveServer();
  const folderGrantId = await issueTheaterFolderGrant(path, undefined, originStore);
  return (await addCommodoreTheater({ commodoreId, folderGrantId, claudeTrustConsent: true }, undefined, originStore)).theaterId;
}
export const removeCommodoreTheater = (input: CommodoreTheaterInput, signal?: AbortSignal, targetStore?: ServerStore | null): Promise<CommodoreTheaterResponse> => post(COMMODORE_ROUTES.removeTheater, input, signal, targetStore);
export const saveCommodoreOrder = (input: CommodoreOrderInput, signal?: AbortSignal, targetStore?: ServerStore | null): Promise<CommodoreOrderResponse> => post(COMMODORE_ROUTES.order, input, signal, targetStore);
export const saveCommodoreWorld = (input: CommodoreWorldInput, signal?: AbortSignal, targetStore?: ServerStore | null): Promise<CommodoreWorldResponse> => post(COMMODORE_ROUTES.world, input, signal, targetStore);

export function fetchReplyPage(commodoreId: string, before: number | undefined, signal: AbortSignal, server: ServerStore | null) {
  return post<{ entries: readonly CommodoreTranscriptEntry[]; hasMore: boolean }>(
    "/api/v1/commodore/transcript", { commodoreId, limit: 200, before }, signal, server,
  );
}
