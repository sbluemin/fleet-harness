import { forwardRef, type ButtonHTMLAttributes, type HTMLAttributes, type ReactNode } from "react";

import { SubmitArrowIcon } from "./icons.js";

/**
 * 컴포저 빌딩블록 — 구조와 동작 문법만 소유하는 순수 프롭스 구동 조각들.
 *
 * 클래스는 전부 호출부가 넘긴다: 새 세션은 기존 `launch-*` 클래스를 그대로 실어
 * 재조립 전후 DOM이 달라지지 않고(외형 불변이 합격선), 다른 조립(채팅 컴포저)은 자기 CSS의
 * 클래스를 싣는다. 호스트와 플러그인 번들은 이 모듈을 각자 적재하므로 모듈 스코프 상태를
 * 두지 않는다 — 상태(초안·선택·접힘)는 언제나 조립 쪽이 가진다.
 */

/** 입력행(field) — 멘션 칩·입력·첨부 트레이가 앉는 첫 행. 접힘 중 inert는 호출부가 소유한다. */
export const ComposerField = forwardRef<HTMLDivElement, HTMLAttributes<HTMLDivElement>>(
  function ComposerField(props, ref) {
    return <div ref={ref} {...props} />;
  },
);







export interface ComposerSubmitButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  readonly children?: ReactNode;
}

/** 실행 버튼 — 시각 레이블이 없는 원형 버튼이라 이름(aria-label)은 호출부가 반드시 싣는다. */
export const ComposerSubmitButton = forwardRef<HTMLButtonElement, ComposerSubmitButtonProps>(
  function ComposerSubmitButton({ children, ...rest }, ref) {
    return (
      <button ref={ref} type="button" {...rest}>
        {children ?? <SubmitArrowIcon />}
      </button>
    );
  },
);
