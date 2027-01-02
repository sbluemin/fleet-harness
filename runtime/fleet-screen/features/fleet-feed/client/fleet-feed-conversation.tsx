import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { CommodoreChatWidth } from "@fleet-console/protocol/features/commodore/shared/chat-width";
import { useCompanionDirectAsks } from "../../../core/client/src/app/companion-notice-cards.js";
import { fleetCommodores, FleetScope } from "../../../core/client/src/integration/fleet-read.js";
import { MachineScope, useMachine } from "../../../core/client/src/runtime/machine-scope.js";
import { getServerScrollMemory } from "../../../core/client/src/runtime/scroll-memory.js";
import { collectAdmiralAskItems, directAskDelegationId, useAdmiralDecisionDock } from "../../admiral/client/admiral-decision-dock.js";
import { useAdmiralSettled, type AdmiralAskFocusRequest } from "../../admiral/client/admiral-state.js";
import { serverOfObjective } from "../../../core/client/src/integration/fleet-machines.js";
import { serverOfCommodore } from "../../commodore/client/commodore-list.js";
import { commodoreConversationRenderer, commodoreFileTarget } from "../../commodore/client/commodore-state.js";
import { taskforceAccent } from "../../commodore/client/taskforce/taskforce-accent.js";
import { unreadBoundary, useUnreadBoundary } from "../../commodore/client/unread-boundary.js";
import { ChatDispatchAttachments } from "../../execution/client/agent/chat/chat-dispatch-attachments.js";
import { ChatReferenceText } from "../../execution/client/agent/chat/chat-reference.js";
import { DispatchExchangeCard } from "../../execution/client/agent/chat/group/dispatch-flow.js";
import { getGroupT } from "../../execution/client/agent/chat/group/group-chat-i18n.js";
import { MobileAskContext } from "../../execution/client/agent/chat/group/mobile-ask-context.js";
import { SpeakerMark, speakerTone } from "../../execution/client/agent/chat/group/speaker-mark.js";
import { StreamedMarkdown } from "../../execution/client/agent/streamed-markdown.js";
import { MentionChip } from "../../execution/client/composer-primitives/mention-chip.js";
import { ComposerRefIcon } from "../../execution/client/composer-primitives/index.js";
import type { AgentConversationEntry, AgentConversationProps } from "../../execution/shared/chat-renderer.js";
import type { AskCardEntry } from "../../execution/shared/conversation/ask-card.js";
import type { ConversationParticipant, ConversationSpeaker } from "../../execution/shared/conversation/types.js";
import type { FleetFeedTarget } from "../shared/call.js";
import { FLEET_FEED_ADMIRAL_ID, foldFleetFeed, isFleetFeedReply, selectFleetFeed, type FleetFeedEntry } from "../shared/feed.js";
import { admiralSpeaker, commodoreSpeaker } from "./feed-project.js";
import { FeedOpenUIBoundary, hasOpenUI } from "./feed-openui.js";
import { useFleetFeedPrefs } from "./feed-prefs.js";
import { markFleetFeedRead, useFleetFeedReadAt } from "./feed-reads.js";
import { sendFleetFeed } from "./feed-send.js";
import { useFleetFeed } from "./feed-source.js";
import { FleetFeedComposer, type FleetFeedComposerProps } from "./fleet-feed-composer.js";
import { feedText } from "./i18n.js";
import { FLEET_FEED_READING_PLACE } from "./nav.js";
import "./fleet-feed.css";

/**
 * 전체 채팅의 대화 화면. 태스크포스 대화의 구조(얼굴과 이름, 내 말의 멘션, 받는 이 줄, 「여기부터 새 답변」)에 모두의 말을 흘린다.
 *
 * 꽂는 법
 * - 콘솔과 바탕화면: `<FleetFeedConversation language chatWidth onOpenSpeaker />`. 자료는 스스로 모으고, 쓰던 글과 읽던 자리도 스스로 남긴다.
 * - 더 월드: 높이가 정해진 상자 안에 그대로 넣는다. 겉모습은 `className`과 아래의 `.fleet-feed` 안에서 토큰(`--surface-panel` 따위)을 바꿔 입힌다.
 *   찾는 말은 `query`, 가까이 선 사람·`/` 명령·보낸 뒤의 일은 `composer`로 준다. 머리와 접었을 때 비치는 말은 `useFleetFeed()`와
 *   `selectFleetFeed()`, `useFleetFeedPrefs()`로 그린다.
 * - 얼굴이나 이름을 누르면 `onOpenSpeaker`를 부르기 전에 누른 말의 자리를 남긴다. 다시 열면 그 말이 그 자리에 보인다.
 */
export interface FleetFeedConversationProps {
  readonly language: "en" | "ko";
  readonly onOpenSpeaker: (target: FleetFeedTarget) => void;
  /** 이 말이나 이름이 든 줄만 보인다. */
  readonly query?: string | undefined;
  /** 주면 찾는 동안 입력칸 위에 무엇을 찾는지와 그만두는 단추가 선다. 찾는 칸이 늘 보이는 화면은 주지 않는다. */
  readonly onClearQuery?: (() => void) | undefined;
  readonly className?: string | undefined;
  readonly chatWidth?: CommodoreChatWidth | undefined;
  readonly composer?: Pick<FleetFeedComposerProps, "nearby" | "groups" | "commands" | "onCommand" | "onSent" | "onEmptyEnter" | "showWidth" | "active"> | undefined;
}

const HUMAN: ConversationSpeaker = { kind: "human", name: "" };
/** 그림만 보낸 말도 말풍선으로 서게 하는, 보이지 않는 글자. */
const NO_WORDS = "\u200b";
const NO_ONE: readonly ConversationSpeaker[] = [];

/** 그 사람과의 대화. 이름만 아는 사람은 열 수 없다. */
function targetOfSpeaker(speaker: ConversationSpeaker, entry: FleetFeedEntry | undefined): FleetFeedTarget | null {
  if (speaker.kind === "commodore") {
    if (speaker.commodoreId === FLEET_FEED_ADMIRAL_ID) return { kind: "admiral" };
    return speaker.commodoreId ? { kind: "commodore", commodoreId: speaker.commodoreId, name: speaker.name } : null;
  }
  const root = entry?.rootObjectiveId ?? speaker.objectiveId;
  if (speaker.kind === "human" || !root) return null;
  return { kind: "crew", objectiveId: root, ...(speaker.objectiveId && speaker.objectiveId !== root ? { memberId: speaker.objectiveId } : {}), name: speaker.name };
}

function askExchange(entry: FleetFeedEntry, heading: string, status: string | null): Parameters<typeof DispatchExchangeCard>[0]["exchange"] {
  const speaker = entry.speaker ?? HUMAN;
  const base = { kind: "board-action" as const, at: entry.at, objectiveId: "", action: "", ...(entry.askId ? { correlationId: entry.askId } : {}) };
  const ask: AskCardEntry = { ...base, id: entry.id, speaker, text: entry.text, askBody: { reason: entry.detail ?? "", questions: entry.questions ?? [] } };
  const answer: AskCardEntry | null = entry.answers ? { ...base, id: `${entry.id}:answer`, speaker: HUMAN, text: entry.answers.map((one) => one.answer).join("\n\n"), askAnswers: entry.answers } : null;
  return {
    kind: "ask", id: `exchange:${entry.id}`, entryIds: [entry.id], at: entry.at,
    targetId: speaker.commodoreId ? `commodore:${speaker.commodoreId}` : null, targetTitle: heading, statusText: status,
    askEntry: ask, answerEntry: answer, askText: entry.text, answerText: answer?.text ?? null, openableEntry: { ...ask, target: { id: entry.id } },
  };
}

export function FleetFeedConversation(props: FleetFeedConversationProps) {
  // 읽던 자리와 쓰던 글은 대표에 남긴다. 사람의 얼굴은 모든 머신에서 찾는다.
  return <FleetScope><FleetFeedBody {...props} /></FleetScope>;
}

function FleetFeedBody({ language, onOpenSpeaker, query = "", onClearQuery, className, chatWidth, composer }: FleetFeedConversationProps) {
  const text = feedText(language);
  const t = getGroupT(language);
  const server = useMachine();
  const feed = useFleetFeed();
  const prefs = useFleetFeedPrefs();
  const admiral = useAdmiralSettled();
  const directAsks = useCompanionDirectAsks();
  const rows = fleetCommodores.use();
  const rootRef = useRef<HTMLDivElement | null>(null);
  const [requestedAsk, setRequestedAsk] = useState<AdmiralAskFocusRequest | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const folded = useMemo(() => foldFleetFeed(feed.entries), [feed.entries]);
  const shown = useMemo(() => selectFleetFeed(folded, { filters: prefs.filters, view: prefs.view, query }), [folded, prefs, query]);
  const byId = useMemo(() => new Map(shown.map((entry) => [entry.id, entry])), [shown]);
  const latest = useRef(byId);
  latest.current = byId;

  const titles = useMemo(() => new Map(feed.crew.flatMap(({ objectiveId, objectiveTitle }) => objectiveId && objectiveTitle ? [[objectiveId, objectiveTitle] as const] : [])), [feed.crew]);
  const titlesRef = useRef(titles);
  titlesRef.current = titles;

  // ── 누른 사람과의 대화로 간다. 누른 말의 자리를 남겨 돌아왔을 때 그 말이 제자리에 보이게 한다.
  const openTarget = useRef(onOpenSpeaker);
  openTarget.current = onOpenSpeaker;
  const openSpeaker = useMemo<NonNullable<AgentConversationProps["openSpeaker"]>>(() => ({
    label: ({ kind, name, objectiveId }) => {
      const title = kind === "commander" && objectiveId ? titlesRef.current.get(objectiveId) : undefined;
      return text("open", { name: title ? `${title} ${text("commander")}` : name });
    },
    open: (speaker, entryId) => {
      const target = targetOfSpeaker(speaker, latest.current.get(entryId));
      if (!target) return;
      const log = rootRef.current?.querySelector<HTMLElement>(".group-chat-log");
      const row = log?.querySelector<HTMLElement>(`[data-entry-id="${CSS.escape(entryId)}"]`)?.closest<HTMLElement>("[data-virtual-key]");
      if (server && log && row?.dataset.virtualKey) {
        const place = {
          scrollTop: log.scrollTop, following: false, bottomDistance: Math.max(0, log.scrollHeight - log.clientHeight - log.scrollTop),
          anchorKey: row.dataset.virtualKey, anchorOffset: row.getBoundingClientRect().top - log.getBoundingClientRect().top,
        };
        getServerScrollMemory(server).save(FLEET_FEED_READING_PLACE, place);
        server.conversations?.savePosition(FLEET_FEED_READING_PLACE, place);
      }
      openTarget.current(target);
    },
  }), [server, text]);

  // ── 질문은 여기서 답한다. 제독이 맡긴 일의 질문과 내가 시킨 일의 질문을 제독의 대화와 같은 칸에서 받는다.
  const delegations = admiral.state?.delegations;
  const openAsks = useMemo(() => new Map([
    ...directAsks.items.map(({ commodoreId, ask }) => [ask.id, directAskDelegationId(commodoreId)] as const),
    ...collectAdmiralAskItems(delegations ?? []).map(({ ask, delegation }) => [ask.id, delegation.id] as const),
  ]), [delegations, directAsks.items]);
  const dock = useAdmiralDecisionDock({
    delegations: delegations ?? [], loaded: !admiral.installed || admiral.state !== null, directAsks, language, requestedAsk, onEnded: setNotice,
  });
  const answerHere = useCallback((askId: string): void => {
    const delegationId = openAsks.get(askId);
    if (delegationId) setRequestedAsk((current) => ({ delegationId, askId, nonce: (current?.nonce ?? 0) + 1 }));
  }, [openAsks]);

  // ── 줄
  const items = useMemo((): readonly AgentConversationEntry[] => shown.map((entry): AgentConversationEntry => {
    const speaker = entry.speaker ?? HUMAN;
    if (entry.kind === "player") {
      return {
        kind: "message", id: entry.id, at: entry.at, objectiveId: "", speaker: HUMAN, streaming: false,
        text: entry.markedText ?? entry.text ?? NO_WORDS, ...(entry.references ? { references: entry.references } : {}),
        ...(entry.text || entry.markedText ? {} : { text: NO_WORDS }),
        ...(entry.recipients?.length === 1 ? { recipient: entry.recipients[0]! } : {}),
        ...(entry.undelivered ? { undelivered: true as const } : {}), ...(entry.deliveryNote ? { deliveryNote: entry.deliveryNote } : {}),
      };
    }
    if (entry.kind === "speech" || entry.kind === "peer") {
      return {
        kind: "message", id: entry.id, at: entry.at, objectiveId: "", text: entry.text, streaming: entry.streaming === true,
        // 지휘관은 목표 대화와 같이 부르고, 어느 목표인지는 이름 앞의 칩이 말한다.
        speaker: speaker.kind === "commander" && entry.objectiveTitle ? { ...speaker, name: text("commander") } : speaker,
        // 받는 이가 다르면 이어진 말로 묶지 않는다.
        ...(entry.kind === "peer" && entry.recipients?.[0] ? { recipient: entry.recipients[0] } : {}),
        ...(entry.report ? { report: entry.report } : {}),
      };
    }
    if (entry.kind === "ask") {
      const open = entry.askId !== undefined && openAsks.has(entry.askId) && !entry.answers;
      const heading = [speaker.name, entry.objectiveTitle].filter(Boolean).join(" · ");
      const answer = (askId: string): ReactNode => open ? <button type="button" className="commodore-ask-action" onClick={() => answerHere(askId)}>{text("answerHere")}</button> : null;
      return {
        kind: "note", id: entry.id, at: entry.at, text: entry.text,
        render: (
          <MobileAskContext.Provider value={{ action: answer, selected: () => "", note: "", addNote: "" }}>
            <DispatchExchangeCard
              exchange={askExchange(entry, heading, open ? text("waiting") : null)}
              language={language}
              onOpenRelay={undefined}
              onOpenRecord={() => openSpeaker.open(speaker, entry.id)}
              openLabel={openSpeaker.label(speaker)}
            />
          </MobileAskContext.Provider>
        ),
      };
    }
    const words = entry.badge && entry.badge !== entry.text ? `${entry.badge} · ${entry.text}` : entry.text;
    return {
      kind: "note", id: entry.id, at: entry.at, text: words,
      render: (
        <div className={`group-chat-line group-chat-membership fleet-feed-note${entry.kind === "system-error" || entry.failed ? " is-warn" : ""}`}>
          <button type="button" className="group-chat-speaker-open is-name" aria-label={openSpeaker.label(speaker)} title={openSpeaker.label(speaker)} onClick={() => openSpeaker.open(speaker, entry.id)}>
            <span className="group-chat-line-who">{entry.actorName}</span>
          </button>
          <span className="group-chat-line-sep" aria-hidden="true">·</span>
          <span className="group-chat-line-excerpt" title={words}>{words}</span>
        </div>
      ),
    };
  }), [answerHere, language, openAsks, openSpeaker, shown, text]);

  const readAt = useFleetFeedReadAt();
  const replies = useMemo(() => shown.filter(isFleetFeedReply).map(({ id, at }) => ({ id, seq: at })), [shown]);
  const nonce = useRef(0);
  const [reveal, setReveal] = useState<AgentConversationProps["reveal"]>(null);
  const { boundary } = useUnreadBoundary({
    rootRef, scrollKey: FLEET_FEED_READING_PLACE, loaded: !feed.loading && shown.length > 0, replies, readSeq: readAt,
    unread: replies.some(({ seq }) => seq > readAt), explicitTarget: false, markRead: markFleetFeedRead,
    reveal: useCallback((entryId: string, align: "top", applied: () => void) => {
      setReveal({ entryId, align, followAtEnd: true, nonce: ++nonce.current, applied });
    }, []),
  });
  // 접수할 때 줄을 알려 주지 않는 상대(지휘관과 구성원)에게 한 말은, 그 줄이 설 때 그리로 데려간다.
  const sentAt = useRef<number | null>(null);
  const composerSent = composer?.onSent;
  const onSent = useCallback<NonNullable<FleetFeedComposerProps["onSent"]>>((deliveries, words) => {
    if (deliveries.some(({ ok, entry }) => ok && !entry) && !deliveries.some(({ entry }) => entry)) sentAt.current = Date.now();
    composerSent?.(deliveries, words);
  }, [composerSent]);
  useEffect(() => {
    const since = sentAt.current;
    const mine = since === null ? undefined : shown.findLast((entry) => entry.kind === "player" && entry.at >= since - 5_000);
    if (!mine) return;
    sentAt.current = null;
    setReveal({ entryId: mine.id, followAtEnd: true, nonce: ++nonce.current });
  }, [shown]);
  const entries = useMemo(() => {
    const at = boundary ? items.findIndex(({ id }) => id === boundary.id) : -1;
    return at < 0 ? items : [...items.slice(0, at), unreadBoundary(text("fresh")), ...items.slice(at)];
  }, [boundary, items, text]);

  const participants = useMemo((): readonly ConversationParticipant[] => {
    const running = new Set(rows.filter(({ item }) => item.run?.phase === "turn").map(({ item }) => item.commodoreId));
    return [
      ...(admiral.installed ? [{ speaker: admiralSpeaker(language), activity: admiral.state?.run.phase === "turn" ? "running" as const : "idle" as const }] : []),
      ...feed.commodores.map((one) => ({ speaker: commodoreSpeaker(one), activity: running.has(one.commodoreId!) ? "running" as const : "idle" as const })),
      ...feed.crew.map((one) => ({ speaker: { kind: one.role === "member" ? "member" as const : "commander" as const, objectiveId: one.objectiveId!, name: one.name }, activity: "unknown" as const })),
    ];
  }, [admiral.installed, admiral.state?.run.phase, feed.commodores, feed.crew, language, rows]);
  const speakerSection = useCallback(({ kind, objectiveId }: ConversationSpeaker) => kind !== "commodore" && objectiveId ? titles.get(objectiveId) ?? null : null, [titles]);

  const replyTo = useCallback((words: string, speaker: ConversationSpeaker): void => {
    const target = targetOfSpeaker(speaker, undefined);
    if (!target) return;
    void sendFleetFeed([target], words, language).then(([sent]) => {
      if (sent && !sent.ok) setNotice(text("failed", { names: sent.name, reason: sent.error ?? "" }));
    });
  }, [language, text]);

  const everyone = feed.commodores.length;
  const messageContent = useMemo((): NonNullable<AgentConversationProps["messageContent"]> => (message) => {
    const entry = byId.get(message.id);
    if (!entry) return undefined;
    const recipients = entry.recipients ?? NO_ONE;
    const many = entry.kind === "player" && recipients.length > 1;
    // 모두에게 한 말은 이름을 늘어놓지 않는다.
    const all = many && recipients.length >= everyone;
    const home = entry.commodoreId ? serverOfCommodore(entry.commodoreId) : entry.rootObjectiveId ? serverOfObjective(entry.rootObjectiveId) : null;
    const attachments = entry.attachments?.length
      ? <MachineScope machine={home ?? server}><ChatDispatchAttachments attachments={entry.attachments} language={language} /></MachineScope> : null;
    const header = attachments || many ? (
      <>
        {attachments}
        {many ? (
          <span className="group-chat-human-mentions" role="group" aria-label={t("group.bubble.to", { names: all ? text("everyone") : recipients.map(({ name }) => name).join(", ") })}>
            {all ? <MentionChip label={text("everyone")} mark={<ComposerRefIcon name="users" />} />
              : recipients.map((one) => (
                <MentionChip key={one.commodoreId ?? one.objectiveId ?? one.name} label={one.name} mark={<SpeakerMark speaker={one} size="sm" />} tone={speakerTone(one)}
                  onActivate={() => openSpeaker.open(one, entry.id)} ariaLabel={openSpeaker.label(one)} />
              ))}
          </span>
        ) : null}
      </>
    ) : undefined;
    const footer = entry.kind === "peer" && recipients.length > 0 ? (
      <div className="taskforce-recipient-list" role="group" aria-label={text("recipients")}>
        {recipients.map((one) => (
          <button key={one.commodoreId ?? one.objectiveId ?? one.name} type="button" className="taskforce-recipient group-chat-speaker-open" aria-label={openSpeaker.label(one)} title={openSpeaker.label(one)} onClick={() => openSpeaker.open(one, entry.id)}>
            <SpeakerMark speaker={one} size="sm" />
            <span className="taskforce-recipient-name">{one.name}</span>
          </button>
        ))}
        {entry.failed ? <span className="agent-chat-undelivered" title={entry.detail}>{t("group.undelivered")}</span> : null}
      </div>
    ) : undefined;
    const body = hasOpenUI(entry) ? (
      <FeedOpenUIBoundary origin={entry.openUIOrigin!} language={language}>
        <StreamedMarkdown text={entry.text} streaming={entry.streaming === true} preserveStreamingDom className="agent-chat-answer-body markdown-body group-chat-md"
          language={language} siteLinks openui onOpenUISend={(words) => replyTo(words, message.speaker)} />
      </FeedOpenUIBoundary>
    ) : entry.attachments?.length && entry.kind === "player" && entry.references ? <ChatReferenceText text={message.text} references={entry.references} language={language} /> : undefined;
    return {
      ...(header ? { header } : {}), ...(footer ? { footer } : {}), ...(body ? { body } : {}),
      fileTarget: entry.kind === "speech" && entry.commodoreId ? commodoreFileTarget(entry.commodoreId) : undefined,
    };
  }, [byId, everyone, language, openSpeaker, replyTo, server, t, text]);

  const Conversation = commodoreConversationRenderer();
  const foot = (
    <>
      {onClearQuery && query.trim() ? (
        <button type="button" className="fleet-feed-finding" onClick={onClearQuery}>
          <span>{text("finding", { query: query.trim() })}</span><strong>{text("stopFinding")}</strong>
        </button>
      ) : null}
      {notice ? <p className="taskforce-error fleet-feed-notice" role="alert">{notice}</p> : null}
      <FleetFeedComposer language={language} feed={feed} decision={dock} {...composer} onSent={onSent} />
    </>
  );
  return (
    <div ref={rootRef} className={`taskforce-conversation fleet-feed${className ? ` ${className}` : ""}`} style={taskforceAccent} {...(chatWidth ? { "data-chat-width": chatWidth } : {})}>
      {Conversation ? (
        <Conversation
          inheritAccent
          readingPlace={FLEET_FEED_READING_PLACE}
          openSpeaker={openSpeaker}
          entries={entries}
          participants={participants}
          speakerMarks
          working={NO_ONE}
          language={language}
          speakerSection={speakerSection}
          accessibleNames={{ log: text("log"), composer: text("compose") }}
          loading={feed.loading}
          empty={query.trim() ? text("emptyFound", { query: query.trim() }) : text("empty")}
          messageContent={messageContent}
          references={REFERENCES}
          reveal={reveal}
          decision={dock}
          decisionInComposer
          composer={foot}
          inlineWorking
        />
      ) : foot}
    </div>
  );
}

/** 질문 카드의 머리와 글 속의 참조에 서는 얼굴. */
const REFERENCES: NonNullable<AgentConversationProps["references"]> = {
  mark: (id) => id.startsWith("commodore:") ? <SpeakerMark speaker={{ kind: "commodore", commodoreId: id.slice("commodore:".length), name: "" }} size="sm" /> : null,
};
