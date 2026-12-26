import { randomUUID } from "node:crypto";
import path from "node:path";
import { z } from "zod";
import {
  buildShipConstraints,
  buildShipContext,
  buildShipGoal,
  DELEGATION_FIELD_LIMITS,
  type AdmiralPlan,
  type AdmiralPlanEdit,
  type AdmiralPlanLine,
  type AdmiralPlanOption,
  type AdmiralPlanShip,
} from "@fleet-console/protocol/features/admiral/shared/contracts";
import type { Crew } from "./crew.js";
import { createLedgerFile } from "./ledger-file.js";
import { planShipsSchema } from "./plan-schema.js";
import { openGoal, personPickedWhy, planMoveText, type PlanWord } from "./plan-words.js";
import { AdmiralRefusal } from "./refusal.js";
import { MAX_ADMIRAL_TASK_DESCRIPTION, MAX_ADMIRAL_TASK_TITLE } from "./tasks.js";

export const PLAN_FILE = "plan.json";
/** 갑판에 남겨 두는 말의 수. 오래된 것부터 지운다. */
const MAX_TALK = 60;

/** 세 칸+사람 원문 위임 상한에 맞춘 입안 한도. */
export const PLAN_LIMITS = {
  name: MAX_ADMIRAL_TASK_TITLE, aim: MAX_ADMIRAL_TASK_DESCRIPTION, due: 80, win: 240,
  context: DELEGATION_FIELD_LIMITS.context,
  goalHeadline: DELEGATION_FIELD_LIMITS.goalHeadline,
  goal: DELEGATION_FIELD_LIMITS.goal,
  personWords: DELEGATION_FIELD_LIMITS.personWords,
  why: 240, items: 12, question: 80,
  fallback: DELEGATION_FIELD_LIMITS.constraints,
  constraints: DELEGATION_FIELD_LIMITS.constraints,
} as const;

interface PlanLimitViolation {
  readonly field: string;
  readonly length?: number;
  readonly limit?: number;
  readonly issue?: "single_line";
  readonly shipId?: string;
  readonly edit?: number;
  readonly option?: number;
}

interface PlanTarget { readonly commodoreId?: string | undefined; readonly taskforceId?: string | undefined }
interface PlanShipText {
  readonly items?: readonly string[] | undefined;
  readonly personWords?: string | undefined;
  readonly constraints?: string | undefined;
  readonly wave?: number | undefined;
  readonly fallback?: string | undefined;
  readonly theaterId?: string | undefined;
}

export type AdmiralPlanChange =
  | { readonly op: "add"; readonly goal: string; readonly why: string; readonly goalOpen?: true } & PlanTarget & PlanShipText
  | { readonly op: "set"; readonly shipId?: string | undefined; readonly goal?: string | undefined; readonly why?: string | undefined } & PlanTarget & PlanShipText
  | { readonly op: "drop" | "hold" | "recall"; readonly shipId?: string | undefined } & PlanTarget
  | { readonly op: "undo" };

export interface AdmiralPlanRevision {
  readonly name?: string | undefined;
  readonly aim?: string | undefined;
  readonly due?: string | undefined;
  readonly win?: string | undefined;
  readonly edits?: readonly AdmiralPlanChange[] | undefined;
  /** 사람이 정할 것 하나. 선택지와 함께 선다. */
  readonly question?: string | undefined;
  /** 빈 배열이면 지난 제안을 지운다. */
  readonly options?: readonly { readonly label: string; readonly detail?: string | undefined; readonly edits?: readonly AdmiralPlanChange[] | undefined }[] | undefined;
}

export interface PlanLedgerDeps {
  readonly dataDir: string;
  readonly language: () => "en" | "ko";
  readonly crew: Pick<Crew, "target">;
  readonly commodore: (id: string) => { readonly name: string; readonly theaterIds: readonly string[] } | null;
  readonly taskforce: (id: string) => { readonly name: string; readonly members: number } | null;
  readonly changed: (plan: AdmiralPlan | null) => void;
  /** `talk`가 생기기 전에 저장한 입안의 말. 대화 기록에서 찾아 준다. */
  readonly history?: (planId: string) => readonly Pick<AdmiralPlanLine, "at" | "by" | "text">[];
  readonly now: () => number;
}

/** 되돌리기가 돌아갈 모습. 대화·의견·제안은 되돌리지 않는다. */
interface Roster {
  readonly name: string;
  readonly aim: string;
  readonly due?: string | undefined;
  readonly win?: string | undefined;
  readonly ships: readonly AdmiralPlanShip[];
  readonly aside: readonly AdmiralPlanShip[];
}

const rosterShape = {
  name: z.string(), aim: z.string(), due: z.string().optional(), win: z.string().optional(),
  ships: planShipsSchema, aside: planShipsSchema,
};
const changeSchema = z.custom<AdmiralPlanChange>((value) => !!value && typeof value === "object" && typeof (value as { op?: unknown }).op === "string");
const fileSchema = z.object({
  version: z.literal(1),
  record: z.object({
    plan: z.object({
      id: z.string().min(1), rev: z.number().int().nonnegative(), ...rosterShape,
      moves: z.array(z.object({ id: z.string().min(1), at: z.number(), by: z.enum(["person", "admiral"]), text: z.string() })),
      proposal: z.object({
        id: z.string().min(1),
        question: z.string().optional(),
        options: z.array(z.object({ id: z.string().min(1), label: z.string(), detail: z.string().optional(), ships: planShipsSchema.optional() })),
      }).optional(),
      talk: z.array(z.object({
        id: z.string().min(1), at: z.number(), by: z.enum(["person", "admiral", "commodore"]), commodoreId: z.string().min(1).optional(), to: z.string().min(1).optional(),
        text: z.string(), status: z.enum(["thinking", "failed"]).optional(),
      })).optional(),
      talking: z.literal(true).optional(),
      /** 옛 앱이 이 파일을 다시 읽을 수 있게 자리만 남긴다. 옛 파일에는 사령관의 세 줄 답이 들어 있다. */
      consults: z.array(z.object({
        id: z.string().min(1), commodoreId: z.string().min(1), status: z.string(), at: z.number(),
        approach: z.string().optional(), fallback: z.string().optional(), check: z.string().optional(),
      })).default([]),
      createdAt: z.number(), updatedAt: z.number(),
    }),
    /** `moves`와 같은 순서. 그 자리 바로 앞의 모습이다. */
    before: z.array(z.object(rosterShape)),
    /** 고를 수 있는 답이 실제로 할 편집. 미리보기와 같은 길로 다시 적용한다. */
    offers: z.record(z.string(), z.array(changeSchema)),
    nextShip: z.number().int().min(1),
    messageSeqs: z.array(z.number().int().positive()),
  }).refine((record) => record.before.length === record.plan.moves.length).nullable(),
});
type SavedRecord = NonNullable<z.output<typeof fileSchema>["record"]>;
type PlanRecord = Omit<SavedRecord, "plan"> & { readonly plan: Omit<SavedRecord["plan"], "talk" | "consults"> & { talk: Mutable<AdmiralPlanLine>[]; consults: never[] } };

/**
 * 저장된 입안을 지금 모양으로 읽는다. 콘솔이 꺼진 사이 하던 말은 이어지지 않으므로 답하지 못한 것으로 닫고,
 * 대화도 멈춘 것으로 둔다. `talk`가 없던 옛 입안은 대화 기록과 사령관의 답을 말로 옮긴다.
 */
function restored(saved: SavedRecord, history: PlanLedgerDeps["history"]): PlanRecord {
  const { talk, talking: _stopped, consults, ...plan } = saved.plan;
  const lines: readonly Mutable<AdmiralPlanLine>[] = talk ?? [
    ...(history?.(plan.id) ?? []).map((line, index) => ({ ...line, id: `l_${index}_${line.at}` })),
    ...consults.map(({ id, commodoreId, status, at, approach, fallback, check }) => ({
      id, at, by: "commodore" as const, commodoreId, text: [approach, fallback, check].filter(Boolean).join(" "),
      ...(status === "answered" ? {} : { status: "failed" as const }),
    })),
  ].sort((a, b) => a.at - b.at).slice(-MAX_TALK);
  return {
    ...saved,
    plan: { ...plan, consults: [], talk: lines.map((line) => line.status === "thinking" ? { ...line, status: "failed" as const } : line) },
  };
}

const rosterOf = ({ name, aim, due, win, ships, aside }: Roster): Roster =>
  ({ name, aim, ...(due ? { due } : {}), ...(win ? { win } : {}), ships, aside });
const sameRoster = (a: Roster, b: Roster) => JSON.stringify(rosterOf(a)) === JSON.stringify(rosterOf(b));

function requiredText(value: string | undefined, field: "goal" | "why" | "label"): string {
  const text = value?.trim();
  if (!text) throw new AdmiralRefusal(`${field}_required`);
  return text;
}

function cleanItems(items: readonly string[]): string[] {
  return items.map((item) => item.trim()).filter(Boolean);
}

/** 진은 1부터 빈 번호 없이 센다. 화면에 보이는 번호와 떠나는 순서가 언제나 같다. */
function closeWaves(ships: readonly AdmiralPlanShip[]): readonly AdmiralPlanShip[] {
  const waves = [...new Set(ships.map((ship) => ship.wave))].sort((a, b) => a - b);
  return ships.map((ship) => {
    const wave = waves.indexOf(ship.wave) + 1;
    return wave === ship.wave ? ship : { ...ship, wave };
  });
}

/**
 * 입안 중인 작전 하나의 원장 — `admiral/plan.json`.
 * 사람과 제독의 편집이 같은 길을 지나고, 한 묶음은 전부 되거나 전부 안 된다. 되돌리기도 그 묶음 단위다.
 */
export function createPlanLedger(deps: PlanLedgerDeps) {
  const file = createLedgerFile(path.join(deps.dataDir, PLAN_FILE), fileSchema);
  const saved = file.read()?.record;
  let record: PlanRecord | null = saved ? restored(saved, deps.history) : null;

  const commit = (next: PlanRecord | null) => {
    file.write({ version: 1, record: next });
    record = next;
    deps.changed(next?.plan ?? null);
  };
  const open = (planId?: string): PlanRecord => {
    if (!record || (planId !== undefined && record.plan.id !== planId)) throw new AdmiralRefusal("unknown_plan");
    return record;
  };

  const resolveTarget = (target: PlanTarget): { readonly target: PlanTarget; readonly theaterIds: readonly string[] } => {
    if (!target.commodoreId === !target.taskforceId) throw new AdmiralRefusal("one_target_required");
    if (target.commodoreId) {
      const commodore = deps.commodore(target.commodoreId);
      if (!commodore) throw new AdmiralRefusal("unknown_commodore", { commodoreId: target.commodoreId });
      return { target: { commodoreId: target.commodoreId }, theaterIds: commodore.theaterIds };
    }
    const taskforce = deps.taskforce(target.taskforceId!);
    if (!taskforce) throw new AdmiralRefusal("unknown_taskforce", { taskforceId: target.taskforceId });
    if (!taskforce.members) throw new AdmiralRefusal("taskforce_empty", { taskforceId: target.taskforceId });
    return { target: { taskforceId: target.taskforceId }, theaterIds: [] };
  };
  const nameOf = (ship: PlanTarget): string =>
    (ship.commodoreId ? deps.commodore(ship.commodoreId)?.name : ship.taskforceId ? deps.taskforce(ship.taskforceId)?.name : undefined) ?? "?";

  /** 이름으로 가리킨 상대를 번호로 바꾼다. 배 번호로 짚었거나 이미 편성에 있는 상대면 명단을 보지 않으므로, 사라진 사령관의 배도 내릴 수 있다. */
  const identified = (change: AdmiralPlanChange, roster: Pick<Roster, "ships" | "aside">): AdmiralPlanChange => {
    if (change.op === "undo" || (change.op !== "add" && change.op !== "set" && change.shipId !== undefined)) return change;
    const aboard = change.op !== "add" && [...roster.ships, ...roster.aside].some((ship) =>
      change.taskforceId ? ship.taskforceId === change.taskforceId : !!change.commodoreId && ship.commodoreId === change.commodoreId);
    return aboard ? change : deps.crew.target(change);
  };

  /**
   * 편집 묶음을 차례로 적용한다. 하나라도 틀리면 몇 번째인지와 함께 던지고 아무것도 남기지 않는다.
   * 적용한 편집은 번호로 바꾼 모양으로 돌려준다. 제안으로 저장해 두어도 이름이 바뀌는 데 흔들리지 않는다.
   */
  const apply = (
    start: Roster,
    firstShip: number,
    changes: readonly AdmiralPlanChange[],
    violations: PlanLimitViolation[],
    option?: number,
  ) => {
    let ships = [...start.ships];
    let aside = [...start.aside];
    let nextShip = firstShip;
    const checkedConstraints = new Set<string>();
    const words: ((after: ReadonlyMap<string, AdmiralPlanShip>) => PlanWord | null)[] = [];
    const note = (violation: PlanLimitViolation) => {
      violations.push(option !== undefined ? { ...violation, option } : violation);
    };
    const checkGoalHeadline = (goal: string, edit: number) => {
      if (/[\r\n]/u.test(goal)) note({ field: "goal", issue: "single_line", edit });
      if (goal.length > PLAN_LIMITS.goalHeadline) note({ field: "goal", length: goal.length, limit: PLAN_LIMITS.goalHeadline, edit });
    };
    const checkGoalWithItems = (goal: string, items: readonly string[], edit: number) => {
      if (items.length > PLAN_LIMITS.items) note({ field: "items", length: items.length, limit: PLAN_LIMITS.items, edit });
      const combined = buildShipGoal(goal, items);
      if (combined.length > PLAN_LIMITS.goal) note({ field: "goal", length: combined.length, limit: PLAN_LIMITS.goal, edit });
    };
    const checkPersonWords = (personWords: string, edit: number) => {
      if (personWords.length > PLAN_LIMITS.personWords) note({ field: "personWords", length: personWords.length, limit: PLAN_LIMITS.personWords, edit });
    };
    const checkConstraints = (fallback: string, constraints: string, shipId: string, edit: number) => {
      checkedConstraints.add(shipId);
      const combined = buildShipConstraints({ due: start.due, fallback: fallback || undefined, constraints: constraints || undefined }, deps.language());
      if (combined && combined.length > PLAN_LIMITS.constraints) {
        note({ field: "constraints", length: combined.length, limit: PLAN_LIMITS.constraints, shipId, edit });
      }
    };
    const checkTheater = (theaterId: string | undefined, allowed: readonly string[]) => {
      if (theaterId && !allowed.includes(theaterId)) throw new AdmiralRefusal("unknown_theater", { theaterId });
      return theaterId ? { theaterId } : {};
    };
    /** 같은 묶음에서 방금 부른 배에는 아직 번호를 댈 수 없다. 그 사령관의 배가 한 척이면 그 배로 본다. */
    const onlyShipOf = ({ commodoreId, taskforceId }: PlanTarget): string | undefined => {
      const rows = [...ships, ...aside].filter((ship) => taskforceId ? ship.taskforceId === taskforceId : !!commodoreId && ship.commodoreId === commodoreId);
      return rows.length === 1 ? rows[0]!.id : undefined;
    };
    const step = (change: AdmiralPlanChange, edit: number) => {
      if (change.op === "undo") throw new AdmiralRefusal("undo_must_be_alone");
      if (change.op === "add") {
        const { target, theaterIds } = resolveTarget(change);
        const shipId = `s${nextShip}`;
        const goal = requiredText(change.goal, "goal");
        checkGoalHeadline(goal, edit);
        const why = requiredText(change.why, "why");
        if (why.length > PLAN_LIMITS.why) note({ field: "why", length: why.length, limit: PLAN_LIMITS.why, edit });
        const items = cleanItems(change.items ?? []);
        if (change.items !== undefined) checkGoalWithItems(goal, items, edit);
        const personWords = change.personWords?.trim() ?? "";
        if (personWords) checkPersonWords(personWords, edit);
        const constraints = change.constraints?.trim() ?? "";
        const fallback = change.fallback?.trim() ?? "";
        if (constraints || fallback) checkConstraints(fallback, constraints, shipId, edit);
        const ship: AdmiralPlanShip = {
          id: shipId, ...target, ...checkTheater(change.theaterId, theaterIds),
          goal, ...(change.goalOpen ? { goalOpen: true as const } : {}), items, ...(personWords ? { personWords } : {}), ...(constraints ? { constraints } : {}), why,
          wave: Math.max(1, Math.trunc(change.wave ?? 1)),
          ...(fallback ? { fallback } : {}),
        };
        nextShip += 1;
        ships.push(ship);
        words.push(() => ({ kind: "called", name: nameOf(ship) }));
        return;
      }
      const shipId = change.shipId ?? onlyShipOf(change);
      const sailing = ships.find((ship) => ship.id === shipId);
      const waiting = aside.find((ship) => ship.id === shipId);
      const ship = sailing ?? waiting;
      if (!ship) throw new AdmiralRefusal("unknown_ship", { shipId });
      if (change.op !== "set") {
        if (change.op === "recall") {
          if (!waiting) return;
          resolveTarget(waiting);
          aside = aside.filter((row) => row !== waiting);
          const { how: _aside, ...back } = waiting;
          ships = [...ships, back];
        } else if (sailing) {
          ships = ships.filter((row) => row !== sailing);
          aside = [...aside, { ...sailing, how: change.op }];
        } else if (change.op === "drop") {
          // 이미 곁에 둔 배를 또 내리면 완전히 뺀다. 되돌리기로는 돌아온다.
          aside = aside.filter((row) => row !== waiting);
        } else if (waiting!.how !== "hold") {
          aside = aside.map((row) => row === waiting ? { ...row, how: "hold" as const } : row);
        } else return;
        const kind = change.op === "recall" ? "recalled" : change.op === "drop" ? "dropped" : "held";
        words.push(() => ({ kind, name: nameOf(ship) }));
        return;
      }
      if (!sailing) throw new AdmiralRefusal("ship_set_aside", { shipId });
      const moved = (change.commodoreId ?? change.taskforceId) !== undefined
        && (change.commodoreId !== sailing.commodoreId || change.taskforceId !== sailing.taskforceId);
      const { target, theaterIds } = resolveTarget(moved ? change : sailing);
      // 사령관이 바뀌면 앞 사령관을 부른 이유를 물려받지 않는다.
      const why = change.why !== undefined || moved ? requiredText(change.why, "why") : sailing.why;
      if ((change.why !== undefined || moved) && why.length > PLAN_LIMITS.why) {
        note({ field: "why", length: why.length, limit: PLAN_LIMITS.why, shipId: sailing.id, edit });
      }
      const theaterId = change.theaterId ?? (moved ? undefined : sailing.theaterId);
      const goal = change.goal !== undefined ? requiredText(change.goal, "goal") : sailing.goal;
      const goalChanged = change.goal !== undefined && goal !== sailing.goal;
      if (goalChanged) checkGoalHeadline(goal, edit);
      const items = change.items !== undefined ? cleanItems(change.items) : sailing.items;
      if (goalChanged || change.items !== undefined) checkGoalWithItems(goal, items, edit);
      const personWords = change.personWords !== undefined ? change.personWords.trim() : (sailing.personWords ?? "");
      if (change.personWords !== undefined && personWords) checkPersonWords(personWords, edit);
      const constraints = change.constraints !== undefined ? change.constraints.trim() : (sailing.constraints ?? "");
      const fallback = change.fallback !== undefined ? change.fallback.trim() : (sailing.fallback ?? "");
      if ((change.constraints !== undefined && constraints !== (sailing.constraints ?? ""))
        || (change.fallback !== undefined && fallback !== (sailing.fallback ?? ""))) {
        checkConstraints(fallback, constraints, sailing.id, edit);
      }
      const next: AdmiralPlanShip = {
        id: sailing.id, ...target, ...checkTheater(theaterId || undefined, theaterIds),
        goal, ...(sailing.goalOpen && change.goal === undefined ? { goalOpen: true as const } : {}), items, ...(personWords ? { personWords } : {}), ...(constraints ? { constraints } : {}), why,
        wave: change.wave !== undefined ? Math.max(1, Math.trunc(change.wave)) : sailing.wave,
        ...(fallback ? { fallback } : {}),
      };
      ships = ships.map((row) => row === sailing ? next : row);
      if (moved) words.push(() => ({ kind: "assigned", goal: next.goal, name: nameOf(next) }));
      if (next.wave !== sailing.wave) {
        words.push((after) => {
          const wave = after.get(next.id)?.wave;
          return wave === undefined || wave === sailing.wave ? null : { kind: wave > sailing.wave ? "later" : "sooner", goal: next.goal, wave };
        });
      }
      const written = ({ goal: g, items: it, personWords: pw, constraints: cs, fallback: blocked, theaterId: place }: AdmiralPlanShip) =>
        JSON.stringify([g, it, pw, cs, blocked, place]);
      if (!moved && written(next) !== written(sailing)) words.push(() => ({ kind: "revised", name: nameOf(next) }));
    };
    const applied: AdmiralPlanChange[] = [];
    changes.forEach((raw, edit) => {
      try {
        const change = identified(raw, { ships, aside });
        step(change, edit);
        applied.push(change);
      }
      catch (error) { throw error instanceof AdmiralRefusal ? new AdmiralRefusal(error.message, { edit, ...error.details }) : error; }
    });
    const closed = closeWaves(ships);
    const after = new Map(closed.map((ship) => [ship.id, ship]));
    return { roster: { ...start, ships: closed, aside }, nextShip, applied, checkedConstraints, words: words.flatMap((word) => word(after) ?? []) };
  };

  /** 바뀐 편성을 한 번에 저장한다. 지난 제안은 더는 이 편성의 것이 아니므로 사라진다. */
  const settle = (current: PlanRecord, roster: Roster, nextShip: number, words: readonly PlanWord[], by: "person" | "admiral"): PlanRecord => {
    const before = rosterOf(current.plan);
    if (sameRoster(before, roster)) return current;
    const at = deps.now();
    const { proposal: _stale, name: _name, aim: _aim, due: _due, win: _win, ships: _ships, aside: _aside, ...kept } = current.plan;
    // 첫 편성은 바꾼 것이 아니다. 되돌리기는 첫 편성까지만 간다.
    const drafting = !current.plan.ships.length && !current.plan.aside.length && !current.plan.moves.length;
    const move = { id: `m_${randomUUID()}`, at, by, text: planMoveText(words, deps.language()) };
    return {
      ...current,
      plan: {
        ...kept, ...mutable(rosterOf(roster)), rev: kept.rev + 1, updatedAt: at,
        ...(drafting ? {} : { moves: [...kept.moves, move] }),
      },
      ...(drafting ? {} : { before: [...current.before, mutable(before)] }),
      offers: {}, nextShip,
    };
  };

  const undone = (current: PlanRecord, moveId?: string): PlanRecord => {
    const { plan, before } = current;
    const at = moveId === undefined ? plan.moves.length - 1 : plan.moves.findIndex((move) => move.id === moveId);
    if (at < 0) throw new AdmiralRefusal(moveId === undefined ? "nothing_to_undo" : "unknown_move");
    const { proposal: _stale, due: _due, win: _win, ...kept } = plan;
    // rev는 되돌아가지 않는다. 예전에 본 편성으로 개시하는 일을 막는다.
    return {
      ...current, offers: {}, before: before.slice(0, at),
      plan: { ...kept, ...before[at]!, moves: plan.moves.slice(0, at), rev: plan.rev + 1, updatedAt: deps.now() },
    };
  };

  const revised = (current: PlanRecord, input: AdmiralPlanRevision, by: "person" | "admiral"): PlanRecord => {
    const edits = input.edits ?? [];
    const words: PlanWord[] = [];
    const violations: PlanLimitViolation[] = [];
    const touched = new Set<"name" | "aim" | "due" | "win">();
    const before = rosterOf(current.plan);
    const text = (field: "name" | "aim" | "due" | "win") => {
      const value = input[field];
      if (value === undefined) return {};
      const next = value.trim();
      if (next === (before[field] ?? "")) return {};
      touched.add(field);
      if (next.length > PLAN_LIMITS[field]) violations.push({ field, length: next.length, limit: PLAN_LIMITS[field] });
      if (field === "name") { if (next) words.push({ kind: "named", name: next }); }
      else words.push({ kind: field });
      return { [field]: next || (field === "name" || field === "aim" ? "" : undefined) };
    };
    const meta = { ...text("name"), ...text("aim"), ...text("due"), ...text("win") };
    const mergedMeta = { ...before, ...meta };
    if (touched.has("name") || touched.has("aim") || touched.has("win")) {
      const context = buildShipContext({ name: mergedMeta.name, aim: mergedMeta.aim, win: mergedMeta.win }, deps.language());
      if (context.length > PLAN_LIMITS.context) {
        violations.push({ field: "context", length: context.length, limit: PLAN_LIMITS.context });
      }
    }
    let next: PlanRecord;
    if (edits.some((edit) => edit.op === "undo")) {
      if (edits.length > 1 || Object.keys(meta).length) throw new AdmiralRefusal("undo_must_be_alone");
      next = undone(current);
    } else {
      const applied = apply(mergedMeta, current.nextShip, edits, violations);
      if (touched.has("due") && applied.roster.due) {
        for (const ship of [...applied.roster.ships, ...applied.roster.aside]) {
          if (applied.checkedConstraints.has(ship.id)) continue;
          const combined = buildShipConstraints({ due: applied.roster.due, fallback: ship.fallback, constraints: ship.constraints }, deps.language());
          if (combined && combined.length > PLAN_LIMITS.constraints) {
            violations.push({ field: "constraints", shipId: ship.id, length: combined.length, limit: PLAN_LIMITS.constraints });
          }
        }
      }
      if (violations.length) throw new AdmiralRefusal("plan_text_too_long", { violations });
      next = settle(current, applied.roster, applied.nextShip, [...applied.words, ...words], by);
    }
    if (!input.options) return next;
    const offers: Record<string, AdmiralPlanChange[]> = {};
    const optionViolations: PlanLimitViolation[] = [];
    const question = input.question?.trim();
    if (question && question.length > PLAN_LIMITS.question) optionViolations.push({ field: "question", length: question.length, limit: PLAN_LIMITS.question });
    const options = input.options.map((option, index): AdmiralPlanOption => {
      const id = `o${index + 1}`;
      try {
        const label = requiredText(option.label, "label");
        if (label.length > PLAN_LIMITS.why) optionViolations.push({ field: "label", length: label.length, limit: PLAN_LIMITS.why, option: index });
        const detail = option.detail?.trim();
        const outcome = option.edits?.length ? apply(rosterOf(next.plan), next.nextShip, option.edits, optionViolations, index) : undefined;
        const preview = outcome?.roster.ships;
        offers[id] = outcome?.applied ?? [];
        return { id, label, ...(detail ? { detail } : {}), ...(preview ? { ships: preview } : {}) };
      } catch (error) {
        throw error instanceof AdmiralRefusal ? new AdmiralRefusal(error.message, { option: index, ...error.details }) : error;
      }
    });
    if (optionViolations.length) throw new AdmiralRefusal("plan_text_too_long", { violations: optionViolations });
    const { proposal: _previous, ...plan } = next.plan;
    return {
      ...next, offers,
      plan: { ...plan, updatedAt: deps.now(), ...(options.length ? { proposal: { id: `p_${randomUUID()}`, ...(question ? { question } : {}), options: mutable(options) } } : {}) },
    };
  };

  /**
   * 사람이 편성을 고쳐도 물어 둔 것이 아직 유효하면 그대로 묻는다. 미리보기는 새 편성으로 다시 그린다.
   * 답 하나라도 더는 할 수 없거나 이미 그렇게 됐으면 물을 것이 달라진 것이므로 지운다.
   */
  const keepOffer = (current: PlanRecord, next: PlanRecord): PlanRecord => {
    const { proposal } = current.plan;
    if (next === current || !proposal) return next;
    const roster = rosterOf(next.plan);
    const options: AdmiralPlanOption[] = [];
    for (const option of proposal.options) {
      const edits = current.offers[option.id] ?? [];
      if (!edits.length) { options.push(option); continue; }
      const violations: PlanLimitViolation[] = [];
      try {
        const outcome = apply(roster, next.nextShip, edits, violations).roster;
        if (violations.length || sameRoster(roster, outcome)) return next;
        options.push({ ...option, ships: outcome.ships });
      } catch { return next; }
    }
    return { ...next, offers: current.offers, plan: { ...next.plan, proposal: { ...proposal, options: mutable(options) } } };
  };

  const save = (current: PlanRecord, next: PlanRecord): AdmiralPlan => {
    if (next !== current) commit(next);
    return next.plan;
  };

  return {
    read: (): AdmiralPlan | null => record?.plan ?? null,
    /** 이 입안에서 사람이 한 말. 개시하면 작전의 원문 근거가 된다. */
    messageSeqs: (): readonly number[] => record?.messageSeqs ?? [],
    /** 입안이 없으면 사람의 첫 말로 연다. */
    begin(text: string): AdmiralPlan {
      if (record) return record.plan;
      const at = deps.now();
      const aim = text.trim().replace(/\s+/gu, " ");
      commit({
        plan: {
          id: `plan_${randomUUID()}`, rev: 0, name: "", aim: aim.length > PLAN_LIMITS.aim ? `${aim.slice(0, PLAN_LIMITS.aim - 1)}…` : aim,
          ships: [], aside: [], moves: [], talk: [], consults: [], createdAt: at, updatedAt: at,
        },
        before: [], offers: {}, nextShip: 1, messageSeqs: [],
      });
      return record!.plan;
    },
    noteMessage(planId: string, seq: number): void {
      if (record?.plan.id !== planId) return;
      const next = { ...record, messageSeqs: [...record.messageSeqs, seq] };
      file.write({ version: 1, record: next });
      record = next;
    },
    revise(input: AdmiralPlanRevision): AdmiralPlan {
      const current = open();
      return save(current, revised(current, input, "admiral"));
    },
    /** 사람의 편집. 고른 답이면 그 답을 함께 돌려준다. */
    edit(input: { readonly planId: string; readonly rev: number; readonly edit: AdmiralPlanEdit }): { readonly plan: AdmiralPlan; readonly option?: AdmiralPlanOption } {
      const current = open(input.planId);
      const { edit } = input;
      if (edit.op === "option") {
        const option = current.plan.proposal?.id === edit.proposalId
          ? current.plan.proposal.options.find((row) => row.id === edit.optionId) : undefined;
        if (!option) throw new AdmiralRefusal("proposal_expired");
        if (current.plan.rev !== input.rev) throw new AdmiralRefusal("plan_changed", { rev: current.plan.rev });
        return { plan: save(current, revised(current, { edits: current.offers[option.id] ?? [], options: [] }, "person")), option };
      }
      if (current.plan.rev !== input.rev) throw new AdmiralRefusal("plan_changed", { rev: current.plan.rev });
      const language = deps.language();
      const isTarget = (ship: PlanTarget, target: PlanTarget) => target.taskforceId ? ship.taskforceId === target.taskforceId : !!target.commodoreId && ship.commodoreId === target.commodoreId;
      if (edit.op === "add" && current.plan.ships.some((ship) => isTarget(ship, edit))) throw new AdmiralRefusal("already_on_deck");
      // 보류하거나 뺀 배가 있으면 새로 세우지 않고 하던 일 그대로 부른다.
      const back = edit.op === "add" ? current.plan.aside.findLast((ship) => isTarget(ship, edit)) : undefined;
      const change: AdmiralPlanChange = back ? { op: "recall", shipId: back.id } : edit.op === "wave" ? { op: "set", shipId: edit.shipId, wave: edit.wave }
        : edit.op === "add" ? {
          ...edit, goal: openGoal(language), goalOpen: true, why: personPickedWhy(language),
          wave: Math.max(1, ...current.plan.ships.map((ship) => ship.wave)),
        }
        : edit.op === "assign" ? { ...edit, op: "set", why: personPickedWhy(deps.language()) }
        : edit;
      return { plan: save(current, keepOffer(current, revised(current, { edits: [change] }, "person"))) };
    },
    undo(planId: string, moveId?: string): AdmiralPlan {
      const current = open(planId);
      return save(current, undone(current, moveId));
    },
    /** 갑판에 말 한마디를 남긴다. 그 입안이 이미 끝났으면 아무 일도 하지 않는다. */
    say(planId: string, line: Omit<AdmiralPlanLine, "id" | "at">): string | undefined {
      if (record?.plan.id !== planId) return undefined;
      const at = deps.now();
      const id = `l_${randomUUID()}`;
      commit({ ...record, plan: { ...record.plan, talk: [...record.plan.talk, { ...line, id, at }].slice(-MAX_TALK), updatedAt: at } });
      return id;
    },
    /** 생각하던 말을 끝낸다. `null`은 하지 않은 말이라 자리까지 지운다. */
    settleLine(planId: string, id: string, outcome: { readonly text: string; readonly to?: string } | "failed" | null): void {
      if (record?.plan.id !== planId || !record.plan.talk.some((line) => line.id === id && line.status === "thinking")) return;
      const at = deps.now();
      // 말은 끝낸 순서대로 선다. 먼저 생각하기 시작했어도 뒤에 말했으면 뒤에 온다.
      const { status: _done, to: _asked, ...line } = record.plan.talk.find((row) => row.id === id)!;
      const talk = [
        ...record.plan.talk.filter((row) => row.id !== id),
        ...(outcome === null ? [] : [outcome === "failed" ? { ...line, at, status: "failed" as const } : { ...line, at, ...outcome }]),
      ];
      commit({ ...record, plan: { ...record.plan, talk, updatedAt: at } });
    },
    /** 사령관들이 이야기하는 중인지 알린다. */
    talking(planId: string, on: boolean): void {
      if (record?.plan.id !== planId || (record.plan.talking === true) === on) return;
      const { talking: _was, ...plan } = record.plan;
      commit({ ...record, plan: { ...plan, ...(on ? { talking: true as const } : {}) } });
    },
    /** 취소하거나 개시한 입안을 비운다. 파일은 남긴다. */
    close(planId: string): void {
      open(planId);
      commit(null);
    },
  };
}

export type PlanLedger = ReturnType<typeof createPlanLedger>;

/** 스키마 출력은 바꿀 수 있는 모양이다. 저장 직전의 읽기 전용 값을 그 모양으로 옮긴다. */
function mutable<T>(value: T): Mutable<T> {
  return structuredClone(value) as Mutable<T>;
}
type Mutable<T> = T extends readonly (infer Item)[] ? Mutable<Item>[]
  : T extends object ? { -readonly [Key in keyof T]: Mutable<T[Key]> } : T;
