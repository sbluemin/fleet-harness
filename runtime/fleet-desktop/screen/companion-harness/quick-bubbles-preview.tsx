import { useEffect, useRef, useState } from "react";
import {
  ADMIRAL_QUICK_WIDTH,
  computeAdmiralQuickBounds,
  type CompanionPlacementAnchor,
} from "@fleet-console/protocol/features/workspace/shared/companion-chat-placement";
import {
  QUICK_ADMIRAL_BUBBLE_MAX,
  QuickAdmiralBubbleStack,
  type CompanionWorkArea,
  type QuickAdmiralBubbleMessage,
} from "@fleet-console/screen/companion";

export type QuickBubblePreset = "default3" | "long5" | "longText" | "single" | "empty";

export const QUICK_BUBBLE_PRESETS: Readonly<Record<QuickBubblePreset, readonly QuickAdmiralBubbleMessage[]>> = {
  default3: [
    { id: "m1", text: "보리에게 결제 오류 재현과 원인 정리를 맡겼어요.", hasCard: false },
    { id: "m2", text: "해무가 모바일 접근성 점검을 마치고 PR #4095를 올렸습니다.", hasCard: false },
    { id: "m3", text: "지금 대기 중인 승인은 1건이에요. 바로 진행할까요?", hasCard: false },
  ],
  long5: [
    { id: "l1", text: "오전 9시 루틴 점검을 시작했어요.", hasCard: false },
    { id: "l2", text: "검색 화면 개선 목표의 임무 2건이 모두 끝났습니다.", hasCard: false },
    { id: "l3", text: "보리가 결제 중복 원인을 찾았어요. idempotency 키가 누락돼 있었습니다.", hasCard: false },
    { id: "l4", text: "관련 회귀 테스트를 추가했고 CI 검사가 모두 통과했어요.", hasCard: false },
    { id: "l5", text: "PR #4099 병합 준비가 끝났어요. 확인 후 알려 주세요.", hasCard: false },
  ],
  longText: [
    { id: "lt1", text: "방금 배포 로그와 사령관 보고 4건을 모두 대조해 봤어요. 핵심 원인부터 요약해 드릴게요.", hasCard: false },
    {
      id: "lt2",
      text: "1) 투명 창 경계에서 drop-shadow(20px)가 잘리지 않도록 좌우 28px·하단 26px 풀블리드 패딩을 확보했습니다.\n2) 화면 상단 모서리처럼 위 공간이 76px 미만으로 좁아지면 오래된 말부터 줄이거나 카드 아래로 자연스럽게 넘겨 잘림을 막았습니다.\n3) 긴 답이나 OpenUI 카드가 포함된 응답은 최신 말 4줄·이전 말 2줄로 정돈하고 채팅에서 이어 보게 했습니다.\n4) 자세한 표와 전체 로그 비교는 아래 채팅에서 바로 이어 보실 수 있습니다.",
      hasCard: true,
    },
  ],
  single: [
    { id: "s1", text: "준비됐어요. 어떤 일을 바로 맡길까요?", hasCard: false },
  ],
  empty: [],
};

export interface QuickBubblesPreviewProps {
  readonly open: boolean;
  readonly closing: boolean;
  readonly workArea: CompanionWorkArea;
  readonly anchor: CompanionPlacementAnchor | null;
  readonly theme: "dark" | "light";
  readonly locale: "ko" | "en";
  readonly reducedMotion: boolean;
  readonly messages: readonly QuickAdmiralBubbleMessage[];
  readonly withNoticeStrip: boolean;
  readonly onOpenChat: () => void;
}

export function QuickBubblesPreview({
  open,
  closing,
  workArea,
  anchor,
  theme,
  locale,
  reducedMotion,
  messages,
  withNoticeStrip,
  onOpenChat,
}: QuickBubblesPreviewProps) {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [cardHeight, setCardHeight] = useState(withNoticeStrip ? 148 : 96);
  const [draft, setDraft] = useState("");
  const isKo = locale === "ko";

  useEffect(() => {
    const el = stageRef.current;
    if (!el || typeof ResizeObserver === "undefined") return undefined;
    const measure = () => {
      const h = Math.ceil(el.offsetHeight);
      if (h > 0) setCardHeight(h);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [open, withNoticeStrip]);

  useEffect(() => {
    if (open && !closing) {
      inputRef.current?.focus({ preventScroll: true });
    }
  }, [open, closing]);

  if (!open) return null;

  const bounds = computeAdmiralQuickBounds(
    { x: 0, y: 0, width: workArea.width, height: workArea.height },
    anchor,
    { width: ADMIRAL_QUICK_WIDTH, height: cardHeight },
  );
  const side: "left" | "right" = anchor ? (anchor.x >= bounds.x + bounds.width / 2 ? "right" : "left") : "right";
  const shownMessages = messages.slice(-QUICK_ADMIRAL_BUBBLE_MAX);

  return (
    <div
      className="companion-chat-shell companion-chat-card harness-quick-card"
      data-form="quick"
      data-placed="true"
      data-closing={closing ? "true" : undefined}
      data-calm={reducedMotion ? "true" : undefined}
      data-testid="harness-quick-card"
      style={{
        left: bounds.x,
        top: bounds.y,
        width: bounds.width,
        height: bounds.height,
      }}
    >
      <div ref={stageRef} className="companion-admiral-stage" data-form="quick">
        <QuickAdmiralBubbleStack
          messages={shownMessages}
          language={locale}
          tone={theme}
          side={side}
          closing={closing}
          reducedMotion={reducedMotion}
          onChat={onOpenChat}
        />
        {withNoticeStrip ? (
          <div className="harness-quick-notice" data-testid="harness-quick-notice">
            <span>{isKo ? "승인 대기 1 · 질문 1" : "1 approval · 1 ask"}</span>
            <span>{isKo ? "맡기기 2건" : "2 delegations"}</span>
          </div>
        ) : null}
        <div className="harness-quick-modes">
          <span data-active="true">{isKo ? "채팅" : "Chat"}</span>
          <span>{isKo ? "전권 위임" : "Full command"}</span>
          <span>{isKo ? "작전 입안" : "Plan"}</span>
        </div>
        <div className="harness-quick-input-row">
          <input
            ref={inputRef}
            type="text"
            className="harness-quick-input"
            data-testid="harness-quick-input"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder={isKo ? "제독에게 무엇이든 물어보세요…" : "Ask Admiral anything…"}
          />
        </div>
      </div>
    </div>
  );
}
