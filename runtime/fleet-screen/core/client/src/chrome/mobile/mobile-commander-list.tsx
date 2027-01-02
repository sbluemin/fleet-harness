import { SwarmGlyph } from "../../../../../features/objectives/client/swarm-glyph.js";
import { useLongPress } from "@fleet-console/ui/long-press";
import { useMobileCommanderActions } from "./mobile-commander-actions.js";
import { activityOf, groupObjectiveCardRows } from "../../../../../features/objectives/client/commanders/commander-sort.js";
import { ClusterRowAvatar, ClusterRowProgress, clusterRowSummary, useClusterRowActivity, type SideBarRowItem } from "../../../../../features/workbench/client/sidebar/side-bar-cluster-row.js";
import { theaterLabelOrNull } from "../../../../../features/commodore/client/theater-owner.js";
import { useConsoleLocale, useT } from "../../i18n/index.js";
import { focusObjective } from "../../integration/store.js";
import { useConversationTime } from "./mobile-conversation-row.js";
import { MobileIcon } from "./mobile-icons.js";
import { MobileMarkedRow } from "./mobile-row-mark.js";
import { setMobileDestination, setMobileReturnDestination } from "./mobile-store.js";
import "./mobile-commander.css";

type Leave = (run: () => void) => void;

interface TheaterGroup {
  readonly key: string;
  readonly label: string | null;
  readonly total: number;
  readonly open: readonly SideBarRowItem[];
  readonly completed: readonly SideBarRowItem[];
}

function groupRowsByTheater(sorted: readonly SideBarRowItem[]): readonly TheaterGroup[] {
  const byKey = new Map<string, { readonly label: string | null; readonly items: SideBarRowItem[] }>();
  for (const item of sorted) {
    const theaterId = item.layout.cluster.theaterId;
    const commodoreId = item.layout.cluster.commodoreId;
    const label = theaterLabelOrNull(commodoreId, theaterId);
    const key = theaterId || "__none__";
    const existing = byKey.get(key);
    if (existing) existing.items.push(item);
    else byKey.set(key, { label, items: [item] });
  }
  return [...byKey.entries()].map(([key, value]) => {
    const { open, completed } = groupObjectiveCardRows(value.items);
    return { key, label: value.label, total: value.items.length, open, completed };
  });
}

/** 행 탭 한 번으로 바로 세션(또는 미시작 목표)을 연다. 길게 누르면 이름 변경·보관 시트를 연다. */
export function MobileCommanderList({ rows, leave, hasAttention }: {
  readonly rows: {
    readonly sorted: readonly SideBarRowItem[];
  };
  readonly leave: Leave;
  readonly hasAttention: boolean;
}) {
  const t = useT();
  const { sorted } = rows;
  const groups = groupRowsByTheater(sorted);
  const showGroupLabels = groups.length > 1 || (groups.length === 1 && groups[0]!.label !== null);
  return (
    <section className="mobile-commander-list" aria-label={t("commanderTab.aria")}>
      <div className="mobile-commander-bar">
        <span>{t("commanderTab.count", { count: sorted.length })}</span>
      </div>
      {sorted.length === 0 && !hasAttention ? <p className="mobile-conv-empty-note">{t("mobile.commodore.sessions.empty")}</p> : null}
      {groups.map((group) => (
        <div key={group.key} className="mobile-commander-group">
          {showGroupLabels && group.label ? (
            <h3 className="mobile-commander-group-label">
              <MobileIcon name="folder" size={14} />
              <span>{group.label}</span>
              {groups.length > 1 ? <span className="mobile-commander-group-count">{group.total}</span> : null}
            </h3>
          ) : null}
          {group.open.length > 0 ? (
            <ol className="mobile-commander-rows">
              {group.open.map((item) => <CommanderRow key={item.layout.cluster.id} item={item} leave={leave} />)}
            </ol>
          ) : null}
          {group.completed.length > 0 ? (
            <>
              <div className="mobile-commander-completed-divider" role="separator">
                <span>{t("commanderTab.completedDivider", { n: group.completed.length })}</span>
              </div>
              <ol className="mobile-commander-rows">
                {group.completed.map((item) => <CommanderRow key={item.layout.cluster.id} item={item} leave={leave} />)}
              </ol>
            </>
          ) : null}
        </div>
      ))}
    </section>
  );
}

function CommanderRow({ item, leave }: { readonly item: SideBarRowItem; readonly leave: Leave }) {
  const t = useT();
  const language = useConsoleLocale();
  const time = useConversationTime();
  const openActions = useMobileCommanderActions();
  const longPress = useLongPress<HTMLButtonElement>(() => openActions(item));
  const { layout, row } = item;
  const workActivity = useClusterRowActivity(item);
  const { state, label, personNote, conversationLine } = clusterRowSummary(item, language, t, workActivity);
  const activity = activityOf(item);
  const open = () => leave(() => {
    const commodoreId = layout.cluster.commodoreId;
    // 뿌리 없는 목표는 모바일 목표 화면으로 — 돌아올 때 지휘관 세션 목록으로 복귀한다.
    if (!layout.cluster.root) {
      setMobileReturnDestination(commodoreId ? { kind: "plugin", entryId: "commodore", params: { commodoreId, returnTab: "sessions" } } : null);
      layout.cluster.open?.();
      return;
    }
    setMobileReturnDestination(commodoreId ? { kind: "plugin", entryId: "commodore", params: { commodoreId } } : null);
    setMobileDestination({ kind: "home" });
    focusObjective(layout.cluster.root);
  });
  return <li className="mobile-commander-item" data-cluster-row-id={layout.cluster.id}>
    <MobileMarkedRow mark={row.mark}>
      <button type="button" data-press="r1" className="mobile-conv-row" aria-description={personNote || undefined} onClick={open}
        onPointerDown={longPress.onPointerDown} onPointerMove={longPress.onPointerMove} onPointerUp={longPress.onPointerUp} onPointerCancel={longPress.onPointerCancel}
        onContextMenu={(event) => { event.preventDefault(); if (!longPress.claimContextMenu(event)) openActions(item); }}>
        <span className="mobile-conv-row-av"><ClusterRowAvatar item={item} rowState={state} label={label} size={40} decorative /></span>
        <span className="mobile-conv-row-copy">
          <span className="mobile-conv-row-top"><span className="mobile-conv-row-title"><SwarmGlyph mode={layout.cluster.executionMode} />{layout.cluster.title}</span>{activity !== undefined ? <time className="mobile-conv-row-aside" dateTime={new Date(activity).toISOString()}>{time(activity)}</time> : null}</span>
          <span className="mobile-commander-line">
            <ClusterRowProgress progress={row.progress} />
            <span className={`mobile-conv-state is-${row.personTurnAt !== undefined ? "awaiting" : state}`}>{conversationLine}</span>
          </span>
        </span>
        <MobileIcon name="right" size={16} className="mobile-commander-caret" />
      </button>
    </MobileMarkedRow>
  </li>;
}
