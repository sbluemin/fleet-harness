import { FLEET_FEED_NAME } from "../../../../fleet-feed/client/identity.js";

/** 전체 채팅과 대화 서랍의 문구. 키는 `theWorld.talk2.`로 시작한다. */
export const talkEn = {
  /** 전체 채팅의 이름. 값은 `fleet-feed/client/identity.tsx`에만 있다. */
  "theWorld.talk2.name": FLEET_FEED_NAME.en,
} as const;

export const talkKo: Record<keyof typeof talkEn, string> = {
  "theWorld.talk2.name": FLEET_FEED_NAME.ko,
};
