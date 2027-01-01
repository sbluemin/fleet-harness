import { memoryBranches } from "@fleet-console/protocol/features/commodore/shared/contracts/memory";
import { MAX_MEMORY_INDEX_PROMPT, memoryBranchSchema, type MemoryBranch } from "./memory.js";

/**
 * 깨움 턴용 fleet-memory 목차 렌더러.
 *
 * - 디스크 `MEMORY.md`와 항목 본문은 그대로 두고, 턴에 싣는 메모리 블록 전체를 UTF-8 4,096바이트 이하로 맞춘다.
 * - `MEMORY.md` 텍스트를 그대로 받아 파싱하므로 매 깨움마다 200개 본문 파일을 스캔할 필요가 없다(항목 배열도 직접 지원).
 * - 2단계 행 단위 축약:
 *   1) `principle_key`: 갈래/주제 공통 접두사 아래 원칙은 `slug title`, 나머지는 `slug` 목록
 *   2) `branch_summary`: 원칙 제목은 그대로 두고 나머지만 갈래별 건수·대표 키로 줄인다. 원칙만으로 넘치면 전부 요약한다
 */

export const MAX_WAKE_MEMORY_BYTES = MAX_MEMORY_INDEX_PROMPT;
export const QUIET_MEMORY_NOTE = "Your fleet-memory index is omitted this turn; read it with memory list or conversation search if needed.";
export const EMPTY_MEMORY_NOTE = "Your fleet-memory is empty.";

export type WakeMemoryTier = "empty" | "principle_key" | "branch_summary" | "raw_fallback";

export interface WakeMemoryIndexItem {
  readonly branch: MemoryBranch;
  readonly topic: string;
  readonly slug: string;
  readonly title: string;
  readonly principle?: boolean;
}

export interface WakeMemoryRenderResult {
  readonly text: string;
  readonly tier: WakeMemoryTier;
  readonly bytes: number;
  readonly totalEntries: number;
  readonly exposedEntries: number;
  readonly exposedBranches: readonly MemoryBranch[];
}

interface TopicGroup {
  readonly branch: MemoryBranch;
  readonly topic: string;
  readonly items: readonly WakeMemoryIndexItem[];
}

const INDEX_PRINCIPLE_TAIL = / \(principle, verified \d{4}-\d{2}-\d{2}\)$/;
const INDEX_ITEM_LINE = /^- \[([^\]]*)\]\(([^/]+)\/[^/]+\/([a-z0-9][a-z0-9-]{0,63})\.md\) — /;

const utf8Bytes = (text: string): number => Buffer.byteLength(text, "utf8");
const singleLine = (text: string): string => text.replace(/[\r\n]+/g, " ").trim();

/** 저장된 `MEMORY.md` 텍스트에서 갈래·주제·slug·제목 목록을 추출한다. 형식이 다르면 null. */
export function parseMemoryIndexMarkdown(raw: string): WakeMemoryIndexItem[] | null {
  const normalized = raw.replaceAll("\r\n", "\n").trim();
  if (!normalized.startsWith("# fleet-memory")) return null;
  const items: WakeMemoryIndexItem[] = [];
  let branch: MemoryBranch | null = null;
  let topic: string | null = null;
  for (const line of normalized.split("\n")) {
    if (line.startsWith("## ")) {
      const candidate = line.slice(3).trim();
      branch = memoryBranchSchema.safeParse(candidate).success ? candidate : null;
      topic = null;
      continue;
    }
    if (line.startsWith("### ")) {
      topic = branch ? line.slice(4).trim().normalize("NFC") : null;
      continue;
    }
    if (!branch || !topic) continue;
    const match = INDEX_ITEM_LINE.exec(line);
    if (!match) continue;
    const [, title, linkBranch, slug] = match;
    if (linkBranch !== branch) continue;
    items.push({ branch, topic, slug: slug!, title: singleLine(title!), ...(INDEX_PRINCIPLE_TAIL.test(line) ? { principle: true } : {}) });
  }
  return items;
}

function groupByBranchAndTopic(items: readonly WakeMemoryIndexItem[]): {
  readonly groups: readonly TopicGroup[];
  readonly byBranch: ReadonlyMap<MemoryBranch, readonly WakeMemoryIndexItem[]>;
} {
  const groups: TopicGroup[] = [];
  const byBranch = new Map<MemoryBranch, WakeMemoryIndexItem[]>();
  for (const branch of memoryBranches(items)) {
    const inBranch = items.filter((item) => item.branch === branch);
    if (!inBranch.length) continue;
    byBranch.set(branch, inBranch);
    const seenTopics = new Set<string>();
    for (const item of inBranch) {
      if (seenTopics.has(item.topic)) continue;
      seenTopics.add(item.topic);
      groups.push({
        branch,
        topic: item.topic,
        items: inBranch.filter((entry) => entry.topic === item.topic),
      });
    }
  }
  return { groups, byBranch };
}

const INDEX_HEADER = "Your fleet-memory index (lines with a title are principles to follow; ref = prefix/slug; use memory view or list):";

function renderPrincipleKey(groups: readonly TopicGroup[]): string {
  const lines = [INDEX_HEADER];
  for (const group of groups) {
    lines.push(`${group.branch}/${singleLine(group.topic)}`);
    for (const item of group.items) if (item.principle) lines.push(`${item.slug} ${singleLine(item.title)}`);
    const keys = group.items.filter((item) => !item.principle).map((item) => item.slug);
    if (keys.length) lines.push(keys.join(", "));
  }
  return lines.join("\n");
}

function renderBranchSummary(
  byBranch: ReadonlyMap<MemoryBranch, readonly WakeMemoryIndexItem[]>,
  maxBytes: number,
): { readonly text: string; readonly exposedEntries: number; readonly exposedBranches: readonly string[] } {
  const branches = [...byBranch.keys()];
  const fullHeader = "Your fleet-memory index (overflow summary; filter with memory list(branch, topic) and read with memory view):";
  const compactHeader = "Fleet-memory summary (use memory list/view):";

  const formatLine = (branch: MemoryBranch, total: number, reps: readonly string[]): string => {
    if (!reps.length) return `- ${branch} (${total})`;
    const rest = total - reps.length;
    return rest > 0
      ? `- ${branch} (${total}): ${reps.join(", ")} (+${rest} more)`
      : `- ${branch} (${total}): ${reps.join(", ")}`;
  };

  const build = (header: string, repsByBranch: ReadonlyMap<MemoryBranch, readonly string[]>): string => [
    header,
    ...branches.map((branch) => formatLine(branch, byBranch.get(branch)!.length, repsByBranch.get(branch) ?? [])),
  ].join("\n");

  const emptyReps = new Map<MemoryBranch, string[]>(branches.map((branch) => [branch, []]));
  const header = utf8Bytes(build(fullHeader, emptyReps)) <= maxBytes ? fullHeader : compactHeader;

  // 최대 200갈래도 이름과 건수를 한 줄씩 전부 싣는다. 더 작은 사용자 예산에서는 완전한 행만 노출한다.
  if (utf8Bytes(build(header, emptyReps)) > maxBytes) {
    let text = truncateUtf8Safe(compactHeader, maxBytes);
    const exposedBranches: string[] = [];
    for (const branch of branches) {
      const line = `\n${branch} ${byBranch.get(branch)!.length}`;
      if (utf8Bytes(text) + utf8Bytes(line) > maxBytes) break;
      text += line;
      exposedBranches.push(branch);
    }
    return { text, exposedEntries: 0, exposedBranches };
  }

  // 비어 있지 않은 모든 갈래가 공평하게 대표 키를 받도록 라운드 로빈으로 추가한다.
  const cursors = new Map<MemoryBranch, number>(branches.map((branch) => [branch, 0]));
  let exposedEntries = 0;
  let progressed = true;
  while (progressed) {
    progressed = false;
    for (const branch of branches) {
      const items = byBranch.get(branch)!;
      let index = cursors.get(branch)!;
      while (index < items.length) {
        const item = items[index]!;
        index += 1;
        const candidateKey = `${singleLine(item.topic)}/${item.slug}`;
        const reps = emptyReps.get(branch)!;
        reps.push(candidateKey);
        if (utf8Bytes(build(header, emptyReps)) <= maxBytes) {
          cursors.set(branch, index);
          exposedEntries += 1;
          progressed = true;
          break;
        }
        reps.pop();
      }
      if (index >= items.length) cursors.set(branch, index);
    }
  }

  return { text: build(header, emptyReps), exposedEntries, exposedBranches: branches };
}

/** 코드포인트·서로게이트 쌍을 절대 가리지 않고 UTF-8 바이트 상한 이하로 자른다. */
function truncateUtf8Safe(text: string, maxBytes: number): string {
  if (utf8Bytes(text) <= maxBytes) return text;
  if (maxBytes <= 0) return "";
  let out = "";
  let bytes = 0;
  for (const ch of text) {
    const chBytes = utf8Bytes(ch);
    if (bytes + chBytes > maxBytes) break;
    out += ch;
    bytes += chBytes;
  }
  return out;
}

/** 비표준 원시 문자열 입력에 대한 행 단위 UTF-8 바이트 폴백. */
function renderRawFallback(raw: string, maxBytes: number): WakeMemoryRenderResult {
  const prefix = "Your fleet-memory index (read an entry with memory view):\n";
  const full = `${prefix}${raw}`;
  if (utf8Bytes(full) <= maxBytes) {
    return { text: full, tier: "raw_fallback", bytes: utf8Bytes(full), totalEntries: 0, exposedEntries: 0, exposedBranches: [] };
  }
  const suffix = "\n… (index truncated; memory list shows every entry)";
  const budget = Math.max(0, maxBytes - utf8Bytes(prefix) - utf8Bytes(suffix));
  const kept: string[] = [];
  let used = 0;
  for (const line of raw.split("\n")) {
    const sep = kept.length ? 1 : 0;
    const lineBytes = utf8Bytes(line);
    if (used + sep + lineBytes > budget) break;
    kept.push(line);
    used += sep + lineBytes;
  }
  const body = kept.length ? kept.join("\n") : truncateUtf8Safe(raw, budget);
  const text = truncateUtf8Safe(`${prefix}${body}${suffix}`, maxBytes);
  return { text, tier: "raw_fallback", bytes: utf8Bytes(text), totalEntries: 0, exposedEntries: 0, exposedBranches: [] };
}

export function renderWakeMemoryNote(
  input: string | readonly WakeMemoryIndexItem[],
  options: { readonly maxBytes?: number } = {},
): WakeMemoryRenderResult {
  const maxBytes = options.maxBytes ?? MAX_WAKE_MEMORY_BYTES;
  let items: readonly WakeMemoryIndexItem[];
  if (typeof input === "string") {
    const trimmed = input.trim();
    if (!trimmed) {
      return { text: EMPTY_MEMORY_NOTE, tier: "empty", bytes: utf8Bytes(EMPTY_MEMORY_NOTE), totalEntries: 0, exposedEntries: 0, exposedBranches: [] };
    }
    const parsed = parseMemoryIndexMarkdown(trimmed);
    if (!parsed) return renderRawFallback(trimmed, maxBytes);
    items = parsed;
  } else {
    items = input;
  }

  if (!items.length) {
    return { text: EMPTY_MEMORY_NOTE, tier: "empty", bytes: utf8Bytes(EMPTY_MEMORY_NOTE), totalEntries: 0, exposedEntries: 0, exposedBranches: [] };
  }

  const { groups, byBranch } = groupByBranchAndTopic(items);
  const exposedBranches = [...byBranch.keys()];

  const full = renderPrincipleKey(groups);
  if (utf8Bytes(full) <= maxBytes) {
    return { text: full, tier: "principle_key", bytes: utf8Bytes(full), totalEntries: items.length, exposedEntries: items.length, exposedBranches };
  }

  // 넘치면 원칙 제목을 먼저 지키고 나머지를 요약한다. 나머지 갈래를 모두 적을 자리가 없으면 전체를 요약한다.
  const principles = items.filter((item) => item.principle);
  if (principles.length) {
    const head = `${renderPrincipleKey(groupByBranchAndTopic(principles).groups)}\n`;
    const others = groupByBranchAndTopic(items.filter((item) => !item.principle)).byBranch;
    const rest = renderBranchSummary(others, maxBytes - utf8Bytes(head));
    const text = `${head}${rest.text}`;
    if (rest.exposedBranches.length === others.size && utf8Bytes(text) <= maxBytes) {
      return { text, tier: "branch_summary", bytes: utf8Bytes(text), totalEntries: items.length, exposedEntries: principles.length + rest.exposedEntries, exposedBranches };
    }
  }

  const summary = renderBranchSummary(byBranch, maxBytes);
  return {
    text: summary.text,
    tier: "branch_summary",
    bytes: utf8Bytes(summary.text),
    totalEntries: items.length,
    exposedEntries: summary.exposedEntries,
    exposedBranches: summary.exposedBranches,
  };
}
