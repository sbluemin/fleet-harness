import { useMemo, useState, type ReactNode } from "react";

import { MEMORY_STALE_MS, type MemoryBranch, type MemoryEntry } from "@fleet-console/protocol/features/commodore/shared/contracts/memory";
import { useCommodoreMemory } from "./commodore-state.js";
import type { CommodoreMessageKey } from "./i18n/index.js";

/**
 * 사령관의 fleet-memory 를 읽는 공용 조각 — 데스크톱은 신경망(지도)이, 폰은 정보 화면의 기억 섹션이 쓴다. 사령관만 쓰고 사람은 읽기만 한다.
 *
 * 갈래 → 주제 → 항목. 찾은 낱말은 제목·주제에, 제목 밖에서 맞았으면 그 자리의 한 줄 발췌에 `<mark>`로 보인다. 마지막 검증 뒤 30일이
 * 지난 항목은 상태 잉크(warn) 점 하나로만 말한다(풀이는 점의 이름표).
 */

/** 서버 `MEMORY_BRANCHES` 와 같은 순서 — 서버 모듈은 파일시스템을 쓰므로 값은 여기 둔다. */
export const MEMORY_BRANCHES: readonly MemoryBranch[] = ["person", "theater", "lessons", "crew"];
export const MEMORY_BRANCH_LABEL: Record<MemoryBranch, CommodoreMessageKey> = {
  person: "commodore.memory.branch.person",
  theater: "commodore.memory.branch.theater",
  lessons: "commodore.memory.branch.lessons",
  crew: "commodore.memory.branch.crew",
};
export const MEMORY_BRANCH_HINT: Record<MemoryBranch, CommodoreMessageKey> = {
  person: "commodore.memory.hint.person",
  theater: "commodore.memory.hint.theater",
  lessons: "commodore.memory.hint.lessons",
  crew: "commodore.memory.hint.crew",
};

const pad = (value: number) => String(value).padStart(2, "0");
/** 정보 목록과 같은 날짜 표기(MM-DD). */
export const memoryDay = (at: number) => { const date = new Date(at); return `${pad(date.getMonth() + 1)}-${pad(date.getDate())}`; };
export const memoryDayTime = (at: number) => { const date = new Date(at); return `${memoryDay(at)} ${pad(date.getHours())}:${pad(date.getMinutes())}`; };

function matches(entry: MemoryEntry, query: string): boolean {
  const needle = query.trim().toLocaleLowerCase();
  if (!needle) return true;
  return [entry.title, entry.description, entry.topic, entry.why, entry.how, entry.ref].some((text) => text.toLocaleLowerCase().includes(needle));
}

/** 찾는 낱말이 든 곳을 `<mark>`로 감싼다 — 대소문자를 가리지 않고, 글자를 바꾸지 않는다. 낱말이 없으면 글 그대로다. */
export function MemoryHighlight({ text, query, markClassName }: { readonly text: string; readonly query: string; readonly markClassName?: string }): ReactNode {
  const needle = query.trim().toLocaleLowerCase();
  if (!needle) return text;
  const lower = text.toLocaleLowerCase();
  // 소문자로 바꾸며 길이가 달라지는 글자(예: İ)가 있으면 위치가 어긋난다 — 그때는 표시 없이 글 그대로 둔다.
  if (lower.length !== text.length) return text;
  const parts: ReactNode[] = [];
  let from = 0;
  for (let at = lower.indexOf(needle); at >= 0; at = lower.indexOf(needle, from)) {
    if (at > from) parts.push(text.slice(from, at));
    parts.push(<mark key={at} className={markClassName}>{text.slice(at, at + needle.length)}</mark>);
    from = at + needle.length;
  }
  if (from < text.length) parts.push(text.slice(from));
  return parts;
}

const EXCERPT_FIELDS = [
  ["description", "commodore.memory.summary"],
  ["why", "commodore.memory.why"],
  ["how", "commodore.memory.how"],
  ["ref", "commodore.map.excerpt.ref"],
] as const;

/** 임의 본문에서 질의가 맞은 자리를 한 줄 발췌로 잘라 돌려준다. */
export function textExcerpt(text: string, query: string, before = 16, after = 28): string | null {
  const needle = query.trim().toLocaleLowerCase();
  if (!needle) return null;
  const at = text.toLocaleLowerCase().indexOf(needle);
  if (at < 0) return null;
  let start = Math.max(0, at - before);
  let end = Math.min(text.length, at + needle.length + after);
  if (start > 0) { const space = text.lastIndexOf(" ", start); if (space >= 0 && start - space <= 8) start = space + 1; }
  if (end < text.length) { const space = text.indexOf(" ", end); if (space >= 0 && space - end <= 8) end = space; }
  return `${start > 0 ? "…" : ""}${text.slice(start, end)}${end < text.length ? "…" : ""}`;
}

/** 제목 밖(요약·왜·적용·경로)에서 맞았을 때 맞은 자리를 한 줄로 — 앞뒤를 줄이되 낱말 중간에서 끊지 않으려 가까운 공백까지 민다. */
export function memoryExcerpt(
  entry: MemoryEntry,
  query: string,
  options?: { readonly includeWhenTitleMatches?: boolean },
): { readonly field: CommodoreMessageKey; readonly text: string } | null {
  const needle = query.trim().toLocaleLowerCase();
  if (!needle) return null;
  if (!options?.includeWhenTitleMatches && entry.title.toLocaleLowerCase().includes(needle)) return null;
  for (const [field, label] of EXCERPT_FIELDS) {
    const snippet = textExcerpt(entry[field], needle);
    if (snippet !== null) return { field: label, text: snippet };
  }
  if (options?.includeWhenTitleMatches && entry.description.trim()) {
    const clean = entry.description.trim();
    return { field: "commodore.memory.summary", text: clean.length > 64 ? `${clean.slice(0, 64)}…` : clean };
  }
  return null;
}

export function useCommodoreMemoryTree(theaterId: string, query: string) {
  const memory = useCommodoreMemory(theaterId);
  const now = Date.now();
  const stale = (entry: MemoryEntry) => now - entry.verified > MEMORY_STALE_MS;
  const visible = useMemo(() => memory.entries.filter((entry) => matches(entry, query)), [memory.entries, query]);
  const branches = useMemo(() => MEMORY_BRANCHES.map((branch) => {
    const inBranch = visible.filter((entry) => entry.branch === branch);
    const topics = [...new Set(inBranch.map((entry) => entry.topic))].map((topic) => ({ topic, entries: inBranch.filter((entry) => entry.topic === topic) }));
    return { branch, count: inBranch.length, topics };
  }).filter((group) => group.count > 0), [visible]);
  const latest = memory.entries.reduce((max, candidate) => Math.max(max, candidate.updated), 0);
  return { memory, branches, latest, searching: query.trim().length > 0, stale };
}

/** 명시 링크로 이어진 기억(나가는 링크 + 들어오는 역방향 링크) — 캔버스의 무향 링크와 같은 집합을 돌려준다. */
export function memoryLinks(entry: MemoryEntry, entries: readonly MemoryEntry[]): readonly MemoryEntry[] {
  const seen = new Set<string>();
  const out: MemoryEntry[] = [];
  for (const ref of entry.links) {
    if (ref === entry.ref || seen.has(ref)) continue;
    const found = entries.find((candidate) => candidate.ref === ref);
    if (found) {
      seen.add(found.ref);
      out.push(found);
    }
  }
  for (const candidate of entries) {
    if (candidate.ref === entry.ref || seen.has(candidate.ref)) continue;
    if (candidate.links.includes(entry.ref)) {
      seen.add(candidate.ref);
      out.push(candidate);
    }
  }
  return out;
}

/** 갈래 펼침 — 처음에는 모두 접혀 있다. 찾는 동안에는 맞는 갈래가 모두 펼쳐지고, 지우면 사람이 펼쳐 둔 갈래만 남는다. */
export function useMemoryBranchToggle() {
  const [opened, setOpened] = useState<ReadonlySet<MemoryBranch>>(() => new Set());
  const toggle = (branch: MemoryBranch) => setOpened((current) => {
    const next = new Set(current);
    if (next.has(branch)) next.delete(branch); else next.add(branch);
    return next;
  });
  return { isOpen: (branch: MemoryBranch, searching: boolean) => searching || opened.has(branch), toggle };
}
