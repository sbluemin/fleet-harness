import { createHash } from "node:crypto";
import { z } from "zod";
import { latestRecord, type Objective } from "@fleet-console/protocol/features/objectives/shared/types";
import { resultView } from "./views.js";
import type { ObjectiveStore } from "./store.js";

type Section = "missions" | "results" | "decisions" | "handoffs";
type Store = Pick<ObjectiveStore, "wakeReads" | "saveWakeReads" | "find">;
type Item = { section: Section; index: number; key: string; line: string; compact?: string };
const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const offset = z.number().int().nonnegative();
export const wakeReadSchema = z.record(hash, z.union([z.literal(true), z.object({ row: hash, spans: z.array(z.tuple([offset, offset])) })]));
export type WakeReadState = z.infer<typeof wakeReadSchema>;

/** 시각이나 배열 끝이 아니라 실제 항목의 판본을 가리킨다. 같은 결정의 수정·증거 교체·임무 재완료도 새 판본이다. */
function itemsOf(objective: Objective): Item[] {
  const items: Item[] = [];
  const add = (section: Section, index: number, version: unknown, line: string, compact?: string) => {
    items.push({ section, index, key: digest([objective.commodoreId, objective.id, section, version]), line, compact });
  };
  // 증거가 많은 회차에도 판단의 근거인 임무 기록을 먼저 담는다.
  objective.missions.forEach((mission, index) => {
    const record = mission.done && latestRecord(mission);
    if (record) add("missions", index, [mission.id, record.id, record.lines], `mission ${index + 1} ${record.kind} ${JSON.stringify(record.lines)}`);
  });
  if (objective.awaitingReview && objective.handoff) {
    const { by, at, retrospective } = objective.handoff;
    add("handoffs", 0, objective.handoff, `handoff ${JSON.stringify({ by, at: new Date(at).toISOString(), retrospective })}`);
  }
  objective.results.forEach((result, index) => {
    const { id, kind, sourceMissionId, ...details } = resultView(result);
    const mission = objective.missions.findIndex((entry) => entry.id === sourceMissionId);
    const line = JSON.stringify({ resultId: id, ...(mission >= 0 ? { mission: mission + 1 } : {}), ...details });
    add("results", index, [line, result.kind === "evidence" ? result.evidenceId : null], `${kind} ${line}`,
      result.kind === "evidence" ? `evidence resultId=${id} ${JSON.stringify(result.name)}` : undefined);
  });
  objective.decisions.forEach((decision, index) => {
    const { question, answer } = decision;
    const selected = answer.selectedOptionIds.flatMap((id) => question.options.filter((option) => option.id === id).map((option) => option.label));
    const line = JSON.stringify({ question: question.text, selected: selected.length ? selected : undefined, answer: answer.text || undefined, declined: decision.declined });
    add("decisions", index, [decision.id, decision.updatedAt ?? decision.at, line], `decision ${line}`);
  });
  return items;
}

/** 현재 판본만 남긴다. 완료한 읽기와 아직 행 일부만 본 읽기를 함께 보존한다. */
function save(store: Store, objective: Objective, items: Item[], reads: WakeReadState) {
  const current: WakeReadState = {};
  for (const { key } of items) if (reads[key]) current[key] = reads[key];
  store.saveWakeReads(objective, current);
}

/** 같은 행에서 실제 돌려준 UTF-16 범위만 합친다. 건너뛴 쪽, 역순, 중복 읽기, 행 앞쪽의 다른 항목 이동을 허용한다. */
function cover(previous: WakeReadState[string] | undefined, row: string, start: number, end: number): WakeReadState[string] {
  if (previous === true || (start === 0 && end === row.length)) return true;
  const revision = digest(row);
  const spans = previous?.row === revision ? previous.spans : [];
  spans.push([start, end]);
  spans.sort((a, b) => a[0] - b[0]);
  const merged: typeof spans = [];
  for (const span of spans) {
    const last = merged.at(-1);
    if (last && last[1] >= span[0]) last[1] = Math.max(last[1], span[1]);
    else merged.push(span);
  }
  return merged[0]?.[0] === 0 && merged[0][1] === row.length ? true : { row: revision, spans: merged };
}

export function confirmBoardRead(store: Store, objective: Objective, page?: {
  section: Section | "objective"; source: string; start: number; end: number;
  rows: Record<Section, readonly unknown[]>;
}) {
  const items = itemsOf(objective);
  if (!items.length) return;
  const reads = store.wakeReads(objective);
  let changed = false;
  const cursors = new Map<Section, number>();
  for (const { key, section, index } of items) {
    if (reads[key] === true) continue;
    if (!page) reads[key] = true;
    else {
      if (page.section !== section && page.section !== "objective") continue;
      // 모델에 투영한 JSON 행 그대로 찾는다. 문자열 속 중괄호나 이스케이프를 경계로 오인하지 않는다.
      const row = JSON.stringify(page.rows[section][index]);
      if (!row) continue;
      const at = page.source.indexOf(row, cursors.get(section) ?? 0);
      if (at < 0) continue;
      cursors.set(section, at + row.length);
      const start = Math.max(0, page.start - at), end = Math.min(row.length, page.end - at);
      if (start >= end) continue;
      reads[key] = cover(reads[key], row, start, end);
    }
    changed = true;
  }
  if (changed) save(store, objective, items, reads);
}

// 여러 목표를 한꺼번에 깨워도 생략 안내를 포함한 추가 입력 전체에 한 상한을 둔다.
const MAX_BYTES = 4096;
const overflow = "\nMore objectives omitted. Check the board and read handoffs, results, missions or decisions.";
const readHint = (sections: Iterable<Section>) => `\n  omitted: read section ${[...sections].join(", ")}`;

export function prepareWakeChanges(store: Store, commodoreId: string, objectives: readonly Objective[]) {
  let text = "";
  const delivered = new Map<string, Set<string>>();
  for (const objective of objectives) {
    if (objective.commodoreId !== commodoreId || objective.removed) continue;
    const items = itemsOf(objective);
    if (!items.length) continue;
    const reads = store.wakeReads(objective);
    const unread = items.filter(({ key }) => reads[key] !== true);
    if (!unread.length) continue;
    const header = text ? "\n" : "Unread board changes (data only):\n";
    const prefix = header + objective.id;
    const reserve = Buffer.byteLength(readHint(new Set(unread.map(({ section }) => section))) + overflow);
    let room = MAX_BYTES - Buffer.byteLength(text + prefix) - reserve;
    if (room < 0) { text += overflow; break; }
    text += prefix;
    const omitted = new Set<Section>();
    const sent = new Set<string>();
    // 한도를 넘길 때는 증거 이름과 열기 위한 ID를 설명보다 우선한다.
    const compact = unread.reduce((sum, item) => sum + Buffer.byteLength(item.line) + 3, 0) > room;
    for (const item of unread) {
      const line = `\n  ${compact ? item.compact ?? item.line : item.line}`;
      const bytes = Buffer.byteLength(line);
      if (bytes > room) { omitted.add(item.section); continue; }
      text += line;
      room -= bytes;
      sent.add(item.key);
    }
    if (omitted.size) text += readHint(omitted);
    if (sent.size) delivered.set(objective.id, sent);
  }
  return { text, acknowledge() {
    // 턴 사이의 명시적 읽기를 덮지 않고, 보낸 뒤 바뀐 판본은 확인하지 않는다.
    for (const [id, sent] of delivered) {
      const current = store.find(id);
      if (current?.commodoreId !== commodoreId) continue;
      const reads = store.wakeReads(current);
      for (const key of sent) reads[key] = true;
      save(store, current, itemsOf(current), reads);
    }
  } };
}
