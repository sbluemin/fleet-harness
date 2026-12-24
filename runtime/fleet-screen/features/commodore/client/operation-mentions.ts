import { useEffect, useMemo, useState } from "react";
import { bestPaletteMatch, type PaletteCommandMatch } from "../../../core/client/src/integration/palette-match.js";
import type { CompactObjectiveTone } from "../../objectives/client/objective-status-chip.js";

const MAX_RECENT = 5;
const SEARCH_DELAY_MS = 200;

export interface OperationMention {
  readonly id: string;
  readonly title: string;
  readonly description: string;
  readonly emoji: string;
  readonly statusLabel: string;
  readonly tone: CompactObjectiveTone;
  /** 제목 말고도 찾을 수 있는 말. 설명과 맡은 사령관 이름이다. */
  readonly searchText: string;
}

export interface OperationMentionSource {
  /** 작전 패널의 기본 목록. 급한 것부터 선다. */
  readonly recent: readonly OperationMention[];
  /** 기본 목록에서 내려간 작전을 서버에서 찾는다. */
  readonly search: (query: string) => Promise<readonly OperationMention[]>;
}

export interface OperationMentionHit {
  readonly operation: OperationMention;
  readonly match: PaletteCommandMatch | null;
}

const NO_HITS: readonly OperationMentionHit[] = [];

function rank(operations: readonly OperationMention[], query: string): OperationMentionHit[] {
  const needle = query.toLocaleLowerCase();
  return operations
    .map((operation): OperationMentionHit => ({ operation, match: bestPaletteMatch({ label: operation.title, aliases: [] }, query) }))
    .filter(({ operation, match }) => match || operation.searchText.toLocaleLowerCase().includes(needle) || operation.id.startsWith(needle))
    .sort((a, b) => (b.match?.exactTokens ?? -1) - (a.match?.exactTokens ?? -1) || (b.match?.score ?? 0) - (a.match?.score ?? 0));
}

/** `past`는 늦게 도착한다. 고르던 행이 밀리지 않도록 목록의 맨 끝에만 세운다. */
export function useOperationMentions(source: OperationMentionSource | undefined, query: string | null): {
  readonly recent: readonly OperationMentionHit[];
  readonly past: readonly OperationMentionHit[];
} {
  const [found, setFound] = useState<readonly OperationMention[]>([]);
  const search = source?.search;
  useEffect(() => {
    if (!search || !query) { setFound([]); return; }
    let live = true;
    const timer = setTimeout(() => {
      search(query).then((items) => { if (live) setFound(items); }, () => { if (live) setFound([]); });
    }, SEARCH_DELAY_MS);
    return () => { live = false; clearTimeout(timer); };
  }, [search, query]);

  const recent = source?.recent;
  return useMemo(() => {
    if (!recent || query === null) return { recent: NO_HITS, past: NO_HITS };
    if (!query) return { recent: recent.slice(0, MAX_RECENT).map((operation) => ({ operation, match: null })), past: NO_HITS };
    const known = new Set(recent.map(({ id }) => id));
    return { recent: rank(recent, query), past: rank(found.filter(({ id }) => !known.has(id)), query) };
  }, [recent, found, query]);
}
