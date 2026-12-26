import type { CommodoreTranscriptEntry } from "@fleet-console/protocol/features/commodore/shared/contracts/types";
import { isAdmiralDelegationEntry } from "@fleet-console/protocol/features/commodore/shared/contracts/types";
import type { MemoryEntry } from "./memory.js";

/**
 * 일회 세션에 실어 보내는, 그 사령관만 아는 것. 도구가 없어 기억을 스스로 읽지 못하므로 지금 이야기와 가까운 본문을 골라 준다.
 * 모델을 부르지 않는다. 한글은 띄어쓰기와 조사가 제각각이라 낱말 대신 두 글자씩 겹쳐 견준다.
 */
const MAX_MEMORIES = 3;
/** 가장 가까운 기억의 이만큼은 겹쳐야 함께 싣는다. */
const CLOSE_ENOUGH = 0.4;
const MAX_TALK_LINES = 8;
const TALK_CHARS = 240;

function pairs(text: string): Set<string> {
  const found = new Set<string>();
  for (const word of text.normalize("NFC").toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []) {
    const chars = [...word];
    if (chars.length === 1) continue;
    for (let at = 0; at < chars.length - 1; at += 1) found.add(chars[at]! + chars[at + 1]!);
  }
  return found;
}

/** 물음과 가까운 순서로 고른 기억. 겹치는 말이 없으면 비운다. */
export function relevantMemories(entries: readonly MemoryEntry[], about: string): readonly MemoryEntry[] {
  const asked = pairs(about);
  if (!asked.size) return [];
  const rows = entries.map((entry) => ({ entry, head: pairs(`${entry.topic} ${entry.title} ${entry.description}`), body: pairs(`${entry.why} ${entry.how}`) }));
  // 어느 기억에나 나오는 말은 고르는 데 도움이 되지 않는다.
  const weight = new Map([...asked].map((pair) => {
    const seen = rows.filter(({ head, body }) => head.has(pair) || body.has(pair)).length;
    return [pair, seen ? Math.log(1 + rows.length / seen) : 0];
  }));
  const score = (from: ReadonlySet<string>) => [...asked].reduce((sum, pair) => sum + (from.has(pair) ? weight.get(pair)! : 0), 0);
  const ranked = rows.map(({ entry, head, body }) => ({ entry, score: score(head) * 2 + score(body) }))
    .sort((a, b) => b.score - a.score || b.entry.updated - a.entry.updated);
  // 글자 몇 개만 우연히 겹친 기억은 싣지 않는다.
  const enough = Math.max(ranked[0]?.score ?? 0, Number.EPSILON) * CLOSE_ENOUGH;
  return ranked.filter((row) => row.score >= enough)
    .slice(0, MAX_MEMORIES)
    .map(({ entry }) => entry);
}

/** 사람과 그 사령관이 최근에 1:1로 나눈 말. */
export function recentTalk(entries: readonly CommodoreTranscriptEntry[]): readonly { readonly by: "person" | "you"; readonly text: string }[] {
  return entries.flatMap((entry) => {
    if (entry.kind !== "message" && entry.kind !== "text") return [];
    if (isAdmiralDelegationEntry(entry) || !entry.text.trim()) return [];
    const chars = [...entry.text.replace(/\s+/gu, " ").trim()];
    return [{ by: entry.kind === "message" ? "person" as const : "you" as const, text: chars.length > TALK_CHARS ? `${chars.slice(0, TALK_CHARS - 1).join("")}…` : chars.join("") }];
  }).slice(-MAX_TALK_LINES);
}
