import type { ConsoleLocale } from "@fleet-console/i18n";
import * as React from "react";
import { PopupPortal } from "@fleet-console/ui/popup-layer";
import type { FileFeedback } from "./chat-file-links.js";
import { getT } from "./i18n/index.js";

// 줄마다 요소를 만들지 않고 지정한 줄만 나눈다. HTML·SVG도 마크업이 아닌 텍스트다.
function source(text: string, line?: number, column?: number) {
  if (!line) return text;
  let start = 0;
  for (let i = 1; i < line; i++) {
    start = text.indexOf("\n", start) + 1;
    if (!start) return text;
  }
  const newline = text.indexOf("\n", start);
  const end = newline < 0 ? text.length : newline;
  const point = Math.min(end, start + (column ?? 1) - 1);
  return <>{text.slice(0, start)}<mark>{text.slice(start, point)}<span data-file-point="" />{text.slice(point, end) || " "}</mark>{text.slice(end)}</>;
}

interface ChatFileDialogProps {
  readonly feedback: FileFeedback;
  readonly language: ConsoleLocale | undefined;
  readonly dismiss: () => void;
}

export function ChatFileDialog(props: ChatFileDialogProps) {
  return <PopupPortal mode="modal" blocking><ChatFileContent {...props} /></PopupPortal>;
}

function ChatFileContent({ feedback, language, dismiss }: ChatFileDialogProps) {
  const { path, content, line, column } = feedback;
  const t = getT(language);
  const ref = React.useRef<HTMLDialogElement>(null);
  const [copy, setCopy] = React.useState<"ready" | "copied" | "copyFailed">("ready");
  const [broken, setBroken] = React.useState(false);
  React.useLayoutEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    dialog.querySelector("[data-file-point]")?.scrollIntoView({ block: "center", inline: "center" });
    return () => dialog.close();
  }, []);
  async function copyPath() {
    try { await navigator.clipboard.writeText(path); setCopy("copied"); }
    catch { setCopy("copyFailed"); }
  }
  return <dialog ref={ref} className="agent-chat-file" aria-label={t("terminal.fileLink.preview")} onCancel={dismiss}>
    <header>
      <strong>{t("terminal.fileLink.preview")}</strong>
      <button className="fc-btn" type="button" onClick={copyPath}>{copy === "ready" ? t("terminal.fileLink.copy") : t(`terminal.markdown.${copy}`)}</button>
      <button className="fc-btn" type="button" onClick={dismiss}>{t("terminal.markdown.diagram.close")}</button>
    </header>
    <div className="agent-chat-file-path">{path}{line ? `:${line}${column ? `:${column}` : ""}` : ""}</div>
    {typeof content === "string" || broken
      ? <p role="alert">{t(`terminal.fileLink.${typeof content === "string" ? content : "unsupported"}`)}</p>
      : content.kind === "image"
        ? <img alt={path} src={`data:${content.mime};base64,${content.base64}`} onError={() => setBroken(true)} />
        : <pre tabIndex={0}>{source(content.text, line, column)}</pre>}
  </dialog>;
}
