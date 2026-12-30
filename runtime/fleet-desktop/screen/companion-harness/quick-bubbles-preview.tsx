import { useEffect, useRef, useState } from "react";
import {
  ADMIRAL_QUICK_WIDTH,
  computeAdmiralQuickBounds,
  type CompanionPlacementAnchor,
} from "@fleet-console/protocol/features/companion/shared/companion-chat-placement";
import {
  QUICK_ADMIRAL_BUBBLE_MAX,
  QuickAdmiralBubbleStack,
  selectQuickAdmiralMessages,
  type CompanionWorkArea,
  type QuickAdmiralBubbleMessage,
} from "@fleet-console/screen/companion";

import { HARNESS_REPLIES } from "./transport";

export type QuickBubblePreset = "markdown" | "default3" | "long5" | "longText" | "cut3" | "veryLong" | "single" | "empty";

export const QUICK_BUBBLE_PRESETS: Readonly<Record<QuickBubblePreset, readonly QuickAdmiralBubbleMessage[]>> = {
  markdown: selectQuickAdmiralMessages(
    [HARNESS_REPLIES.short, `결제는 **한 번만** 됩니다.\n\n${HARNESS_REPLIES.list}`, HARNESS_REPLIES.long].map((text, index) => ({
      seq: index + 1, at: index + 1, kind: "text" as const, text,
      ...(index === 1 ? { answer: { questionIds: [], asked: [], fixes: [{ before: "두 번 됩니다", after: "한 번만 됩니다" }] } } : {}),
    })),
    { text: "", thinking: "" },
  ).items,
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
      source: "1) 투명 창 경계에서 **drop-shadow(20px)**가 잘리지 않도록 좌우 28px·하단 26px 풀블리드 패딩을 확보했습니다.\n2) 화면 상단 모서리처럼 위 공간이 76px 미만으로 좁아지면 오래된 말부터 줄이거나 카드 아래로 자연스럽게 넘겨 잘림을 막았습니다.\n3) 긴 답이나 OpenUI 카드가 포함된 응답은 최신 말 4줄·이전 말 2줄로 정돈했습니다.\n4) 자세한 표와 전체 로그 비교는 아래 카드에서 볼 수 있습니다.\n\n```openui-lang\nroot = Card(\"배포 비교\", [table, ask])\ntable = Table([\"항목\", \"전\", \"후\"], [[\"잘림\", \"3건\", \"0건\"], [\"뒤집힘\", \"2건\", \"0건\"]])\nask = Actions([Button(\"이대로 진행\", @ToAssistant(\"이대로 진행해 주세요\"))])\n```",
    },
  ],
  veryLong: [
    { id: "v1", text: "짧은 말이에요.", hasCard: false },
    { id: "v2", text: Array.from({ length: 40 }, (_, i) => `${i + 1}번째 문단입니다. 아주 긴 보고를 펼치면 말풍선은 화면 안에서 멈추고 글만 안에서 구릅니다.`).join("\n\n"), hasCard: false },
    { id: "v3", text: "확인이 끝나면 알려 주세요.", hasCard: false },
  ],
  cut3: [
    { id: "c1", text: "101개를 하나씩 여는 건 꽤 고된 항해죠. 제독이 더 월드 사령관에게 보급 상자 모두 열기 단추를 부탁했어요. 한 번에 열면 받은 물건을 종류별로 묶어 보여 주고, 같은 물건은 개수로 합칩니다.", hasCard: false },
    { id: "c2", text: "하늘의 링이 천사의 고리로 다시 떠오르겠네요. 제독이 더 월드 사령관에게 천사 세트와 하늘 링 보상을 이어 달라고 했어요. 이미 받은 사람의 물건은 그대로 둡니다.", hasCard: false },
    { id: "c3", text: "원탁의 빛이 켜지고 꺼지는 조건을 더 월드 사령관에게 물어봤어요. 계속 반복되는 게 의도된 연출인지, 상태가 흔들려 생긴 버그인지도 함께 확인해 달라고 했어요. 버그라면 고치지 말고 원인과 고치는 방법을 먼저 알려 달라고 했습니다. 답이 오면 바로 전할게요.", hasCard: false },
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
  readonly speaker?: string | undefined;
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
  speaker,
}: QuickBubblesPreviewProps) {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [cardHeight, setCardHeight] = useState(withNoticeStrip ? 148 : 96);
  const [draft, setDraft] = useState("");
  const [expandedId, setExpandedId] = useState<string | null>(null);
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
  const shownMessages = messages.filter((message, index) => message.id === expandedId || index >= messages.length - QUICK_ADMIRAL_BUBBLE_MAX);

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
          speaker={speaker}
          language={locale}
          tone={theme}
          side={side}
          closing={closing}
          reducedMotion={reducedMotion}
          expandedId={expandedId}
          onExpandedChange={setExpandedId}
          reply={{ send: setDraft, draft: setDraft }}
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
