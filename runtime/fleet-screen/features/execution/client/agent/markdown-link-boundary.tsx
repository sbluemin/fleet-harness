import type { ConsoleLocale } from "@fleet-console/i18n";
import type { CommodoreFileTarget } from "../../shared/chat-renderer.js";
import { createChatFileLinkPorts, type FileFeedback } from "./chat-file-links.js";
import { ChatFileDialog } from "./chat-file-dialog.js";
import { CommodoreLinkChoiceContext } from "./link-open.js";
import { OpenUIHttpsContext } from "./openui-boundary.js";
import { createContext, useContext, useEffect, useMemo, useState, useRef, type MouseEventHandler, type ReactNode } from "react";
import type { RenderMarkdownOptions } from "@fleet-console/markdown/core";
import { bindMarkdownLinkActivation, type MarkdownLinkActivation } from "@fleet-console/markdown/link-activation";

const LinkResolverContext = createContext<RenderMarkdownOptions["resolveLink"]>(undefined);

export function useMarkdownLinkResolver() {
  return useContext(LinkResolverContext);
}

export function MarkdownLinkBoundary({ resolveLink, onActivate, className, onClick, onAuxClick, fleetLink, openUIChoose, children }: {
  readonly resolveLink: RenderMarkdownOptions["resolveLink"];
  readonly onActivate: MarkdownLinkActivation;
  readonly className?: string;
  readonly onClick?: MouseEventHandler<HTMLDivElement>;
  /** 가운데 클릭은 click이 아니라 auxclick으로만 온다 — 뒤 탭 손짓을 받으려면 따로 건다. */
  readonly onAuxClick?: MouseEventHandler<HTMLDivElement>;
  /** 문서 링크 라우터 예외 표식(`data-fleet-link`). 자체 카드로 묻는 영역은 "self". */
  readonly fleetLink?: "self" | "native";
  readonly openUIChoose?: (url: string, at: { readonly x: number; readonly y: number }) => boolean;
  readonly children: ReactNode;
}) {
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => root.current ? bindMarkdownLinkActivation(root.current, onActivate) : undefined, [onActivate]);
  return <OpenUIHttpsContext.Provider value={openUIChoose ?? null}><LinkResolverContext.Provider value={resolveLink}><div ref={root} className={className} onClick={onClick} onAuxClick={onAuxClick} data-fleet-link={fleetLink}>{children}</div></LinkResolverContext.Provider></OpenUIHttpsContext.Provider>;
}

// 파일 소유자는 발화마다 고정한다. 웹 링크 선택은 메인 창의 1:1 대화에서만 물려받는다.
export function CommodoreMessageLinks({ target, language, children }: {
  readonly target: CommodoreFileTarget;
  readonly language: ConsoleLocale | undefined;
  readonly children: ReactNode;
}) {
  const choose = useContext(CommodoreLinkChoiceContext);
  const [feedback, setFeedback] = useState<FileFeedback | null>(null);
  const links = useMemo(() => createChatFileLinkPorts(target, setFeedback), [target]);
  return <MarkdownLinkBoundary className="group-chat-link-boundary" {...(choose ? { openUIChoose: choose } : {})} {...links}>
    {children}
    {feedback && <ChatFileDialog feedback={feedback} language={language} dismiss={() => setFeedback(null)} />}
  </MarkdownLinkBoundary>;
}
