import { useCallback, useSyncExternalStore } from "react";

import { createServerBucket, getActiveServer } from "../../../../../core/client/src/runtime/server-bucket.js";
import type { ServerStore } from "../../../../../core/client/src/runtime/server-store.js";

import type { ClientTheaterInboxCapability, TheaterInboxAddress, TheaterInboxFocusRequest, TheaterInboxOpenRequest, TheaterInboxSnapshot } from "../../../shared/theater-inbox.js";

/**
 * Theater Inbox 의 열린 상태 — Theater 하나, 주소 하나, 닫힐 때 포커스를 돌려줄 입구 하나.
 *
 * 시트는 활성 Theater 를 따라가지 않는다. 연 Theater 를 고정하고, 다른 Theater 의 입구가 열면 그 Theater 로 바뀐다.
 * 입구(사이드바 줄·메뉴)에서 연 경우만 opener 를 바꾸고, 시트 안 이동은 처음 입구를 지킨다.
 *
 * 데스크톱에서는 오른쪽 패널 탭 자리를 차지하므로 서버별 `ServerStore.retain("commodore:theater-inbox")`에 보존하되,
 * 서버 전환 시 포커스 강탈·분리된 DOM 참조를 막기 위해 `focusRequest`와 `!isConnected` 상태의 `opener`는 걷는다.
 */
export const THEATER_INBOX_RETAIN_KEY = "commodore:theater-inbox";

export interface TheaterInboxOpenState extends TheaterInboxSnapshot {
  readonly opener: HTMLElement | null;
  readonly focusRequest: TheaterInboxFocusRequest | null;
}

export interface TheaterInboxReturnCallback {
  readonly theaterId: string;
  readonly pageId: string;
  readonly onReturn: () => void;
}

interface TheaterInboxBucket {
  readonly server: ServerStore | null;
  state: TheaterInboxOpenState | null;
  snapshot: TheaterInboxSnapshot | null;
  focusNonce: number;
  returnCallback: TheaterInboxReturnCallback | null;
}

function createBucket(server: ServerStore | null): TheaterInboxBucket {
  return {
    server,
    state: null,
    snapshot: null,
    focusNonce: 0,
    returnCallback: null,
  };
}

function disposeBucket(bucket: TheaterInboxBucket): void {
  bucket.state = null;
  bucket.snapshot = null;
  bucket.returnCallback = null;
}

const theaterInboxBucket = createServerBucket<TheaterInboxBucket>({
  key: THEATER_INBOX_RETAIN_KEY,
  create: createBucket,
  dispose: disposeBucket,
});
const listeners = new Set<() => void>();

function resolveBucket(target?: ServerStore | null): TheaterInboxBucket {
  return theaterInboxBucket.current(target);
}

function emit(): void {
  for (const listener of [...listeners]) listener();
}

function sanitizeBucketForSwitch(bucket: TheaterInboxBucket): void {
  bucket.returnCallback = null;
  const current = bucket.state;
  if (!current) return;
  const nextOpener = current.opener && current.opener.isConnected ? current.opener : null;
  if (current.focusRequest === null && current.opener === nextOpener) return;
  bucket.state = {
    ...current,
    opener: nextOpener,
    focusRequest: null,
  };
}

theaterInboxBucket.subscribeActive((nextStore, reason, previousStore) => {
  if (reason === "initial" || previousStore === nextStore) return;
  if (previousStore !== null) {
    const previousBucket = theaterInboxBucket.peek(previousStore);
    if (previousBucket) sanitizeBucketForSwitch(previousBucket);
  }
  if (nextStore !== null) {
    const nextBucket = theaterInboxBucket.peek(nextStore);
    if (nextBucket) sanitizeBucketForSwitch(nextBucket);
  }
  emit();
});

function sameAddress(left: TheaterInboxAddress, right: TheaterInboxAddress): boolean {
  return left.sectionId === right.sectionId && left.pageId === right.pageId;
}

/** 다른 Theater의 도구로 착지할 때 문맥만 세운다 — Inbox 칸으로 포커스를 옮기지는 않는다. */
export function setTheaterInboxContext(context: TheaterInboxSnapshot, targetServer?: ServerStore | null): void {
  const bucket = resolveBucket(targetServer);
  bucket.state = { ...context, opener: null, focusRequest: null };
  bucket.snapshot = context;
  if (bucket.server === getActiveServer()) emit();
}

export function openTheaterInbox(request: TheaterInboxOpenRequest, targetServer?: ServerStore | null): void {
  const bucket = resolveBucket(targetServer);
  const address = { sectionId: request.sectionId, pageId: request.pageId };
  const focusRequest = { nonce: ++bucket.focusNonce, kind: request.focus ?? "default" } as const;
  const opener = request.returnFocus !== undefined ? request.returnFocus : bucket.state?.opener ?? null;
  const theaterChanged = bucket.state?.theaterId !== request.theaterId;
  bucket.state = { theaterId: request.theaterId, address, opener, focusRequest };
  if (theaterChanged || !bucket.snapshot || !sameAddress(bucket.snapshot.address, address)) {
    bucket.snapshot = { theaterId: request.theaterId, address };
  }
  if (bucket.server === getActiveServer()) emit();
}

/** 시트 안 목록에서 칸을 고른다 — 주소만 바꾸고 포커스 요청은 그대로 둔다(포커스는 목록에 남는다). */
export function selectTheaterInboxPage(address: TheaterInboxAddress, targetServer?: ServerStore | null): void {
  const bucket = resolveBucket(targetServer);
  if (!bucket.state || sameAddress(bucket.state.address, address)) return;
  bucket.state = { ...bucket.state, address, focusRequest: null };
  bucket.snapshot = { theaterId: bucket.state.theaterId, address };
  if (bucket.server === getActiveServer()) emit();
}

export function closeTheaterInbox(targetServer?: ServerStore | null): void {
  const bucket = resolveBucket(targetServer);
  if (!bucket.state) return;
  bucket.state = null;
  bucket.snapshot = null;
  if (bucket.server === getActiveServer()) emit();
}

export function readTheaterInbox(targetServer?: ServerStore | null): TheaterInboxSnapshot | null {
  return resolveBucket(targetServer).snapshot;
}

export function readTheaterInboxState(targetServer?: ServerStore | null): TheaterInboxOpenState | null {
  return resolveBucket(targetServer).state;
}

export function subscribeTheaterInbox(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function useTheaterInboxState(): TheaterInboxOpenState | null {
  const bucket = theaterInboxBucket.useActive();
  const getSnapshot = useCallback(
    () => bucket.state,
    [bucket],
  );
  return useSyncExternalStore(subscribeTheaterInbox, getSnapshot, getSnapshot);
}

/** 더 월드 등 외부 입구에서 인박스 칸(루틴·설정)을 열었을 때 닫기 시 원래 입구로 복귀할 1회성 훅을 등록한다. */
export function setTheaterInboxReturnCallback(
  callback: TheaterInboxReturnCallback | null,
  targetServer?: ServerStore | null,
): void {
  resolveBucket(targetServer).returnCallback = callback;
}

/** 등록된 복귀 훅을 소비해 실행한다. `pageId`를 주면 일치할 때만 소비한다(시트 내부 탭 이동 중에는 유지). */
export function consumeTheaterInboxReturnCallback(
  pageId?: string,
  targetServer?: ServerStore | null,
): boolean {
  const bucket = resolveBucket(targetServer);
  const current = bucket.returnCallback;
  if (!current) return false;
  if (pageId !== undefined && current.pageId !== pageId) return false;
  bucket.returnCallback = null;
  current.onReturn();
  return true;
}

export function clearTheaterInboxReturnCallback(targetServer?: ServerStore | null): void {
  resolveBucket(targetServer).returnCallback = null;
}

/** 플러그인과 호스트가 같은 시트를 쓰는 유일한 길. 모듈 상태를 플러그인 번들에 내보내지 않고 이 함수 객체로 주입한다. */
export const theaterInboxCapability: ClientTheaterInboxCapability = {
  open: (request) => openTheaterInbox(request),
  close: () => closeTheaterInbox(),
  read: () => readTheaterInbox(),
  subscribe: subscribeTheaterInbox,
};
