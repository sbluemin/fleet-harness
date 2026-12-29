import type http from "node:http";

import { createDurableJsonStore, type DurableJsonStore } from "@fleet-console/infra";
import { applyAvatarWrite, AVATARS_API_PATH, commodoreIdOfAvatarKey, COMPANION_APPEARANCE_INVALIDATED_HEADER, sanitizeAvatarBook, sanitizeAvatarWrite, type MongleLook } from "@fleet-console/protocol/features/commodore/shared/avatars";
import type { ApiCatalogEntry } from "@fleet-console/infra/http/catalog";

/**
 * 몽글 아바타 책 — 키(`theater:<id>`·`objective:<id>`) → 모습. Console 서버가 유일한 writer 다.
 *
 * 처음 배정(`claim`)은 비어 있는 키만 받아 먼저 닿은 쪽을 남기고, 편집(`set`)은 덮어쓰되 처음 뽑힌 베이스(origin)를 지킨다.
 * 손상된 파일이나 항목은 정제기가 버리고, 버려진 키는 다음 표시 때 새로 뽑힌다 — 아바타는 장식이라 잃어도 일이 멈추지 않는다.
 */

interface AvatarStoreData {
  readonly version: 1;
  readonly avatars: Record<string, MongleLook>;
}

export const AVATARS_API_CATALOG: readonly ApiCatalogEntry[] = [
  { method: "GET", path: AVATARS_API_PATH, summary: "Read the stored mongle avatar of each Theater and Objective.", category: "Commodore", gate: "loopback", transport: "http" },
  { method: "PUT", path: AVATARS_API_PATH, summary: "Claim avatars for keys that have none, or set one avatar's base and tone.", category: "Commodore", gate: "origin-write", transport: "http" },
];

function sanitizeAvatarStoreData(value: unknown): AvatarStoreData {
  const record = typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : {};
  const book = typeof record.avatars === "object" && record.avatars !== null && !Array.isArray(record.avatars) ? record.avatars as Record<string, unknown> : {};
  return { version: 1, avatars: record.version === 1 ? sanitizeAvatarBook(book) : {} };
}

export function createAvatarStore(filePath: () => string): DurableJsonStore<AvatarStoreData> {
  return createDurableJsonStore<AvatarStoreData>({
    filePath,
    sanitize: sanitizeAvatarStoreData,
    sensitivity: "sensitive",
  });
}

/** 완전히 지운 사령관·목표·멤버의 얼굴을 걷는다. */
export function forgetAvatars(store: DurableJsonStore<AvatarStoreData>, keys: Iterable<string>): void {
  store.update((current) => {
    const avatars = { ...current.avatars };
    let changed = false;
    for (const key of keys) if (Object.hasOwn(avatars, key)) { delete avatars[key]; changed = true; }
    return changed ? { ...current, avatars } : undefined;
  });
}

/**
 * 주인 없는 얼굴을 정리한다. `living`은 되돌릴 수 있는 것까지 모두 담아야 한다: 보관, 삭제 유예, 시작 전 목표와 그
 * 멤버·세션. 지우면 되돌릴 수 없으므로 주인을 다 읽지 못한 기동은 부르지 않는다. 종류를 모르는 키는 남긴다.
 */
export function pruneAvatars(store: DurableJsonStore<AvatarStoreData>, living: { readonly objectives: ReadonlySet<string>; readonly commodores: ReadonlySet<string> }): void {
  forgetAvatars(store, Object.keys(store.load().avatars).filter((key) => {
    const commodoreId = commodoreIdOfAvatarKey(key);
    if (commodoreId !== null) return !living.commodores.has(commodoreId);
    return key.startsWith("objective:") && !living.objectives.has(key.slice("objective:".length));
  }));
}

/** 편집(`set`)이 저장된 뒤 조립이 듣는 변경 — 이전 모습이 없으면 처음 저장이다. */
export interface AvatarChange {
  readonly key: string;
  readonly before: MongleLook | undefined;
  readonly after: MongleLook;
}

export function createAvatarRouter(deps: {
  readonly canWrite?: (key: string) => boolean;
  /** 저장이 실제로 모습을 바꾼 뒤에 부른다. 실패해도 쓰기는 이미 끝났으므로 응답을 막지 않는다. */
  readonly afterWrite?: (change: AvatarChange) => void;
  /** 사령관 아바타가 claim/set으로 실제로 바뀌었을 때 부른다(브라우저 스페이스 투영 갱신 등). */
  readonly onCommodoreChanged?: () => void;
  readonly store: DurableJsonStore<AvatarStoreData>;
  readonly isAuthorized: (req: http.IncomingMessage) => boolean;
  readonly readJsonBody: <T>(req: http.IncomingMessage) => Promise<T | null>;
  readonly writeJson: (res: http.ServerResponse, status: number, body: unknown) => void;
}) {
  return async ({ req, res, pathname }: { req: http.IncomingMessage; res: http.ServerResponse; pathname: string }): Promise<boolean> => {
    if (pathname !== AVATARS_API_PATH) return false;
    if (req.method === "GET") {
      deps.writeJson(res, 200, { avatars: deps.store.load().avatars });
      return true;
    }
    if (req.method !== "PUT") {
      deps.writeJson(res, 405, { error: "method_not_allowed" });
      return true;
    }
    if (!deps.isAuthorized(req)) {
      deps.writeJson(res, 401, { error: "unauthorized" });
      return true;
    }
    if (!String(req.headers["content-type"] ?? "").toLowerCase().startsWith("application/json")) {
      deps.writeJson(res, 415, { error: "unsupported_media_type" });
      return true;
    }
    const write = sanitizeAvatarWrite(await deps.readJsonBody<unknown>(req));
    if (!write) {
      deps.writeJson(res, 400, { error: "invalid_avatar_write" });
      return true;
    }
    if (write.mode === "set" && deps.canWrite && !deps.canWrite(write.key)) { deps.writeJson(res, 404, { error: "avatar_owner_unavailable" }); return true; }
    const admitted = write.mode === "claim" && deps.canWrite ? { ...write, entries: write.entries.filter((entry) => deps.canWrite!(entry.key)) } : write;
    // 저장소가 실제로 바꾼 것만 알린다 — 값이 같아 쓰지 않은 요청은 알리지 않는다.
    const applied: { wrote?: boolean; commodoreChanged?: boolean; before?: MongleLook } = {};
    const saved = deps.store.update((current) => {
      applied.wrote = false;
      applied.commodoreChanged = false;
      applied.before = undefined;
      const avatars = applyAvatarWrite(current.avatars, admitted);
      if (!avatars) return undefined;
      applied.wrote = true;
      if (admitted.mode === "set") {
        applied.before = current.avatars[admitted.key];
        applied.commodoreChanged = commodoreIdOfAvatarKey(admitted.key) !== null;
      } else {
        applied.commodoreChanged = admitted.entries.some(
          (entry) => commodoreIdOfAvatarKey(entry.key) !== null && !current.avatars[entry.key] && avatars[entry.key] !== undefined,
        );
      }
      return { version: 1, avatars };
    });
    if (applied.wrote && applied.commodoreChanged && typeof res.setHeader === "function") {
      // 지금 Desktop은 쓰지 않는다. 콘솔이 먼저 업데이트된 이전 Desktop의 컴패니언이 이 신호로 사령관을 새로 그린다.
      res.setHeader(COMPANION_APPEARANCE_INVALIDATED_HEADER, "avatars");
    }
    deps.writeJson(res, 200, { avatars: saved.avatars });
    if (applied.wrote && applied.commodoreChanged) {
      try { deps.onCommodoreChanged?.(); } catch { /* 브라우저 스페이스 갱신 알림이 실패해도 저장은 이미 끝났다. */ }
    }
    if (applied.wrote && admitted.mode === "set") {
      const after = saved.avatars[admitted.key];
      if (after) { try { deps.afterWrite?.({ key: admitted.key, before: applied.before, after }); } catch { /* 말투 교체 알림이 실패해도 저장은 이미 끝났다. */ } }
    }
    return true;
  };
}
