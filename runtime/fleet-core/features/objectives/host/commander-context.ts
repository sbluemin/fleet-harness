/**
 * 지휘관 보드 첫 조회·차분 문맥 — `objective.commanderContext?` 를 조립한다.
 *
 * 지휘관 세션마다 첫 조회(`objective_mine`·`objective_read`)에서 범위 내 유효 상시 결정을
 * 우선순으로 싣고, 같은 세션의 이후 조회에서는 철회·정정·신규 변경분만 보낸다. 변경이 없으면
 * `undefined`를 돌려줘 응답 증분을 0으로 둔다. 새 세션으로 바뀌면 유효 결정을 처음부터 복원한다.
 *
 * 예산은 `objective` 객체에 `,"commanderContext":<json>` 이 덧붙을 때의 정확한 UTF-8 직렬화
 * 증분(최대 1024바이트)으로 잰다. 결정 본문은 자르지 않고 완결된 항목만 싣는다.
 */

export const MAX_COMMANDER_CONTEXT_BYTES = 1024;

/** `objective` 객체에 `"commanderContext":` 필드가 추가될 때의 JSON 키·구분자 오버헤드(UTF-8 바이트). */
const COMMANDER_CONTEXT_KEY_BYTES = Buffer.byteLength(',"commanderContext":', "utf8");

export interface StandingDecision {
  readonly id: string;
  readonly text: string;
}

export interface CommanderContext {
  readonly standingDecisions?: readonly StandingDecision[];
  readonly withdrawnIds?: readonly string[];
}

export interface CommanderContextTracker {
  read(objectiveId: string, sessionKey: string, decisions: readonly StandingDecision[] | undefined): CommanderContext | undefined;
}

interface SessionContextState {
  readonly sessionKey: string;
  /** 이 세션에 실제로 전달됐고 아직 철회되지 않은 결정(`id -> text`). */
  readonly delivered: Map<string, string>;
  /** 예산 초과로 건너뛴 미전달 결정(`id -> text`). 변경 없는 다음 조회에서 반복·누출하지 않게 기억한다. */
  readonly suppressed: Map<string, string>;
}

const normalizeDecisions = (raw: readonly StandingDecision[]): readonly StandingDecision[] => {
  const seen = new Set<string>();
  const normalized: StandingDecision[] = [];
  for (const entry of raw) {
    if (!entry.id || !entry.text || seen.has(entry.id)) continue;
    seen.add(entry.id);
    normalized.push({ id: entry.id, text: entry.text });
  }
  return normalized;
};

const buildContext = (
  standingDecisions: readonly StandingDecision[],
  withdrawnIds: readonly string[],
): CommanderContext | undefined => {
  if (standingDecisions.length === 0 && withdrawnIds.length === 0) return undefined;
  return {
    ...(standingDecisions.length > 0 ? { standingDecisions } : {}),
    ...(withdrawnIds.length > 0 ? { withdrawnIds } : {}),
  };
};

export function serializedCommanderContextBytes(context: CommanderContext): number {
  return COMMANDER_CONTEXT_KEY_BYTES + Buffer.byteLength(JSON.stringify(context), "utf8");
}

export function createCommanderContext(maxBytes = MAX_COMMANDER_CONTEXT_BYTES): CommanderContextTracker {
  const sessions = new Map<string, SessionContextState>();

  const fits = (standingDecisions: readonly StandingDecision[], withdrawnIds: readonly string[]): boolean => {
    const candidate = buildContext(standingDecisions, withdrawnIds);
    return candidate === undefined || serializedCommanderContextBytes(candidate) <= maxBytes;
  };

  return {
    read(objectiveId, sessionKey, rawDecisions) {
      if (rawDecisions === undefined) return undefined;

      const currentList = normalizeDecisions(rawDecisions);
      const currentById = new Map(currentList.map((entry) => [entry.id, entry.text] as const));
      const previous = sessions.get(objectiveId);
      const freshSession = !previous || previous.sessionKey !== sessionKey;
      const delivered = freshSession ? new Map<string, string>() : previous.delivered;
      const suppressed = freshSession ? new Map<string, string>() : previous.suppressed;

      if (!freshSession) {
        for (const id of [...suppressed.keys()]) {
          if (!currentById.has(id)) suppressed.delete(id);
        }
      }

      // 1) 철회 후보: 이 세션에 이미 전달한 결정 중 현재 목록에서 사라진 것.
      const withdrawnCandidates: string[] = [];
      for (const id of delivered.keys()) {
        if (!currentById.has(id)) withdrawnCandidates.push(id);
      }

      // 2) 정정 후보(이미 전달된 id의 본문 변경)와 3) 신규 후보(미전달·미억제 또는 억제 항목의 본문 변경).
      const revisionCandidates: StandingDecision[] = [];
      const additionCandidates: StandingDecision[] = [];
      for (const entry of currentList) {
        const prior = delivered.get(entry.id);
        if (prior !== undefined) {
          if (prior !== entry.text) revisionCandidates.push(entry);
        } else if (suppressed.get(entry.id) !== entry.text) {
          additionCandidates.push(entry);
        }
      }

      // 예산 배정 우선순: 철회 -> 정정 -> 신규(저장소 우선순 유지). 항목 본문은 자르지 않는다.
      const packedWithdrawn: string[] = [];
      for (const id of withdrawnCandidates) {
        if (fits([], [...packedWithdrawn, id])) packedWithdrawn.push(id);
      }

      const packedDecisions: StandingDecision[] = [];
      for (const entry of revisionCandidates) {
        if (fits([...packedDecisions, entry], packedWithdrawn)) packedDecisions.push(entry);
      }

      for (const entry of additionCandidates) {
        if (fits([...packedDecisions, entry], packedWithdrawn)) {
          packedDecisions.push(entry);
        } else {
          suppressed.set(entry.id, entry.text);
        }
      }

      for (const id of packedWithdrawn) delivered.delete(id);
      for (const entry of packedDecisions) {
        delivered.set(entry.id, entry.text);
        suppressed.delete(entry.id);
      }

      if (delivered.size === 0 && suppressed.size === 0) {
        sessions.delete(objectiveId);
      } else {
        sessions.set(objectiveId, { sessionKey, delivered, suppressed });
      }

      return buildContext(packedDecisions, packedWithdrawn);
    },
  };
}
