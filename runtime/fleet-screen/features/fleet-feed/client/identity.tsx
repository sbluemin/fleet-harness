/**
 * 전체 채팅의 이름과 그림. 이 파일에서만 내보내고 콘솔, 바탕화면, 더 월드가 모두 이것을 쓴다.
 * 이름은 아직 고르는 중이다. 정해지면 여기의 두 값만 바꾼다. 월드의 `theWorld.talk2.name`도 이 값을 읽는다.
 */
export const FLEET_FEED_NAME = { ko: "전체 채팅", en: "All chat" } as const;

export const fleetFeedName = (language: string | null | undefined): string => language === "ko" ? FLEET_FEED_NAME.ko : FLEET_FEED_NAME.en;

/** 줄, 머리, 바로가기에 서는 그림. 색은 글자색을 따른다. */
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
      <path d="M12.6 3.2H5.4a2.6 2.6 0 0 0-2.6 2.6v3.6A2.6 2.6 0 0 0 5.4 12v2.5L8.3 12h4.3a2.6 2.6 0 0 0 2.6-2.6V5.8a2.6 2.6 0 0 0-2.6-2.6Z" />
      <path d="M17.2 8.6v3.6a2.6 2.6 0 0 1-2.6 2.6h-.3v2.3l-2.6-2.3h-1.4" />
    </svg>
  );
}
