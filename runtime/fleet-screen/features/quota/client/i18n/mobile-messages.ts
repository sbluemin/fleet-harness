import type { QuotaMessageKey } from "./messages.js";

/** 폰 전용 문구 — 조회 전용인 모바일 사용량 화면에서는 데스크톱과 다른 안내가 필요할 때만 덮어쓴다. */
const en = {
  "quota.accounts.none": "No account is currently in use.",
} satisfies Partial<Record<QuotaMessageKey, string>>;

const ko: Record<keyof typeof en, string> = {
  "quota.accounts.none": "사용 중인 계정이 없어요.",
};

export const MOBILE_MESSAGES = { en, ko };
