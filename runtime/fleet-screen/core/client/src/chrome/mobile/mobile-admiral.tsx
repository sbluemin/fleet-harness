import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { AdmiralTalkEvent } from "@fleet-console/protocol/features/workspace/shared/admiral-talk";

import { AdmiralConversationBody } from "../../../../../features/admiral/client/admiral-conversation.js";
import { AdmiralNavigationContext, type AdmiralNavigationOverrides } from "../../../../../features/admiral/client/admiral-nav-context.js";
import { AdmiralDeck } from "../../../../../features/admiral/client/deck/admiral-deck.js";
import { useConsoleState } from "../../hooks/use-store.js";
import { useConsoleLocale } from "../../i18n/index.js";

/** 휴대폰에는 화면 위의 제독이 없다. 입안의 갑판은 이 대화 위에 서고, 접으면 대화로 돌아온다. */
export function MobileAdmiral({ navigation }: { readonly navigation: AdmiralNavigationOverrides }) {
  const language = useConsoleLocale() === "ko" ? "ko" : "en";
  const { activeTheme } = useConsoleState();
  const host = useRef<HTMLDivElement | null>(null);
  const [area, setArea] = useState({ width: 0, height: 0 });
  const [planning, setPlanning] = useState(false);
  /** 갑판이 다 내려갈 때까지 그려 둔다. */
  const [decked, setDecked] = useState(false);
  useLayoutEffect(() => {
    const element = host.current;
    if (!element) return undefined;
    // 화면 키보드가 올라오면 갑판도 그 위로 올라간다.
    const sizes = new ResizeObserver(() => setArea({ width: element.offsetWidth, height: element.offsetHeight }));
    sizes.observe(element);
    return () => sizes.disconnect();
  }, []);
  const onTalk = useCallback((event: AdmiralTalkEvent) => {
    if (event.type === "planning" && event.on) setDecked(true);
    setPlanning(event.type === "planning" && event.on);
  }, []);
  const overrides = useMemo(() => ({ ...navigation, openPlanning: () => onTalk({ type: "planning", on: true }) }), [navigation, onTalk]);
  return (
    <div ref={host} className="mobile-admiral" data-planning={planning || undefined}>
      <AdmiralNavigationContext.Provider value={overrides}>
        <div className="mobile-admiral-chat" inert={planning}>
          <AdmiralConversationBody language={language} compact />
        </div>
      </AdmiralNavigationContext.Provider>
      {decked && area.width > 0 ? (
        <AdmiralDeck
          language={language}
          tone={activeTheme === "light" ? "light" : "dark"}
          open={planning}
          area={area}
          anchor={null}
          onTalk={onTalk}
          onGone={() => setDecked(false)}
        />
      ) : null}
    </div>
  );
}
