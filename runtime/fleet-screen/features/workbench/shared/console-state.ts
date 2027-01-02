/** 화면 문맥 중 기능이 읽는 몫 — 지금 가리키는 사령관과 Objective, 그리고 지도의 여백. */
export interface ClientConsoleStateCapability {
  /** 지금 화면이 가리키는 사령관 UUID(새 세션·가운데 표면·대화 대상·활성 Objective). Theater 에서 찾지 않는다. 없으면 null. */
  getViewedCommodoreId?(): string | null;
  /**
   * 해당 Theater의 Inbox를 연다. 같은 폴더를 여러 사령관이 나눌 수 있으므로 요청한 쪽이 아는 사령관을 `commodoreId` 로
   * 싣는다. 그 사령관이 폴더를 가지고 있지 않거나 없으면 보고 있는 사령관·유일한 주인 순으로 정하고, 그래도 정해지지 않으면 호스트가
   * 사람에게 고르게 한다. 첫 주인을 고르지 않는다.
   */
  viewTheater?(theaterId: string, commodoreId?: string | null): void;
  /** 지금 활성인 Objective. 없으면 null. */
  getActiveObjectiveId(): string | null;
  /**
   * 지도(캔버스) 영역의 가로 인셋(px) — 왼쪽은 사이드바가, 오른쪽은 패널이 덮는 폭(띄움 간격 포함). 패널을 끄는 동안에도
   * 실시간으로 바뀐다. 화면 위에 따로 뜨는 면(서랍 등)이 지도를 넘지 않게 제 폭을 정할 때 쓴다.
   */
  getMapInsets?(): { readonly left: number; readonly right: number };
  /** `getMapInsets` 가 바뀔 때마다 — 사이드바 여닫기·폭 조절, 패널 열기·닫기·끌기. */
  subscribeMapInsets?(listener: () => void): () => void;
}

export interface ConsoleTheaterSummary {
  readonly id: string;
  /** 원래 Theater 이름 — 별칭이 있어도 바뀌지 않는다. */
  readonly label: string;
}

/** 조합이 주입하는 사령관 이름 편집. Workspace는 UUID 발급·저장 구현을 알지 않는다. */
export interface CommodoreAliasEditor {
  readonly clamp: (value: string) => string;
  readonly save: (theaterId: string, alias: string | null) => Promise<void>;
}
