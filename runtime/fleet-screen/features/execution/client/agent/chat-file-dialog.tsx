import type { ConsoleLocale } from "@fleet-console/i18n";
import { useLayoutEffect, useRef } from "react";
import {
  getUnifiedViewerState, openUnifiedViewer, resetUnifiedViewer, type UnifiedViewerItem,
} from "../../../../core/client/src/chrome/media-viewer/unified-media-viewer-store.js";
import type { FileFeedback } from "./chat-file-links.js";
import { getT } from "./i18n/index.js";

interface ChatFileDialogProps {
  readonly feedback: FileFeedback | readonly FileFeedback[];
  readonly activeIndex?: number;
  readonly language: ConsoleLocale | undefined;
  readonly dismiss: () => void;
}

function fileItem({ path, content, line, column }: FileFeedback, index: number, t: ReturnType<typeof getT>): UnifiedViewerItem {
  const title = path.split(/[\\/]/).at(-1) || path;
  const common = { id: `${index}:${path}`, title, path };
  if (typeof content === "string") return { ...common, kind: "error", message: t(`terminal.fileLink.${content}`) };
  if (content.kind === "image") {
    const src = `data:${content.mime};base64,${content.base64}`;
    return { ...common, kind: "image", src, downloadUrl: src };
  }
  // Chat links always show source, never interpreted markdown or HTML.
  return { ...common, kind: "text", text: content.text, renderMode: "code", ...(line ? { line } : {}), ...(column ? { column } : {}) };
}

/** Own the viewer only while this conversation still owns the feedback. */
export function ChatFileDialog({ feedback, activeIndex = 0, language, dismiss }: ChatFileDialogProps) {
  const dismissRef = useRef(dismiss);
  const mounted = useRef(false);
  useLayoutEffect(() => { dismissRef.current = dismiss; });
  useLayoutEffect(() => {
    mounted.current = true;
    const t = getT(language);
    const files: readonly FileFeedback[] = Array.isArray(feedback) ? feedback : [feedback];
    const onClose = () => dismissRef.current();
    openUnifiedViewer({
      context: "chat-file", heading: t("terminal.fileLink.preview"), activeIndex,
      items: files.map((file, index) => fileItem(file, index, t)), onClose,
    });
    return () => {
      mounted.current = false;
      if (getUnifiedViewerState()?.onClose !== onClose) return;
      resetUnifiedViewer();
      // A new request or StrictMode may immediately reattach this bridge.
      queueMicrotask(() => { if (!mounted.current) onClose(); });
    };
  }, [feedback, activeIndex, language]);
  return null;
}
