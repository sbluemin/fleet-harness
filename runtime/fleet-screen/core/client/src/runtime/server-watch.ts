import { getActiveServer } from "./server-bucket.js";
import type { ServerStore } from "./server-store.js";

/**
 * 보고 있지 않아도 실시간으로 받는 서버. 더 월드가 켜져 있는 동안 같은 함대의 머신을 여기에 둔다.
 *
 * 여기에는 「누구를 받는가」만 있다. 스트림을 잇고 처음 읽게 하는 일은 `watchServer`(`objective-records-sse.ts`)가 맡는다.
 */
const watched = new Map<ServerStore, number>();

/** 이 서버의 사건과 응답을 지금 받아 적는가. 화면의 서버이거나 지켜보는 서버다. */
export function isServerLive(server: ServerStore | null): boolean {
  return server === getActiveServer() || (server !== null && watched.has(server));
}

export function isServerWatched(server: ServerStore): boolean {
  return watched.has(server);
}

/** 지금 받는 서버 전부. 화면의 서버가 언제나 맨 앞이다. */
export function liveServers(): readonly (ServerStore | null)[] {
  const active = getActiveServer();
  return [active, ...[...watched.keys()].filter((server) => server !== active)];
}

/** 처음 지켜보기 시작했으면 `true`. */
export function holdWatchedServer(server: ServerStore): boolean {
  const count = watched.get(server) ?? 0;
  watched.set(server, count + 1);
  return count === 0;
}

/** 마지막으로 놓았으면 `true`. */
export function releaseWatchedServer(server: ServerStore): boolean {
  const count = (watched.get(server) ?? 0) - 1;
  if (count > 0) { watched.set(server, count); return false; }
  return watched.delete(server);
}
