import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { NOFOLLOW_FLAG, safeLstat, writeAtomicSync } from "@fleet-console/infra";
import { TASKFORCE_ID } from "@fleet-console/protocol/features/commodore/shared/contracts/taskforce";
import { TASKFORCE_SHORT_REF } from "../../commodore/host/taskforce-refs.js";
import type { StoredObjective } from "@fleet-console/protocol/features/objectives/shared/types";
import { z } from "zod";
import { looksSecret } from "../../commodore/host/memory.js";
import type { ConsoleToolCall } from "../../execution/shared/actions.js";
import type { CommodoreTurnBindings } from "../shared/commodore-board.js";

// UUID 정규식은 도구마다 광고하지 않고 입력·저장 파일에서만 검사한다.
const uuid = z.uuid();
const validId = z.string().refine((s) => uuid.safeParse(s).success);
const scopeId = z.string().min(1).max(128).describe("Objective whose workspace to manage.");
const person = z.strictObject({
  source: z.string().refine((s) => s === "own" || TASKFORCE_ID.test(s)),
  seq: z.number().int().positive(),
});
const inputPerson = z.strictObject({
  source: z.string().refine((s) => s === "own" || TASKFORCE_ID.test(s) || TASKFORCE_SHORT_REF.test(s)),
  seq: z.number().int().positive(),
});
const consults = z.array(z.strictObject({ objectiveId: z.string().min(1).max(128), consultId: validId }))
  .min(2).max(5).refine((refs) => new Set(refs.map((ref) => ref.objectiveId)).size === refs.length);
const version = z.number().int().positive();

// 의미와 적용 범위 판단은 사령관이 한다. 흔한 비밀·일회성 예외·허가 문구는 저장과 복원 양쪽에서 거절한다.
function reusable(value: string): boolean {
  const s = value.normalize("NFKC");
  if (looksSecret(s) || /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(s)) return false;
  if (/(?:bearer\s+\S+|sk-[\w-]{8,}|(?:token|authorization|api[_ -]?key|secret|password|비밀번호|토큰)\s*["']?\s*[:=]\s*\S+)/iu.test(s)) return false;
  if (/\b(?:just this once|this (?:time|objective|mission|run) only|one[- ](?:off|time))\b|이번(?:에만|만|\s*(?:목표|작업|임무|한\s*번))|일회성|한\s*번만/iu.test(s)) return false;
  if (/\b(?:pre[- ]?approved|permission (?:is )?granted|you (?:may|are authorized)|without (?:further )?(?:approval|permission)|(?:is|are) (?:authorized|approved|permitted|allowed))\b/iu.test(s)) return false;
  return !/(?:승인|허가|허용)\s*(?:없이|생략|완료|한다|합니다|됨|된|해도)|권한\s*부여|(?:배포|병합|결제|푸시|실행|접근)\s*(?:을|를)?\s*(?:승인|허가|허용)/u.test(s);
}
const text = z.string().trim().min(1).max(160).refine(reusable);
const why = z.string().trim().min(1).max(100).refine(reusable);
export const standingActions = {
  standing_list: { kind: "read", callers: ["commodore"], input: z.object({ scopeId }) },
  standing_save: { kind: "write", callers: ["commodore"], input: z.object({
    scopeId, text, why, standingId: validId.optional(), version: version.optional(),
    person: inputPerson.optional().describe("Person's standing instruction (own or TaskForce id + seq), or cite replies from 2+ objectives."),
    consults: consults.optional(),
  }) },
  standing_revoke: { kind: "write", callers: ["commodore"], input: z.object({ scopeId, standingId: validId, version }) },
} as const;
type Call = ConsoleToolCall<typeof standingActions>;
const decision = z.strictObject({
  id: validId, version, text, why, reviewedAt: z.number().int().nonnegative(),
  source: z.union([z.strictObject({ person }), z.strictObject({ consults })]),
});
type Decision = z.output<typeof decision>;
const MAX_ENTRIES = 32;
const MAX_FILE_BYTES = 128 * 1024;
const key = (s: string) => s.normalize("NFC").replace(/\s+/gu, " ");
const documentSchema = z.strictObject({
  format: z.literal(1), commodoreId: z.string(), workspace: z.string(),
  decisions: z.array(decision).max(MAX_ENTRIES),
});
type Document = z.output<typeof documentSchema>;

export class StandingError extends Error {}
type Location = { commodoreId: string; stored: StoredObjective; node: { readonly cwd?: string } | null };

function scopeOf({ commodoreId, stored, node }: Location) {
  const cwd = node?.cwd ?? stored.cwd;
  if (!cwd || !path.isAbsolute(cwd) || stored.removed || (node?.cwd && stored.cwd && node.cwd !== stored.cwd)) {
    throw new StandingError("standing_scope_unavailable");
  }
  // 배치용 Theater id와 모델이 보낸 경로를 쓰지 않는다. 고정된 작업 경로 자체도 도구 응답에 싣지 않는다.
  return { commodoreId, workspace: createHash("sha256").update(cwd).digest("hex") };
}

function open(dir: string, scope: ReturnType<typeof scopeOf>) {
  if (fs.realpathSync(dir) !== path.resolve(dir)) throw new StandingError("unsafe_path");
  const file = path.join(dir, "standing-" + scope.workspace + ".json");
  const stat = safeLstat(file);
  const save = (decisions: Decision[]) => {
    const data: Document = { format: 1, ...scope, decisions };
    const json = JSON.stringify(data) + "\n";
    if (Buffer.byteLength(json) > MAX_FILE_BYTES) throw new StandingError("standing_limit");
    writeAtomicSync(file, json);
  };
  if (!stat) return { decisions: [], save };
  // 빈 문서는 파일이 없을 때뿐이다. 손상·다른 소유자·링크는 전달도 덮어쓰기도 하지 않는다.
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > MAX_FILE_BYTES) throw new StandingError("standing_unavailable");
  const fd = fs.openSync(file, fs.constants.O_RDONLY | NOFOLLOW_FLAG);
  try {
    const opened = fs.fstatSync(fd);
    if (!opened.isFile() || opened.dev !== stat.dev || opened.ino !== stat.ino || opened.size > MAX_FILE_BYTES) throw new StandingError("standing_unavailable");
    const data = documentSchema.parse(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(fs.readFileSync(fd))));
    const { decisions } = data;
    if (data.commodoreId !== scope.commodoreId || data.workspace !== scope.workspace
      || new Set(decisions.map((d) => d.id)).size !== decisions.length
      || new Set(decisions.map((d) => key(d.text))).size !== decisions.length) throw new StandingError("standing_unavailable");
    // 사람의 상시 지시 우선. 같은 출처 종류 안에서는 최근 검토한 항목이 앞선다.
    decisions.sort((a, b) => Number("person" in b.source) - Number("person" in a.source) || b.reviewedAt - a.reviewedAt);
    return { decisions, save };
  } finally { fs.closeSync(fd); }
}

export function createStandingDecisions(locate: (id: string) => Location, dirFor: (owner: string) => string, now: () => number) {
  return {
    standingDecisions(objectiveId: string) {
      try {
        const scope = scopeOf(locate(objectiveId));
        return open(dirFor(scope.commodoreId), scope).decisions.map(({ id, text }) => ({ id, text }));
      } catch { return []; }
    },

    manageStanding(commodoreId: string, call: Call, isPersonSource: CommodoreTurnBindings["isPersonSource"]) {
      const scope = scopeOf(locate(call.scopeId));
      if (scope.commodoreId !== commodoreId) throw new StandingError("other_theater");
      const { decisions, save } = open(dirFor(commodoreId), scope);
      if (call.action === "standing_list") return { scope, decisions };
      const current = decisions.find((d) => d.id === call.standingId);
      if (call.standingId !== undefined && !current) throw new StandingError("unknown_standing_decision");
      if (current?.version !== call.version) throw new StandingError("standing_changed");
      const rest = decisions.filter((d) => d !== current);
      if (call.action === "standing_revoke") {
        save(rest);
        return { scope, revoked: call.standingId };
      }
      let source = current?.source;
      if (call.person) {
        if (call.consults || !isPersonSource?.(call.person)) throw new StandingError("invalid_standing_source");
        source = { person: call.person };
      } else if (call.consults) {
        for (const ref of call.consults) {
          const origin = locate(ref.objectiveId);
          const reply = origin.stored.consultations?.find((c) => c.id === ref.consultId)?.reply;
          if (origin.commodoreId !== commodoreId || scopeOf(origin).workspace !== scope.workspace
            || reply?.kind !== "advice" || typeof reply.by !== "object" || reply.by.kind !== "commodore" || reply.by.commodoreId !== commodoreId) {
            throw new StandingError("invalid_standing_source");
          }
        }
        source = { consults: call.consults };
      }
      if (!source) throw new StandingError("invalid_standing_source");
      const duplicate = rest.find((d) => key(d.text) === key(call.text));
      if (duplicate) {
        if (current) throw new StandingError("duplicate_standing_decision");
        return { scope, decision: duplicate, reused: true };
      }
      if (rest.length >= MAX_ENTRIES) throw new StandingError("standing_limit");
      const updated: Decision = {
        id: current?.id ?? randomUUID(), version: (current?.version ?? 0) + 1,
        source, text: call.text, why: call.why, reviewedAt: now(),
      };
      save([updated, ...rest]);
      return { scope, decision: updated };
    },
  };
}
