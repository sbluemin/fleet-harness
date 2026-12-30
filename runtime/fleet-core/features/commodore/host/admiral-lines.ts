import { appendAdmiralLine, type CommodoreAdmiralLine, type CommodoreAdmiralReport, type CommodoreAdmiralStep } from "@fleet-console/protocol/features/commodore/shared/admiral-exchange";
import { isAdmiralDelegationEntry, type CommodoreTranscriptEntry } from "@fleet-console/protocol/features/commodore/shared/contracts/types";
import { agentWorkStepOfTool } from "../../execution/host/agent/chat-step.js";
import { BOARD_WRITE_TOOL_NAMES, COMMODORES_TOOL_NAMES } from "@fleet-console/protocol/features/commodore/shared/tool-names";

/** 제독에게 말하는 도구. 보고와 답은 그 글로 서므로 처리한 일로 세지 않는다. */
const REPORT_TOOL = "admiral_report";

/** 다른 실행기가 내장 도구를 부르는 이름. */
const PROVIDER_STEPS: Readonly<Record<string, CommodoreAdmiralStep>> = {
  read_file: "read", view_file: "read", find_by_name: "read", grep_search: "read", list_dir: "read",
  edit_file: "edit", write_file: "edit", run_command: "run", search_web: "fetch", read_url_content: "fetch",
};

function stepOf(name: string, goal: boolean): CommodoreAdmiralStep {
  if (goal || BOARD_WRITE_TOOL_NAMES.has(name)) return "goal";
  if (COMMODORES_TOOL_NAMES.has(name)) return "message";
  const step = PROVIDER_STEPS[name] ?? agentWorkStepOfTool(name);
  return step === "read" || step === "edit" || step === "run" || step === "fetch" ? step : "other";
}

/** 사람의 1:1 기록에 싣지 않고 제독과의 주고받음으로 보낼 줄인가. */
export function isAdmiralExchangeEntry(entry: CommodoreTranscriptEntry): boolean {
  return entry.kind === "admiral-question" || entry.kind === "admiral-answer" || isAdmiralDelegationEntry(entry);
}

/**
 * 기록 한 줄을 화면용으로 접는다. 도구 인자와 생각은 싣지 않는다. 세울 것이 없으면 null이다.
 * `skipped` 줄에는 위임 id가 없다. 새 칸을 더하면 이전 판이 그 줄을 건너뛰어 거둔 위임을 다시 실행하므로, 부르는 쪽이 가리킨 말에서 찾아 준다.
 */
export function admiralLine(entry: CommodoreTranscriptEntry, droppedDelegationId?: string): CommodoreAdmiralLine | null {
  const { seq, at } = entry;
  if (entry.kind === "skipped") return droppedDelegationId
    ? { seq, at, id: droppedDelegationId, kind: "dropped", recalled: entry.code === "delegation_recalled", error: entry.code, ...(entry.detail ? { detail: entry.detail } : {}) } : null;
  if (!isAdmiralExchangeEntry(entry)) return null;
  if (entry.kind === "admiral-question") return { seq, at, id: entry.queryId, kind: "request", text: entry.text, question: true };
  if (entry.kind === "admiral-answer") {
    const counts: Partial<Record<CommodoreAdmiralStep, number>> = {};
    // 회신한 도구 자신은 세지 않는다.
    for (const name of entry.tools ?? []) if (!COMMODORES_TOOL_NAMES.has(name)) { const step = stepOf(name, false); counts[step] = (counts[step] ?? 0) + 1; }
    return { seq, at, id: entry.queryId, kind: "end", outcome: entry.text === undefined ? "error" : "ok",
      reports: entry.text === undefined ? [] : [{ at, text: entry.text }],
      ...(Object.keys(counts).length ? { counts } : {}), ...(entry.error ? { error: entry.error } : {}) };
  }
  const id = (entry as { readonly admiralDelegationId: string }).admiralDelegationId;
  switch (entry.kind) {
    case "message": {
      const attachmentIds = entry.messageId ? entry.attachments?.flatMap(({ id, preview }) => preview ? [id] : []) ?? [] : [];
      return { seq, at, id, kind: "request", text: entry.text, ...(entry.messageId && attachmentIds.length ? { messageId: entry.messageId, attachmentIds } : {}) };
    }
    case "wake": return { seq, at, id, kind: "turn" };
    case "tool":
      if (entry.ok === false) return null;
      if (entry.name === REPORT_TOOL) return { seq, at, id, kind: "reported" };
      return { seq, at, id, kind: "steps", counts: { [stepOf(entry.name, entry.objectiveId !== undefined)]: 1 }, through: seq };
    case "text": return entry.text.trim() ? { seq, at, id, kind: "said", text: entry.text } : null;
    case "result": {
      const reports: CommodoreAdmiralReport[] = entry.delegationReport ? [{ at, text: entry.delegationReport.summary }] : [];
      return { seq, at, id, kind: "end", outcome: entry.outcome, reports, ...(entry.error ? { error: entry.error } : {}), ...(entry.detail ? { detail: entry.detail } : {}) };
    }
    case "delegation-progress": return { seq, at, id, kind: "progress", text: entry.summary };
    case "delegation-report": return { seq, at, id, kind: "report", reports: [{ at, text: entry.delegationReport.summary }] };
    case "error": return { seq, at, id, kind: "failed", error: entry.code, ...(entry.detail ? { detail: entry.detail } : {}) };
    case "ask": return { seq, at, id, kind: "ask" };
    case "ask-answered": return { seq, at, id, kind: "answered" };
    default: return null;
  }
}

/** 한 쪽의 줄을 접는다. 도구 줄은 하나로 모으므로 긴 위임도 몇 줄로 끝난다. */
export const foldAdmiralLines = (lines: readonly CommodoreAdmiralLine[]): readonly CommodoreAdmiralLine[] =>
  lines.reduce<readonly CommodoreAdmiralLine[]>(appendAdmiralLine, []);
