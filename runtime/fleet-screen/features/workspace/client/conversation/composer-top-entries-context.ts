import { createContext, useContext } from "react";
import type { ComposerTopEntryDescriptor } from "../../shared/surface-contracts.js";

/**
 * 플러그인 요약(`composerTopEntries`, 쿼터 링 등)의 레지스트리 기여. 호스트 조합 루트가 명시적으로 주입한다 — 플러그인은 이 호스트 번들의 Context를 읽지 않는다.
 * 데스크톱 대화에서는 컨텍스트 레일 맨 아래(`placement="rail"`)가, 폰·기록된 목표의 옛 자리는 입력창 위 줄이 읽는다.
 */
const ComposerTopEntriesContext = createContext<readonly ComposerTopEntryDescriptor[]>([]);
export const ComposerTopEntriesProvider = ComposerTopEntriesContext.Provider;

export function useComposerTopEntries(): readonly ComposerTopEntryDescriptor[] {
  return useContext(ComposerTopEntriesContext) ?? [];
}
