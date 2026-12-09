import { createContext, useContext, useRef, type ReactNode } from "react";
import type { ComposerTopEntryDescriptor } from "../../../../workspace/shared/surface-contracts.js";
import { FeatureErrorBoundary } from "@fleet-console/ui/react";
import { useViewMode } from "../../../../../core/client/src/integration/view-mode-store.js";

// 호스트 조합 루트가 레지스트리 기여를 명시적으로 주입한다. 플러그인은 이 호스트 번들의 Context를 읽지 않는다.
const ComposerTopEntriesContext = createContext<readonly ComposerTopEntryDescriptor[]>([]);
export const ComposerTopEntriesProvider = ComposerTopEntriesContext.Provider;

/**
 * 입력창 위 한 줄 — 왼쪽은 진행 줄(`leading`), 오른쪽 끝은 플러그인 요약(`composerTopEntries`, 쿼터 링 등)이다.
 * 대화 표면이 `start`(사령관 대화의 설정 칩)를 주면 세 칸이 된다: 왼쪽 끝은 `start`, 가운데는 진행 줄, 오른쪽 끝은 요약.
 * `start`가 없는 대화(TaskForce·폰)는 지금처럼 진행 줄이 왼쪽에 선다.
 * 요약은 대화 표면이 명시적으로 켠 데스크톱 대화에만 선다. 폰은 이 줄에 요약을 세우지 않는다(설정 › 사용량).
 * 플러그인의 팝업은 오른쪽 칸을 닻으로 삼아 위로 열린다.
 */
export function ComposerTopEntries({ leading, start, omitEntries = false }: {
  readonly leading?: ReactNode;
  readonly start?: ReactNode;
  readonly omitEntries?: boolean;
}) {
  const entries = useContext(ComposerTopEntriesContext) ?? [];
  const layout = useViewMode().effective;
  const popoverAnchorRef = useRef<HTMLSpanElement>(null);
  const showEntries = !omitEntries && layout !== "mobile" && entries.length > 0;
  if (!showEntries && !leading && !start) return null;
  const content = showEntries ? (
    <span className="conversation-composer-top-content" ref={popoverAnchorRef}>
      {entries.map((entry) => {
        const Render = entry.render;
        return <FeatureErrorBoundary key={entry.id} fallback={null}><Render popoverAnchorRef={popoverAnchorRef} layout={layout} placement="top" /></FeatureErrorBoundary>;
      })}
    </span>
  ) : null;
  if (start) {
    return (
      <div className="conversation-composer-top is-unified has-start">
        <div className="conversation-composer-top-start">{start}</div>
        <div className="conversation-composer-top-center">{leading}</div>
        <div className="conversation-composer-top-end">{content}</div>
      </div>
    );
  }
  return (
    <div className={`conversation-composer-top${leading ? " is-unified" : ""}`}>
      {leading}
      {content}
    </div>
  );
}
