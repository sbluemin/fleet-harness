import type { ModelCoordinate, ModelRoster, ModelRosterRow, ModelRosterTarget, ResolvedWireCoordinate } from "@fleet-console/protocol/features/models/shared/models";
/** 서버 쪽 모델 로스터 읽기. 저장값을 매번 읽으므로 모델 설정을 저장한 직후의 요청부터 새 로스터를 본다. */
export interface ModelRosterHost {
  roster(target: ModelRosterTarget): ModelRoster;
  /** 사람이 사령관 설정에 명시한 모델 하나만 검사한다. 라우팅 후보를 반환하지 않는다. */
  personModel(target: ModelRosterTarget, id: string): Promise<
    | { row: ModelRosterRow }
    | { error: "model_not_in_roster" | "provider_not_connected" | "provider_credentials_expired" | "provider_subscription_required" }
  >;
  /**
   * 저장 좌표를 로스터에 대조해 실행 좌표를 정한다. 저장값은 고쳐 쓰지 않는다. 명시한 좌표가 로스터 밖이면 원래 좌표와 `fallback:true`를 돌려준다.
   * 호출자는 다른 공급자로 실행하지 않는다. `fallback` 기본값은 명시한 모델이 없을 때만 쓴다.
   */
  resolve(stored: ModelCoordinate, target: ModelRosterTarget, fallback?: ModelCoordinate): ResolvedWireCoordinate;
  /**
   * Claude 별칭 wire id(`opus[1m]` 따위)를 이 Console이 띄우는 Claude Code가 그 별칭을 푸는 정식 id로 바꾼다. 1M 표기는
   * 그대로 둔다. Agent SDK의 내장 CLI는 별칭을 자기 버전의 표로 풀므로, 터미널 세션과 같은 모델로 세워야 하는 세션만
   * 고르는 통로다. Claude 별칭이 아니거나 아직 못 풀었으면 받은 값을 그대로 돌려주고, 실패하지 않는다.
   */
  pinClaudeVersion?(wireModel: string): Promise<string>;
  /**
   * 설치된 Claude Code에게 별칭이 가리키는 버전을 묻기 시작한다(기다리지 않는다). 표가 바뀌면 로스터 변경 알림이 나가
   * 열린 선택기가 버전 이름(`Opus 5.5`)으로 다시 읽는다. 처음 읽는 목록이 가족 이름(`Opus`)으로 굳지 않게 하는 통로다.
   */
  warmClaudeVersions?(): void;
  /**
   * 사람이 모델 설정에서 켠 모델의 정준 id(`opus[1m]`, `codex--gpt-6-luna`). 부를 때마다 저장값을 읽는다. 로스터와 달리 로그인은 보지 않는다.
   * 설정을 읽지 못하면 null이다 — 에이전트의 모델 선택을 확인하는 쪽은 추측으로 통과시키지 않는다.
   */
  enabled?(): ReadonlySet<string> | null;
  /** 로스터가 바뀐 직후 울린다. 요청마다 읽지 않는 상주 작업이 쓰는 통로다. */
  subscribe?(listener: () => void): () => void;
}
