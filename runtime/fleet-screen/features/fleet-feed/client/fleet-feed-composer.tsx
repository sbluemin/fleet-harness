import { useCallback, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import { CONVERSATION_REFERENCE_MARK } from "@fleet-console/protocol/features/execution/shared/conversation/references";
import { useMachine } from "../../../core/client/src/runtime/machine-scope.js";
import { AdmiralAvatar } from "../../admiral/client/admiral-avatar.js";
import { useAdmiralSettled } from "../../admiral/client/admiral-state.js";
import { CommodoreComposer, readCommodoreComposerText, subscribeCommodoreComposerDraft } from "../../commodore/client/commodore-inbox-section.js";
import { actionFailureWord } from "../../commodore/client/commodore-chat.js";
import { CommodoreChatWidthButton } from "../../commodore/client/commodore-chat-width.js";
import type { CommodoreReferenceInputProps, ComposerAudienceSection } from "../../commodore/client/commodore-reference-input.js";
import type { CommodoreOutgoingReference } from "../../commodore/client/commodore-state.js";
import { getT as getCommodoreT } from "../../commodore/client/i18n/index.js";
import { TaskforceComposerTray } from "../../commodore/client/taskforce/composer-tray.js";
import { SpeakerMark } from "../../execution/client/agent/chat/group/speaker-mark.js";
import { ComposerRefIcon } from "../../execution/client/composer-primitives/index.js";
import { readTypedCalls, uniqueTargets, type FleetFeedTarget } from "../shared/call.js";
import type { FleetFeedSpeaker } from "../shared/feed.js";
import { sendFleetFeed, type FleetFeedDelivery } from "./feed-send.js";
import type { FleetFeedSnapshot } from "./feed-source.js";
import { FLEET_FEED_DRAFT_KEY } from "./nav.js";
import { feedText } from "./i18n.js";

/** `@` 목록과 글 속의 표식이 쓰는 id. 사령관의 UUID와 겹치지 않는다. */
const EVERYONE_ID = "everyone";
const ADMIRAL_ID = "admiral";

/** 한 이름으로 함께 부르는 사람들. 더 월드의 공유 구역이 쓴다. */
export interface FleetFeedGroup {
  readonly id: string;
  readonly name: string;
  readonly note?: string | undefined;
  readonly members: readonly FleetFeedTarget[];
}

export interface FleetFeedComposerProps {
  readonly language: "en" | "ko";
  readonly feed: Pick<FleetFeedSnapshot, "commodores" | "crew">;
  /** 아무도 부르지 않았을 때 듣는 사람. 더 월드는 가까이 선 사람을 준다. 없으면 제독이다. */
  readonly nearby?: FleetFeedTarget | null | undefined;
  readonly groups?: { readonly title: string; readonly items: readonly FleetFeedGroup[] } | undefined;
  /** 더 월드만의 `/` 명령. 없으면 대화 폭과 테마처럼 공용 명령이 선다. */
  readonly commands?: CommodoreReferenceInputProps["commands"];
  /** 글 전체가 이 화면의 명령이면 처리하고 참을 돌려준다. 말은 보내지 않는다. */
  readonly onCommand?: ((text: string) => boolean) | undefined;
  readonly onSent?: ((deliveries: readonly FleetFeedDelivery[], text: string) => void) | undefined;
  readonly onEmptyEnter?: (() => void) | undefined;
  /** 입력 캡슐 위에 얹을 것(결정 한 줄). */
  readonly decision?: { readonly line: ReactNode; readonly card: ReactNode } | null | undefined;
  /** 콘솔만 대화 폭을 바꾼다. */
  readonly showWidth?: boolean | undefined;
  readonly active?: boolean | undefined;
}

const targetOf = (speaker: FleetFeedSpeaker): FleetFeedTarget | null => {
  if (speaker.role === "commodore") return speaker.commodoreId ? { kind: "commodore", commodoreId: speaker.commodoreId, name: speaker.name } : null;
  if (!speaker.objectiveId || !speaker.rootObjectiveId) return null;
  return { kind: "crew", objectiveId: speaker.rootObjectiveId, ...(speaker.role === "member" ? { memberId: speaker.objectiveId } : {}), name: speaker.name };
};

/** 글 속의 표식이 가리키는 것. 사람 하나이거나 함께 부르는 여럿이다. */
type Called = FleetFeedTarget | { readonly kind: "group"; readonly name: string; readonly members: readonly FleetFeedTarget[] };
const GROUP_PREFIX = "group:";

const nameOf = (target: Called, text: ReturnType<typeof feedText>): string => target.kind === "everyone" ? text("everyone")
  : target.kind === "admiral" ? text("sectionAdmiral") : target.name;

export function FleetFeedComposer({ language, feed, nearby, groups, commands, onCommand, onSent, onEmptyEnter, decision, showWidth = false, active = true }: FleetFeedComposerProps) {
  const text = feedText(language);
  const t = getCommodoreT(language);
  const server = useMachine();
  const { installed: admiral } = useAdmiralSettled();
  const [failure, setFailure] = useState<string | null>(null);

  const people = useMemo(() => [
    ...(admiral ? [{ name: text("sectionAdmiral"), target: { kind: "admiral" } as const }] : []),
    ...[...feed.commodores, ...feed.crew].flatMap((speaker) => {
      const target = targetOf(speaker);
      return target ? [{ name: speaker.name, target }] : [];
    }),
  ], [admiral, feed.commodores, feed.crew, text]);

  const sections = useMemo((): readonly ComposerAudienceSection[] => [
    ...(feed.commodores.length > 1 ? [{
      id: "everyone", title: text("sectionEveryone"),
      people: [{ ref: { kind: "commodore" as const, id: EVERYONE_ID, title: text("everyone") }, note: text("everyoneNote", { count: feed.commodores.length }), aliases: ["all", "everyone", "전체", "모두"], icon: <ComposerRefIcon name="users" /> }],
    }] : []),
    ...(admiral ? [{
      id: "admiral", title: text("sectionAdmiral"),
      people: [{ ref: { kind: "commodore" as const, id: ADMIRAL_ID, title: text("sectionAdmiral") }, aliases: ["admiral"], icon: <AdmiralAvatar state="idle" hat="crown" size={16} decorative /> }],
    }] : []),
    {
      id: "commodores", title: text("sectionCommodores"),
      people: feed.commodores.map((speaker) => ({
        ref: { kind: "commodore" as const, id: speaker.commodoreId!, title: speaker.name },
        icon: <SpeakerMark speaker={{ kind: "commodore", commodoreId: speaker.commodoreId!, name: speaker.name }} size="sm" />,
      })),
    },
    ...(feed.crew.length ? [{
      id: "crew", title: text("sectionCrew"),
      people: feed.crew.map((speaker) => ({
        ref: { kind: "peerObjective" as const, id: speaker.objectiveId!, commodoreId: speaker.commodoreId ?? "", title: speaker.name },
        ...(speaker.objectiveTitle ? { note: speaker.objectiveTitle } : {}), aliases: [speaker.ownerCommodoreName ?? ""],
        icon: <SpeakerMark speaker={{ kind: speaker.role === "member" ? "member" : "commander", objectiveId: speaker.objectiveId!, name: speaker.name }} size="sm" />,
      })),
    }] : []),
    ...(groups?.items.length ? [{
      id: "groups", title: groups.title,
      people: groups.items.map(({ id, name, note }) => ({
        ref: { kind: "commodore" as const, id: `${GROUP_PREFIX}${id}`, title: name }, ...(note ? { note } : {}), icon: <ComposerRefIcon name="users" />,
      })),
    }] : []),
  ], [admiral, feed.commodores, feed.crew, groups, text]);

  const resolve = useCallback((reference: CommodoreOutgoingReference): Called | null => {
    if (typeof reference === "string") return null;
    if (reference.kind === "commodore") {
      const group = reference.id.startsWith(GROUP_PREFIX) ? groups?.items.find(({ id }) => `${GROUP_PREFIX}${id}` === reference.id) : undefined;
      if (group) return { kind: "group", name: group.name, members: group.members };
      if (reference.id === EVERYONE_ID) return { kind: "everyone" };
      if (reference.id === ADMIRAL_ID) return { kind: "admiral" };
      const speaker = feed.commodores.find(({ commodoreId }) => commodoreId === reference.id);
      return speaker ? targetOf(speaker) : null;
    }
    if (reference.kind !== "peerObjective") return null;
    const speaker = feed.crew.find(({ objectiveId }) => objectiveId === reference.id);
    return speaker ? targetOf(speaker) : null;
  }, [feed.commodores, feed.crew, groups]);

  const fallback: FleetFeedTarget | null = nearby ?? (admiral ? { kind: "admiral" } : null);
  const draft = useSyncExternalStore(
    useCallback((listener: () => void) => subscribeCommodoreComposerDraft(FLEET_FEED_DRAFT_KEY, listener, server), [server]),
    () => readCommodoreComposerText(FLEET_FEED_DRAFT_KEY, server),
  );
  // 누구를 부를지 고르는 중에는 아직 정해지지 않았다.
  const hasText = draft.trim() !== "" && !/(^|\s)@[^\s]*$/.test(draft);

  const send = async ({ text: marked, references }: { readonly text: string; readonly references: readonly CommodoreOutgoingReference[] }): Promise<void | { readonly entryId: string }> => {
    // 부른 사람은 받는 이로 옮기고, 글 가운데서 부른 이름은 읽는 사람이 알아보게 남긴다.
    const called = references.map(resolve);
    let index = 0;
    let lead = true;
    const plain = marked.split(CONVERSATION_REFERENCE_MARK).map((part, at) => {
      if (at === 0) { lead = part.trim() === ""; return part; }
      const target = called[index++];
      const name = target && !lead ? `@${nameOf(target, text)}` : "";
      if (part.trim()) lead = false;
      return name + part;
    }).join("").trim();
    if (references.length === 0 && onCommand && plain.startsWith("/") && onCommand(plain)) return;
    const typed = readTypedCalls(plain, people);
    const targets = uniqueTargets([...called.flatMap((target) => !target ? [] : target.kind === "group" ? target.members : [target]), ...typed.targets]);
    const words = typed.body;
    const heard = targets.length ? targets : fallback ? [fallback] : [];
    if (heard.length === 0 || !words) throw new FeedNotice(text("who"));
    const deliveries = await sendFleetFeed(heard, words, language);
    onSent?.(deliveries, words);
    const missed = deliveries.filter(({ ok }) => !ok);
    // 여럿에게 한 말은 먼저 남은 기록 한 줄로 모인다. 같은 때에 남았으면 모으는 차례(사령관 목록의 순서)를 따른다.
    const orderOf = ({ target }: FleetFeedDelivery): number => target.kind === "commodore" ? feed.commodores.findIndex(({ commodoreId }) => commodoreId === target.commodoreId) : feed.commodores.length;
    const first = deliveries.filter(({ entry }) => entry).sort((a, b) => a.entry!.at - b.entry!.at || orderOf(a) - orderOf(b))[0];
    const receipt = first && { entryId: first.entry!.id };
    if (missed.length === 0) return receipt;
    const notice = text("failed", { names: missed.map(({ name }) => name).join(", "), reason: missed[0]!.error ?? "" }).trim();
    // 아무에게도 닿지 못했으면 쓴 글을 되돌린다.
    if (missed.length === deliveries.length) throw new FeedNotice(notice);
    setFailure(notice);
    return receipt;
  };

  return (
    <footer className="taskforce-foot objectives-commodore-foot fleet-feed-foot">
      {failure ? <p className="taskforce-error" role="alert">{failure}</p> : null}
      <CommodoreComposer
        t={t}
        theaterId={FLEET_FEED_DRAFT_KEY}
        surface="taskforce"
        active={active}
        {...(decision ? { decisionDock: { ...decision, expandedAskId: null }, decisionShell: true } : {})}
        placeholder={nearby ? text("composeTo", { names: nameOf(nearby, text) }) : text("compose")}
        ariaLabel={nearby ? text("composeTo", { names: nameOf(nearby, text) }) : text("compose")}
        audience={{ sections, pick: text("pick"), filesNote: text("noFiles") }}
        {...(commands ? { commands } : {})}
        {...(onEmptyEnter ? { onEmptyEnter } : {})}
        {...(showWidth ? { trailingActions: <CommodoreChatWidthButton t={t} variant="composer" /> } : {})}
        topSlot={(references) => {
          const names = references.flatMap((reference) => { const target = resolve(reference); return target ? [nameOf(target, text)] : []; });
          // 부른 사람은 글 속에 이미 보인다. 아무도 부르지 않았을 때만 누가 듣는지 알린다.
          const quiet = names.length > 0 || !hasText || !fallback || nearby;
          const tray = quiet ? "" : text("hears", { name: nameOf(fallback, text) });
          return {
            tray: <TaskforceComposerTray content={{ recipients: tray, unread: null, supersede: null }} onJumpToUnread={() => undefined} onCancelSupersede={() => undefined} />,
            sendTitle: text("sendTo", { names: names.length ? names.join(", ") : fallback ? nameOf(fallback, text) : text("everyone") }),
          };
        }}
        sender={send}
        onFail={(error) => setFailure(error instanceof FeedNotice ? error.message : actionFailureWord(t, error))}
        onClear={() => setFailure(null)}
      />
    </footer>
  );
}

/** 이미 사람이 읽을 말로 적은 실패. */
class FeedNotice extends Error {}
