import { DeliveryNotice } from "../../../composer-primitives/delivery-notice.js";
import { type DeliveryDraft, DeliveryDismissed, DeliveryRejected, DeliveryReturned, useMessageDelivery } from "../../../composer-primitives/message-delivery.js";
import { parseClipboardComposerNodes } from "../../../composer-primitives/rich-editor-model.js";
import { readObjectiveLaunch } from "@fleet-console/protocol/features/objectives/shared/records/types";
import { canonicalModelId } from "@fleet-console/protocol/features/models/shared/models";
import {
  MAX_COMPOSER_CONTEXT_REFERENCES,
  type ComposerContextReference,
} from "@fleet-console/protocol/features/execution/shared/conversation/references";
import { MenuCheckGlyph } from "@fleet-console/ui/react";
import type { ConversationSpeaker, GroupBoardAction, GroupBoardActionGlyph, GroupBoardRunResult, GroupConversationActions, GroupMessageTarget, GroupTimelineSnapshot, GroupWriteResult } from "../../../../shared/conversation/types.js";
import { AttachImageIcon } from "../../../composer-primitives/icons.js";
import { ComposerAttachmentTray, ComposerMenu, ComposerMenuHeading, ComposerMenuItem, ComposerMenuSeparator, ComposerNotice, ComposerPlusButton, ComposerSendButton, ComposerStopButton } from "../../../composer-primitives/attachment-surface.js";
import { ComposerQuoteTray, composerQuotePlaceholder, useComposerQuotes } from "../../../composer-primitives/quote-tray.js";
import { MentionChip } from "../../../composer-primitives/mention-chip.js";
import { composerAttachmentNoticeText, composerT } from "../../../composer-primitives/messages.js";
import { composeQuotedPrompt, composerQuoteValues } from "@fleet-console/protocol/features/execution/client/composer-primitives/quotes";
import { createComposerAttachments } from "../../../composer-primitives/attachment-store.js";
import { isComposerAttachmentCandidate } from "../../../composer-primitives/attachments.js";
import { useComposerAttachmentInput, useComposerAttachmentSnapshot } from "../../../composer-primitives/attachment-input.js";
import { SentBubbleContext } from "../../../composer-primitives/sent-bubble.js";
import {
  ComposerPluginIcon,
  ComposerRefIcon,
  RichInlineEditor,
  UnifiedComposerDeck,
  nodesFromPlainText,
  nodesToPlainText,
  normalizeEditorNodes,
  refToneFromIdentityTone,
  useUnifiedDeckController,
  type ComposerDeckTrigger,
  type ComposerEditorNode,
  type ComposerInlineRef,
  type RichInlineEditorHandle,
  type UnifiedDeckItem,
  type UnifiedDeckSection,
} from "../../../composer-primitives/index.js";
import type { ConsoleLocale } from "@fleet-console/i18n";
import { resolveLocalizedText } from "@fleet-console/i18n/translate";
import * as React from "react";
import { getOwnerDocument, usePopupDismiss } from "@fleet-console/ui/popup-layer";

import { ENABLED_MENU_ITEM_SELECTOR } from "../../../../../../core/client/src/chrome/components/use-menu-button-keyboard.js";
import { getState, subscribe as subscribeConsole } from "../../../../../../core/client/src/integration/store.js";
import { useOptionalActiveServerStore } from "../../../../../../core/client/src/runtime/screen-context.js";
import { createServerBucket, getActiveServer } from "../../../../../../core/client/src/runtime/server-bucket.js";
import type { ServerStore } from "../../../../../../core/client/src/runtime/server-store.js";
import { revealContextCard } from "../../../../../workspace/client/conversation/context-rail/store.js";
import { focusComposerDomElement, useRegisterStageComposer } from "../../../../../workspace/client/conversation/conversation-composer-focus.js";
import { useDeviceDisplaySettingsStore } from "../../../../../settings/client/global-settings-store.js";
import { selectConsoleTheme } from "../../../../../settings/client/sections.js";
import { useModelRoster } from "../../../../../models/client/model-roster-store.js";
import { launchProviderFromGroupId } from "../../../../../models/client/components/launch-provider-glyphs.js";
import { compareModelProviders } from "../../../../../models/client/model-provider-order.js";
import { useComposerTools, withChromeShortcutDismiss } from "../../../../../commodore/client/composer-tools.js";
import { isChromeSendFailure, useOpenFleetChromeSettings } from "../../../../../browser/client/fleet-chrome-recovery.js";
import { composerToolItems } from "../../../../../commodore/client/composer-tool-items.js";
import { useComposerPluginIconUrl, useInstalledComposerPlugins } from "../../../../../commodore/client/installed-composer-plugins.js";
import { claimComposerKeyboardFocus } from "../composer-keyboard-focus.js";
import { discardLaunchAttachment, fetchAgentCliStatus, readAgentChatCatalog, uploadLaunchAttachment } from "../../api.js";
import type { AgentChatCatalog } from "../chat-events.js";
import { CommodoreCliGate, cliGateBlocks, useCliStatusProbe } from "../../../../../commodore/client/commodore-cli-status.js";
import { getT as getCommodoreT } from "../../../../../commodore/client/i18n/index.js";
import { getComposerDraft } from "../../../objective-view-state.js";
import { claimComposerInbox } from "../composer-inbox.js";
import { getGroupT } from "./group-chat-i18n.js";
import { SpeakerMark, speakerKey, speakerTone } from "./speaker-mark.js";
import { useAvatarAccent } from "../../../../../workspace/client/avatar-accent.js";
import { objectiveRecordAvatarKey } from "@fleet-console/protocol/features/workspace/shared/avatars";

/**
 * 그룹 대화(지휘관) 입력창 — 공용 리치 인라인 에디터와 통합 `@`·`/` 덱.
 *
 * 수신자 정책:
 * - 플러그인·에이전트 등 비수신 참조는 문장 내 복수 삽입을 허용한다.
 * - 수신자(구성원·`@모두`·사령관)는 단일 수신자/명시적 `@모두` 계약을 유지한다.
 *   이미 수신자가 있을 때 팝업의 다른 수신자 행에는 선택 전 「수신자 교체」 안내를 명시하고,
 *   선택 시 기존 수신자 토큰을 새 수신자로 교체한다(몰래 무시하거나 자동 브로드캐스트하지 않는다).
 */
type Candidate =
  | { readonly kind: "member"; readonly speaker: ConversationSpeaker }
  | { readonly kind: "all" }
  | { readonly kind: "commodore" };

/** `action` — 안내가 가리키는 해결 자리. `chromeSettings` 는 플릿 크롬 칩이 끊김으로 거절된 안내에 설정 → 브라우저 바로가기를 단다. */
type Notice = { readonly tone: "info" | "warn"; readonly text: string; readonly action?: "chromeSettings" };

export interface GroupComposerProps {
  readonly rootObjectiveId: string;
  readonly snapshot: GroupTimelineSnapshot;
  readonly actions: GroupConversationActions | null;
  readonly language: ConsoleLocale | undefined;
  /** 통합 줄에서만 받는 기존 진행 표시. 쉼이면 내용 없이 같은 요약 줄을 유지한다. */
  readonly workingLine?: React.ReactNode;
  /** 기록된 목표의 요약(쿼터 링) — 진행·제안 칩과 같은 줄의 오른쪽 끝에 선다. */
  readonly topEntries?: React.ReactNode;
  /** 최신 실패가 CLI 원인이면 그 원인 — 새로 바뀔 때 C1 상태 줄을 다시 읽는다. */
  readonly cliFailure?: "missing" | "signedout" | null;
  /** 한 명만 멈춘다 — 기존 실행 중 중지 경로. */
  readonly onStopOne: (speaker: ConversationSpeaker) => Promise<void>;
}

/** 두 번 눌러 보내는 칩·압축 행 — 첫 누름 뒤 이 안에 다시 눌러야 보낸다. */
const ARM_MS = 4000;
const SETTING_MANAGED_SLASH = new Set(["model", "effort", "context"]);

const glyphPath = (d: string) => <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.4} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={d} /></svg>;
const BOARD_GLYPHS: Readonly<Record<GroupBoardActionGlyph, React.ReactNode>> = {
  plan: glyphPath("M3 13l7-7M10 3l.6 1.6L12.2 5l-1.6.6L10 7.2 9.4 5.6 7.8 5l1.6-.6zM13 9l.4 1 1 .4-1 .4-.4 1-.4-1-1-.4 1-.4z"),
  start: glyphPath("M4.5 3.5l8 4.5-8 4.5z"),
  steer: glyphPath("M2.5 11.5c2-4 5-6 11-6M10.5 2.5l3 3-3 3"),
  complete: <MenuCheckGlyph />,
  handOff: glyphPath("M2.5 8h8M7.5 4.5 11 8l-3.5 3.5M13.5 3v10"),
};
const LockGlyph = () => <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.4} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="3.5" y="7" width="9" height="6.5" rx="1.5" /><path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2" /></svg>;
const RequestGlyph = () => <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.4} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M3.2 2.8h9.6a1.4 1.4 0 0 1 1.4 1.4v6a1.4 1.4 0 0 1-1.4 1.4H7.4L4.4 14v-2.4H3.2a1.4 1.4 0 0 1-1.4-1.4v-6a1.4 1.4 0 0 1 1.4-1.4z" /><path d="M6.5 5.6a1.5 1.5 0 1 1 2.1 1.4c-.4.2-.6.5-.6.9v.3" /></svg>;
const CompactGlyph = () => <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M8 1.75v4M5.75 3.75 8 6l2.25-2.25M8 14.25v-4M5.75 12.25 8 10l2.25 2.25M3 8h10" /></svg>;

function isRecipientInlineRef(ref: ComposerInlineRef): boolean {
  return ref.kind === "member" || ref.kind === "broadcast" || ref.kind === "commodore";
}

function recipientIdentityKey(ref: ComposerInlineRef): string {
  return `${ref.kind}:${ref.id}`;
}

function findRecipientRef(nodes: readonly ComposerEditorNode[]): ComposerInlineRef | null {
  for (const node of nodes) {
    if (node.type === "mention" && isRecipientInlineRef(node.ref)) return node.ref;
  }
  return null;
}

/** 붙여넣기 등으로 수신자 토큰이 둘 이상 들어와도 단일 수신자 규약(새 수신자로 교체)을 유지한다. */
function enforceSingleRecipientNodes(
  prevNodes: readonly ComposerEditorNode[],
  nextNodes: readonly ComposerEditorNode[],
): readonly ComposerEditorNode[] {
  const recipientIndices: number[] = [];
  for (let i = 0; i < nextNodes.length; i += 1) {
    const node = nextNodes[i]!;
    if (node.type === "mention" && isRecipientInlineRef(node.ref)) {
      recipientIndices.push(i);
    }
  }
  if (recipientIndices.length <= 1) return nextNodes;

  const prevRecipient = findRecipientRef(prevNodes);
  const prevKey = prevRecipient ? recipientIdentityKey(prevRecipient) : null;
  let keepIndex = prevKey ? recipientIndices[0]! : recipientIndices[recipientIndices.length - 1]!;
  if (prevKey) {
    for (let i = recipientIndices.length - 1; i >= 0; i -= 1) {
      const idx = recipientIndices[i]!;
      const node = nextNodes[idx]!;
      if (node.type === "mention" && recipientIdentityKey(node.ref) !== prevKey) {
        keepIndex = idx;
        break;
      }
    }
  }

  const dropIndices = new Set(recipientIndices.filter((idx) => idx !== keepIndex));
  const out: ComposerEditorNode[] = [];
  for (let i = 0; i < nextNodes.length; i += 1) {
    const node = nextNodes[i]!;
    if (dropIndices.has(i)) {
      const next = nextNodes[i + 1];
      if (next?.type === "text" && next.text.startsWith(" ")) {
        const trimmed = next.text.slice(1);
        if (trimmed.length > 0) out.push({ type: "text", text: trimmed });
        i += 1;
      }
      continue;
    }
    out.push(node);
  }
  return normalizeEditorNodes(out);
}

function candidateFromRef(
  ref: ComposerInlineRef | null,
  members: readonly ConversationSpeaker[],
): Candidate | null {
  if (!ref) return null;
  if (ref.kind === "broadcast") return { kind: "all" };
  if (ref.kind === "commodore") return { kind: "commodore" };
  if (ref.kind === "member") {
    const speaker = members.find((candidate) => candidate.objectiveId === ref.id);
    return speaker ? { kind: "member", speaker } : null;
  }
  return null;
}

/** 페이지가 정한 탭 제목은 편집기에서만 표시한다. 본문과 전송용 표시 이름은 제품 이름으로 정한다. */
function contextReference(ref: ComposerInlineRef): ComposerContextReference | null {
  if (ref.kind === "tab") return { kind: "tab", id: ref.id, label: "Fleet Browser" };
  if (ref.kind === "tool" && (ref.id === "browser" || ref.id === "chrome" || ref.id === "computer")) {
    return { kind: "tool", id: ref.id, label: ref.id === "browser" ? "Fleet Browser" : ref.id === "chrome" ? "Fleet Chrome" : "Fleet Computer" };
  }
  if (ref.kind === "plugin") return { kind: "plugin", id: ref.id, label: ref.label.slice(0, 200) };
  return null;
}

function extractContextReferences(nodes: readonly ComposerEditorNode[]): readonly ComposerContextReference[] {
  const out: ComposerContextReference[] = [];
  for (const node of nodes) {
    if (node.type !== "mention") continue;
    const ref = contextReference(node.ref);
    if (ref) out.push(ref);
  }
  return out;
}

/** 보낼 본문 조립 — 수신자 토큰은 라우팅(`GroupMessageTarget`)으로 빠지고, 에이전트는 `@name`, 플러그인은 이름으로 남긴다. */
function serializeGroupMessageText(nodes: readonly ComposerEditorNode[]): string {
  let out = "";
  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i]!;
    if (node.type === "text") {
      out += node.text;
    } else if (node.type === "br") {
      out += "\n";
    } else if (isRecipientInlineRef(node.ref)) {
      // 수신자 토큰 바로 뒤의 공백 한 칸은 토큰 제거와 함께 정리한다.
      const next = nodes[i + 1];
      if (next?.type === "text" && next.text.startsWith(" ")) {
        if (out.endsWith(" ") || out.length === 0 || out.endsWith("\n")) {
          // 앞이 비었거나 공백이면 뒤 공백 한 칸을 건너뛴다.
          out += next.text.slice(1);
          i += 1;
        }
      }
    } else if (node.ref.kind === "agent") {
      out += `@${node.ref.label}`;
    } else {
      out += node.ref.kind === "plugin" ? node.ref.label : contextReference(node.ref)?.label ?? node.ref.label;
    }
  }
  return out;
}

function effortLabel(effort: string): string {
  switch (effort) {
    case "low": return "Low";
    case "medium": return "Medium";
    case "high": return "High";
    case "xhigh": return "XHigh";
    case "persistent": return "Persistent";
    case "max": return "Max";
    default: return effort;
  }
}

function effortDescKey(effort: string): "composer.deck.effort.low" | "composer.deck.effort.medium" | "composer.deck.effort.high" | "composer.deck.effort.xhigh" | "composer.deck.effort.max" | "composer.deck.effort.persistent" {
  switch (effort) {
    case "low": return "composer.deck.effort.low";
    case "medium": return "composer.deck.effort.medium";
    case "xhigh": return "composer.deck.effort.xhigh";
    case "persistent": return "composer.deck.effort.persistent";
    case "max": return "composer.deck.effort.max";
    default: return "composer.deck.effort.high";
  }
}

interface GroupComposerDraft {
  readonly text: string;
  readonly nodes: readonly ComposerEditorNode[];
  readonly textRevision: number;
  readonly target: Candidate | null;
  readonly busy: boolean;
  readonly notice: Notice | null;
  /** 입력창에 앉은 보드 동작의 id — 보드의 제안에서 사라지면 걷힌다. */
  readonly mode: string | null;
  /** 플러그인 칸이 이어받은 동작과, 그 동작이 덧붙일 말로 가져간 초안의 판 — 칸이 끝내면 그 초안만 걷는다. */
  readonly held: BoardConsumed | null;
}

interface BoardConsumed {
  readonly mode: string;
  readonly revision: number;
}

export const GROUP_DRAFTS_RETAIN_KEY = "execution:group-drafts";

type GroupDraftStore = ReturnType<typeof createGroupDraft>;

interface GroupDraftsBucket {
  readonly drafts: Map<string, GroupDraftStore>;
  readonly focusListeners: Map<string, Set<() => void>>;
}

function createGroupDraftsBucket(): GroupDraftsBucket {
  return {
    drafts: new Map(),
    focusListeners: new Map(),
  };
}

function disposeGroupDraftsBucket(bucket: GroupDraftsBucket): void {
  for (const draft of bucket.drafts.values()) draft.dispose({ remoteDiscard: false });
  bucket.drafts.clear();
  bucket.focusListeners.clear();
}

const groupDraftsBucket = createServerBucket<GroupDraftsBucket>({
  key: GROUP_DRAFTS_RETAIN_KEY,
  create: createGroupDraftsBucket,
  dispose: disposeGroupDraftsBucket,
});

function getGroupDraftsBucket(targetStore?: ServerStore | null): GroupDraftsBucket {
  return groupDraftsBucket.current(targetStore);
}

/** 실행 기능이 소유하는 서버별 페이지 메모리 — 대화 본문이 내려가도 초안·업로드·전송은 같은 서버·루트에 남는다. */
function createGroupDraft(originatingStore: ServerStore | null, rootObjectiveId: string) {
  const attachments = createComposerAttachments({
    upload: (file) => uploadLaunchAttachment(file, undefined, originatingStore),
    discard: (id) => discardLaunchAttachment(id, undefined, originatingStore),
  });
  const selectionMemory: { current: { anchor: number; focus: number } | null } = { current: null };
  const key = "group:" + rootObjectiveId;
  const saved = originatingStore?.conversations?.readDraft(key);
  const nodes = saved ? parseClipboardComposerNodes(saved) ?? [] : [];
  const empty: GroupComposerDraft = { text: "", nodes: [], textRevision: 0, target: null, busy: false, notice: null, mode: null, held: null };
  let current: GroupComposerDraft = { ...empty, text: nodesToPlainText(nodes), nodes };
  const listeners = new Set<() => void>();
  const unsubscribe = originatingStore?.conversations?.onReset(() => {
    selectionMemory.current = null;
    current = { ...empty, textRevision: current.textRevision + 1 };
    for (const listener of listeners) listener();
  });
  return {
    attachments,
    selectionMemory,
    read: () => current,
    subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    update: (patch: Partial<GroupComposerDraft>) => {
      if (patch.text !== undefined) selectionMemory.current = null;
      current = { ...current, ...patch };
      if (patch.nodes !== undefined) originatingStore?.conversations?.saveDraft(key, current.nodes.length ? JSON.stringify(current.nodes) : null);
      for (const listener of listeners) listener();
    },
    dispose: (options?: { readonly remoteDiscard?: boolean }) => {
      unsubscribe?.();
      attachments.dispose(options);
      selectionMemory.current = null;
      current = empty;
      for (const listener of [...listeners]) listener();
      listeners.clear();
    },
  };
}

export function getGroupComposerDraft(rootObjectiveId: string, targetStore?: ServerStore | null) {
  const { server: store, bucket } = groupDraftsBucket.resolve(targetStore);
  let draft = bucket.drafts.get(rootObjectiveId);
  if (!draft) { draft = createGroupDraft(store, rootObjectiveId); bucket.drafts.set(rootObjectiveId, draft); }
  return draft;
}

export function disposeGroupComposerDraft(
  rootObjectiveId: string,
  targetStore?: ServerStore | null,
  options?: { readonly remoteDiscard?: boolean },
): void {
  const { server, bucket } = groupDraftsBucket.resolve(targetStore);
  server?.conversations?.saveDraft("group:" + rootObjectiveId, null);
  bucket.drafts.get(rootObjectiveId)?.dispose(options);
  bucket.drafts.delete(rootObjectiveId);
  bucket.focusListeners.delete(rootObjectiveId);
}

const groupDraft = getGroupComposerDraft;

function subscribeGroupDraftFocus(rootObjectiveId: string, listener: () => void, targetStore?: ServerStore | null): () => void {
  const bucket = getGroupDraftsBucket(targetStore);
  const set = bucket.focusListeners.get(rootObjectiveId) ?? new Set<() => void>();
  set.add(listener);
  bucket.focusListeners.set(rootObjectiveId, set);
  return () => { set.delete(listener); if (set.size === 0) bucket.focusListeners.delete(rootObjectiveId); };
}

/** OpenUI 초안 단추가 그룹 입력창에 텍스트를 채우고(전송하지 않음) 데스크톱 입력창에 초점을 옮긴다. */
export function fillGroupComposerDraft(rootObjectiveId: string, text: string, targetStore?: ServerStore | null): void {
  const bucket = getGroupDraftsBucket(targetStore);
  const draft = groupDraft(rootObjectiveId, targetStore);
  const current = draft.read();
  draft.update({ text, nodes: nodesFromPlainText(text), textRevision: current.textRevision + 1, notice: null });
  for (const listener of [...(bucket.focusListeners.get(rootObjectiveId) ?? [])]) listener();
}

/** 구성원에게 요청할 때 빈 초안에만 수신자를 넣는다. 이미 쓰던 말과 받는 사람은 바꾸지 않는다. */
export function addressGroupMember(rootObjectiveId: string, member: { id: string; role: string }, server: ServerStore | null): void {
  const draft = groupDraft(rootObjectiveId, server);
  const current = draft.read();
  if (!current.busy && !current.nodes.length && !current.target && !current.mode && !draft.attachments.read().items.length) {
    const nodes: ComposerEditorNode[] = [{ type: "mention", ref: { kind: "member", id: member.id, label: member.role, iconKey: "person" } }];
    draft.update({ nodes, text: nodesToPlainText(nodes), textRevision: current.textRevision + 1, notice: null });
  }
  for (const listener of getGroupDraftsBucket(server).focusListeners.get(rootObjectiveId) ?? []) listener();
}

export function readGroupComposerDraftText(rootObjectiveId: string, targetStore?: ServerStore | null): string {
  return getGroupDraftsBucket(targetStore).drafts.get(rootObjectiveId)?.read().text ?? "";
}

function GroupPluginIcon({ pluginId, fallbackUrl }: { readonly pluginId: string; readonly fallbackUrl?: string }) {
  const catalogUrl = useComposerPluginIconUrl(pluginId);
  return <ComposerPluginIcon iconUrl={fallbackUrl ?? catalogUrl} />;
}

function readCliModelForTarget(cliTarget: string | undefined): string | undefined {
  if (!cliTarget) return undefined;
  const records = getState();
  const cliRecord = records.objectiveRecords.find((row) => row.id === cliTarget)
    ?? records.nestedObjectiveRecords.find((row) => row.id === cliTarget);
  return cliRecord ? readObjectiveLaunch(cliRecord).model : undefined;
}

interface GroupDeckBridge {
  onKeyDown: (event: React.KeyboardEvent<HTMLDivElement>) => boolean;
  getPendingImeDeckCommit: () => (() => void) | null;
}

function deliveryNodes({ text, data }: DeliveryDraft) {
  return (data && parseClipboardComposerNodes(data)) || nodesFromPlainText(text);
}

export function GroupComposer({ rootObjectiveId, snapshot, actions, language, topEntries, workingLine, cliFailure = null, onStopOne }: GroupComposerProps) {
  const activeServer = useOptionalActiveServerStore();
  const accent = useAvatarAccent(objectiveRecordAvatarKey(rootObjectiveId));
  const t = getGroupT(language);
  const cliT = getCommodoreT(language);
  const ct = composerT(language);
  const openChromeSettings = useOpenFleetChromeSettings();
  const draft = groupDraft(rootObjectiveId, activeServer ?? undefined);
  const delivery = useMessageDelivery("group:" + rootObjectiveId);
  const { text, nodes, target: storedTarget, busy: draftBusy, notice, mode } = React.useSyncExternalStore(draft.subscribe, draft.read, draft.read);
  const busy = draftBusy || !!delivery?.busy;

  const members = React.useMemo(
    () => snapshot.participants.filter((participant) => participant.speaker.kind === "member").map((participant) => participant.speaker),
    [snapshot.participants],
  );
  const commander = snapshot.participants.find((participant) => participant.speaker.kind === "commander")?.speaker ?? null;

  const recipientRef = React.useMemo(() => findRecipientRef(nodes), [nodes]);
  const target = React.useMemo(
    () => candidateFromRef(recipientRef, members) ?? storedTarget,
    [recipientRef, members, storedTarget],
  );

  const cliTarget = !target ? rootObjectiveId : target.kind === "member" ? target.speaker.objectiveId : undefined;
  const cliModel = React.useSyncExternalStore(
    subscribeConsole,
    () => readCliModelForTarget(cliTarget),
    () => undefined,
  );
  const cli = useCliStatusProbe(`${activeServer?.id ?? ""}:${cliTarget ?? ""}:${cliModel ?? ""}`, Boolean(actions && cliTarget), cliFailure,
    () => fetchAgentCliStatus(cliTarget!, activeServer ?? getActiveServer()));
  const cliBlocked = Boolean(actions && cliTarget) && cliGateBlocks(cli.status);
  const attachmentSnap = useComposerAttachmentSnapshot(draft.attachments);
  const attachments = attachmentSnap.items;
  const quoteStore = getComposerDraft(rootObjectiveId, activeServer ?? undefined).quotes;
  const quotes = useComposerQuotes(quoteStore);
  const hasQuotes = quotes.length > 0;
  const attachmentInput = useComposerAttachmentInput(draft.attachments, {
    disabled: busy || !actions,
    pastedName: ct("composer.attach.pasted"),
  });

  const setNodes = React.useCallback((nextNodes: readonly ComposerEditorNode[]) => {
    const current = draft.read();
    const seen = new Set<string>();
    const bounded = enforceSingleRecipientNodes(current.nodes, nextNodes.filter((node) => {
      if (node.type !== "mention") return true;
      if (node.ref.kind === "peerObjective" || node.ref.kind === "operation") return false;
      if (node.ref.kind !== "plugin" && node.ref.kind !== "tool" && node.ref.kind !== "tab") return true;
      const key = `${node.ref.kind}:${node.ref.id}`;
      if (seen.has(key) || seen.size >= MAX_COMPOSER_CONTEXT_REFERENCES) return false;
      seen.add(key);
      return true;
    }));
    const plain = nodesToPlainText(bounded);
    const nextRecipient = candidateFromRef(findRecipientRef(bounded), members);
    draft.update({
      nodes: bounded,
      text: plain,
      target: nextRecipient,
      textRevision: current.textRevision + 1,
    });
  }, [draft, members]);

  const deliveryEditor = {
    read: () => ({ text: draft.read().text, data: JSON.stringify(draft.read().nodes) }),
    write: (next: DeliveryDraft) => setNodes(deliveryNodes(next)),
    attachments: draft.attachments,
    quotes: quoteStore,
    blocked: !!mode,
  };
  const setBusy = (value: boolean) => draft.update({ busy: value });
  const setNotice = (value: Notice | null) => draft.update({ notice: value });

  const [trigger, setTrigger] = React.useState<ComposerDeckTrigger | null>(null);
  const [activeDescendantId, setActiveDescendantId] = React.useState<string | undefined>(undefined);
  const dismissedKeyRef = React.useRef<string | null>(null);
  const deckBridgeRef = React.useRef<GroupDeckBridge | null>(null);
  const [stopOpen, setStopOpen] = React.useState(false);
  const editorRef = React.useRef<RichInlineEditorHandle | null>(null);
  const capsuleRef = React.useRef<HTMLDivElement | null>(null);
  const beginSend = React.useContext(SentBubbleContext);

  const focusRequestId = React.useSyncExternalStore(subscribeConsole, () => {
    const request = getState().keyboardFocusRequest;
    return request?.objectiveId === rootObjectiveId ? request.requestId : 0;
  }, () => 0);
  React.useEffect(() => {
    if (!claimComposerKeyboardFocus(rootObjectiveId)) return;
    editorRef.current?.focus();
  }, [focusRequestId, rootObjectiveId]);

  useRegisterStageComposer({
    focus: () => {
      if (!actions) return false;
      const element = editorRef.current?.getElement() ?? null;
      if (!focusComposerDomElement(element)) return false;
      editorRef.current?.focus({ preventScroll: true });
      return true;
    },
    isFocused: () => {
      const element = editorRef.current?.getElement() ?? null;
      return element !== null && element.ownerDocument.activeElement === element;
    },
    contains: (node) => {
      const element = editorRef.current?.getElement() ?? null;
      return element !== null && node !== null && element.contains(node);
    },
  });

  const quoteCount = React.useRef(quotes.length);
  React.useEffect(() => {
    if (quotes.length > quoteCount.current) editorRef.current?.focus({ preventScroll: true });
    quoteCount.current = quotes.length;
  }, [quotes.length]);

  React.useEffect(() => claimComposerInbox(rootObjectiveId, (entry) => {
    draft.attachments.add(entry.files, (file) => file.name.trim().length > 0 ? file.name : ct("composer.attach.pasted"));
    editorRef.current?.focus();
  }, activeServer ?? undefined), [rootObjectiveId, draft, ct, activeServer]);

  React.useEffect(() => subscribeGroupDraftFocus(rootObjectiveId, () => {
    window.requestAnimationFrame(() => {
      editorRef.current?.focus({ preventScroll: true });
      editorRef.current?.placeCaretAtEnd();
    });
  }, activeServer ?? undefined), [rootObjectiveId, activeServer]);

  const [menuOpen, setMenuOpen] = React.useState(false);
  const plusRootRef = React.useRef<HTMLSpanElement | null>(null);
  const plusRef = React.useRef<HTMLButtonElement | null>(null);
  const menuRef = React.useRef<HTMLDivElement | null>(null);
  const stopMenuRef = React.useRef<HTMLDivElement | null>(null);
  const stopBtnRef = React.useRef<HTMLButtonElement | null>(null);
  const plusAnchorRefs = React.useMemo(() => [plusRootRef] as const, []);
  const stopAnchorRefs = React.useMemo(() => [stopBtnRef] as const, []);
  usePopupDismiss({
    open: menuOpen,
    surfaceRef: menuRef,
    anchorRefs: plusAnchorRefs,
    outsidePolicy: "topmost",
    onDismiss: (reason) => {
      setMenuOpen(false);
      if (reason === "escape") plusRef.current?.focus();
    },
  });
  React.useEffect(() => {
    if (!menuOpen) return;
    const frame = window.requestAnimationFrame(() => {
      menuRef.current?.querySelector<HTMLElement>(ENABLED_MENU_ITEM_SELECTOR)?.focus();
    });
    const doc = getOwnerDocument(menuRef.current) ?? document;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Tab") { setMenuOpen(false); return; }
      if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
      const items = [...(menuRef.current?.querySelectorAll<HTMLElement>(ENABLED_MENU_ITEM_SELECTOR) ?? [])];
      if (items.length === 0) return;
      event.preventDefault();
      const at = items.findIndex((item) => item === doc.activeElement);
      const next = event.key === "Home" || (event.key === "ArrowDown" && at === items.length - 1)
        ? 0
        : event.key === "End" || (event.key === "ArrowUp" && at <= 0)
          ? items.length - 1
          : event.key === "ArrowDown" ? at + 1 : at - 1;
      items[next]?.focus();
    };
    doc.addEventListener("keydown", onKey);
    return () => {
      window.cancelAnimationFrame(frame);
      doc.removeEventListener("keydown", onKey);
    };
  }, [menuOpen]);

  const menuId = React.useId();
  const deckId = React.useId();
  const wrapRef = React.useRef<HTMLDivElement | null>(null);
  const local = (value: Parameters<typeof resolveLocalizedText>[0]) => resolveLocalizedText(value, language ?? "en");

  const board = actions?.board ?? null;
  const offered = React.useMemo(() => (board ? [...board.suggestions, ...(board.more ?? [])] : []), [board]);
  const seated: GroupBoardAction | null = mode !== null ? offered.find((action) => action.id === mode && action.context) ?? null : null;
  React.useEffect(() => {
    if (mode !== null && !offered.some((action) => action.id === mode && action.context)) draft.update({ mode: null });
  }, [offered, mode, draft]);

  const commanderOnly = !!board?.commanderOnly;
  React.useEffect(() => {
    if (!commanderOnly) return;
    const current = draft.read();
    const hasBlockedRecipient = current.nodes.some(
      (node) => node.type === "mention" && (node.ref.kind === "member" || node.ref.kind === "broadcast"),
    );
    if (hasBlockedRecipient || current.target?.kind === "member" || current.target?.kind === "all") {
      const cleaned = current.nodes.filter(
        (node) => !(node.type === "mention" && (node.ref.kind === "member" || node.ref.kind === "broadcast")),
      );
      draft.update({
        nodes: cleaned,
        text: nodesToPlainText(cleaned),
        target: current.target?.kind === "commodore" ? current.target : null,
      });
    }
  }, [commanderOnly, draft]);

  const [armed, setArmed] = React.useState<string | null>(null);
  const armTimer = React.useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  React.useEffect(() => () => clearTimeout(armTimer.current), []);
  const arm = React.useCallback((key: string | null) => {
    clearTimeout(armTimer.current);
    setArmed(key);
    if (key !== null) armTimer.current = setTimeout(() => setArmed((current) => (current === key ? null : current)), ARM_MS);
  }, []);
  React.useEffect(() => {
    if (armed === null) return;
    const onPointer = (event: PointerEvent) => {
      const held = event.target instanceof Element ? event.target.closest("[data-board-arm]")?.getAttribute("data-board-arm") : null;
      if (held === armed) return;
      clearTimeout(armTimer.current);
      setArmed((current) => (current === armed ? null : current));
    };
    window.addEventListener("pointerdown", onPointer, true);
    return () => window.removeEventListener("pointerdown", onPointer, true);
  }, [armed]);
  const disarmOnLeave = (key: string) => (event: React.FocusEvent<HTMLElement>) => {
    if (armed === key && event.relatedTarget instanceof Node && !event.currentTarget.contains(event.relatedTarget)) arm(null);
  };

  // ── 통합 `@` · `/` 덱 데이터 (덱이 열려 있을 때만 하위 컴포넌트에서 스토어 구독) ──
  const handleTriggerChange = React.useCallback((next: ComposerDeckTrigger | null) => {
    if (!next) {
      dismissedKeyRef.current = null;
      setTrigger(null);
      setActiveDescendantId(undefined);
      return;
    }
    const key = `${next.mode}:${next.start}`;
    if (dismissedKeyRef.current === key) {
      setTrigger(null);
      setActiveDescendantId(undefined);
      return;
    }
    setTrigger(next);
  }, []);

  const allowDeck = Boolean(actions) && seated === null && !board?.actionsOnly;
  const deckOpen = allowDeck && trigger !== null;

  // chat-catalog (명령 · 스킬 · 에이전트) 지연 로드
  const [catalog, setCatalog] = React.useState<AgentChatCatalog | null>(null);
  const catalogLoadedRef = React.useRef<string | null>(null);
  const catalogScope = `${activeServer?.id ?? ""}:${rootObjectiveId}`;
  React.useEffect(() => {
    setCatalog(null);
    catalogLoadedRef.current = null;
  }, [catalogScope]);

  React.useEffect(() => {
    if (!deckOpen || !rootObjectiveId || catalogLoadedRef.current === catalogScope) return;
    const abort = new AbortController();
    const originStore = activeServer ?? getActiveServer();
    void readAgentChatCatalog(rootObjectiveId, abort.signal, originStore)
      .then((value) => {
        if (abort.signal.aborted || originStore !== (activeServer ?? getActiveServer())) return;
        catalogLoadedRef.current = catalogScope;
        if (value) setCatalog(value);
      })
      .catch(() => {});
    return () => abort.abort();
  }, [deckOpen, rootObjectiveId, catalogScope, activeServer]);

  const contextReferences = React.useMemo(() => extractContextReferences(nodes), [nodes]);
  const takenContextKeys = React.useMemo(() => {
    const set = new Set<string>();
    for (const ref of contextReferences) {
      set.add(`${ref.kind}:${ref.id}`);
    }
    return set;
  }, [contextReferences]);
  const contextFull = contextReferences.length >= MAX_COMPOSER_CONTEXT_REFERENCES;

  const closeDeck = React.useCallback((recordDismiss: boolean) => {
    if (recordDismiss && trigger) {
      dismissedKeyRef.current = `${trigger.mode}:${trigger.start}`;
    }
    setTrigger(null);
    setActiveDescendantId(undefined);
  }, [trigger]);

  const clearTriggerRange = React.useCallback(() => {
    if (!trigger) return;
    dismissedKeyRef.current = null;
    editorRef.current?.replaceRange(trigger.start, trigger.end, "");
    setTrigger(null);
    setActiveDescendantId(undefined);
  }, [trigger]);

  const pickNonRecipientRef = React.useCallback((ref: ComposerInlineRef) => {
    if (!trigger) return;
    dismissedKeyRef.current = null;
    editorRef.current?.insertMention(ref, trigger);
    setTrigger(null);
    setActiveDescendantId(undefined);
  }, [trigger]);

  const pickRecipientRef = React.useCallback((ref: ComposerInlineRef) => {
    if (!trigger) return;
    dismissedKeyRef.current = null;
    // 이미 다른 수신자가 있으면 기존 수신자 토큰을 새 수신자로 교체한다(단일 수신자/명시적 @모두 계약 유지).
    editorRef.current?.insertMention(ref, trigger, { replacePredicate: isRecipientInlineRef });
    setTrigger(null);
    setActiveDescendantId(undefined);
  }, [trigger]);

  const pickImages = React.useCallback(() => {
    setMenuOpen(false);
    attachmentInput.pick();
  }, [attachmentInput]);

  const pickTarget = () => {
    setMenuOpen(false);
    dismissedKeyRef.current = null;
    editorRef.current?.insertTrigger("@");
  };

  const targetName = React.useCallback((candidate: Candidate): string =>
    candidate.kind === "member" ? candidate.speaker.name : candidate.kind === "all" ? t("group.mention.everyone") : t("group.commodore"),
  [t]);

  const nameOf = (targetId: string): string => {
    if (targetId.startsWith("commodore:")) return t("group.commodore");
    if (targetId === snapshot.rootObjectiveId) return commander?.name ?? t("group.commander");
    return snapshot.participants.find((participant) => participant.speaker.objectiveId === targetId)?.speaker.name ?? t("group.member");
  };

  const describeSend = (result: GroupWriteResult, sentTo: Candidate | null): Notice | null => {
    const skipped = result.targets.filter((entry) => entry.outcome === "skipped").map((entry) => nameOf(entry.targetId));
    const failed = result.targets.filter((entry) => entry.outcome === "failed").map((entry) => nameOf(entry.targetId));
    const lines: string[] = [];
    if (failed.length > 0) lines.push(t("group.notice.failed", { names: failed.join(", ") }));
    if (skipped.length > 0) lines.push(t("group.notice.skipped", { names: skipped.join(", ") }));
    if (result.commanderNotified === false && sentTo?.kind === "member") lines.push(t("group.notice.noCopy", { name: sentTo.speaker.name }));
    if (lines.length > 0) return { tone: "warn", text: lines.join(" ") };
    if (sentTo?.kind === "member" && result.targets.some((entry) => entry.outcome === "sent")) return { tone: "info", text: t("group.notice.toMember", { name: sentTo.speaker.name }) };
    if (sentTo?.kind === "commodore") return { tone: "info", text: t("group.notice.toCommodore") };
    return null;
  };

  const settle = (result: GroupBoardRunResult, consumed: BoardConsumed | null) => {
    const current = draft.read();
    const done = result.outcome === "done" && consumed !== null;
    draft.update({
      ...(done && current.textRevision === consumed.revision ? { text: "", nodes: [] } : {}),
      ...(done && current.mode === consumed.mode ? { mode: null } : {}),
      held: result.outcome === "held" ? consumed ?? current.held : consumed !== null && current.held?.mode === consumed.mode ? null : current.held,
      notice: result.notice ? { tone: result.notice.tone, text: local(result.notice.text) } : null,
    });
  };

  const settlePanel = (result: GroupBoardRunResult) => {
    const held = draft.read().held;
    settle(result, result.actionId !== undefined && held?.mode === result.actionId ? held : null);
  };

  const runBoard = async (action: GroupBoardAction, context: string, consumes: boolean) => {
    if (!board || draft.read().busy) return;
    const consumed: BoardConsumed | null = consumes ? { mode: action.id, revision: draft.read().textRevision } : null;
    setBusy(true);
    setNotice(null);
    try {
      settle(await board.run(action.id, context), consumed);
    } catch {
      setNotice({ tone: "warn", text: t("group.board.failed") });
    } finally {
      setBusy(false);
    }
  };

  const submitBoard = (action: GroupBoardAction) => {
    if (contextReferences.some((ref) => ref.kind !== "plugin")) {
      setNotice({ tone: "warn", text: ct("composer.deck.boardReference") });
      return;
    }
    if (attachments.length > 0) { setNotice({ tone: "warn", text: t("group.board.noImages") }); return; }
    if (action.unavailable) { setNotice({ tone: "warn", text: local(action.unavailable) }); return; }
    if (action.context?.required && text.trim().length === 0) { setNotice({ tone: "warn", text: t("group.board.required", { label: local(action.label) }) }); editorRef.current?.focus(); return; }
    void runBoard(action, text.trim(), true);
  };

  const pressChip = (action: GroupBoardAction) => {
    if (busy || action.unavailable) return;
    setNotice(null);
    if (action.context) {
      if (seated?.id === action.id) { arm(null); submitBoard(action); return; }
      arm(null);
      const prefill = draft.read().text.trim().length === 0 && action.context.prefill ? action.context.prefill : null;
      draft.update({
        mode: action.id,
        ...(prefill !== null ? { text: prefill, nodes: nodesFromPlainText(prefill), textRevision: draft.read().textRevision + 1 } : {}),
      });
      window.requestAnimationFrame(() => {
        editorRef.current?.focus();
        editorRef.current?.placeCaretAtEnd();
      });
      return;
    }
    if (action.confirm && armed !== action.id) { arm(action.id); return; }
    arm(null);
    void runBoard(action, "", false);
  };

  const ignoreRepeat = (event: React.KeyboardEvent<HTMLElement>) => { if ((event.key === "Enter" || event.key === " ") && event.repeat) event.preventDefault(); };

  const pressCompact = React.useCallback(async (clearDraftOnRun = false) => {
    const compact = board?.compact;
    if (!compact || compact.sessions === 0 || busy) return;
    if (armed !== "compact") {
      arm("compact");
      setNotice({ tone: "info", text: t("group.board.compactArmed", { count: String(compact.sessions) }) });
      return;
    }
    arm(null);
    setMenuOpen(false);
    setBusy(true);
    setNotice(null);
    try {
      settle(await compact.run(), null);
      if (clearDraftOnRun) {
        draft.update({ text: "", nodes: [], target: null, textRevision: draft.read().textRevision + 1 });
      }
    } catch {
      setNotice({ tone: "warn", text: t("group.board.failed") });
    } finally {
      setBusy(false);
    }
  }, [board?.compact, busy, armed, arm, t, draft]);

  const handleDeckKeyDown = React.useCallback((event: React.KeyboardEvent<HTMLDivElement>): boolean => {
    if (!deckOpen) return false;
    return deckBridgeRef.current?.onKeyDown(event) ?? false;
  }, [deckOpen]);

  const getPendingImeDeckCommit = React.useCallback((): (() => void) | null => {
    if (!deckOpen) return null;
    return deckBridgeRef.current?.getPendingImeDeckCommit() ?? null;
  }, [deckOpen]);

  const renderRefIcon = React.useCallback((refItem: ComposerInlineRef): React.ReactNode | undefined => {
    if (refItem.kind === "member") {
      const speaker = members.find((candidate) => candidate.objectiveId === refItem.id);
      if (speaker) return <SpeakerMark speaker={speaker} size="sm" />;
    }
    if (refItem.kind === "commodore") {
      return <SpeakerMark speaker={{ kind: "commodore", name: t("group.commodore") }} size="sm" />;
    }
    if (refItem.kind === "plugin") {
      return <GroupPluginIcon pluginId={refItem.id} fallbackUrl={refItem.iconUrl} />;
    }
    return undefined;
  }, [members, t]);

  const working = snapshot.working;
  const serializedBody = React.useMemo(() => serializeGroupMessageText(nodes), [nodes]);
  const empty = serializedBody.trim().length === 0 && contextReferences.length === 0;
  const uploading = attachments.some((attachment) => attachment.uploading);
  const blank = empty && !hasQuotes && (attachments.length === 0 || target?.kind === "all" || target?.kind === "commodore");
  const canStop = working.length > 0 && seated === null;
  const stopMenuOpen = stopOpen && canStop;
  React.useEffect(() => {
    if (!canStop) setStopOpen(false);
  }, [canStop]);

  usePopupDismiss({
    open: stopMenuOpen,
    surfaceRef: stopMenuRef,
    anchorRefs: stopAnchorRefs,
    outsidePolicy: "topmost",
    onDismiss: (reason) => {
      setStopOpen(false);
      if (reason === "escape") stopBtnRef.current?.focus();
    },
  });

  const toCards = () => {
    const card = wrapRef.current?.parentElement?.querySelector<HTMLElement>(".group-card:not(.is-hold)");
    card?.scrollIntoView({ block: "nearest", behavior: "smooth" });
    card?.querySelector<HTMLElement>("button")?.focus({ preventScroll: true });
  };

  const chips = board ? board.suggestions : [];
  const more = board ? board.more ?? [] : [];
  const noActions = !!board?.actionsOnly && chips.length === 0 && more.length === 0;

  const submit = async () => {
    if (seated) { submitBoard(seated); return; }
    if (board?.actionsOnly) { setNotice({ tone: "info", text: t(noActions ? "group.composer.unavailable" : "group.board.pick") }); return; }
    if (board?.compact && serializedBody.trim() === "/compact") {
      await pressCompact(true);
      return;
    }
    if (cliBlocked) return;
    if (draft.read().busy || delivery?.busy || !actions || blank || uploading) return;
    const sentTo = target;
    const sentNodes = draft.read().nodes;
    const sentText = serializeGroupMessageText(sentNodes);
    const sentContextRefs = extractContextReferences(sentNodes);
    const sentRevision = draft.read().textRevision;
    const sentAttachments = draft.attachments.read().items;
    const sentKeys = sentAttachments.map((attachment) => attachment.key);
    const ids = draft.attachments.ids();
    const sentQuotes = quoteStore.read();
    if (sentText.trim().length === 0 && sentContextRefs.length === 0 && ids.length === 0 && sentQuotes.length === 0) return;
    if (ids.length > 0 && sentTo?.kind === "all") {
      setNotice({ tone: "warn", text: t("group.notice.attachOneTarget", { name: targetName(sentTo) }) });
      return;
    }
    const groupTarget: GroupMessageTarget = !sentTo ? { kind: "commander" }
      : sentTo.kind === "member" ? { kind: "member", objectiveId: sentTo.speaker.objectiveId! }
        : sentTo.kind === "all" ? { kind: "all" } : { kind: "commodore" };
    const flight = groupTarget.kind === "commodore" ? null : beginSend(capsuleRef.current);
    const clientSendId = flight?.clientSendId ?? (delivery ? crypto.randomUUID() : undefined);
    const original = { text, data: JSON.stringify(sentNodes), quotes: composerQuoteValues(sentQuotes) };
    const restore = () => {
      if (!delivery) return;
      if (draft.read().textRevision === sentRevision) draft.update({ text, nodes: sentNodes, target: sentTo });
      else delivery.keepRejected(original);
    };
    let entryId: string | undefined;
    const parked = delivery?.begin(original);
    if (parked) setNodes(deliveryNodes(parked));
    else if (delivery) draft.update({ text: "", nodes: [], target: null });
    setBusy(true);
    setNotice(null);
    try {
      const prompt = composeQuotedPrompt(sentText.trim(), composerQuoteValues(sentQuotes));
      const attachmentArg = ids.length > 0 ? ids : undefined;
      let result: GroupWriteResult;
      if (sentContextRefs.length > 0) {
        result = await actions.send(groupTarget, prompt, attachmentArg, clientSendId, sentContextRefs);
      } else if (clientSendId) {
        result = await actions.send(groupTarget, prompt, attachmentArg, clientSendId);
      } else {
        result = await actions.send(groupTarget, prompt, attachmentArg);
      }
      const nextNotice = describeSend(result, sentTo);
      if (!result.targets.some((entry) => entry.outcome === "sent")) {
        restore();
        setNotice(nextNotice);
        return;
      }
      const current = draft.read();
      draft.attachments.releaseSent(sentKeys);
      quoteStore.releaseSent(sentQuotes.map((quote) => quote.key));
      draft.update({
        ...(current.textRevision === sentRevision ? { text: "", nodes: [], target: null } : {}),
        notice: nextNotice,
      });
      if (result.humanId) entryId = `human:${result.humanId}`;
    } catch (error) {
      if (error instanceof DeliveryRejected) {
        await delivery?.recoverChips(deliveryEditor, sentKeys, sentQuotes.map(quote => quote.key));
        return;
      }
      if (error instanceof DeliveryReturned) {
        if (!draft.read().text) draft.update({ text, nodes: sentNodes, target: sentTo });
        else delivery?.keepRejected(original);
        return;
      }
      if (error instanceof DeliveryDismissed) {
        draft.attachments.releaseSent(sentKeys);
        quoteStore.releaseSent(sentQuotes.map(quote => quote.key));
        return;
      }
      restore();
      if (draft.attachments.noteSendFailure(error, ids) === "expired") return;
      const code = error instanceof Error ? error.message : "";
      if (await isChromeSendFailure(code, sentContextRefs, activeServer)) {
        setNotice({ tone: "warn", text: ct("composer.deck.chromeReferenceDisconnected"), action: "chromeSettings" });
        return;
      }
      setNotice({ tone: "warn", text: code === "invalid_context_reference" ? ct("composer.deck.invalidReference")
        : code === "attachment_budget_exceeded" ? ct("composer.attach.commodoreBudget") : /commodore_(?:inactive|disabled|stopping)/.test(code) ? t("group.notice.commodoreOff") : t("group.notice.failedSend") });
    } finally {
      flight?.finish(entryId);
      setBusy(false);
    }
  };

  const stopAll = async () => {
    setStopOpen(false);
    if (!actions) return;
    setBusy(true);
    try {
      const result = await actions.stopAll();
      const stopped = result.targets.filter((entry) => entry.outcome === "stopped").map((entry) => nameOf(entry.targetId));
      const failed = result.targets.filter((entry) => entry.outcome === "failed").map((entry) => nameOf(entry.targetId));
      const lines = [
        ...(stopped.length > 0 ? [t("group.notice.stopped", { names: stopped.join(", ") })] : []),
        ...(failed.length > 0 ? [t("group.notice.stopFailed", { names: failed.join(", ") })] : []),
      ];
      setNotice({ tone: failed.length > 0 ? "warn" : "info", text: lines.length > 0 ? lines.join(" ") : t("group.notice.stopNone") });
    } catch {
      setNotice({ tone: "warn", text: t("group.notice.stopError") });
    } finally {
      setBusy(false);
    }
  };

  const stopOne = async (speaker: ConversationSpeaker) => {
    setStopOpen(false);
    try {
      await onStopOne(speaker);
    } catch {
      setNotice({ tone: "warn", text: t("group.notice.stopFailed", { names: speaker.name }) });
    }
  };

  const handleEditorKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Backspace" && text.length === 0 && nodes.length === 0 && seated) {
      draft.update({ mode: null });
      return;
    }
    if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
    event.preventDefault();
    if (!event.repeat) void submit();
  };

  const placeholder = !actions || noActions ? t("group.composer.unavailable")
    : cliBlocked ? cliT("commodore.cli.gate.placeholder")
      : seated?.context ? local(seated.context.placeholder)
      : board?.actionsOnly ? (board.placeholder ? local(board.placeholder) : t("group.board.placeholder"))
        : composerQuotePlaceholder(quotes.length, ct) ?? (target ? t("group.composer.placeholderTo", { name: targetName(target) })
          : commanderOnly || members.length === 0 ? t("group.composer.placeholderTo", { name: commander?.name ?? t("group.commander") })
            : t("group.composer.placeholder"));
  const note = board?.note ?? null;
  const showHint = !!board?.hint && chips.length > 0;
  const suggest = note !== null || chips.length > 0 || showHint;
  const chipClass = (action: GroupBoardAction) => `group-composer-action${action.emphasis === "primary" ? " is-primary" : action.emphasis === "review" ? " is-review" : ""}${armed === action.id ? " is-armed" : ""}`;
  const panel = board?.renderPanel ? board.renderPanel({ language: language === "ko" ? "ko" : "en", settle: settlePanel }) : null;

  return (
    <div ref={wrapRef} className="group-composer-wrap" style={accent}>
      <DeliveryNotice delivery={delivery} hasDraft={!!text} language={language} editor={deliveryEditor} />
      {notice ? <ComposerNotice
        tone={notice.tone}
        text={notice.text}
        {...(notice.action === "chromeSettings" ? { action: { label: ct("composer.deck.chromeSettings"), onClick: openChromeSettings } } : {})}
        dismissLabel={ct("composer.notice.dismiss")}
        onDismiss={() => setNotice(null)}
      />
        : composerAttachmentNoticeText(attachmentSnap.notice, ct) ? <ComposerNotice tone="warn" text={composerAttachmentNoticeText(attachmentSnap.notice, ct) ?? ""} dismissLabel={ct("composer.notice.dismiss")} onDismiss={() => { draft.attachments.clearNotice(); editorRef.current?.focus(); }} /> : null}
      {canStop ? (
        <ComposerStopButton ref={stopBtnRef} title={t("group.composer.stop")} aria-haspopup="menu" aria-expanded={stopOpen} onClick={() => setStopOpen((open) => !open)}>
          {t("group.composer.stop")}
        </ComposerStopButton>
      ) : null}
      {stopMenuOpen ? (
        <div ref={stopMenuRef} className="group-composer-pop is-stop" role="menu" aria-label={t("group.stop.heading")}>
          {actions ? <button type="button" role="menuitem" className="group-composer-pop-row" onClick={() => { void stopAll(); }}>{t("group.stop.all")}</button> : null}
          {working.map((speaker) => (
            <button key={speakerKey(speaker)} type="button" role="menuitem" className="group-composer-pop-row" onClick={() => { void stopOne(speaker); }}>
              <SpeakerMark speaker={speaker} size="sm" />
              <span className="group-composer-pop-name">{t("group.stop.one", { name: speaker.name })}</span>
            </button>
          ))}
        </div>
      ) : null}
      {menuOpen ? (
        <ComposerMenu ref={menuRef} id={menuId} className="group-composer-plus-menu" aria-label={ct("composer.more")}>
          <ComposerMenuItem glyph={<AttachImageIcon />} onClick={pickImages}>{ct("composer.attach.image")}</ComposerMenuItem>
          {seated === null && !board?.actionsOnly ? (
            <ComposerMenuItem glyph="@" onClick={pickTarget}>{t("group.composer.pickTarget")}</ComposerMenuItem>
          ) : null}
          {more.length > 0 ? (
            <>
              <ComposerMenuSeparator />
              <ComposerMenuHeading>{t("group.board.more")}</ComposerMenuHeading>
              {more.map((action) => (
                <ComposerMenuItem
                  key={action.id}
                  className={armed === action.id ? "is-armed" : undefined}
                  glyph={BOARD_GLYPHS[action.glyph]}
                  sub={action.detail ? local(action.detail) : undefined}
                  data-board-arm={action.id}
                  aria-disabled={busy || !!action.unavailable || undefined}
                  title={action.unavailable ? local(action.unavailable) : seated?.id === action.id ? t("group.board.again", { label: local(action.label) }) : undefined}
                  onClick={() => { const arming = !action.context && action.confirm && armed !== action.id; pressChip(action); if (!arming) setMenuOpen(false); }}
                  onKeyDown={ignoreRepeat}
                >
                  {armed === action.id ? t("group.board.again", { label: local(action.label) }) : local(action.label)}
                </ComposerMenuItem>
              ))}
            </>
          ) : null}
          {board?.compact ? (
            <>
              <ComposerMenuSeparator />
              <ComposerMenuItem
                className={armed === "compact" ? "is-armed" : undefined}
                glyph={<CompactGlyph />}
                sub={t("group.board.compactSub")}
                data-board-arm="compact"
                aria-disabled={board.compact.sessions === 0 || busy || undefined}
                onClick={() => { void pressCompact(); }}
                onKeyDown={ignoreRepeat}
              >
                {board.compact.sessions === 0 ? t("group.board.compactNone") : armed === "compact" ? t("group.board.compactArmed", { count: String(board.compact.sessions) }) : t("group.board.compact")}
              </ComposerMenuItem>
            </>
          ) : null}
        </ComposerMenu>
      ) : null}
      {panel !== null ? <div className="group-composer-panel">{panel}</div> : null}
      {cli.status ? <CommodoreCliGate t={cliT} status={cli.status} checking={cli.checking} recheck={cli.recheck} subject="commander" /> : null}
      {suggest || topEntries || workingLine ? (
        <div className={`group-composer-top${workingLine ? " is-unified" : ""}${suggest && !topEntries && !workingLine ? " is-shell" : ""}`}>
          {workingLine}
          {suggest ? (
            <div className="group-composer-suggest">
              {note ? (
                <span className={`group-composer-suggest-note is-${note.tone}`}>
                  {note.tone === "lock" ? <LockGlyph /> : note.tone === "awaiting" ? <RequestGlyph /> : <span className="group-composer-suggest-dot" aria-hidden="true" />}
                  <span className="group-composer-suggest-note-text" title={local(note.text)}>{local(note.text)}</span>
                  {note.reveal ? <button type="button" className="group-composer-suggest-link" onClick={note.reveal.run}>{local(note.reveal.label)}</button> : null}
                  {note.tone === "awaiting" ? <button type="button" className="group-composer-suggest-link" onClick={toCards}>{t("group.board.toCards")}</button> : null}
                </span>
              ) : null}
              {chips.map((action) => (
                <button
                  key={action.id}
                  type="button"
                  className={chipClass(action)}
                  aria-pressed={action.context ? seated?.id === action.id : undefined}
                  aria-disabled={busy || !!action.unavailable || undefined}
                  title={action.unavailable ? local(action.unavailable) : seated?.id === action.id ? t("group.board.again", { label: local(action.label) }) : undefined}
                  onClick={() => pressChip(action)}
                  onKeyDown={ignoreRepeat}
                  data-board-arm={action.id}
                  onBlur={disarmOnLeave(action.id)}
                >
                  {BOARD_GLYPHS[action.glyph]}
                  <span>{armed === action.id ? t("group.board.again", { label: local(action.label) }) : local(action.label)}</span>
                  {action.detail && armed !== action.id ? <span className="group-composer-action-detail">{local(action.detail)}</span> : null}
                </button>
              ))}
              {showHint ? <span className="group-composer-suggest-hint">{local(board!.hint!)}</span> : null}
            </div>
          ) : null}
          {topEntries ? <div className="group-composer-top-summary">{topEntries}</div> : null}
        </div>
      ) : null}
      <div
        ref={capsuleRef}
        className={`fc-composer-capsule group-composer${!actions ? " is-disabled" : ""}${cliBlocked ? " is-cli-blocked" : ""}${attachments.length > 0 ? " has-attachments" : ""}${attachmentInput.dragOver ? " is-dragover" : ""}`}
        onClick={(event) => { if (event.target === event.currentTarget) editorRef.current?.focus(); }}
        onDragOver={attachmentInput.onDragOver}
        onDragLeave={attachmentInput.onDragLeave}
        onDrop={attachmentInput.onDrop}
      >
        {deckOpen && trigger ? (
          <GroupComposerDeck
            deckId={deckId}
            trigger={trigger}
            rootObjectiveId={rootObjectiveId}
            commodoreId={actions?.commodoreId}
            busy={busy}
            cliModel={cliModel}
            commanderOnly={commanderOnly}
            members={members}
            recipientRef={recipientRef}
            takenContextKeys={takenContextKeys}
            contextFull={contextFull}
            catalog={catalog}
            board={board}
            commanderLaunch={actions?.commanderLaunch}
            ct={ct}
            t={t}
            editorRef={editorRef}
            dismissedKeyRef={dismissedKeyRef}
            setTrigger={setTrigger}
            setNotice={setNotice}
            closeDeck={closeDeck}
            clearTriggerRange={clearTriggerRange}
            pickImages={pickImages}
            pickNonRecipientRef={pickNonRecipientRef}
            pickRecipientRef={pickRecipientRef}
            pressCompact={pressCompact}
            deckBridgeRef={deckBridgeRef}
            onActiveDescendantChange={setActiveDescendantId}
          />
        ) : null}
        <ComposerQuoteTray store={quoteStore} t={ct} disabled={busy} onDone={() => editorRef.current?.focus()} />
        <ComposerAttachmentTray store={draft.attachments} t={ct} disabled={busy} />
        <span className="group-composer-plus-root" ref={plusRootRef}>
          <ComposerPlusButton
            ref={plusRef}
            aria-label={ct("composer.more")}
            title={ct("composer.more")}
            aria-expanded={menuOpen}
            aria-controls={menuOpen ? menuId : undefined}
            disabled={!actions}
            onClick={() => setMenuOpen((open) => !open)}
          />
          {attachmentInput.fileInput}
        </span>
        {seated ? (
          <span className="group-composer-chip is-action">
            {BOARD_GLYPHS[seated.glyph]}
            <span>{local(seated.label)}</span>
            <button type="button" className="group-composer-chip-x" aria-label={t("group.board.release", { label: local(seated.label) })} onClick={() => { draft.update({ mode: null }); editorRef.current?.focus(); }}>×</button>
          </span>
        ) : board?.actionsOnly && !noActions ? (
          <MentionChip label={commander?.name ?? t("group.commander")} />
        ) : null}
        <span className="group-composer-input-wrap">
          <RichInlineEditor
            ref={editorRef}
            selectionMemory={draft.selectionMemory}
            className="fc-composer-input group-composer-input"
            value={nodes}
            onChange={(nextNodes) => {
              setNodes(nextNodes);
              if (notice) setNotice(null);
            }}
            disabled={!actions}
            maxLength={seated?.context?.maxLength}
            placeholder={placeholder}
            ariaLabel={t("group.composer.aria")}
            ariaControls={deckOpen ? deckId : undefined}
            ariaExpanded={deckOpen}
            ariaActiveDescendant={deckOpen ? activeDescendantId : undefined}
            allowAt={allowDeck}
            allowSlash={allowDeck}
            onTriggerChange={handleTriggerChange}
            onDeckKeyDown={handleDeckKeyDown}
            getPendingImeDeckCommit={getPendingImeDeckCommit}
            onKeyDown={handleEditorKeyDown}
            onBlur={() => {
              setTrigger(null);
              setActiveDescendantId(undefined);
            }}
            onFiles={(files) => draft.attachments.add(files, (file) => file.name.trim().length > 0 ? file.name : ct("composer.attach.pasted"))}
            isFile={isComposerAttachmentCandidate}
            renderRefIcon={renderRefIcon}
          />
        </span>
        <ComposerSendButton
          className={seated ? "group-composer-send-action" : undefined}
          aria-label={cliBlocked ? cliT("commodore.cli.gate.sendBlocked") : seated ? local(seated.label) : t("group.composer.send")}
          title={cliBlocked ? cliT("commodore.cli.gate.sendBlocked") : seated ? local(seated.label) : t("group.composer.send")}
          disabled={!actions || busy || uploading || (seated ? !!seated.unavailable : cliBlocked || blank || !!board?.actionsOnly)}
          onClick={() => { void submit(); }}
        />
      </div>
    </div>
  );
}

/** `@`·`/` 덱이 열려 있을 때만 모델 로스터·기기 설정·플러그인 스토어를 구독해 일반 타이핑 중 불필요 리렌더를 차단한다. */
function GroupComposerDeck({
  deckId,
  trigger,
  rootObjectiveId,
  commodoreId,
  busy,
  cliModel,
  commanderOnly,
  members,
  recipientRef,
  takenContextKeys,
  contextFull,
  catalog,
  board,
  commanderLaunch,
  ct,
  t,
  editorRef,
  dismissedKeyRef,
  setTrigger,
  setNotice,
  closeDeck,
  clearTriggerRange,
  pickImages,
  pickNonRecipientRef,
  pickRecipientRef,
  pressCompact,
  deckBridgeRef,
  onActiveDescendantChange,
}: {
  readonly deckId: string;
  readonly trigger: ComposerDeckTrigger;
  readonly rootObjectiveId: string;
  readonly commodoreId: string | undefined;
  readonly busy: boolean;
  readonly cliModel: string | undefined;
  readonly commanderOnly: boolean;
  readonly members: readonly ConversationSpeaker[];
  readonly recipientRef: ComposerInlineRef | null;
  readonly takenContextKeys: ReadonlySet<string>;
  readonly contextFull: boolean;
  readonly catalog: AgentChatCatalog | null;
  readonly board: GroupConversationActions["board"] | null;
  readonly commanderLaunch: GroupConversationActions["commanderLaunch"];
  readonly ct: ReturnType<typeof composerT>;
  readonly t: ReturnType<typeof getGroupT>;
  readonly editorRef: { readonly current: RichInlineEditorHandle | null };
  readonly dismissedKeyRef: { current: string | null };
  readonly setTrigger: (next: ComposerDeckTrigger | null) => void;
  readonly setNotice: (value: Notice | null) => void;
  readonly closeDeck: (recordDismiss: boolean) => void;
  readonly clearTriggerRange: () => void;
  readonly pickImages: () => void;
  readonly pickNonRecipientRef: (ref: ComposerInlineRef) => void;
  readonly pickRecipientRef: (ref: ComposerInlineRef) => void;
  readonly pressCompact: (clearDraftOnRun?: boolean) => Promise<void>;
  readonly deckBridgeRef: { current: GroupDeckBridge | null };
  readonly onActiveDescendantChange: (id: string | undefined) => void;
}) {
  const atOpen = trigger.mode === "at";
  const slashOpen = trigger.mode === "slash";
  const query = trigger.query;

  const installedPlugins = useInstalledComposerPlugins("objective", atOpen);
  const tools = useComposerTools(commodoreId, atOpen);
  const rawLaunchRoster = useModelRoster("launch");
  const deviceSettings = useDeviceDisplaySettingsStore();
  const activeTheme = deviceSettings.state?.theme ?? "dark";

  const atSections = React.useMemo((): readonly UnifiedDeckSection[] => {
    if (!atOpen) return [];
    const sections: UnifiedDeckSection[] = [];

    const addItems: UnifiedDeckItem[] = [
      {
        id: "add:image",
        label: ct("composer.attach.image"),
        desc: ct("composer.deck.addImageDesc"),
        searchText: "image photo",
        tone: "emerald",
        icon: <ComposerRefIcon name="image" />,
        onSelect: () => {
          clearTriggerRange();
          pickImages();
        },
      },
    ];
    sections.push({ id: "add", title: ct("composer.deck.section.add"), items: addItems });

    const builtins = composerToolItems(withChromeShortcutDismiss(tools, clearTriggerRange), ct, takenContextKeys, contextFull, pickNonRecipientRef);
    sections.push(...builtins.tabs);
    const pluginItems = installedPlugins.map((plugin): UnifiedDeckItem => {
      const key = `plugin:${plugin.id}`;
      const isTaken = takenContextKeys.has(key);
      return {
        id: key,
        label: plugin.label,
        desc: plugin.description,
        searchText: plugin.id,
        tone: plugin.tone,
        icon: <ComposerPluginIcon iconUrl={plugin.iconUrl} />,
        disabled: isTaken || contextFull,
        checked: isTaken,
        onSelect: () => pickNonRecipientRef({
          id: plugin.id,
          label: plugin.label,
          kind: "plugin",
          tone: plugin.tone,
          iconKey: "plugin",
          ...(plugin.iconUrl ? { iconUrl: plugin.iconUrl } : {}),
        }),
      };
    });
    sections.push({ id: "plugins", title: ct("composer.deck.section.plugins"), items: [...builtins.plugins, ...pluginItems] });

    if (catalog && catalog.agents.length > 0) {
      sections.push({
        id: "agents",
        title: ct("composer.deck.section.agents"),
        items: catalog.agents.map((agent) => ({
          id: `agent:${agent.name}`,
          label: agent.name,
          desc: agent.description || undefined,
          tone: "indigo",
          icon: <ComposerRefIcon name="spark" />,
          onSelect: () => pickNonRecipientRef({
            id: agent.name,
            label: agent.name,
            kind: "agent",
            tone: "indigo",
            iconKey: "spark",
          }),
        })),
      });
    }

    const activeRecipientKey = recipientRef ? recipientIdentityKey(recipientRef) : null;
    const conversationItems: UnifiedDeckItem[] = [];

    if (!commanderOnly) {
      for (const speaker of members) {
        if (!speaker.objectiveId) continue;
        const rowKey = `member:${speaker.objectiveId}`;
        const isCurrent = activeRecipientKey === rowKey;
        const willReplace = activeRecipientKey !== null && !isCurrent;
        const tone = refToneFromIdentityTone(speakerTone(speaker), "indigo");
        conversationItems.push({
          id: rowKey,
          label: speaker.name,
          desc: t("group.mention.member"),
          tone,
          icon: <SpeakerMark speaker={speaker} size="sm" />,
          checked: isCurrent,
          meta: willReplace ? <span className="fc-unified-deck-replace-hint">{ct("composer.deck.replaceRecipient")}</span> : undefined,
          onSelect: () => pickRecipientRef({
            id: speaker.objectiveId!,
            label: speaker.name,
            kind: "member",
            tone,
            iconKey: "person",
          }),
        });
      }

      const allKey = "broadcast:all";
      const allIsCurrent = activeRecipientKey === allKey;
      const allWillReplace = activeRecipientKey !== null && !allIsCurrent;
      conversationItems.push({
        id: allKey,
        label: t("group.mention.everyone"),
        searchText: "all everyone 모두",
        desc: t("group.mention.everyoneSub"),
        tone: "amber",
        icon: <ComposerRefIcon name="users" />,
        checked: allIsCurrent,
        meta: allWillReplace ? <span className="fc-unified-deck-replace-hint">{ct("composer.deck.replaceRecipient")}</span> : undefined,
        onSelect: () => pickRecipientRef({
          id: "all",
          label: t("group.mention.everyone"),
          kind: "broadcast",
          tone: "amber",
          iconKey: "users",
        }),
      });
    }

    const commKey = "commodore:owner";
    const commIsCurrent = activeRecipientKey === commKey;
    const commWillReplace = activeRecipientKey !== null && !commIsCurrent;
    conversationItems.push({
      id: commKey,
      label: t("group.commodore"),
      searchText: "commodore 사령관",
      desc: t("group.mention.commodoreSub"),
      tone: "amber",
      icon: <SpeakerMark speaker={{ kind: "commodore", name: t("group.commodore") }} size="sm" />,
      checked: commIsCurrent,
      meta: commWillReplace ? <span className="fc-unified-deck-replace-hint">{ct("composer.deck.replaceRecipient")}</span> : undefined,
      onSelect: () => pickRecipientRef({
        id: "owner",
        label: t("group.commodore"),
        kind: "commodore",
        tone: "amber",
        iconKey: "person",
      }),
    });

    if (conversationItems.length > 0) {
      sections.push({ id: "conversations", title: ct("composer.deck.section.conversations"), items: conversationItems });
    }

    return sections;
  }, [
    atOpen,
    tools,
    ct,
    t,
    installedPlugins,
    catalog,
    commanderOnly,
    members,
    recipientRef,
    takenContextKeys,
    contextFull,
    clearTriggerRange,
    pickImages,
    pickNonRecipientRef,
    pickRecipientRef,
  ]);

  const slashSections = React.useMemo((): readonly UnifiedDeckSection[] => {
    if (!slashOpen) return [];
    const sections: UnifiedDeckSection[] = [];

    const commandItems: UnifiedDeckItem[] = [];
    if (board?.compact) {
      const compactDisabled = board.compact.sessions === 0 || busy;
      commandItems.push({
        id: "cmd:compact",
        label: "/compact",
        searchText: "compact",
        desc: board.compact.sessions === 0 ? t("group.board.compactNone") : t("group.board.compactSub"),
        icon: <ComposerRefIcon name="terminal" />,
        disabled: compactDisabled,
        onSelect: () => {
          dismissedKeyRef.current = `${trigger.mode}:${trigger.start}`;
          editorRef.current?.replaceRange(trigger.start, trigger.end, "/compact");
          setTrigger(null);
          void pressCompact(true);
        },
      });
    }
    for (const cmd of catalog?.commands ?? []) {
      if (SETTING_MANAGED_SLASH.has(cmd.name)) continue;
      if (cmd.name === "compact" && board?.compact) continue;
      commandItems.push({
        id: `cmd:${cmd.name}`,
        label: `/${cmd.name}`,
        searchText: cmd.name,
        desc: cmd.description || undefined,
        icon: <ComposerRefIcon name="terminal" />,
        onSelect: () => {
          dismissedKeyRef.current = null;
          editorRef.current?.replaceRange(trigger.start, trigger.end, `/${cmd.name} `);
          setTrigger(null);
        },
      });
    }
    if (commandItems.length > 0) {
      sections.push({ id: "commands", title: ct("composer.deck.section.commands"), items: commandItems });
    }

    if (catalog && catalog.skills.length > 0) {
      sections.push({
        id: "skills",
        title: ct("composer.deck.section.skills"),
        items: catalog.skills.map((skill) => ({
          id: `skill:${skill.name}`,
          label: `/${skill.name}`,
          searchText: skill.name,
          desc: skill.description || undefined,
          tone: "violet",
          icon: <ComposerRefIcon name="spark" />,
          onSelect: () => {
            dismissedKeyRef.current = null;
            editorRef.current?.replaceRange(trigger.start, trigger.end, `/${skill.name} `);
            setTrigger(null);
          },
        })),
      });
    }

    const settingItems: UnifiedDeckItem[] = [];
    if (commanderLaunch && rawLaunchRoster && rawLaunchRoster.length > 0) {
      const sortedRoster = [...rawLaunchRoster].sort((left, right) =>
        compareModelProviders(launchProviderFromGroupId(left.id), launchProviderFromGroupId(right.id)),
      );
      const currentModel = commanderLaunch.model ?? cliModel ?? "";
      const canonicalCurrent = currentModel ? canonicalModelId(currentModel) : "";
      const allRows = sortedRoster.flatMap((group) => group.rows.map((row) => ({ groupLabel: group.label, row })));
      const currentRow = canonicalCurrent
        ? allRows.find(({ row }) => canonicalModelId(row.launch.model ?? row.id) === canonicalCurrent)?.row
        : undefined;

      if (allRows.length > 0) {
        settingItems.push({
          id: "set:model",
          label: "/model",
          searchText: "model",
          desc: ct("composer.deck.setting.model"),
          value: currentRow?.label ?? (currentModel || undefined),
          icon: <ComposerRefIcon name="sliders" />,
          children: allRows.map(({ groupLabel, row }) => {
            const targetModel = row.launch.model ?? row.id;
            const checked = canonicalCurrent !== "" && canonicalModelId(targetModel) === canonicalCurrent;
            return {
              id: `model:${targetModel}`,
              label: row.label,
              desc: groupLabel,
              searchText: `${targetModel} ${groupLabel}`,
              tone: "amber",
              icon: <ComposerRefIcon name="spark" />,
              checked,
              onSelect: () => {
                clearTriggerRange();
                void commanderLaunch.patch({ model: targetModel }).catch(() => {
                  setNotice({ tone: "warn", text: t("group.board.failed") });
                });
              },
            };
          }),
        });
      }

      const effortChips = currentRow?.chips ?? [];
      if (effortChips.length > 0) {
        const currentEffort = commanderLaunch.effort ?? "";
        settingItems.push({
          id: "set:effort",
          label: "/effort",
          searchText: "effort reasoning",
          desc: ct("composer.deck.setting.effort"),
          value: currentEffort ? effortLabel(currentEffort) : ct("composer.deck.effort.auto"),
          icon: <ComposerRefIcon name="sliders" />,
          children: effortChips.flatMap((chip) => {
            const level = chip.launch.effort;
            if (!level) return [];
            return [{
              id: `effort:${level}`,
              label: chip.label || effortLabel(level),
              desc: ct(effortDescKey(level)),
              icon: <ComposerRefIcon name="sliders" />,
              checked: currentEffort === level,
              onSelect: () => {
                clearTriggerRange();
                void commanderLaunch.patch({
                  ...(currentModel ? { model: currentModel } : {}),
                  effort: level,
                }).catch(() => {
                  setNotice({ tone: "warn", text: t("group.board.failed") });
                });
              },
            }];
          }),
        });
      }
    }

    settingItems.push({
      id: "set:context",
      label: "/context",
      searchText: "context",
      desc: ct("composer.deck.setting.context"),
      icon: <ComposerRefIcon name="sliders" />,
      onSelect: () => {
        clearTriggerRange();
        revealContextCard(rootObjectiveId);
      },
    });

    settingItems.push({
      id: "set:theme",
      label: "/theme",
      searchText: "theme dark light",
      desc: ct("composer.deck.setting.theme"),
      value: activeTheme === "light" ? ct("composer.deck.setting.themeLight") : ct("composer.deck.setting.themeDark"),
      icon: <ComposerRefIcon name="sliders" />,
      children: [
        {
          id: "theme:dark",
          label: ct("composer.deck.setting.themeDark"),
          desc: ct("composer.deck.setting.themeDarkDesc"),
          icon: <ComposerRefIcon name="sliders" />,
          checked: activeTheme === "dark",
          onSelect: () => {
            clearTriggerRange();
            selectConsoleTheme("dark", activeTheme);
          },
        },
        {
          id: "theme:light",
          label: ct("composer.deck.setting.themeLight"),
          desc: ct("composer.deck.setting.themeLightDesc"),
          icon: <ComposerRefIcon name="sliders" />,
          checked: activeTheme === "light",
          onSelect: () => {
            clearTriggerRange();
            selectConsoleTheme("light", activeTheme);
          },
        },
      ],
    });

    if (settingItems.length > 0) {
      sections.push({ id: "settings", title: ct("composer.deck.section.settings"), items: settingItems });
    }
    return sections;
  }, [
    slashOpen,
    board?.compact,
    busy,
    catalog,
    commanderLaunch,
    rawLaunchRoster,
    cliModel,
    rootObjectiveId,
    activeTheme,
    trigger,
    ct,
    t,
    editorRef,
    dismissedKeyRef,
    setTrigger,
    setNotice,
    clearTriggerRange,
    pressCompact,
  ]);

  const rawDeckSections = trigger.mode === "at" ? atSections : trigger.mode === "slash" ? slashSections : [];
  const deckController = useUnifiedDeckController({
    open: true,
    mode: trigger.mode,
    query,
    triggerKey: `${trigger.mode}:${trigger.start}`,
    sections: rawDeckSections,
    chooseSectionTitle: ct("composer.deck.section.choose"),
  });

  deckBridgeRef.current = {
    onKeyDown: (event) => deckController.onKeyDown(event, () => closeDeck(true)),
    getPendingImeDeckCommit: () => {
      if (deckController.activeIndex < 0) return null;
      const chosen = deckController.flatRows[deckController.activeIndex];
      if (!chosen || chosen.disabled) return null;
      return () => deckController.activateItem(chosen);
    },
  };
  React.useEffect(() => () => { deckBridgeRef.current = null; }, [deckBridgeRef]);

  const activeDescendantId = deckController.activeIndex >= 0 ? `${deckId}-opt-${deckController.activeIndex}` : undefined;
  React.useEffect(() => {
    onActiveDescendantChange(activeDescendantId);
  }, [activeDescendantId, onActiveDescendantChange]);

  return (
    <UnifiedComposerDeck
      id={deckId}
      t={ct}
      query={query}
      controller={deckController}
      className="group-composer-deck"
    />
  );
}
