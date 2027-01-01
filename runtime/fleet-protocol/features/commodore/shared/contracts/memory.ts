export const MEMORY_BRANCHES = ["person", "theater", "lessons", "crew"] as const;
export type DefaultMemoryBranch = (typeof MEMORY_BRANCHES)[number];
export type MemoryBranch = string;

export function isDefaultMemoryBranch(branch: string): branch is DefaultMemoryBranch {
  return MEMORY_BRANCHES.some((key) => key === branch);
}

/** 기본 갈래는 원래 순서로, 그 뒤에 이 목록에서 발견한 갈래만 키 순으로 둔다. */
export function memoryBranches(entries: readonly { readonly branch: MemoryBranch }[]): MemoryBranch[] {
  const extra = new Set(entries.map(({ branch }) => branch).filter((branch) => !isDefaultMemoryBranch(branch)));
  return [...MEMORY_BRANCHES, ...[...extra].sort()];
}

export interface MemorySource {
  readonly objectiveId: string;
  readonly title: string;
}

export interface MemoryEntry {
  readonly ref: string;
  readonly branch: MemoryBranch;
  readonly topic: string;
  readonly slug: string;
  /** 목차에 제목까지 싣는 원칙 — 정리가 켜고 끈다. 없으면 키만 싣는다. */
  readonly principle?: boolean;
  readonly title: string;
  readonly description: string;
  readonly why: string;
  readonly how: string;
  readonly sources: readonly MemorySource[];
  readonly links: readonly string[];
  readonly created: number;
  readonly updated: number;
  readonly verified: number;
}

/**
 * fleet-memory 항목이 마지막 검증 뒤 이만큼 지나면 다시 확인할 때로 보인다 — 사령관 도구와 화면이 같은 값을 읽는다.
 * 브라우저 번들도 읽으므로 이 모듈은 아무것도 가져오지 않는다.
 */
export const MEMORY_STALE_MS = 30 * 24 * 60 * 60 * 1000;
