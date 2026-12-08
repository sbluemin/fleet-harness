import { useLayoutEffect, useRef } from "react";
import { FeatureErrorBoundary } from "@fleet-console/ui/react";

import { useFeatureRegistry } from "../../../../core/client/src/integration/feature-registry.js";
import "./side-bar-float-foot.css";

/** 떠 있는 바닥 칸의 높이를 목록 몸통(`.side-bar-wide`)에 알리는 변수 — 목록 끝 여백과 아래 페이드가 이 값을 쓴다. */
const FOOT_HEIGHT_VAR = "--side-bar-float-foot";

/**
 * 사이드바 바닥(앱 메뉴 바로 위)에 떠 있는 플러그인 요약 칸(`sidebarFooterEntries`) — 쿼터 요약이 선다.
 * 구분선도 설명 글도 없이 목록 몸통 위에 겹쳐 떠 있고, 사령관 목록은 그 뒤까지 이어 흐르다 아래로 은은하게 사라진다.
 * 마지막 행이 스크롤 끝에서 이 칸에 가리지 않도록 높이를 몸통에 알린다. 그릴 항목이 없으면 자리를 차지하지 않는다.
 */
export function SideBarFloatFoot() {
  const registry = useFeatureRegistry();
  const rootRef = useRef<HTMLDivElement>(null);
  const entries = registry.sidebarFooterEntries;

  useLayoutEffect(() => {
    const root = rootRef.current;
    const body = root?.parentElement;
    if (!root || !body) return undefined;
    const publish = () => {
      const height = root.offsetHeight;
      if (height > 0) body.style.setProperty(FOOT_HEIGHT_VAR, `${height}px`);
      else body.style.removeProperty(FOOT_HEIGHT_VAR);
    };
    publish();
    const Observer = root.ownerDocument.defaultView?.ResizeObserver;
    if (!Observer) return () => body.style.removeProperty(FOOT_HEIGHT_VAR);
    const observer = new Observer(publish);
    observer.observe(root);
    return () => {
      observer.disconnect();
      body.style.removeProperty(FOOT_HEIGHT_VAR);
    };
  }, [entries.length]);

  if (entries.length === 0) return null;
  return (
    <div ref={rootRef} className="side-bar-float-foot">
      {entries.map(({ id, render: Render }) => (
        <FeatureErrorBoundary key={id} fallback={null}>
          <Render popoverAnchorRef={rootRef} />
        </FeatureErrorBoundary>
      ))}
    </div>
  );
}
