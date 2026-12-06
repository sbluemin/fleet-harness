const CONTROL_CHARS_EXCEPT_INPUT_WHITESPACE = /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F\x80-\x9F]/g;

/**
 * 채팅·에이전트 메시지 본문에서 C0/DEL/C1 제어문자를 제거한다.
 * 탭·줄바꿈(\t, \n, \r)과 일반 공백은 원형을 유지하고 트림하지 않는다.
 */
export function sanitizeAgentMessageText(text: string): string {
  return text.replace(CONTROL_CHARS_EXCEPT_INPUT_WHITESPACE, "");
}

/**
 * 런치 프롬프트에서 NUL과 C0/DEL 제어문자를 제거하고 줄바꿈을 LF로 정규화한 뒤 트림한다.
 * 길이 상한(MAX_LAUNCH_PROMPT_CHARS)은 호스트 라우트가 강제하는 계약이다.
 */
export function sanitizeLaunchPrompt(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;

  const normalized = value
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, "");

  const trimmed = normalized.trim();
  return trimmed.length === 0 ? undefined : trimmed;
}
