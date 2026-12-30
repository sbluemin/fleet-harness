import { CHAT_FILE_PREVIEW_PATH, isChatDocument, type ChatFilePreview } from "@fleet-console/protocol/features/execution/shared/chat-file";
import type { OpenFileRequest, OpenResult } from "../../../../features/workbench/shared/navigation.js";
import type { ShellSlot } from "../../../../slots/index.js";
import type { ServerStore } from "../runtime/server-store.js";

export async function openChatFile(request: OpenFileRequest, gesture: MouseEvent | KeyboardEvent | undefined, server: ServerStore | null, shell?: ShellSlot): Promise<OpenResult> {
  if (request.source !== "agent-chat" || !server || (!request.objectiveId && !request.commodoreId)) return { ok: false, reason: "no_handler" };
  const direct = gesture?.isTrusted && (gesture.type === "click" && "button" in gesture && gesture.button === 0
    || gesture.type === "keydown" && "key" in gesture && gesture.key === "Enter" && !gesture.repeat);
  const selector = request.objectiveId ? { objectiveId: request.objectiveId } : { theaterId: request.theaterId, commodoreId: request.commodoreId };
  const response = await server.request(CHAT_FILE_PREVIEW_PATH, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...selector, path: request.path }),
  });
  if (!response.ok) return { ok: false, reason: response.status === 403 ? "outside_theater" : "unsupported" };
  const preview: ChatFilePreview = await response.json();
  switch (preview.kind) {
    case "error": return { ok: false, reason: preview.reason };
    case "text": if (typeof preview.text === "string") return { ok: true, preview }; break;
    case "image":
      if (/^image\/(?:png|jpeg|webp|gif|bmp|x-icon|avif)$/.test(preview.mime) && typeof preview.base64 === "string") return { ok: true, preview };
      break;
    case "document": {
      if (server.connection.kind !== "home" || !shell?.openLocalPath || !preview.canonicalPath) return { ok: false, reason: "local_only" };
      if (!direct || !isChatDocument(preview.canonicalPath) || !isChatDocument(request.path)) break;
      const result = await shell.openLocalPath(preview.canonicalPath);
      if (result.ok) return { ok: true };
      break;
    }
  }
  return { ok: false, reason: "unsupported" };
}
