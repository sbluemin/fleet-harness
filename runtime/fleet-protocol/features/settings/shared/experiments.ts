/**
 * 실험 기능 설정 — 코어 설정의 한 항목이지만 형태는 SDK가 소유한다.
 *
 * 기능은 코어와 플러그인에 흩어져 있는데 저장은 코어 general 설정 한 곳이다. 같은 정제기를
 * 서버·브라우저·플러그인이 나눠 써야 기본값과 명시적으로 끈 설정을 일관되게 해석한다.
 *
 * 모델은 기능마다 고른다.
 * 파일 문서의 댓글·질문은 전용 세션 없이
 * 지휘관·사령관 입력창으로 가므로 자기 모델 좌표가 없다.
 */

import { AGENT_EFFORTS, isAgentEffort, type AgentEffort } from "../../models/shared/models.js";

/**
 * 모델·강도 좌표를 가진 보조 AI 표면. 사령관의 자율 운영은 Theater 별로 켜고 끈다.
 * `analyst`는 옛 클라이언트·플러그인의 ID 호환만 남기며 활성 목록에는 싣지 않는다.
 */
export type ExperimentAideId = "analyst" | "commodore";

export const EXPERIMENT_AIDES: readonly ExperimentAideId[] = ["commodore"];

/**
 * 보조 AI의 강도 어휘 — Agent SDK 세션이 받는 사다리 전체(low…max). 화면은 고른 모델의 사다리를 보이고, 실행은
 * 그 사다리 안으로 클램프한다(저장값은 고쳐 쓰지 않는다). `ultra`는 Claude Code 하네스 센티넬이라 여기 없다.
 */
export const EXPERIMENT_EFFORTS = AGENT_EFFORTS;
export type ExperimentEffort = AgentEffort;

export interface ExperimentAideSelection {
  readonly model: string;
  readonly effort: ExperimentEffort;
}

export interface ConsoleExperimentSettings {
  /** 컴퓨터 사용은 기본 켜짐이다. 기존 설정과의 호환을 위해 general.experiments에 저장한다. */
  readonly computerUse: boolean;
  /**
   * 컴퓨터 사용 중 full 원격 기기에 에이전트가 고른 창을 1초마다 정지 화면으로 보낸다(결정 8cd1a62d). 기본 켜짐이고
   * 호스트에서만 바꾼다. 저장값이 없으면 켜짐이다 — 꺼짐은 사람이 명시한 false 뿐이다.
   */
  readonly computerUseRemotePreview: boolean;
  /** 옛 클라이언트·플러그인 응답 호환 필드. 기능은 퇴역했으며 저장값·요청값과 무관하게 기본 좌표다. */
  readonly analystModel: string;
  readonly analystEffort: ExperimentEffort;
  /** 옛 클라이언트·플러그인 응답 호환 필드. 사령관은 상시 제공하며 옛 false 값도 true로 해석한다. */
  readonly commodore: boolean;
  readonly commodoreModel: string;
  readonly commodoreEffort: ExperimentEffort;
  /** 옛 클라이언트·플러그인 응답 호환 필드. TaskForce는 상시 제공하며 옛 false 값도 true로 해석한다. */
  readonly taskforce: boolean;
  /** 옛 클라이언트·플러그인 응답 호환 필드. 플로우(지휘판)는 상시 제공하며 옛 false 값도 true로 해석한다. */
  readonly commandBoard: boolean;
  /** 더 월드(The World) — 3D 초원 마을 인터페이스. 옵트인이며 기본 꺼짐이다. */
  readonly theWorld: boolean;
  /** Admiral — 사람의 단일 접점이 되어 사령관에게 업무를 라우팅·조율하는 1급 개인 에이전트. 옵트인이며 기본 꺼짐이다. */
  readonly admiral: boolean;
}

/**
 * 보조 AI의 기본 좌표 — 판단이 드는 일이라 Sonnet, 강도는 일상 단인 medium. 모델은 Claude 네이티브
 * 1M 별칭이다. 별칭은 CLI가 스스로 풀므로 세대를 고정하지 않는다.
 */
export const DEFAULT_EXPERIMENT_AIDE_SELECTION: ExperimentAideSelection = { model: "sonnet[1m]", effort: "medium" };

/** 사령관의 기본 좌표는 고정이다. Theater 별 좌표만 이 값을 덮는다. */
const COMMODORE_DEFAULT_SELECTION: ExperimentAideSelection = Object.freeze({ model: "opus[1m]", effort: "high" });

export const DEFAULT_EXPERIMENT_SETTINGS: ConsoleExperimentSettings = {
  computerUse: true,
  computerUseRemotePreview: true,
  analystModel: DEFAULT_EXPERIMENT_AIDE_SELECTION.model,
  analystEffort: DEFAULT_EXPERIMENT_AIDE_SELECTION.effort,
  commodore: true,
  commodoreModel: COMMODORE_DEFAULT_SELECTION.model,
  commodoreEffort: COMMODORE_DEFAULT_SELECTION.effort,
  taskforce: true,
  commandBoard: true,
  theWorld: false,
  admiral: false,
};

/**
 * 모델 선택지 — 플러그인이 내놓는 모델 한 줄. id는 Claude Code `--model`에 그대로 들어가는 값이다.
 * 나머지 필드는 설정 화면의 ModelPicker가 밴드·메타·강도 사다리를 그리는 데 쓰는 선택 정보다 —
 * 없으면 밴드는 id 형식(`codex--…`)에서 읽고, 메타와 사다리는 비운다.
 */
export interface ExperimentModelOption {
  readonly id: string;
  readonly label: string;
  /** 프로바이더 밴드를 id 형식 대신 명시할 때. 런치 글리프 id(`claude`·`codex`…)여야 한다. */
  readonly provider?: string;
  readonly contextWindow?: number | null;
  readonly effortLevels?: readonly string[];
}

const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._\-\[\]:]{0,127}$/u;

export function isExperimentModelId(value: unknown): value is string {
  return typeof value === "string" && MODEL_ID.test(value);
}

export function isExperimentEffort(value: unknown): value is ExperimentEffort {
  return isAgentEffort(value);
}

/**
 * 저장값·요청 본문·응답을 같은 규칙으로 정제한다. 알 수 없는 값은 기본값으로 떨어진다 —
 * 모델 필드가 비거나 깨져 있어도 기능이 모델 없이 도는 상태는 존재하지 않는다. 모르는 키는
 * 투영에서 빠지므로 다음 저장 때 디스크에서도 사라진다. 명시적인 응답 호환 필드는 남지만
 * 퇴역한 기능의 저장값은 읽지 않고 고정된 기본값으로 돌려준다.
 */
export function resolveExperimentSettings(value: unknown): ConsoleExperimentSettings {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return DEFAULT_EXPERIMENT_SETTINGS;
  const record = value as Record<string, unknown>;
  return {
    computerUse: record.computerUse !== false,
    computerUseRemotePreview: record.computerUseRemotePreview !== false,
    analystModel: DEFAULT_EXPERIMENT_AIDE_SELECTION.model,
    analystEffort: DEFAULT_EXPERIMENT_AIDE_SELECTION.effort,
    commodore: true,
    // 옛 설정과 응답의 필드 모양은 유지하되, 저장된 기본 좌표는 더 이상 읽지 않는다.
    commodoreModel: COMMODORE_DEFAULT_SELECTION.model,
    commodoreEffort: COMMODORE_DEFAULT_SELECTION.effort,
    taskforce: true,
    commandBoard: true,
    theWorld: record.theWorld === true,
    admiral: record.admiral === true,
  };
}

/** 한 보조 AI에 배정된 모델·강도. */
export function experimentAideSelection(_settings: ConsoleExperimentSettings, aide: ExperimentAideId): ExperimentAideSelection {
  return aide === "commodore" ? COMMODORE_DEFAULT_SELECTION : DEFAULT_EXPERIMENT_AIDE_SELECTION;
}
