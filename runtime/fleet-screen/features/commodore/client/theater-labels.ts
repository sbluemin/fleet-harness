import type { ServerStore } from "../../../core/client/src/runtime/server-store.js";
import { readCommodoreList, readFleetCommodores } from "./commodore-list.js";

/** 폴더 이름 — 경로 문자열에서 마지막 칸만 떼어낸다. 브라우저에는 node:path가 없다. */
export function theaterFolderName(path: string | null | undefined): string | null {
  if (!path) return null;
  const base = path.split(/[\\/]/).filter(Boolean).pop() ?? "";
  return base || null;
}

/**
 * 화면에 보여줄 Theater 이름. 소유 사령관 row의 라벨을 먼저 읽고, 없으면 폴더
 * 이름(cwd 끝칸), 그래도 없으면 id 그대로 둔다.
 */
export function theaterLabelOf(commodoreId: string | null | undefined, theaterId: string | null | undefined, folderName?: string | null, server?: ServerStore | null): string {
  return theaterLabelOrNull(commodoreId, theaterId, server) ?? folderName ?? theaterId ?? "Unknown";
}

/** 사령관 목록에서 찾은 라벨. 없으면 null이다. `server`를 주면 그 머신에서만 찾는다. */
export function theaterLabelOrNull(commodoreId: string | null | undefined, theaterId: string | null | undefined, server?: ServerStore | null): string | null {
  if (!theaterId) return null;
  const rows = server === undefined ? readFleetCommodores() : readCommodoreList(server);
  const scopes = commodoreId ? rows.filter((row) => row.commodoreId === commodoreId) : rows;
  return scopes.flatMap((row) => row.theaters).find((theater) => theater.status === "available" && theater.theaterId === theaterId)?.label
    ?? scopes.flatMap((row) => row.theaters).find((theater) => theater.theaterId === theaterId)?.label
    ?? null;
}

/**
 * HTTP 요청에 붙이는 소유자 표식. 호출 문맥이 아는 사령관만 싣는다 — 모르면
 * 생략하고, 목록을 뒤져 추론하지 않는다. 같은 폴더를 여러 사령관이 나누면
 * 주인은 문맥이 정한다.
 */
export function theaterOwnerParam(commodoreId?: string | null): { readonly commodoreId: string } | Record<string, never> {
  return commodoreId ? { commodoreId } : {};
}

/**
 * 어느 사령관이든 지금 그 폴더를 가지고 있는가. 같은 폴더를 여러 사령관이 나눠도 참이다 — 주인 하나를 고르지 않는다.
 * 사령관 UUID 자체가 들어와도(사령관 세션 목록이 여는 목적지 등) 그 사령관의 문맥이므로 참이다.
 */
export function isKnownTheater(theaterId: string): boolean {
  return readFleetCommodores().some((row) => row.commodoreId === theaterId || row.theaters.some((theater) => theater.status === "available" && theater.theaterId === theaterId));
}
