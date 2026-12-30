import type { CommodoreTranscriptEntry } from "@fleet-console/protocol/features/commodore/shared/contracts/types";
import { issueTheaterFolderGrant } from "../../../core/client/src/integration/api.js";
import { requestTo } from "../../../core/client/src/runtime/fleet.js";
import type { ServerStore } from "../../../core/client/src/runtime/server-store.js";
import type { CommodoreDeletePreview, CommodoreDeleteResult } from "@fleet-console/protocol/features/commodore/shared/contracts/deletion";
import { COMMODORE_ROUTES, type CommodoreCreateInput, type CommodoreCreateResponse, type CommodoreListResponse, type CommodoreTheaterAddInput, type CommodoreTheaterInput, type CommodoreTheaterResponse, type CommodoreWorldInput, type CommodoreWorldResponse } from "@fleet-console/protocol/features/commodore/shared/contracts/theaters";

async function post<T>(route: string, body: unknown, signal: AbortSignal | undefined, server: ServerStore | null): Promise<T> {
  const response = await requestTo(server, route, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal });
  const result = await response.json();
  if (!response.ok) throw Object.assign(new Error(result?.error ?? "commodore_failed"), { status: response.status });
  return result as T;
}
export const previewCommodoreDeletion = (input: { readonly commodoreId: string; readonly language: "en" | "ko" }, signal: AbortSignal | undefined, server: ServerStore | null): Promise<CommodoreDeletePreview> => post("/api/v1/commodore/delete-preview", input, signal, server);
export const deleteCommodore = (input: { readonly commodoreId: string; readonly language: "en" | "ko"; readonly alias: string; readonly confirm: true }, server: ServerStore | null): Promise<CommodoreDeleteResult> => post("/api/v1/commodore/delete", input, undefined, server);
export const fetchCommodores = (signal: AbortSignal | undefined, server: ServerStore | null): Promise<CommodoreListResponse> => post(COMMODORE_ROUTES.list, {}, signal, server);
export const createCommodore = (input: CommodoreCreateInput, signal: AbortSignal | undefined, server: ServerStore | null): Promise<CommodoreCreateResponse> => post(COMMODORE_ROUTES.create, input, signal, server);
export const addCommodoreTheater = (input: CommodoreTheaterAddInput, signal: AbortSignal | undefined, server: ServerStore | null): Promise<CommodoreTheaterResponse & { readonly theaterId: string }> => post(COMMODORE_ROUTES.addTheater, input, signal, server);
export async function addCommodoreTheaterFromPath(commodoreId: string, path: string, server: ServerStore | null): Promise<string> {
  const folderGrantId = await issueTheaterFolderGrant(path, undefined, server);
  return (await addCommodoreTheater({ commodoreId, folderGrantId, claudeTrustConsent: true }, undefined, server)).theaterId;
}
export const removeCommodoreTheater = (input: CommodoreTheaterInput, signal: AbortSignal | undefined, server: ServerStore | null): Promise<CommodoreTheaterResponse> => post(COMMODORE_ROUTES.removeTheater, input, signal, server);
export const saveCommodoreWorld = (input: CommodoreWorldInput, signal: AbortSignal | undefined, server: ServerStore | null): Promise<CommodoreWorldResponse> => post(COMMODORE_ROUTES.world, input, signal, server);

export function fetchReplyPage(commodoreId: string, before: number | undefined, signal: AbortSignal, server: ServerStore | null) {
  return post<{ entries: readonly CommodoreTranscriptEntry[]; hasMore: boolean }>(
    "/api/v1/commodore/transcript", { commodoreId, limit: 200, before }, signal, server,
  );
}
