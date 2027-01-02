import { GearGlyph } from "../../../../../features/settings/client/settings-entry.js";
import { MenuCheckGlyph } from "@fleet-console/ui/react";
import type { ReactNode } from "react";

/**
 * 모바일 셸의 아이콘 한 벌. 24×24 격자에 선 1.7, 둥근 끝 — 모양은 시안과 같고 색은 호출부 글자색을 따른다.
 * 경로 문자열이 아니라 노드로 두는 이유는 SDK 계약(`MobileBarMenuItem.icon`)이 ReactNode를 받기 때문이다.
 */
const PATHS = {
  home: <path d="m3.5 10 7-6a2.2 2.2 0 0 1 3 0l7 6v9a1.5 1.5 0 0 1-1.5 1.5h-5v-6h-4v6H5A1.5 1.5 0 0 1 3.5 19Z" />,
  menu: <path d="M4 8h16M4 15h10" />,
  plus: <path d="M12 5v14M5 12h14" />,
  kebab: <><circle cx="12" cy="5" r="1.4" fill="currentColor" stroke="none" /><circle cx="12" cy="12" r="1.4" fill="currentColor" stroke="none" /><circle cx="12" cy="19" r="1.4" fill="currentColor" stroke="none" /></>,
  back: <path d="M15 5l-7 7 7 7" />,
  x: <path d="M6 6l12 12M18 6L6 18" />,
  down: <path d="M6 9l6 6 6-6" />,
  right: <path d="M9 6l6 6-6 6" />,
  theater: <path d="M5 5h14M4 9h16v10H4z" />,
  target: <><circle cx="12" cy="12" r="8.5" /><circle cx="12" cy="12" r="4.5" /><circle cx="12" cy="12" r=".8" fill="currentColor" /></>,
  file: <><path d="M7 3h7l5 5v13H7z" /><path d="M14 3v5h5" /></>,
  folder: <path d="M3 6h6l2 2h10v11H3z" />,
  chat: <path d="M4 6a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H9l-5 4v-4H6a2 2 0 0 1-2-2Z" />,
  grid: <><rect x="4" y="4" width="7" height="7" rx="1.5" /><rect x="13" y="4" width="7" height="7" rx="1.5" /><rect x="4" y="13" width="7" height="7" rx="1.5" /><rect x="13" y="13" width="7" height="7" rx="1.5" /></>,
  archive: <><rect x="3" y="4" width="18" height="5" rx="1" /><path d="M5 9v10h14V9M10 13h4" /></>,
  search: <><circle cx="11" cy="11" r="6.5" /><path d="M20 20l-4.2-4.2" /></>,
  info: <><circle cx="12" cy="12" r="9" /><path d="M12 11v6M12 7.6v.4" /></>,
  send: <path d="M12 19V5M6 11l6-6 6 6" />,
  pencil: <path d="M4 20h4L19 9l-4-4L4 16z" />,
  undo: <><path d="M9 14 4 9l5-5" /><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11" /></>,
  swap: <path d="M4 8h13l-3-3M20 16H7l3 3" />,
  copy: <><rect x="8" y="8" width="12" height="12" rx="2" /><path d="M5 16V6a2 2 0 0 1 2-2h9" /></>,
  minus: <path d="M6 12h12" />,
  sun: <><circle cx="12" cy="12" r="4" /><path d="M12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M5.3 18.7l1.4-1.4M17.3 6.7l1.4-1.4" /></>,
  monitor: <><rect x="3" y="4" width="18" height="12" rx="1.5" /><path d="M9 20h6M12 16v4" /></>,
  moon: <path d="M20 14.5A8 8 0 0 1 9.5 4 8 8 0 1 0 20 14.5z" />,
  text: <path d="M4 18l5-12 5 12M6 14h6M15 18v-6a2.5 2.5 0 0 1 5 0v6M15 15h5" />,
  globe: <><circle cx="12" cy="12" r="9" /><path d="M3 12h18M12 3c3 3.5 3 14.5 0 18M12 3c-3 3.5-3 14.5 0 18" /></>,
  remote: <><circle cx="12" cy="12" r="1.8" fill="currentColor" stroke="none" /><path d="M8.5 8.5a5 5 0 0 0 0 7M15.5 8.5a5 5 0 0 1 0 7M5.3 5.5a9.2 9.2 0 0 0 0 13M18.7 5.5a9.2 9.2 0 0 1 0 13" /></>,
  layout: <><rect x="3" y="4" width="18" height="12" rx="1.5" /><rect x="8" y="12" width="7" height="9" rx="1.5" /></>,
  harness: <path d="M8 3v4M16 3v4M6 7h12v5a6 6 0 0 1-12 0z M12 18v3" />,
  gate: <path d="M4 20V9l8-5 8 5v11M9 20v-6h6v6" />,
  chart: <><path d="M4 4v16h16" /><path d="M8 15l3-4 3 2 5-6" /></>,
  flask: <path d="M9 3h6M10 3v6l-5 9a2 2 0 0 0 1.7 3h10.6a2 2 0 0 0 1.7-3l-5-9V3" />,
  help: <><circle cx="12" cy="12" r="9" /><path d="M9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .9-1 1.5v.7M12 17v.2" /></>,
  spark: <path d="M12 3v4M12 17v4M3 12h4M17 12h4M6 6l2.5 2.5M15.5 15.5L18 18M6 18l2.5-2.5M15.5 8.5L18 6" />,
  trash: <path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13" />,
  /** 지휘관 목록 시트 — 앞사람 하나와 그 뒤의 어깨. */
  commanders: <><circle cx="9" cy="8" r="2.2" /><path d="M4.2 18.2v-.6a3.4 3.4 0 0 1 3.4-3.4h2.8a3.4 3.4 0 0 1 3.4 3.4v.6" /><circle cx="16.2" cy="9" r="1.8" /><path d="M15.2 14.2a3.2 3.2 0 0 1 3.1 2.4" /></>,
} satisfies Record<string, ReactNode>;

export type MobileIconName = keyof typeof PATHS | "check" | "gear";

export function MobileIcon({ name, size = 22, className }: { readonly name: MobileIconName; readonly size?: number; readonly className?: string }) {
  if (name === "gear") return <GearGlyph size={size} className={className} />;
  if (name === "check") return <MenuCheckGlyph className={className} size={size} strokeWidth={1.7 / 1.5} />;
  return (
    <svg className={className} viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {PATHS[name]}
    </svg>
  );
}
