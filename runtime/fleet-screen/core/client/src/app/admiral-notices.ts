import { useCallback, useEffect, useRef, useState } from "react";
import type { AdmiralTalk, AdmiralTalkNotice } from "@fleet-console/protocol/features/admiral/shared/admiral-talk";
import { collectAdmiralAskItems, directAskDelegationId } from "../../../../features/admiral/client/admiral-decision-dock.js";
import { closeAdmiralRailDrawer, focusAdmiralAsk, useAdmiralSettled } from "../../../../features/admiral/client/admiral-state.js";
import { companionChatSignals } from "./companion-chat-target.js";
import { useCompanionApprovals, useCompanionDirectAsks, useCompanionReviews, type CompanionNoticeFocus } from "./companion-notice-cards.js";
import { useReviewFold } from "./companion-review-fold.js";

/** 소식을 끝내 받지 못하면 더 기다리지 않는다. 늦게 와도 쓰던 글에서 끌고 가지 않게 한다. */
const NOTICE_WAIT_MS = 8_000;
const NO_LAUNCHES: readonly { readonly id: string }[] = [];

/** 제독의 대화에 서는 소식(승인, 질문, 검토)과, 고른 소식을 그 자리에서 펼치는 일. 콘솔과 퀵 입력, 바탕화면의 왼쪽 칸이 함께 쓴다. */
export function useAdmiralNotices({ enabled, talk, onShown, onReport }: {
  readonly enabled: boolean;
  readonly talk: AdmiralTalk;
  /** 고른 소식을 보여 줬다. */
  readonly onShown: () => void;
  /** 고른 것이 끝난 위임이다. */
  readonly onReport: (delegationId: string) => void;
}) {
  const { askNonce, notice } = companionChatSignals(talk);
  const { state } = useAdmiralSettled();
  const branches = state?.delegations;
  const launches = state?.approvals ?? NO_LAUNCHES;
  const focused = useRef(0);
  const [noticeFocus, setNoticeFocus] = useState<CompanionNoticeFocus | null>(null);
  const { answered, ...approvals } = useCompanionApprovals();
  const directAsks = useCompanionDirectAsks();
  const reviews = useCompanionReviews();
  const reviewFold = useReviewFold(reviews.items, approvals.items);

  useEffect(() => {
    if (!enabled || !askNonce || askNonce === focused.current || !branches) return;
    const delegated = collectAdmiralAskItems(branches)[0];
    const direct = directAsks.items[0];
    if (!delegated && !direct) return;
    focused.current = askNonce;
    closeAdmiralRailDrawer();
    if (delegated) focusAdmiralAsk(delegated.delegation.id, delegated.ask.id);
    else if (direct) focusAdmiralAsk(directAskDelegationId(direct.commodoreId), direct.ask.id);
  }, [askNonce, branches, directAsks, enabled]);

  const unfold = useCallback((section: CompanionNoticeFocus["section"], id: string) => {
    setNoticeFocus((current) => ({ section, id, nonce: (current?.nonce ?? 0) + 1 }));
  }, []);

  /** 고른 소식을 보여 줬으면 true. 아직 받지 못했거나 그사이 끝났으면 false. */
  const show = ({ kind, id }: AdmiralTalkNotice): boolean => {
    if (kind === "ask") {
      const askId = id.slice(id.indexOf(":") + 1);
      const delegated = collectAdmiralAskItems(branches ?? []).find((item) => item.ask.id === askId);
      const direct = directAsks.items.find((item) => item.ask.id === askId);
      if (delegated) focusAdmiralAsk(delegated.delegation.id, askId);
      else if (direct) focusAdmiralAsk(directAskDelegationId(direct.commodoreId), askId);
      if (!delegated && !direct) return false;
      unfold("ask", askId);
      return true;
    }
    if (kind === "approval") {
      if (approvals.items.some(({ item }) => item.id === id)) {
        unfold("cards", id);
        return true;
      }
      if (!launches.some((item) => item.id === id)) return false;
      unfold("launch", id);
      return true;
    }
    if (reviews.items.some(({ item }) => item.id === id)) {
      unfold("cards", id);
      return true;
    }
    if (!branches?.some((item) => item.id === id)) return false;
    onReport(id);
    return true;
  };
  // 바탕화면에서는 보여 줬다는 소식이 창을 가진 쪽을 다녀온 뒤에야 `notice`가 비워진다. 그동안 다시 보여 주지 않는다.
  const shownNotice = useRef(0);
  const allLoaded = Boolean(branches) && approvals.loaded && directAsks.loaded && reviews.loaded;
  useEffect(() => {
    // 제독 상태를 받기 전에는 질문이 어느 쪽 것인지 정해지지 않는다.
    if (!enabled || !notice || !branches || shownNotice.current === talk.selectionNonce) return undefined;
    closeAdmiralRailDrawer();
    if (show(notice)) {
      shownNotice.current = talk.selectionNonce;
      onShown();
      return undefined;
    }
    if (!allLoaded) {
      const timer = setTimeout(onShown, NOTICE_WAIT_MS);
      return () => clearTimeout(timer);
    }
    // 다른 곳에서 끝난 소식이다. 남은 것이 있으면 그다음 것을 보여 준다.
    const approval = approvals.items[0]?.item.id ?? launches[0]?.id;
    const ask = collectAdmiralAskItems(branches)[0]?.ask.id ?? directAsks.items[0]?.ask.id;
    const review = reviews.items[0]?.item.id;
    if (approval) show({ kind: "approval", id: approval });
    else if (ask) show({ kind: "ask", id: `:${ask}` });
    else if (review) show({ kind: "review", id: review });
    shownNotice.current = talk.selectionNonce;
    onShown();
    return undefined;
  });

  return { approvals, answered, directAsks, reviews, reviewFold, launches, noticeFocus, setNoticeFocus };
}
