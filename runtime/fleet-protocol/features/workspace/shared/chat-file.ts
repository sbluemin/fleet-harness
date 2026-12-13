export const CHAT_FILE_PREVIEW_PATH = "/api/v1/theaters/chat-file-preview";
export const CHAT_FILE_SUGGEST_PATH = "/api/v1/theaters/chat-file-suggest";

export const MAX_CHAT_FILE_SUGGEST_RESULTS = 40;
export const MAX_CHAT_FILE_SUGGEST_QUERY = 200;

export interface ChatFileSuggestion {
  /** 접근 가능한 작전 구역/목표 루트 기준 상대 경로(슬래시 구분, 호스트 절대 경로 미포함). */
  readonly path: string;
  readonly name: string;
  readonly dir: string;
  readonly ext: string;
}

export interface ChatFileSuggestResponse {
  /** 현재 대화에 단일/명확한 작전 구역 파일 경계가 없으면 false — 화면은 @파일 섹션을 숨긴다. */
  readonly available: boolean;
  readonly files: readonly ChatFileSuggestion[];
  readonly truncated?: true;
}

export type ChatFilePreview =
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "image"; readonly mime: string; readonly base64: string }
  | { readonly kind: "document"; readonly canonicalPath?: string }
  | { readonly kind: "error"; readonly reason: "outside_theater" | "not_found" | "unsupported" | "too_large" };

// The server and Desktop main both check the actual destination. Never dispatch a
// script, bundle, network share, device namespace or alternate data stream.
export function isChatDocument(path: string): boolean {
  const normalized = path.replaceAll("\\", "/");
  return !normalized.startsWith("//") && !/[\u0000-\u001f\u007f:]/.test(normalized.replace(/^[a-z]:\//i, ""))
    && !/\.(?:app|bundle|workflow|pkg|framework|plugin|xpc|appex)\//i.test(normalized)
    && /\.(?:pdf|docx?|xlsx?|pptx?|odt|ods|odp|rtf|pages|numbers|key|epub)$/i.test(normalized);
}
