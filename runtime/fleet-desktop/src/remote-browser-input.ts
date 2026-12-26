import { contentRect, type ContentAlign, type CssSize, type ViewportBox } from "../bridge/remote-browser-input.js";

export {
  contentRect,
  createRemoteInputSender,
  formatRemoteChord,
  isComposingKey,
  matchesConsoleShortcut,
  toRemoteKeyEvent,
  toRemoteModifiers,
  toRemoteMouseEvent,
  type ChordInput,
  type ContentAlign,
  type CssSize,
  type DomKeySnapshot,
  type RemoteInputSender,
  type RemoteInputSenderOptions,
  type RemoteInputTransport,
  type ViewportBox,
} from "../bridge/remote-browser-input.js";

/**
 * 스테이지 요소 위의 포인터를 실행 측 뷰포트 CSS px(0..cssWidth, 0..cssHeight)로 옮긴다.
 * 레터박스(여백)에 떨어지면 가장 가까운 콘텐츠 가장자리로 붙인다 — 실행 측에 좌표가
 * 콘텐츠 밖으로 나가면 Chromium 이 그 입력을 버리거나 엉뚱한 곳에 닿는다.
 */
export function toViewportPoint(
  clientX: number,
  clientY: number,
  box: ViewportBox,
  css: CssSize,
  align: ContentAlign = { x: "center", y: "center" },
): { x: number; y: number } {
  const content = contentRect(box, css, align);
  if (!(content.width > 0 && content.height > 0)) return { x: 0, y: 0 };
  const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value));
  return {
    x: clamp(clientX - content.x, 0, content.width) / content.width * css.width,
    y: clamp(clientY - content.y, 0, content.height) / content.height * css.height,
  };
}
