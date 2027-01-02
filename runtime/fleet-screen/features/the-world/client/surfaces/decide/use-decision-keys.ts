import { useEffect, useRef, type RefObject } from "react";

const PICK = ".group-card-choice-pick:not(:disabled)";
const ANSWER = ".group-card-own-row > .group-card-send";
/** 승인, 완료, 모두 승인. 카드마다 하나뿐인 「지금 누를 것」이다. */
const APPROVE = ".approval-btn.is-primary, .group-card-foot > .group-card-send:not(.is-quiet)";
/** 앞의 답을 보낸 Enter가 새로 뜬 것까지 누르지 않게 한다. */
const SETTLE_MS = 600;

function isEditable(target: HTMLElement | null): boolean {
  return target !== null && (/^(?:INPUT|TEXTAREA|SELECT)$/.test(target.tagName) || target.isContentEditable);
}

/**
 * 숫자 키로 보기를 고르고 Enter로 답한다. 월드의 숫자(감정 표현)와 Enter(대화)보다 먼저 받는다.
 * 답하는 부품은 콘솔과 함께 쓰므로 고치지 않고, 사람이 누른 키를 그 부품의 버튼으로 옮긴다.
 */
export function useDecisionKeys(scopeRef: RefObject<HTMLElement | null>, itemKey: string | null, {
  enabled,
  enterApproves = false,
}: {
  readonly enabled: boolean;
  /** 승인과 완료도 Enter로 누른다. 점호에서만 켠다. */
  readonly enterApproves?: boolean | undefined;
}): void {
  const shownAt = useRef(0);
  useEffect(() => { shownAt.current = performance.now(); }, [itemKey]);

  useEffect(() => {
    if (!enabled) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
      if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
      const scope = scopeRef.current;
      const target = event.target instanceof HTMLElement ? event.target : null;
      if (!scope || isEditable(target)) return;
      const inside = target !== null && scope.contains(target);
      const take = () => { event.preventDefault(); event.stopImmediatePropagation(); };

      if (/^[1-9]$/.test(event.key)) {
        const picks = scope.querySelectorAll<HTMLButtonElement>(PICK);
        if (picks.length === 0) return;
        take();
        const pick = event.repeat ? undefined : picks[Number(event.key) - 1];
        pick?.click();
        pick?.scrollIntoView?.({ block: "nearest" });
        return;
      }
      if (event.key !== "Enter") return;
      const button = target?.closest("button, a");
      if (button) {
        // 고르지 않은 보기 위의 Enter는 고르고, 이미 고른 보기 위의 Enter는 답한다. 다른 버튼은 제 일을 한다.
        if (!inside || !button.matches(PICK) || button.getAttribute("aria-pressed") !== "true") return;
      }
      take();
      const submit = scope.querySelector<HTMLButtonElement>(ANSWER)
        ?? (enterApproves ? scope.querySelector<HTMLButtonElement>(APPROVE) : null);
      if (!submit || event.repeat || submit.disabled || performance.now() - shownAt.current < SETTLE_MS) return;
      submit.click();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [enabled, enterApproves, scopeRef]);
}
