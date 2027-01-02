import { SwarmGlyph } from "../../../../../features/objectives/client/swarm-glyph.js";
import { useState } from "react";

import { useMobileOverlayBack } from "../../../../../features/settings/client/mobile-overlay-back.js";
import { useT } from "../../i18n/index.js";
import { MachineScope } from "../../runtime/machine-scope.js";
import { MobileIcon } from "./mobile-icons.js";
import { MobileMenu } from "./mobile-menu.js";
import { openMobileDrawer } from "./mobile-shortcut-sheet.js";
import { consumeMobileReturnDestination, getLiveMobileBar, setMobileDestination, taskforceMemberReturn, useMobileBarMachine, useMobileDestination, useMobileBar, useMobileReturnDestination, type MobileBarState } from "./mobile-store.js";
import { useAvatarAccent } from "../../../../../features/commodore/client/avatars/avatar-accent.js";
import { ConversationPill } from "../../../../../features/workbench/client/conversation/pill-takeover.js";

const DEFAULT_BAR: MobileBarState = { variant: "centered", title: "", leading: "back" };

/**
 * 상단 막대 — 최소 높이 56(큰 글자 배율에서는 자란다), 면 없이 화면 배경 그대로. 내용은 화면이 올린다(`claimMobileBar`): 왼쪽 ≡ 또는 ‹,
 * 가운데(또는 Objective의 왼쪽) 제목, 오른쪽 문맥 동작과 ⋮.
 */
export function MobileTopBar() {
  return <MachineScope machine={useMobileBarMachine()}><TopBar /></MachineScope>;
}

function TopBar() {
  const t = useT();
  const claimed = useMobileBar();
  const destination = useMobileDestination();
  const pendingReturn = useMobileReturnDestination();
  const memberReturn = taskforceMemberReturn(destination);
  const canReturnRoom = (destination.kind === "plugin" && destination.entryId === "commodore") || destination.kind === "admiral" || destination.kind === "taskforce";
  const roomReturn = memberReturn ?? (canReturnRoom ? pendingReturn : null);
  // 독립 목표 화면은 제목 앞에 목표 방식 그림을 싣는다.
  const detailId = destination.kind === "plugin" && destination.entryId === "objectives" ? destination.params?.objectiveId : undefined;
  const bar = claimed ?? DEFAULT_BAR;
  const showMenu = bar.leading === "menu" && !roomReturn;
  const portraitAccent = useAvatarAccent(bar.variant === "portrait" ? bar.portrait?.toneKey ?? null : null);
  const [menuOpen, setMenuOpen] = useState(false);
  // 열린 ⋮ 메뉴는 앱 뒤로·브라우저 뒤로 모두 가장 먼저 닫는 겹침이다.
  const leaveMenu = useMobileOverlayBack(menuOpen, () => setMenuOpen(false), false);
  if (bar.hidden) return null;

  const back = () => {
    if (roomReturn && bar.leading === "menu") {
      if (memberReturn) {
        setMobileDestination(memberReturn);
      } else {
        const target = consumeMobileReturnDestination();
        if (target) setMobileDestination(target);
      }
      return;
    }
    const live = getLiveMobileBar();
    if (live?.onBack) live.onBack();
    else window.history.back();
  };
  const actionsCount = (bar.actions?.length ?? 0) + (bar.menu ? 1 : 0);
  const titleKey = `${bar.variant}:${bar.title}`;
  const title = bar.variant === "portrait" && bar.portrait ? (
    <div key={titleKey} className="mobile-portrait-slot mobile-top-bar-swap">
      <button
        type="button"
        className="mobile-portrait-trigger"
        aria-label={bar.portrait.label}
        onClick={() => getLiveMobileBar()?.portrait?.onPress()}
      >
        <span className="mobile-portrait-av">{bar.portrait.avatar}</span>
        <span className={`mobile-portrait-name${bar.portrait.toneKey ? " is-avatar-tone" : ""}`} style={portraitAccent}>
          {bar.portrait.section ? (
            <span className="group-chat-section-tag mobile-portrait-section-tag" title={bar.portrait.section}>
              {bar.portrait.section}
            </span>
          ) : null}
          <span className="mobile-portrait-name-text"><SwarmGlyph mode={bar.objectiveMode} />{bar.title}</span>
          {bar.portrait.unread ? <span className="mobile-conv-pill-dot" aria-hidden="true" /> : null}
        </span>
      </button>
    </div>
  ) : bar.variant === "conversation" && bar.pill ? (
    <ConversationPill key={titleKey} mobile takeover={bar.pill.takeover ?? null} label={bar.pill.label} onPress={() => getLiveMobileBar()?.pill?.onPress()}>{bar.pill.node}</ConversationPill>
  ) : (
    <h1 key={titleKey} className="mobile-top-bar-title mobile-top-bar-swap">
      <span className="mobile-top-bar-name">{bar.objectiveMode ? <SwarmGlyph mode={bar.objectiveMode} /> : detailId ? <SwarmGlyph referenceId={detailId} /> : null}{bar.title}</span>
      {bar.subtitle ? <small>{bar.subtitle}</small> : null}
    </h1>
  );

  return (
    <header className={`mobile-top-bar${bar.variant === "conversation" ? " is-conversation" : bar.variant === "portrait" ? ` is-portrait${bar.portrait?.compactLandscape ? " is-compact-landscape" : ""}` : ""}${bar.round ? " is-round" : ""}`}>
      <button type="button" className="mobile-bar-button" onClick={showMenu ? openMobileDrawer : back} aria-label={t(showMenu ? "mobile.list.shortcutsAria" : "mobile.bar.back")}>
        <MobileIcon name={showMenu ? "menu" : "back"} />
      </button>
      {title}
      {(bar.variant === "centered" || bar.variant === "portrait") && actionsCount === 0 ? <span className="mobile-bar-spacer" aria-hidden="true" /> : null}
      {bar.actions?.map((action) => (
        <button type="button" key={action.id} className="mobile-bar-button" aria-label={action.label} aria-pressed={action.pressed} onClick={() => getLiveMobileBar()?.actions?.find((item) => item.id === action.id)?.run()}>
          {action.icon}
        </button>
      ))}
      {bar.menu ? (
        <button type="button" className="mobile-bar-button" aria-label={bar.menu.label} aria-haspopup="menu" aria-expanded={menuOpen} onClick={() => setMenuOpen((open) => !open)}>
          <MobileIcon name="kebab" />
        </button>
      ) : null}
      {bar.menu && menuOpen ? (
        <MobileMenu
          label={bar.menu.label}
          caption={bar.menu.caption ? <><SwarmGlyph mode={bar.objectiveMode} referenceId={detailId} />{bar.menu.caption}</> : undefined}
          // 항목 동작도 가장 최근 렌더의 클로저를 쓴다. 메뉴를 닫는 항목은 history 항목이 걷힌 뒤에 실행한다.
          items={bar.menu.items.map((item) => ({
            ...item,
            run: () => {
              const liveRun = () => getLiveMobileBar()?.menu?.items.find((live) => live.id === item.id)?.run();
              if (item.checked === undefined) leaveMenu(liveRun);
              else liveRun();
            },
          }))}
          onClose={() => setMenuOpen(false)}
        />
      ) : null}
    </header>
  );
}
