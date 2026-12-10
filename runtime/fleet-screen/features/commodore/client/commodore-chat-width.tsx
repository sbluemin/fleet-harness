import { useEffect, useRef, useState } from "react";
import { nextCommodoreChatWidth, type CommodoreChatWidth } from "@fleet-console/protocol/features/commodore/shared/chat-width";

import { isSavingGlobalSettingsField, setGlobalSettingsField, useDeviceDisplaySettingsStore } from "../../settings/client/global-settings-store.js";
import { CaptionTipHost } from "../../workspace/client/components/caption-actions.js";
import type { getT } from "./i18n/index.js";

/**
 * 데스크톱 사령관·태스크포스 대화의 폭 — 대화 머리 pill 의 글리프 하나가 기본(넓게) ↔ 좁게(740px) 두 단계로 돈다.
 * 값은 기기별 표시 설정(`commodoreChatWidth`)이라 이 기기의 모든 사령관·태스크포스 대화가 함께 따른다. 설정 화면에는 서지 않는다.
 * 진행 중 지휘관 세션이 있는 사령관 대화는 저장된 설정을 덮어쓰지 않고 일시적으로 `narrow`로 고정하며 잠금 상태를 표시한다.
 * 더 월드 서랍·컴패니언·폰은 이 글리프와 값을 쓰지 않는다 — 제 칸 폭이 곧 대화 폭이다.
 */

const FIELD = "commodoreChatWidth" as const;

/** 저장 직후의 낙관 값까지 반영한 지금 폭. 저장 전이거나 구서버면 기본(`full`)이다. */
export function useCommodoreChatWidth(): CommodoreChatWidth {
  return useDeviceDisplaySettingsStore().state?.commodoreChatWidth ?? "full";
}

/** 글리프 안 기둥 — 가운데 칸을 얼마나 쓰는지를 그대로 그린다(기본은 가득, 좁게는 좁은 기둥). */
const COLUMN: Readonly<Record<CommodoreChatWidth, { readonly x: number; readonly width: number }>> = {
  full: { x: 3, width: 12 },
  narrow: { x: 7, width: 4 },
};

const LockGlyph = () => (
  <svg className="commodore-chat-width-lock" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <rect x="2.5" y="5.5" width="7" height="5" rx="1.2" />
    <path d="M4 5.5V4a2 2 0 0 1 4 0v1.5" />
  </svg>
);

export function CommodoreChatWidthButton({
  t,
  locked = false,
}: {
  readonly t: ReturnType<typeof getT>;
  readonly locked?: boolean;
}) {
  const stored = useCommodoreChatWidth();
  const store = useDeviceDisplaySettingsStore();
  /** 저장이 돌아오기 전에 누른 마지막 목표 — 화면은 즉시 따르고, 저장 중이면 그 저장이 끝난 뒤 한 번 더 보낸다. */
  const [intent, setIntent] = useState<CommodoreChatWidth | null>(null);
  const pending = useRef<CommodoreChatWidth | null>(null);
  const current: CommodoreChatWidth = locked ? "narrow" : (intent ?? stored);

  useEffect(() => {
    if (isSavingGlobalSettingsField(FIELD)) return;
    const next = pending.current;
    if (next !== null) {
      pending.current = null;
      if (store.state?.commodoreChatWidth !== next) { void setGlobalSettingsField(FIELD, next); return; }
    }
    if (intent !== null) setIntent(null);
  }, [store.savingFields]); // eslint-disable-line react-hooks/exhaustive-deps -- 저장 상태가 바뀔 때만 다음 저장·낙관 값 정리를 본다.

  const cycle = () => {
    if (locked) return;
    const next = nextCommodoreChatWidth(current);
    setIntent(next);
    if (isSavingGlobalSettingsField(FIELD)) { pending.current = next; return; }
    void setGlobalSettingsField(FIELD, next);
  };

  const label = locked
    ? t("commodore.chatWidth.locked")
    : t("commodore.chatWidth.label", { width: t(`commodore.chatWidth.${current}`) });
  const ariaLabel = locked
    ? t("commodore.chatWidth.locked")
    : t("commodore.chatWidth.cycle", { width: t(`commodore.chatWidth.${current}`), next: t(`commodore.chatWidth.${nextCommodoreChatWidth(current)}`) });
  const column = COLUMN[current];
  return (
    <CaptionTipHost label={label}>
      <button
        type="button"
        className={`fleet-caption-action commodore-chat-width${locked ? " is-locked" : ""}`}
        data-width={current}
        data-locked={locked ? "true" : undefined}
        disabled={locked}
        aria-label={ariaLabel}
        onPointerDown={(event) => { event.stopPropagation(); }}
        onClick={cycle}
      >
        <svg viewBox="0 0 18 18" aria-hidden="true">
          <rect className="commodore-chat-width-frame" x="1.5" y="3.5" width="15" height="11" rx="2.5" />
          <rect className="commodore-chat-width-column" style={{ x: `${column.x}px`, width: `${column.width}px` }} y="6" height="6" rx="1" />
        </svg>
        {locked ? <LockGlyph /> : null}
      </button>
    </CaptionTipHost>
  );
}
