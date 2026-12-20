import { useSyncExternalStore } from "react";

/**
 * 설정 › 실험의 특정 실험 기능 행(더 월드)을 가리키는 작은 신호.
 *
 * 소개 카드의 링크는 카드를 닫고 설정 표면을 연 뒤 해당 행을 두 번 반짝인다.
 * 켜기는 사용자가 토글로 직접 한다. 숨은 교차 계층 조회 없이, 이 명시적 포트로만
 * 전달된다 — 소개 카드(호스트)가 요청하고 실험 섹션(행)이 소비한다.
 */

function createRowHighlightChannel() {
  let token = 0;
  const listeners = new Set<() => void>();
  const emit = (): void => {
    for (const listener of listeners) listener();
  };
  const subscribe = (listener: () => void): (() => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };
  const request = (): void => {
    token += 1;
    emit();
  };
  const take = (): number => {
    const pending = token;
    if (pending !== 0) {
      token = 0;
      emit();
    }
    return pending;
  };
  const useHighlight = (): number => useSyncExternalStore(subscribe, () => token, () => token);
  return { request, take, useHighlight };
}

const theWorldChannel = createRowHighlightChannel();

/** 더 월드 행을 두 번 반짝이라고 요청한다 — 설정 표면이 열리는 앞뒤 어디서든 부를 수 있다. */
export const requestTheWorldRowHighlight = theWorldChannel.request;
/** 대기 중인 더 월드 요청을 꺼내 쓴다 — 같은 토큰을 두 번 쓰지 않으므로 0을 돌려주며 지운다. */
export const takeTheWorldRowHighlight = theWorldChannel.take;
/** 실험 섹션의 더 월드 행이 읽는 요청 토큰 — 0이 아니면 반짝일 차례다. */
export const useTheWorldRowHighlight = theWorldChannel.useHighlight;

const desktopCompanionChannel = createRowHighlightChannel();

/** 데스크톱 컴패니언 행을 두 번 반짝이라고 요청한다 — 설정 표면이 열리는 앞뒤 어디서든 부를 수 있다. */
export const requestDesktopCompanionRowHighlight = desktopCompanionChannel.request;
/** 대기 중인 데스크톱 컴패니언 요청을 꺼내 쓴다 — 같은 토큰을 두 번 쓰지 않으므로 0을 돌려주며 지운다. */
export const takeDesktopCompanionRowHighlight = desktopCompanionChannel.take;
/** 실험 섹션의 데스크톱 컴패니언 행이 읽는 요청 토큰 — 0이 아니면 반짝일 차례다. */
export const useDesktopCompanionRowHighlight = desktopCompanionChannel.useHighlight;

const admiralChannel = createRowHighlightChannel();

/** 제독 행을 두 번 반짝이라고 요청한다 — 설정 표면이 열리는 앞뒤 어디서든 부를 수 있다. */
export const requestAdmiralRowHighlight = admiralChannel.request;
/** 대기 중인 제독 요청을 꺼내 쓴다 — 같은 토큰을 두 번 쓰지 않으므로 0을 돌려주며 지운다. */
export const takeAdmiralRowHighlight = admiralChannel.take;
/** 실험 섹션의 제독 행이 읽는 요청 토큰 — 0이 아니면 반짝일 차례다. */
export const useAdmiralRowHighlight = admiralChannel.useHighlight;
