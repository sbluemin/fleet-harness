/**
 * 사령관 세션의 MCP 묶음. 기억·루틴과 보드·사령관 도구가 이 하나다.
 * `console_` 이름이나 `console` 묶음으로는 싣지 않는다.
 */
export const FLEET_COMMODORE_TOOL_GROUP = "fleet-commodore";

/** 사령관 세션에 광고하는 성격별 보드 도구 다섯 개. `console_` 접두 없이 역할로 부른다. */
export const BOARD_VIEW_TOOL = "objective_view";
export const BOARD_MANAGE_TOOL = "objective_manage";
export const BOARD_RUN_TOOL = "objective_run";
export const BOARD_REVIEW_TOOL = "objective_review";
export const BOARD_CONSULT_TOOL = "objective_consult";
export const BOARD_SESSION_TOOLS = [
  BOARD_VIEW_TOOL,
  BOARD_MANAGE_TOOL,
  BOARD_RUN_TOOL,
  BOARD_REVIEW_TOOL,
  BOARD_CONSULT_TOOL,
] as const;

export const COMMODORES_TOOL = "commodores";

/** 「하던 일」 도구. 광고 이름을 바꿀 때는 이 한 줄만 고친다. */
export const ERRAND_TOOL = "errand";

/**
 * 저장된 기록에 남은 옛 이름. 화면·집계는 새 이름과 같이 알아본다.
 * 새 세션에 다시 광고하지 않는다. `console_` 도구는 이 이름을 그대로 쓴다.
 */
export const LEGACY_BOARD_TOOL = "objective";
export const LEGACY_BOARD_LIST_TOOL = "console_objectives";
export const LEGACY_BOARD_DETAIL_TOOL = "console_objectives_detail";
export const LEGACY_COMMODORES_TOOL = "console_commodores";

const COMMODORE_TOOL_RENAMES: Readonly<Record<string, string>> = {
  [LEGACY_COMMODORES_TOOL]: COMMODORES_TOOL,
  console_memory: "memory",
  console_conversation: "conversation",
  console_description: "description",
  console_ask: "ask",
  console_routines: "routines",
  [`console_${ERRAND_TOOL}`]: ERRAND_TOOL,
  console_taskforce: "taskforce",
};

/** defineConsoleTool 이 요구하는 `console_` 이름을 사령관 세션 광고 이름으로 옮긴다. 그 외는 그대로. */
export function commodoreSessionToolName(name: string): string {
  return COMMODORE_TOOL_RENAMES[name] ?? name;
}

/** 보드 쓰기로 세는 사령관 보드 도구. 연락·생성(`commodores`)은 세지 않는다. 옛 이름도 포함한다. */
export const BOARD_WRITE_TOOL_NAMES: ReadonlySet<string> = new Set([
  ...BOARD_SESSION_TOOLS,
  LEGACY_BOARD_TOOL,
  "objectives",
  LEGACY_BOARD_LIST_TOOL,
  LEGACY_BOARD_DETAIL_TOOL,
]);

export const COMMODORES_TOOL_NAMES: ReadonlySet<string> = new Set([COMMODORES_TOOL, LEGACY_COMMODORES_TOOL]);

/** 화면이 읽기 action 낱말을 옮기는 보드 도구. */
export const BOARD_TOOL_NAMES: ReadonlySet<string> = new Set([...BOARD_WRITE_TOOL_NAMES, ...COMMODORES_TOOL_NAMES]);
