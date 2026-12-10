import { Fragment, memo } from "react";

export type InlineMarkdownToken =
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "link"; readonly label: string; readonly href: string };

/**
 * `http:` / `https:` 스킴만 허용하는 안전한 URL 검증기.
 * `javascript:`, `data:`, `vbscript:`, `file:`, 프로토콜 상대 URL(`//...`) 등은 모두 거부한다.
 */
export function sanitizeHttpHref(raw: string): string | null {
  const unwrapped = raw.trim().replace(/^<(.+)>$/, "$1").trim();
  if (!unwrapped) return null;
  if (/[\u0000-\u001F\u007F]/.test(unwrapped)) return null;
  try {
    const parsed = new URL(unwrapped);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }
    return parsed.href;
  } catch {
    return null;
  }
}

// 1) 마크다운 링크: [label](target) — 괄호 1단계 균형 허용, 선형 시간 매칭
// 2) bare URL: http://... 또는 https://...
const INLINE_LINK_PATTERN =
  /\[([^\]\r\n]+)\]\((<[^>\r\n]+>|[^\s()\r\n]+(?:\([^\s()\r\n]*\)[^\s()\r\n]*)*)\)|(https?:\/\/[^\s<>[\]()]+(?:\([^\s<>[\]()]*\)[^\s<>[\]()]*)*)/g;

const TRAILING_PUNCT_RE = /[.,;:!?'"\u3002\uFF0C]+$/;

function pushTextToken(tokens: InlineMarkdownToken[], text: string): void {
  if (!text) return;
  const last = tokens[tokens.length - 1];
  if (last && last.kind === "text") {
    tokens[tokens.length - 1] = { kind: "text", text: last.text + text };
    return;
  }
  tokens.push({ kind: "text", text });
}

/**
 * 인라인 텍스트에서 `[라벨](https://...)` 및 bare `http(s)://...` 링크를 안전하게 토큰화한다.
 * 비허용 스킴(`javascript:`, `data:`, `vbscript:` 등)은 절대 링크화하지 않고 일반 텍스트로 유지한다.
 */
export function parseInlineMarkdownLinks(text: string): readonly InlineMarkdownToken[] {
  if (!text) return [];
  const tokens: InlineMarkdownToken[] = [];
  let cursor = 0;

  INLINE_LINK_PATTERN.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = INLINE_LINK_PATTERN.exec(text)) !== null) {
    const matchStart = match.index;
    const rawMatch = match[0];
    if (matchStart > cursor) {
      pushTextToken(tokens, text.slice(cursor, matchStart));
    }

    const mdLabel = match[1];
    const mdTarget = match[2];
    const bareUrl = match[3];

    if (mdLabel !== undefined && mdTarget !== undefined) {
      const safeHref = sanitizeHttpHref(mdTarget);
      if (safeHref) {
        tokens.push({ kind: "link", label: mdLabel.trim() || safeHref, href: safeHref });
      } else {
        pushTextToken(tokens, rawMatch);
      }
    } else if (bareUrl !== undefined) {
      const trailingMatch = TRAILING_PUNCT_RE.exec(bareUrl);
      const trailing = trailingMatch ? trailingMatch[0] : "";
      const candidate = trailing ? bareUrl.slice(0, -trailing.length) : bareUrl;
      const safeHref = sanitizeHttpHref(candidate);
      if (safeHref) {
        tokens.push({ kind: "link", label: candidate, href: safeHref });
        if (trailing) pushTextToken(tokens, trailing);
      } else {
        pushTextToken(tokens, rawMatch);
      }
    } else {
      pushTextToken(tokens, rawMatch);
    }

    cursor = matchStart + rawMatch.length;
  }

  if (cursor < text.length) {
    pushTextToken(tokens, text.slice(cursor));
  }

  return tokens;
}

/** 텍스트에 안전한 `http`/`https` 인라인 링크(마크다운 또는 bare URL)가 하나 이상 포함되었는지 판정한다. */
export function hasSafeHttpLink(text: string): boolean {
  return parseInlineMarkdownLinks(text).some((token) => token.kind === "link");
}

/**
 * 한 줄 미리보기·3D 말풍선 등에 마크다운 기호(백틱·강조·링크 등)가 원시 문자 그대로 노출되지 않도록 평문화한다.
 */
export function stripInlineMarkdown(raw: string): string {
  if (!raw) return "";
  return raw
    .replace(/```[a-z0-9_-]*\s*([\s\S]*?)```/gi, "$1")
    .replace(/`([^`\r\n]+)`/g, "$1")
    .replace(/`+/g, "")
    .replace(/!\[([^\]\r\n]*)\]\([^)\r\n]+\)/g, "$1")
    .replace(/\[([^\]\r\n]+)\]\([^)\r\n]+\)/g, "$1")
    .replace(/(\*\*|__|~~)([^*\r\n~_]+?)\1/g, "$2")
    .replace(/(^|\s)[*_]([^*\r\n_]+?)[*_](?=\s|[.,;:!?)\]]|$)/g, "$1$2")
    .replace(/^\s{0,3}(?:#{1,6}\s+|>\s+)/gm, "")
    .replace(/\s+/g, " ")
    .trim();
}

export interface WorldInlineMarkdownProps {
  readonly text: string;
  readonly linkClassName?: string | undefined;
}

/**
 * 우체통·초원 일보 요약 본문용 경량 인라인 마크다운 링크 렌더러.
 * - `http:`/`https:` 링크만 `<a>`로 렌더링하며 `target="_blank" rel="noopener noreferrer"`를 강제한다.
 * - 클릭/포인터 이벤트 전파를 차단해 상위 카드 클릭(읽음 처리·대화 열기)과 충돌하지 않는다.
 */
export const WorldInlineMarkdown = memo(function WorldInlineMarkdown({
  text,
  linkClassName,
}: WorldInlineMarkdownProps) {
  const tokens = parseInlineMarkdownLinks(text);
  const className = linkClassName ? `the-world-inline-link ${linkClassName}` : "the-world-inline-link";

  return (
    <>
      {tokens.map((token, idx) =>
        token.kind === "link" ? (
          <a
            key={`link-${idx}`}
            href={token.href}
            className={className}
            target="_blank"
            rel="noopener noreferrer"
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.stopPropagation();
              }
            }}
          >
            {token.label}
          </a>
        ) : (
          <Fragment key={`text-${idx}`}>{token.text}</Fragment>
        ),
      )}
    </>
  );
});
