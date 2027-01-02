import { memo, useCallback, useLayoutEffect, useRef } from "react";

import type { ConsoleLocale } from "@fleet-console/i18n";
import type { PaneDescriptor } from "../../../../../features/workbench/shared/pane.js";

import { PaneBody } from "./pane-body.js";
import { primaryPaneOf, type RailEntryBinding } from "./pane-registry.js";
import { replacePaneParams, usePaneParams } from "./pane-store.js";

// 렌더마다 새 `{}`를 만들면 본문의 컨텍스트가 매번 바뀐다.
const EMPTY_PARAMS: Readonly<Record<string, string>> = Object.freeze({});

/** 엔트리가 세우는 페인을 담는 그릇 — 오른쪽 패널과 폰의 목적지 화면이 함께 쓴다. */
export const RailSurface = memo(function RailSurface({ binding, theaterId, commodoreId, language }: {
  readonly binding: RailEntryBinding;
  readonly theaterId: string | null;
  readonly commodoreId: string | null;
  readonly language: ConsoleLocale;
}) {
  const pane = primaryPaneOf(binding);
  if (!pane) return null;
  // 같은 패널이라도 사령관이나 Theater가 바뀌면 본문을 새로 세운다.
  return (
    <div className="rail-surface">
      <PaneHost key={`${pane.id}:${commodoreId ?? ""}:${theaterId ?? ""}`} descriptor={pane} theaterId={theaterId} language={language} />
    </div>
  );
});

function PaneHost({ descriptor, theaterId, language }: { readonly descriptor: PaneDescriptor; readonly theaterId: string | null; readonly language: ConsoleLocale }) {
  const params = usePaneParams(descriptor.id) ?? EMPTY_PARAMS;
  // 주소 창구는 params가 바뀌어도 안정적이라 비동기 작업이 오래 쥘 수 있다. 호스트가 헐린 뒤
  // 도착한 콜백까지 받으면 닫힌 페인의 주소가 다음 열림에 되살아나므로 수명을 함께 확인한다.
  const mountedRef = useRef(true);
  useLayoutEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);
  const replaceParams = useCallback((next: Readonly<Record<string, string>>) => {
    if (mountedRef.current) replacePaneParams(descriptor.id, next);
  }, [descriptor.id]);
  return (
    <div id={`rail-pane-${descriptor.id}`} className="rail-pane">
      <div className="rail-pane-body">
        <PaneBody descriptor={descriptor} params={params} theaterId={theaterId} language={language} onReplaceParams={replaceParams} />
      </div>
    </div>
  );
}
