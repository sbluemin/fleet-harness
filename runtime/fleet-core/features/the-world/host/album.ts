import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import {
  WORLD_ALBUM_LIMIT, WORLD_ALBUM_PATH, WORLD_PHOTO_MISSIONS,
  type WorldAlbum, type WorldAlbumAction,
} from "@fleet-console/protocol/features/the-world/shared/world-state-contract";
import type { RouteHandler } from "@fleet-console/infra/http/routing";
import { assertContainedDir, readContainedJsonRecord, writeFileAtomicContained } from "./state-store.js";
import type { TheWorldFeatureDeps } from "./index.js";

const id = z.uuid();
const place = z.string().trim().max(96);
const missions = z.array(z.enum(WORLD_PHOTO_MISSIONS)).max(WORLD_PHOTO_MISSIONS.length);
const photo = z.object({ id, place, missions, at: z.number().int().nonnegative() });
const indexSchema = z.object({
  photos: z.array(photo).max(WORLD_ALBUM_LIMIT), exhibited: id.nullable(), completed: missions,
});
const jpeg = z.string().max(980_000).regex(/^data:image\/jpeg;base64,\/9j\/[A-Za-z0-9+/]+=*$/);
const actionSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("save"), jpeg, place, missions }).strict(),
  z.object({ kind: z.literal("hang"), id: id.nullable() }).strict(),
  z.object({ kind: z.literal("remove"), id }).strict(),
]);

// 사진 파일은 호스트가 만든 이름만 쓴다. 전역 상태 방송에는 싣지 않는다.
export interface AlbumPaths {
  readonly index: string;
  readonly photo: (id: string) => string;
}

export function albumRoute(deps: TheWorldFeatureDeps, paths: AlbumPaths): RouteHandler {
  const { index, photo: file } = paths;
  const dir = path.dirname(index);
  const root = path.dirname(dir);
  function read(): WorldAlbum {
    assertContainedDir(root, dir, index);
    if (!fs.existsSync(index)) return { photos: [], exhibited: null, completed: [] };
    return indexSchema.parse(readContainedJsonRecord(root, dir, index));
  }
  function write(album: WorldAlbum) {
    writeFileAtomicContained(root, index, JSON.stringify(album));
    return album;
  }
  function update(album: WorldAlbum, action: WorldAlbumAction) {
    if (action.kind === "save") {
      if (album.photos.length >= WORLD_ALBUM_LIMIT) return null;
      const entry = { id: randomUUID(), place: action.place, at: Date.now(), missions: action.missions };
      const target = file(entry.id);
      writeFileAtomicContained(root, target, JSON.stringify({ jpeg: action.jpeg }));
      try {
        return write({ ...album, photos: [entry, ...album.photos],
          completed: [...new Set([...album.completed, ...entry.missions])] });
      } catch (error) {
        fs.unlinkSync(target);
        throw error;
      }
    }
    if (action.id !== null && !album.photos.some(p => p.id === action.id)) return null;
    if (action.kind === "hang") return write({ ...album, exhibited: action.id });
    const target = file(action.id);
    assertContainedDir(root, dir, target);
    const next = write({ ...album, photos: album.photos.filter(p => p.id !== action.id),
      exhibited: album.exhibited === action.id ? null : album.exhibited });
    fs.rmSync(target, { force: true });
    return next;
  }
  return async ({ req, res, pathname }) => {
    if (pathname !== WORLD_ALBUM_PATH) return false;
    const send = (code: number, data: unknown) => { deps.http.writeJson(res, code, data); return true; };
    if (!deps.security.isTerminalAuthorized(req)) return send(401, { error: "unauthorized" });
    if (req.method !== "GET" && req.method !== "POST" && req.method !== "DELETE") return send(405, { error: "method_not_allowed" });
    const input = req.method !== "GET" ? actionSchema.safeParse(await deps.http.readJsonBody(req)) : null;
    if (input && (!input.success || (input.data.kind === "remove") !== (req.method === "DELETE"))) {
      return send(400, { error: "invalid_request" });
    }
    try {
      // 요청 본문을 다 받은 뒤 읽기부터 교체까지 다른 요청에 양보하지 않는다.
      const album = read();
      if (input) {
        const next = update(album, input.data);
        return next ? send(200, next) : send(409, album);
      }
      const key = new URL(req.url ?? "", "http://localhost").searchParams.get("id");
      if (key === null) return send(200, album);
      if (album.photos.some(p => p.id === key)) {
        const stored = readContainedJsonRecord(root, dir, file(key));
        if (stored && jpeg.safeParse(stored.jpeg).success) return send(200, { jpeg: stored.jpeg });
      }
      return send(404, { error: "unknown_photo" });
    } catch {
      return send(500, { error: "album_unavailable" });
    }
  };
}
