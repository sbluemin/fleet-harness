/**
 * Objective이 아닌 새 세션 컴포저 '@' 행선지 하나.
 *
 * '@' 덱은 Objective 카테고리 아래에 이 기여를 `categoryLabel`별로 세운다. 호스트는 라벨의 뜻을
 * 해석하지 않는다 — 어느 플러그인의 무엇인지만 알고, 이름과 능력 문구는 그 표면을 가진 플러그인만
 * 안다.
 *
 * Objective 행선지와 달리 Theater도 활동 상태도 없다. 그래서 행은 상태 배지를 달지 않고,
 * 대신 `capabilityLabel`이 **고르기 전에** 무엇을 할 수 있는 대상인지 말한다 — 바로 윗줄의
 * Objective은 파일을 읽고 이 대상은 못 읽을 수 있어, 능력 차이를 선택 후에 알리면 늦다.
 */
/** 플러그인 행선지의 불투명 좌표. 이름·대화·권한은 계속 플러그인이 소유한다. */
export interface MentionTargetAddress {
  readonly pluginId: string;
  readonly targetId: string;
}

/** 새 세션 컴포저 입구는 없다. 플러그인은 이 능력으로 화면을 열지 않는다. */
export interface ClientComposerCapability {}
