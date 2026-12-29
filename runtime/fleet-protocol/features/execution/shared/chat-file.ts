export const CHAT_FILE_PREVIEW_PATH = "/api/v1/theaters/chat-file-preview";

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
