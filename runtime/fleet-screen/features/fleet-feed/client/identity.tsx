/** 전체 채팅의 이름과 그림. 이 파일에서만 내보내고 콘솔, 바탕화면, 더 월드가 모두 이것을 쓴다. */
export const FLEET_FEED_NAME = { ko: "도란도란", en: "Chatter" } as const;

export const fleetFeedName = (language: string | null | undefined): string => language === "ko" ? FLEET_FEED_NAME.ko : FLEET_FEED_NAME.en;

/** 마주 보고 이야기하는 말풍선 둘. 줄, 머리, 바로가기에 서고 색은 글자색을 따른다. */
export function FleetFeedGlyph({ size = 20, className }: { readonly size?: number; readonly className?: string }) {
  return (
    <svg
      viewBox="0 0 20 20"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      {...(className ? { className } : {})}
    >
      <path d="M3.9 3.4h3.9a1.9 1.9 0 0 1 1.9 1.9v3.6a1.9 1.9 0 0 1-1.9 1.9H6.5l-2.4 2.3v-2.3a1.9 1.9 0 0 1-2.1-1.9V5.3a1.9 1.9 0 0 1 1.9-1.9Z" />
      <path d="M12.2 6.2h3.9A1.9 1.9 0 0 1 18 8.1v3.6a1.9 1.9 0 0 1-2.1 1.9v2.3l-2.4-2.3h-1.3a1.9 1.9 0 0 1-1.9-1.5" />
    </svg>
  );
}
