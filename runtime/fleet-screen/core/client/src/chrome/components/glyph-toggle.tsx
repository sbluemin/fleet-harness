import { useId, type ReactNode } from "react";

import "./glyph-toggle.css";

/**
 * 켜짐은 채운 모양, 꺼짐은 빗금을 그은 윤곽이다 — 색을 못 가려도 읽힌다. 빗금 둘레는 마스크로 비워 어떤 바탕에서도 도드라진다.
 */
function ToggleGlyph({ on, children }: { readonly on: boolean; readonly children: ReactNode }) {
  const maskId = `glyph-toggle-${useId().replace(/\W/g, "")}`;
  return <svg viewBox="0 0 20 20" fill={on ? "currentColor" : "none"} stroke="currentColor" strokeWidth={1.4} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {on ? children : <>
      <mask id={maskId} maskUnits="userSpaceOnUse" x="0" y="0" width="20" height="20">
        <rect width="20" height="20" fill="white" stroke="none" />
        <path d="M3.6 3.2 16.4 16.8" stroke="black" strokeWidth={3.8} />
      </mask>
      <g mask={`url(#${maskId})`}>{children}</g>
      <path d="M3.6 3.2 16.4 16.8" />
    </>}
  </svg>;
}

export interface GlyphToggleProps {
  readonly on: boolean;
  /** 지금은 누를 수 없다. 포커스와 말풍선은 남아 까닭을 말한다. */
  readonly locked?: boolean;
  /** 무엇을 켜고 끄는지. 상태는 `aria-pressed`가 말한다. */
  readonly label: string;
  /** 말풍선의 글. 둘레 어딘가에 `ToolbarTipLayer`가 한 장 있어야 뜬다. */
  readonly tip: string;
  readonly onToggle: (on: boolean) => void;
  /** 사람만 누른다. AI가 화면을 조작할 때 이 단추는 거절된다. */
  readonly personOnly?: boolean;
  readonly name?: string;
  readonly children: ReactNode;
}

/** 글리프 하나로 켜고 끄는 단추. 플러그인을 누구에게 켤지, 머신이 이 컴퓨터의 무엇을 쓸지가 이 모양을 쓴다. */
export function GlyphToggle({ on, locked = false, label, tip, onToggle, personOnly = false, name, children }: GlyphToggleProps) {
  return <button type="button" className="glyph-toggle" data-toggle={name} aria-pressed={on} aria-disabled={locked || undefined} aria-label={label}
    data-toolbar-tip="" data-tip={tip} {...(personOnly ? { "data-person-only": "" } : {})}
    onClick={() => { if (!locked) onToggle(!on); }}><ToggleGlyph on={on}>{children}</ToggleGlyph></button>;
}
