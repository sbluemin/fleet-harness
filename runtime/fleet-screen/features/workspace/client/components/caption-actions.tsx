import type { ReactNode } from "react";

/** 호스트와 플러그인이 캡션 밴드에서 공유하는 마크와 말풍선이다. */

/** 마크 하나 크기의 뷰박스 — 캡션 아이콘은 전부 이 격자 위에 그린다. */
function CaptionGlyph({ children }: { readonly children: ReactNode }) {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">
      {children}
    </svg>
  );
}

const STROKE = {
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.35,
  strokeLinecap: "round",
  strokeLinejoin: "round",
} as const;

/**
 * "~Use" 계열의 공통 포인터 — 프레임의 오른쪽 아래 모서리를 문다. 밖에서 안으로 손을 넣는
 * 권한이므로, 프레임은 그 자리를 비우고 포인터가 차지한다.
 * 캡션 마크 가운데 유일하게 채운 획이다: 선 프레임 위에서 포인터가 대상이 아니라 행위자로 읽히게.
 */
function UsePointer() {
  return <path d="M8.7 8.2 14 10.3 11.7 11.2 10.8 13.6Z" fill="currentColor" stroke="currentColor" strokeWidth={0.9} strokeLinejoin="round" />;
}

/** 컴퓨터 사용 — 화면 + 받침대. OS 화면 전체를 뜻하는 가장 작은 실루엣이다. */
export function CaptionComputerUseGlyph() {
  return (
    <CaptionGlyph>
      <path d="M8 10.6H3.9a1.4 1.4 0 0 1-1.4-1.4V4a1.4 1.4 0 0 1 1.4-1.4h8.2A1.4 1.4 0 0 1 13.5 4v3" {...STROKE} />
      <path d="M1.6 13h6" {...STROKE} />
      <UsePointer />
    </CaptionGlyph>
  );
}

/** 브라우저 사용 — 창 + 주소 표시줄 한 선. 탭·지구본 없이도 14px에서 브라우저로 읽힌다. */
/** 브라우저는 지구본 — 「Use」 계열(창+포인터)과 갈라 놓아야 두 기능이 한눈에 구분된다. 포인터는 없다. */
export function CaptionBrowserUseGlyph() {
  return (
    <CaptionGlyph>
      <circle cx="8" cy="8" r="5.6" {...STROKE} />
      <path d="M2.4 8h11.2M8 2.4c2 2 2 9.2 0 11.2M8 2.4c-2 2-2 9.2 0 11.2" {...STROKE} />
    </CaptionGlyph>
  );
}

/** 채팅 뷰 — 오가는 말의 줄. 마지막 줄이 짧아 목록이 아니라 글로 읽힌다. */
export function CaptionChatGlyph() {
  return (
    <CaptionGlyph>
      <path d="M3.6 5.4h8.8" {...STROKE} />
      <path d="M3.6 8h8.8" {...STROKE} />
      <path d="M3.6 10.6h5.6" {...STROKE} />
    </CaptionGlyph>
  );
}

/** 더 월드 — 사이드바 더 월드 입구(`TheWorldGlyph`)와 같은 20면체(D20) 로우폴리 와이어프레임. */
export function CaptionWorldGlyph() {
  return (
    <CaptionGlyph>
      <path d="M8 1.9 13.3 4.95v6.1L8 14.1 2.7 11.05v-6.1Z" {...STROKE} />
      <path d="M8 4.8 11.1 10.1H4.9Z" {...STROKE} strokeWidth={1.06} />
      <path d="M8 1.9v2.9" {...STROKE} strokeWidth={1.06} />
      <path d="M2.7 4.95 4.9 10.1 8 14.1" {...STROKE} strokeWidth={1.06} />
      <path d="M13.3 4.95 11.1 10.1 8 14.1" {...STROKE} strokeWidth={1.06} />
    </CaptionGlyph>
  );
}

export interface CaptionTipHostProps {
  /** 말풍선에 적히는 문장. 버튼의 접근 이름과 같은 문자열이어야 한다. */
  readonly label: string;
  readonly children: ReactNode;
}

/**
 * 말풍선을 다는 자리.
 *
 * 브라우저 기본 `title` 툴팁은 밴드마다 지연·모양이 제각각이고 터치에서는 아예 뜨지 않는다.
 * 캡션은 라벨 없는 마크만 서는 줄이므로, 그 줄의 모든 버튼이 같은 말풍선을 쓴다.
 * 오른쪽 가장자리에 붙여 자란다 — 이 줄의 버튼은 언제나 패널 오른쪽에 있어, 가운데 정렬하면
 * 마지막 버튼의 풍선이 패널 밖으로 나간다.
 */
export function CaptionTipHost({ label, children }: CaptionTipHostProps) {
  return (
    <span className="fleet-caption-slot">
      {children}
      <span className="fleet-caption-tip" aria-hidden="true">{label}</span>
    </span>
  );
}
