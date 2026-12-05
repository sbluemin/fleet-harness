import { forwardRef, useMemo, type HTMLAttributes, type MouseEvent as ReactMouseEvent } from "react";
import { renderBriefMarkdown } from "./core.js";

export interface BriefMarkdownProps extends Omit<HTMLAttributes<HTMLDivElement>, "children" | "dangerouslySetInnerHTML"> {
  readonly text: string;
  /** 호스트가 링크 열기 길을 주면 앵커 클릭 때 호출한다. true·Promise를 돌려주면 기본 이동을 막는다. */
  readonly onOpenLink?: (href: string, event: ReactMouseEvent<HTMLDivElement>) => boolean | Promise<boolean> | void;
}

/**
 * 목표·후속 제안 브리프 전용 마크다운 읽기 구성요소.
 * 소제목·목록·인용·굵게·인라인 코드·링크만 렌더링하며 표·이미지·코드 색칠은 그리지 않는다.
 */
export const BriefMarkdown = forwardRef<HTMLDivElement, BriefMarkdownProps>(function BriefMarkdown(
  { text, className, onClick, onOpenLink, ...rest },
  ref,
) {
  const html = useMemo(() => renderBriefMarkdown(text), [text]);
  const markup = useMemo(() => ({ __html: html }), [html]);
  const mergedClassName = className ? `brief-markdown ${className}` : "brief-markdown";

  const handleClick = (event: ReactMouseEvent<HTMLDivElement>) => {
    const anchor = (event.target as Element | null)?.closest<HTMLAnchorElement>("a[href]");
    if (anchor) {
      event.stopPropagation();
      const href = anchor.getAttribute("href");
      if (onOpenLink && href) {
        const handled = onOpenLink(href, event);
        if (handled instanceof Promise) {
          event.preventDefault();
          void handled;
          return;
        }
        if (handled) {
          event.preventDefault();
          return;
        }
      }
      return;
    }
    onClick?.(event);
  };

  return (
    <div
      ref={ref}
      className={mergedClassName}
      onClick={handleClick}
      dangerouslySetInnerHTML={markup}
      {...rest}
    />
  );
});
