import { useEffect, useMemo, useRef } from "react";

import type { ConsoleLocale } from "@fleet-console/i18n";
import type { PaneContext, PaneDescriptor, PanesCapability } from "../../../../../features/workbench/shared/pane.js";

import { useHostCapabilities } from "../../integration/use-host-capabilities.js";
import { useMobileBarCapabilityValue } from "../mobile/mobile-bar-context.js";

/** 페인 본문과 그 컨텍스트 — 오른쪽 패널이든 폰의 대화 정보 화면이든 같은 것을 그린다. */
export function PaneBody({ descriptor, params, theaterId, language, onReplaceParams }: {
  readonly descriptor: PaneDescriptor;
  readonly params: Readonly<Record<string, string>>;
  readonly theaterId: string | null;
  readonly language?: ConsoleLocale;
  readonly onReplaceParams: (next: Readonly<Record<string, string>>) => void;
}) {
  const { rail, consoleState } = useHostCapabilities();
  // 까다로운 쪽은 StrictMode다. 개발 빌드는 setup → cleanup → setup을 한 번 예행하고, 그 순환은 렌더 사이에 일어나지
  // 않는다. 죽은 controller를 상태로 교체하면 본문의 effect가 먼저 재시작해 abort된 signal을 쓴다. cleanup이 그 자리에서
  // 다음 것을 세우고, 컨텍스트는 값이 아니라 getter로 지금 살아 있는 것을 읽는다.
  const controllerRef = useRef<AbortController | null>(null);
  controllerRef.current ??= new AbortController();
  useEffect(() => {
    const controller = controllerRef.current!;
    return () => {
      controller.abort();
      controllerRef.current = new AbortController();
    };
  }, []);
  // 주소 창구는 컨텍스트와 수명이 다르다. ctx는 params가 바뀔 때마다 새로 만들어지지만(그래야 본문이 새 값을 본다),
  // 그 안에 창구를 인라인으로 두면 이것을 의존성에 적은 본문의 effect가 아무 일도 없었는데 다시 돈다.
  const panes = useMemo<PanesCapability>(() => ({ replaceParams: onReplaceParams }), [onReplaceParams]);
  // 모바일 목적지 화면 안에서만 공급자가 있다 — 있으면 호스트가 상단 막대를 그려 준다는 뜻이다.
  const mobileBar = useMobileBarCapabilityValue();
  const ctx = useMemo<PaneContext>(() => ({
    params,
    theaterId,
    panes,
    rail,
    consoleState,
    get signal() { return controllerRef.current!.signal; },
    language,
    ...(mobileBar === null ? {} : { mobileBar }),
  }), [consoleState, language, mobileBar, panes, params, rail, theaterId]);
  return <>{descriptor.render(ctx)}</>;
}
