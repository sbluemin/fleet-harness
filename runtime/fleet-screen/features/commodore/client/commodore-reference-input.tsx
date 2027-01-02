import { objectiveProgress } from "@fleet-console/protocol/features/objectives/shared/types";
import { SwarmGlyph } from "../../objectives/client/swarm-glyph.js";
import { usePopupDismiss } from "@fleet-console/ui/popup-layer";
import { CLEAR_COMMAND } from "./clear-confirmation.js";
import { MenuCheckGlyph } from "@fleet-console/ui/react";
import { forwardRef, useCallback, useContext, useEffect, useId, useImperativeHandle, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent, type ReactNode } from "react";

import type { AgentChatReferenceHost } from "../../execution/shared/chat-renderer.js";
import {
  ComposerPluginIcon,
  ComposerRefIcon,
  RefEmoji,
  RichInlineEditor,
  UnifiedComposerDeck,
  composerT,
  nodesFromReferenceValue,
  nodesToReferenceValue,
  pluginRefTone,
  useUnifiedDeckController,
  type ComposerDeckTrigger,
  type ComposerEditorNode,
  type ComposerInlineRef,
  type RichInlineEditorHandle,
  type RichInlineEditorProps,
  type UnifiedDeckItem,
  type UnifiedDeckSection,
} from "../../execution/client/composer-primitives/index.js";
import { resolveObjectiveActivity, resolveObjectiveMarkVisual } from "../../execution/client/objective-activity.js";
import { getIdleArrivalIds, subscribeIdleArrival } from "../../execution/client/objective-marks.js";
import { launchProviderFromGroupId } from "../../models/client/components/launch-provider-glyphs.js";
import { compareModelProviders } from "../../models/client/model-provider-order.js";
import { DESKTOP_BROWSER_DEFAULT_SPACE_ID } from "@fleet-console/protocol/desktop/browser-chrome";
import { isObjectiveStarted } from "@fleet-console/protocol/features/objectives/shared/board-state";
import { canonicalModelId, type ModelRoster } from "@fleet-console/protocol/features/models/shared/models";
import {
  COMMODORE_EFFORTS,
  MAX_COMMODORE_ENTITY_REFERENCES,
  MAX_COMMODORE_REFERENCES,
} from "@fleet-console/protocol/features/commodore/shared/contracts/types";
import type { Translate } from "@fleet-console/i18n";

import { useConsoleState } from "../../../core/client/src/hooks/use-store.js";
import { serverOfCommodore } from "./commodore-list.js";
import { useMachine } from "../../../core/client/src/runtime/machine-scope.js";
import { useT as useCoreT } from "../../../core/client/src/i18n/index.js";
import { useClusterIndex } from "../../objectives/client/objective-clusters.js";
import { ClusterRowProgressRing, CompactObjectiveStatusChip, compactObjectiveTone } from "../../workbench/client/sidebar/side-bar-cluster-row.js";
import { COMPACT_STATUS_CHIP_KEY, objectiveChipTone } from "../../objectives/client/objective-status-chip.js";
import { setGlobalSettingsField, useDeviceDisplaySettingsStore } from "../../settings/client/global-settings-store.js";
import { effortDescriptionKey, effortLabel, themeDeckItem } from "../../execution/client/composer-primitives/deck-settings.js";
import type { CommodoreObjectiveIndex } from "./commodore-chat.js";
import { useCommodoreChatWidth } from "./commodore-chat-width.js";
import { commodoreCoordinates } from "./commodore-controls.js";
import { useComposerPluginIconUrl, useInstalledComposerPlugins } from "./installed-composer-plugins.js";
import {
  hasActiveCommanderSession,
  isObjectivePanelVisible,
  setObjectivePanelOpen,
  useObjectivePanelDrawerMode,
  useObjectivePanelState,
} from "./commodore-objective-panel-store.js";
import { type CommodoreOutgoingReference, commodoreLanguage, setCommodoreCoordinates, useCommodoreView, useCommodoreRoster } from "./commodore-state.js";
import type { CommodoreMessageKey } from "./i18n/index.js";
import { goToObjective, findFinishedObjective, finishedObjectives, finishedObjectivesLoaded, loadFinishedObjectives, readTheater, subscribeFinishedObjectivesStore, useObjectiveTheater, useArchivedObjectiveTitles, renderObjectiveAvatar } from "./board.js";
import { CommodoreAvatar } from "./commodore-avatar.js";
import type { CommodoreMessageReferenceInput } from "@fleet-console/protocol/features/commodore/shared/contracts/types";
import { useComposerTools, withChromeShortcutDismiss } from "./composer-tools.js";
import { ComposerTabStatus } from "./composer-tab-status.js";
import { composerToolItems, inlineToolRef } from "./composer-tool-items.js";
import { useMentionableCommodores, useReferenceGroups, type ReferenceOwner } from "./commodore-reference-groups.js";
import { useOperationMentions, type OperationMentionSource } from "./operation-mentions.js";
import { CommodoreLinkNavigation } from "./commodore-link-navigation.js";
import { InPlaceNavigationContext } from "../../workbench/client/conversation/in-place-navigation.js";
import { openCommodoreConversation } from "./commodore-conversation-nav.js";
import { useTaskforces } from "./taskforce/state.js";
import { TaskforceStack } from "./taskforce/taskforce-stack.js";

type T = Translate<CommodoreMessageKey>;

export { MAX_COMMODORE_REFERENCES, MAX_COMMODORE_ENTITY_REFERENCES };

export type CommodoreReference = {
  readonly title: string;
} & (
  | { readonly id: string; readonly kind?: "commodore" | "taskforce" | "plugin"; readonly iconUrl?: string }
  | { readonly id: string; readonly kind: "peerObjective"; readonly commodoreId: string }
  | { readonly id: string; readonly kind: "operation"; readonly emoji: string }
  | Extract<CommodoreMessageReferenceInput, { kind: "tool" }>
  | (Extract<CommodoreMessageReferenceInput, { kind: "tab" }> & { readonly draftDocumentId?: string })
);

export function outgoingReference(reference: CommodoreReference): CommodoreOutgoingReference {
  if (reference.kind === "peerObjective") return { kind: "peerObjective", id: reference.id, commodoreId: reference.commodoreId };
  if (reference.kind === "tool") return { kind: "tool", id: reference.id };
  if (reference.kind === "tab") return {
    kind: "tab", id: reference.id,
    ...(reference.sourceDocumentId ? { sourceDocumentId: reference.sourceDocumentId } : {}),
  };
  if (reference.kind === "commodore") return { kind: "commodore", id: reference.id };
  if (reference.kind === "taskforce") return { kind: "taskforce", id: reference.id };
  if (reference.kind === "operation") return { kind: "operation", id: reference.id };
  if (reference.kind === "plugin") return { kind: "plugin", id: reference.id, label: reference.title };
  return reference.id;
}

const referenceKey = (ref: CommodoreReference): string => ref.kind === "peerObjective"
  ? `peerObjective:${ref.commodoreId}:${ref.id}` : `${ref.kind ?? "objective"}:${ref.id}`;

const isEntityReference = (ref: CommodoreReference): boolean =>
  ref.kind === undefined || ref.kind === "commodore" || ref.kind === "taskforce" || ref.kind === "operation" || ref.kind === "peerObjective";

export interface CommodoreReferenceValue {
  readonly text: string;
  readonly references: readonly CommodoreReference[];
}
export const EMPTY_REFERENCE_VALUE: CommodoreReferenceValue = { text: "", references: [] };

export interface CommodoreReferenceInputHandle {
  focus: (options?: FocusOptions) => void;
  getElement: () => HTMLDivElement | null;
  /** + 메뉴 「지휘관 참조」 — 커서 자리에 '@' 를 넣어 목록을 연다. */
  openReferences: () => void;
  /** 조합 중 미뤄 둔 DOM 변경을 즉시 onChange로 내보낸다. */
  flush: () => void;
  /** 전송 직후 입력창을 비울 때 활성 IME 조합을 끝내고 DOM과 초점을 정리한다. */
  finishComposition: (nextValue?: CommodoreReferenceValue) => void;
  placeCaretAtEnd: () => void;
}

export interface SlashCommandOverrides {
  /** 제독 입력창에서 대화 폭 명령을 둘지. 대화가 없는 자리에는 바꿀 폭이 없다. */
  readonly chatWidth?: true;
  readonly roster?: ModelRoster | null;
  readonly currentModelId?: string;
  readonly currentEffort?: string;
  readonly onSelectModel?: (model: string) => void;
  readonly onSelectEffort?: (effort: (typeof COMMODORE_EFFORTS)[number]) => void;
  readonly panelOpen?: boolean;
  readonly onSetPanelOpen?: (open: boolean) => void;
  readonly panelCopy?: {
    readonly desc: string;
    readonly openAction: string;
    readonly closeAction: string;
  };
}

/** 여러 상대 가운데 골라 말하는 화면(전체 채팅)이 `@` 목록에 세우는 사람들. 고른 사람이 곧 받는 이다. */
export interface ComposerAudienceSection {
  readonly id: string;
  readonly title: string;
  readonly people: readonly {
    readonly ref: CommodoreReference;
    readonly note?: string | undefined;
    readonly aliases?: readonly string[] | undefined;
    readonly icon: ReactNode;
  }[];
}

/** `/`로 부르는 그 화면만의 명령(더 월드의 이동, 시간 바꾸기). 뒤에 더 적을 것이 있으면 글자만 넣고, 없으면 바로 한다. */
export interface ComposerCommand {
  readonly id: string;
  readonly label: string;
  readonly desc: string;
  readonly aliases?: readonly string[] | undefined;
  readonly icon?: ReactNode;
  readonly takesArgument?: boolean | undefined;
  readonly run: () => void;
}

export interface CommodoreReferenceInputProps {
  /** 주면 `@` 목록이 이 사람들로만 선다. 파일, 플러그인, 목표는 나오지 않는다. */
  readonly audience?: readonly ComposerAudienceSection[] | undefined;
  /** 주면 `/` 목록이 이 명령으로만 선다. */
  readonly commands?: { readonly title: string; readonly items: readonly ComposerCommand[] } | undefined;
  /** 목표 대화에서 자동으로 붙이는 참조. 편집기 밖에서 한 자리를 차지한다. */
  readonly threadObjectiveId?: string;
  readonly onFocus?: () => void;
  readonly selectionMemory?: RichInlineEditorProps["selectionMemory"];
  readonly t: T;
  readonly theaterId: string;
  readonly value: CommodoreReferenceValue;
  readonly onChange: (value: CommodoreReferenceValue) => void;
  readonly disabled?: boolean;
  readonly className: string;
  readonly placeholder: string;
  readonly ariaLabel: string;
  readonly testId?: string;
  readonly ariaDescribedBy?: string;
  /** 빠른 지시는 기존 토큰만 편집한다. 태스크포스는 인용·사령관 /clear·모델·패널 제어를 제외한다. 제독은 `/` 슬래시 덱을 공유한다. */
  readonly surface?: "commodore" | "taskforce" | "quick" | "admiral";
  /** 제독 등 비사령관 표면이 공용 `/` 슬래시 덱(`/model`, `/effort`, `/panel`, `/clear`)을 연결할 때 사용한다. */
  readonly slashOverrides?: SlashCommandOverrides;
  /** 목록이 열려 있지 않을 때의 키 — 보내기·/clear 확인. 처리했으면 preventDefault 한다. */
  readonly onKeyDown?: (event: KeyboardEvent<HTMLDivElement>) => void;
  readonly onKeyUp?: (event: KeyboardEvent<HTMLDivElement>) => void;
  readonly onBlur?: () => void;
  readonly onCompositionStart?: () => void;
  readonly onCompositionEnd?: () => void;
  /** 붙여넣거나 끌어 놓은 이미지 — 받는 쪽이 없으면 이미지는 버린다. */
  readonly mapPlainPaste?: ((text: string, before: string, after: string) => CommodoreReferenceValue | null) | undefined;
  readonly pastedRecipientName?: string | undefined;
  readonly onFiles?: (files: readonly File[]) => void;
  readonly isFile?: (file: File) => boolean;
  /** `@` 추가 섹션의 「이미지 첨부」 선택 콜백. */
  readonly onAttachImage?: () => void;
  /** `@` 추가 섹션의 「인용 붙이기」 선택 콜백(사령관 전용). */
  readonly onAttachQuote?: () => void;
  /** `/` 명령 섹션의 `/clear` 선택 콜백(사령관·제독 2단계 확인). 없으면 목록에 `/clear`를 두지 않는다. */
  readonly onPickSlashClear?: () => void;
  /** 설정 변경 실패 시 에러 전달. */
  readonly onSettingError?: (error: unknown) => void;
  /** 제독의 `@` 작전 목록. */
  readonly operations?: OperationMentionSource;
  /** 이 콘솔의 목록에 없는, 함대의 다른 머신에 있는 사령관과 태스크포스. */
  readonly farCrew?: readonly { readonly kind: "commodore" | "taskforce"; readonly id: string; readonly label: string; readonly description: string }[];
  /** TaskForce 등 사령관 보드가 아닌 표면이 공용 입력을 그대로 쓸 때 멘션 후보를 이 사령관들로 한정한다. 주면 목표 후보는 숨긴다. */
  readonly allowedCommodoreIds?: readonly string[];
}

/* ── 순수 판정 ─────────────────────────────────────────────────────── */

function toInlineRef(ref: CommodoreReference): ComposerInlineRef {
  if (ref.kind === "tab" && ref.draftDocumentId) return { ...inlineToolRef(ref, ref.title), draftDocumentId: ref.draftDocumentId };
  if (ref.kind === "tool" || ref.kind === "tab") return inlineToolRef(ref, ref.title);
  if (ref.kind === "peerObjective") {
    return { id: ref.id, label: ref.title, kind: ref.kind, commodoreId: ref.commodoreId, tone: "amber", iconKey: "target" };
  }
  if (ref.kind === "commodore") {
    return { id: ref.id, label: ref.title, kind: "commodore", tone: "teal", iconKey: "person" };
  }
  if (ref.kind === "taskforce") {
    return { id: ref.id, label: ref.title, kind: "taskforce", tone: "indigo", iconKey: "users" };
  }
  if (ref.kind === "operation") {
    return { id: ref.id, label: ref.title, kind: "operation", emoji: ref.emoji, tone: "blue" };
  }
  if (ref.kind === "plugin") {
    return {
      id: ref.id,
      label: ref.title,
      kind: "plugin",
      tone: pluginRefTone(ref.id),
      iconKey: "plugin",
      ...(ref.iconUrl ? { iconUrl: ref.iconUrl } : {}),
    };
  }
  return { id: ref.id, label: ref.title, kind: "objective", tone: "amber", iconKey: "target" };
}

export function fromInlineRef(ref: ComposerInlineRef): CommodoreReference | null {
  if (ref.kind === "peerObjective" && ref.commodoreId) return { id: ref.id, title: ref.label, kind: ref.kind, commodoreId: ref.commodoreId };
  if (ref.kind === "tool" && (ref.id === "browser" || ref.id === "chrome" || ref.id === "computer")) return { id: ref.id, title: ref.label, kind: ref.kind };
  if (ref.kind === "tab") return {
    id: ref.id, title: ref.label, kind: ref.kind,
    ...(ref.draftDocumentId ? { draftDocumentId: ref.draftDocumentId } : {}),
  };
  if (ref.kind === "commodore") return { id: ref.id, title: ref.label, kind: "commodore" };
  if (ref.kind === "taskforce") return { id: ref.id, title: ref.label, kind: "taskforce" };
  if (ref.kind === "operation" && ref.emoji) return { id: ref.id, title: ref.label, kind: "operation", emoji: ref.emoji };
  if (ref.kind === "plugin") {
    return { id: ref.id, title: ref.label, kind: "plugin", ...(ref.iconUrl ? { iconUrl: ref.iconUrl } : {}) };
  }
  return ref.kind === "objective" ? { id: ref.id, title: ref.label } : null;
}

export function canAppendReferences(refs: readonly CommodoreReference[]): boolean {
  return refs.length <= MAX_COMMODORE_REFERENCES
    && refs.filter(isEntityReference).length <= MAX_COMMODORE_ENTITY_REFERENCES
    && new Set(refs.map(referenceKey)).size === refs.length;
}

/** 중복·상한을 넘는 참조 노드를 걸러낸다(총 12개, 동료 사령관·목표 합계 3개). */
function boundedReferenceValue(
  nodes: readonly ComposerEditorNode[],
  threadObjectiveId: string | undefined,
  taskforceMembers: readonly string[] | null,
  isAdmiral: boolean,
  audience = false,
): CommodoreReferenceValue {
  const seen = new Set<string>();
  if (threadObjectiveId) seen.add("objective:" + threadObjectiveId);
  let total = seen.size;
  let entities = seen.size;
  const out: ComposerEditorNode[] = [];
  const references: CommodoreReference[] = [];
  for (const node of nodes) {
    if (node.type !== "mention") {
      out.push(node);
      continue;
    }
    const ref = fromInlineRef(node.ref);
    if (!ref) continue;
    if (isAdmiral ? ref.kind === undefined : ref.kind === "operation") continue;
    if (audience ? ref.kind !== "commodore" && ref.kind !== "peerObjective" : taskforceMembers && ref.kind !== "plugin" && !(ref.kind === "commodore" && taskforceMembers.includes(ref.id))) continue;
    const key = referenceKey(ref);
    const entity = isEntityReference(ref);
    if (seen.has(key) || total >= MAX_COMMODORE_REFERENCES || (entity && !audience && entities >= MAX_COMMODORE_ENTITY_REFERENCES)) {
      continue;
    }
    seen.add(key);
    total += 1;
    if (entity) entities += 1;
    references.push(ref);
    out.push(node);
  }
  return { text: nodesToReferenceValue(out).text, references };
}

/**
 * 사령관 기록 줄이 가리키는 목표를 찾는 자리 — 보드의 목표와 읽어 둔 끝난 목표·보관함.
 */
export function useCommodoreObjectiveIndex(theaterId: string): CommodoreObjectiveIndex {
  const board = useObjectiveTheater(theaterId);
  const server = useMachine();
  const read = () => (finishedObjectivesLoaded(theaterId, server) ? finishedObjectives(theaterId, server) : null);
  const finished = useSyncExternalStore(subscribeFinishedObjectivesStore, read, read);
  const archive = useArchivedObjectiveTitles();
  return useMemo(() => ({
    live: board.objectives, finished,
    archived: board.loaded ? archive(theaterId) : null,
  }), [board, finished, archive, theaterId]);
}

/* ── 입력 컴포넌트 ─────────────────────────────────────────────────── */

interface ReferenceDeckBridge {
  onKeyDown: (event: KeyboardEvent<HTMLDivElement>) => boolean;
  getPendingImeDeckCommit: () => (() => void) | null;
}

export const CommodoreReferenceInput = forwardRef<CommodoreReferenceInputHandle, CommodoreReferenceInputProps>(function CommodoreReferenceInput(props, ref) {
  const {
    t,
    theaterId,
    value,
    onChange,
    disabled = false,
    className,
    placeholder,
    ariaLabel,
    testId,
    ariaDescribedBy,
    surface,
    slashOverrides,
    threadObjectiveId,
    allowedCommodoreIds,
    audience,
    commands,
    onAttachImage,
    onAttachQuote,
    onPickSlashClear,
    onSettingError,
    onKeyDown,
    onKeyUp,
    onBlur,
    onCompositionStart,
    onCompositionEnd,
    onFiles,
    isFile,
  } = props;

  const isAdmiral = surface === "admiral";
  const isTaskforce = surface === "taskforce" || allowedCommodoreIds !== undefined;
  const editorRef = useRef<RichInlineEditorHandle | null>(null);
  const deckId = useId();
  const [trigger, setTrigger] = useState<ComposerDeckTrigger | null>(null);
  const [activeDescendantId, setActiveDescendantId] = useState<string | undefined>(undefined);
  const dismissedKeyRef = useRef<string | null>(null);
  const deckBridgeRef = useRef<ReferenceDeckBridge | null>(null);

  const editorNodes = useMemo(
    () => nodesFromReferenceValue(value.text, value.references.map(toInlineRef)),
    [value.text, value.references],
  );

  const handleNodesChange = useCallback((nodes: readonly ComposerEditorNode[]) => {
    onChange(boundedReferenceValue(nodes, threadObjectiveId, isTaskforce ? allowedCommodoreIds ?? [] : null, isAdmiral, audience !== undefined));
  }, [onChange, threadObjectiveId, isTaskforce, allowedCommodoreIds, isAdmiral, audience !== undefined]); // eslint-disable-line react-hooks/exhaustive-deps -- 명단이 바뀌어도 거르는 규칙은 같다.

  const handleTriggerChange = useCallback((next: ComposerDeckTrigger | null) => {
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

  // 붙여넣기 수신자 줄에서 선택 중인 같은 이름만 목록을 겹쳐 열지 않는다.
  const trayOwnsTrigger = isTaskforce && trigger?.mode === "at" && trigger.query === props.pastedRecipientName;
  const deckOpen = trigger !== null && !disabled && !trayOwnsTrigger;
  // 닫히는 동안에는 마지막 목록의 모양만 남기고 키·포인터 입력은 즉시 놓는다.
  const [lastTrigger, setLastTrigger] = useState<ComposerDeckTrigger | null>(null);
  useEffect(() => {
    if (deckOpen) { setLastTrigger(trigger); return; }
    if (!lastTrigger) return;
    const timer = setTimeout(() => setLastTrigger(null), 160);
    return () => clearTimeout(timer);
  }, [deckOpen, trigger, lastTrigger]);
  const visibleTrigger = deckOpen ? trigger : lastTrigger;
  const deckSurface = useRef<HTMLDivElement>(null);
  // Esc는 편집기의 하위 메뉴부터 닫는다. 바깥 목표 대화까지 한꺼번에 닫지 않는다.
  usePopupDismiss({
    open: deckOpen && !!threadObjectiveId,
    surfaceRef: deckSurface,
    dismissOnEscape: false,
    dismissOnOutsidePointer: false,
    onDismiss: () => setTrigger(null),
  });

  useImperativeHandle(ref, () => ({
    focus: (options) => editorRef.current?.focus(options),
    getElement: () => editorRef.current?.getElement() ?? null,
    placeCaretAtEnd: () => editorRef.current?.placeCaretAtEnd(),
    flush: () => {
      editorRef.current?.flush();
    },
    finishComposition: (nextValue) => {
      editorRef.current?.finishComposition(
        nextValue ? nodesFromReferenceValue(nextValue.text, nextValue.references.map(toInlineRef)) : undefined,
      );
    },
    openReferences: () => {
      if (disabled) return;
      dismissedKeyRef.current = null;
      editorRef.current?.insertTrigger("@");
    },
  }), [disabled]);

  const closeDeck = useCallback((recordDismiss: boolean) => {
    if (recordDismiss && trigger) {
      dismissedKeyRef.current = `${trigger.mode}:${trigger.start}`;
    }
    setTrigger(null);
    setActiveDescendantId(undefined);
  }, [trigger]);

  const clearTriggerRange = useCallback(() => {
    if (!trigger) return;
    dismissedKeyRef.current = null;
    editorRef.current?.replaceRange(trigger.start, trigger.end, "");
    setTrigger(null);
    setActiveDescendantId(undefined);
  }, [trigger]);

  const handleDeckKeyDown = useCallback((event: KeyboardEvent<HTMLDivElement>): boolean => {
    if (!deckOpen) return false;
    return deckBridgeRef.current?.onKeyDown(event) ?? false;
  }, [deckOpen]);

  const getPendingImeDeckCommit = useCallback((): (() => void) | null => {
    if (!deckOpen) return null;
    return deckBridgeRef.current?.getPendingImeDeckCommit() ?? null;
  }, [deckOpen]);

  const renderRefIcon = useCallback((refItem: ComposerInlineRef): ReactNode | undefined => {
    const person = audience?.flatMap(({ people }) => people).find(({ ref }) => ref.id === refItem.id);
    if (person) return person.icon;
    if (refItem.kind === "commodore") {
      return <CommodoreAvatar commodoreId={refItem.id} state="idle" size={16} label="" decorative />;
    }
    if (refItem.kind === "taskforce") {
      return <TaskforceRefMark taskforceId={refItem.id} size={16} />;
    }
    if (refItem.kind === "peerObjective" && refItem.commodoreId) {
      return <ReferenceMark theaterId={refItem.commodoreId} objectiveId={refItem.id} size={16} />;
    }
    if (refItem.kind === "objective") {
      return <ReferenceMark theaterId={theaterId} objectiveId={refItem.id} size={16} />;
    }
    if (refItem.kind === "plugin") {
      return <PluginRefMark pluginId={refItem.id} fallbackUrl={refItem.iconUrl} />;
    }
    return undefined;
  }, [theaterId, audience]);

  return (
    <>
      <RichInlineEditor
        ref={editorRef}
        {...(props.selectionMemory ? { selectionMemory: props.selectionMemory } : {})}
        className={`${className} objectives-commodore-ref-input`}
        value={editorNodes}
        onChange={handleNodesChange}
        disabled={disabled}
        placeholder={placeholder}
        ariaLabel={ariaLabel}
        testId={testId}
        ariaDescribedBy={ariaDescribedBy}
        ariaControls={deckOpen ? deckId : undefined}
        ariaExpanded={deckOpen}
        ariaActiveDescendant={deckOpen ? activeDescendantId : undefined}
        allowAt={surface !== "quick"}
        allowSlash={surface !== "quick"}
        onFocus={() => props.onFocus?.()}
        onTriggerChange={handleTriggerChange}
        onDeckKeyDown={handleDeckKeyDown}
        getPendingImeDeckCommit={getPendingImeDeckCommit}
        onKeyDown={onKeyDown}
        onKeyUp={onKeyUp}
        onBlur={() => {
          setTrigger(null);
          setActiveDescendantId(undefined);
          onBlur?.();
        }}
        onCompositionStart={onCompositionStart}
        onCompositionEnd={onCompositionEnd}
        mapPlainPaste={props.mapPlainPaste ? (text, before, after) => {
          const mapped = props.mapPlainPaste?.(text, before, after);
          return mapped ? nodesFromReferenceValue(mapped.text, mapped.references.map(toInlineRef)) : null;
        } : undefined}
        onFiles={onFiles}
        isFile={isFile}
        renderRefIcon={renderRefIcon}
        renderTabStatus={(tab, element, replace) => {
          // 캡처한 문서에 묶인 참조는 원본 문서의 제목과 전송 조건을 지킨다.
          if (isTaskforce || value.references.some((item) => item.kind === "tab" && item.id === tab.id && item.sourceDocumentId)) return null;
          return <ComposerTabStatus owner={isAdmiral ? DESKTOP_BROWSER_DEFAULT_SPACE_ID : theaterId}
            tab={tab} element={element} replace={replace} disabled={disabled}
            taken={value.references.filter((item) => item.kind === "tab").map((item) => item.id)} />;
        }}
      />
      {visibleTrigger ? (
        <div ref={deckSurface} className="objectives-commodore-ref-layer" inert={!deckOpen} data-keep-objective-active="">
          <CommodoreReferenceDeck
            t={t}
            theaterId={theaterId}
            value={value}
            deckId={deckId}
            trigger={visibleTrigger}
            threadObjectiveId={threadObjectiveId}
            isAdmiral={isAdmiral}
            isTaskforce={isTaskforce}
            slashOverrides={slashOverrides}
            allowedCommodoreIds={allowedCommodoreIds}
            audience={audience}
            commands={commands}
            operations={props.operations}
            farCrew={props.farCrew}
            onAttachImage={onAttachImage}
            onAttachQuote={onAttachQuote}
            onPickSlashClear={onPickSlashClear}
            onSettingError={onSettingError}
            editorRef={editorRef}
            dismissedKeyRef={dismissedKeyRef}
            setTrigger={setTrigger}
            closeDeck={closeDeck}
            clearTriggerRange={clearTriggerRange}
            deckBridgeRef={deckBridgeRef}
            onActiveDescendantChange={setActiveDescendantId}
          />
        </div>
      ) : null}
    </>
  );
});

/** `@`·`/` 덱이 열려 있을 때만 전역 스토어(목표·클러스터·콘솔 영역 폭 등)를 구독해 일반 타이핑 중 리렌더와 동기 레이아웃 읽기를 차단한다. */
function CommodoreReferenceDeck({
  t,
  theaterId,
  value,
  deckId,
  trigger,
  threadObjectiveId,
  isAdmiral,
  isTaskforce,
  slashOverrides,
  allowedCommodoreIds,
  audience,
  commands,
  operations,
  farCrew,
  onAttachImage,
  onAttachQuote,
  onPickSlashClear,
  onSettingError,
  editorRef,
  dismissedKeyRef,
  setTrigger,
  closeDeck,
  clearTriggerRange,
  deckBridgeRef,
  onActiveDescendantChange,
}: {
  readonly t: T;
  readonly theaterId: string;
  readonly value: CommodoreReferenceValue;
  readonly deckId: string;
  readonly trigger: ComposerDeckTrigger;
  readonly threadObjectiveId: string | undefined;
  readonly isAdmiral: boolean;
  readonly isTaskforce: boolean;
  readonly slashOverrides?: SlashCommandOverrides | undefined;
  readonly allowedCommodoreIds?: readonly string[] | undefined;
  readonly audience?: CommodoreReferenceInputProps["audience"];
  readonly commands?: CommodoreReferenceInputProps["commands"];
  readonly operations?: OperationMentionSource | undefined;
  readonly farCrew?: CommodoreReferenceInputProps["farCrew"];
  readonly onAttachImage?: (() => void) | undefined;
  readonly onAttachQuote?: (() => void) | undefined;
  readonly onPickSlashClear?: (() => void) | undefined;
  readonly onSettingError?: ((error: unknown) => void) | undefined;
  readonly editorRef: { readonly current: RichInlineEditorHandle | null };
  readonly dismissedKeyRef: { current: string | null };
  readonly setTrigger: (next: ComposerDeckTrigger | null) => void;
  readonly closeDeck: (recordDismiss: boolean) => void;
  readonly clearTriggerRange: () => void;
  readonly deckBridgeRef: { current: ReferenceDeckBridge | null };
  readonly onActiveDescendantChange: (id: string | undefined) => void;
}) {
  const ct = composerT(commodoreLanguage());
  const coreT = useCoreT();
  const deckOpen = true;
  const atOpen = trigger.mode === "at";
  const slashOpen = trigger.mode === "slash";
  const query = trigger.query;

  // 사령관·목표·클러스터·플러그인·파일·설정 데이터
  const { objectives } = useObjectiveTheater(slashOpen && !isTaskforce && !isAdmiral ? theaterId : null);
  const { commodores, commanders } = useReferenceGroups(
    theaterId, t("commodore.name"), atOpen && !isAdmiral ? query : null, isTaskforce, allowedCommodoreIds,
  );
  const mentionableCommodores = useMentionableCommodores(t("commodore.name"), atOpen && isAdmiral);
  const operationMentions = useOperationMentions(operations, atOpen ? query : null);
  const commodoreView = useCommodoreView(isTaskforce || isAdmiral ? null : theaterId);
  const rawRoster = useCommodoreRoster("agent");
  const server = useMachine();
  const consoleState = useConsoleState();
  const clusterIndex = useClusterIndex();
  const idleArrivalIds = useSyncExternalStore(subscribeIdleArrival, () => getIdleArrivalIds(server), () => getIdleArrivalIds(server));
  const installedPlugins = useInstalledComposerPlugins(isAdmiral ? "admiral" : "global", atOpen);
  const tools = useComposerTools(isTaskforce ? null : (isAdmiral ? DESKTOP_BROWSER_DEFAULT_SPACE_ID : theaterId), atOpen && !isTaskforce);
  const chatWidth = useCommodoreChatWidth();
  const deviceSettings = useDeviceDisplaySettingsStore();
  const activeTheme = deviceSettings.state?.theme ?? "dark";
  const panelState = useObjectivePanelState(isTaskforce || isAdmiral ? null : theaterId);
  const { isDrawer: panelIsDrawer } = useObjectivePanelDrawerMode();

  const objectiveRecordById = useMemo(
    () => new Map(consoleState.objectiveRecords.map((record) => [record.id, record] as const)),
    [consoleState.objectiveRecords],
  );
  const clusterRowById = useMemo(() => {
    const map = new Map<string, NonNullable<(typeof clusterIndex.rows)[number]["cluster"]["row"]>>();
    for (const [id, layout] of clusterIndex.rowOf) {
      if (layout.cluster.row) map.set(id, layout.cluster.row);
    }
    for (const layout of clusterIndex.rows) {
      const row = layout.cluster.row;
      if (!row) continue;
      if (layout.cluster.avatarObjectiveId && !map.has(layout.cluster.avatarObjectiveId)) map.set(layout.cluster.avatarObjectiveId, row);
      if (!map.has(layout.cluster.id)) map.set(layout.cluster.id, row);
    }
    return map;
  }, [clusterIndex]);

  const takenKeys = useMemo(() => {
    const keys = new Set(value.references.map(referenceKey));
    if (threadObjectiveId) keys.add("objective:" + threadObjectiveId);
    return keys;
  }, [value.references, threadObjectiveId]);
  const totalFull = takenKeys.size >= MAX_COMMODORE_REFERENCES;
  const entityCount = value.references.filter(isEntityReference).length + (threadObjectiveId ? 1 : 0);
  const entityFull = !audience && entityCount >= MAX_COMMODORE_ENTITY_REFERENCES;

  const pickInlineRef = useCallback((inlineRef: ComposerInlineRef) => {
    const asCommRef = fromInlineRef(inlineRef);
    if (!asCommRef || takenKeys.has(referenceKey(asCommRef))) return;
    if (totalFull || (isEntityReference(asCommRef) && entityFull)) return;
    dismissedKeyRef.current = null;
    editorRef.current?.insertMention(inlineRef, trigger);
    setTrigger(null);
  }, [trigger, takenKeys, totalFull, entityFull, dismissedKeyRef, editorRef, setTrigger]);

  const taskforces = useTaskforces();
  // ── `@` 섹션: 추가 · 작전(제독) · 태스크포스 및 사령관(제독) · 열린 탭 · 플러그인 · 사령관과 지휘관(제독 외) (빈 섹션 자동 숨김) ────
  const atSections = useMemo((): readonly UnifiedDeckSection[] => {
    if (!atOpen) return [];
    if (audience) return audience.map(({ id, title, people }) => ({
      id, title,
      items: people.map(({ ref, note, aliases, icon }) => {
        const key = referenceKey(ref);
        const isTaken = takenKeys.has(key);
        return {
          id: key, label: ref.title, icon, disabled: isTaken || totalFull,
          ...(note ? { desc: note } : {}), ...(aliases ? { searchText: aliases.join(" ") } : {}),
          ariaLabel: [ref.title, note, isTaken ? t("commodore.reference.taken") : ""].filter(Boolean).join(", "),
          meta: isTaken ? <span className="objectives-commodore-ref-taken"><MenuCheckGlyph /> {t("commodore.reference.taken")}</span> : undefined,
          onSelect: () => pickInlineRef(toInlineRef(ref)),
        };
      }),
    }));
    const sections: UnifiedDeckSection[] = [];

    // 1. 추가(이미지 첨부 · 인용[사령관만])
    const addItems: UnifiedDeckItem[] = [];
    if (onAttachImage) {
      addItems.push({
        id: "add:image",
        label: ct("composer.attach.image"),
        desc: ct("composer.deck.addImageDesc"),
        searchText: "image photo",
        tone: "emerald",
        icon: <ComposerRefIcon name="image" />,
        onSelect: () => {
          clearTriggerRange();
          onAttachImage();
        },
      });
    }
    if (!isTaskforce && onAttachQuote) {
      addItems.push({
        id: "add:quote",
        label: ct("composer.deck.addQuote"),
        desc: ct("composer.deck.addQuoteDesc"),
        searchText: "quote excerpt",
        tone: "teal",
        icon: <ComposerRefIcon name="quote" />,
        onSelect: () => {
          clearTriggerRange();
          onAttachQuote();
        },
      });
    }
    if (addItems.length > 0) {
      sections.push({ id: "add", title: ct("composer.deck.section.add"), items: addItems });
    }

    const addOperations = (id: string, title: string, hits: typeof operationMentions.recent, hint?: string) => {
      if (!hits.length) return;
      sections.push({
        id, title, hint, prefiltered: true,
        items: hits.map(({ operation, match }) => {
          const ref: CommodoreReference = { id: operation.id, title: operation.title, kind: "operation", emoji: operation.emoji };
          const key = referenceKey(ref);
          const isTaken = takenKeys.has(key);
          return {
            id: key,
            label: operation.title,
            matchedIndices: match?.matchedIndices,
            desc: operation.description,
            icon: <RefEmoji emoji={operation.emoji} />,
            disabled: isTaken || totalFull || entityFull,
            ariaLabel: [operation.title, operation.statusLabel, operation.description, isTaken ? t("commodore.reference.taken") : ""].filter(Boolean).join(", "),
            meta: isTaken
              ? <span className="objectives-commodore-ref-taken"><MenuCheckGlyph /> {t("commodore.reference.taken")}</span>
              : <CompactObjectiveStatusChip tone={operation.tone} label={operation.statusLabel} />,
            onSelect: () => pickInlineRef(toInlineRef(ref)),
          };
        }),
      });
    };
    addOperations("operations", ct("composer.deck.section.operations"), operationMentions.recent, query ? undefined : ct("composer.deck.searchAll"));

    const commodoreItem = (owner: ReferenceOwner, matchedIndices?: readonly number[]): UnifiedDeckItem => {
      const key = `commodore:${owner.id}`;
      const isTaken = takenKeys.has(key);
      const description = owner.description || t("commodore.name");
      return {
        id: key,
        label: owner.label,
        matchedIndices,
        desc: description,
        tone: "teal",
        icon: <CommodoreAvatar commodoreId={owner.id} state={owner.running ? "running" : "idle"} size={16} label="" decorative />,
        disabled: isTaken || totalFull || entityFull,
        ariaLabel: [owner.label, t("commodore.name"), description, isTaken ? t("commodore.reference.taken") : ""].filter(Boolean).join(", "),
        meta: isTaken ? <span className="objectives-commodore-ref-taken"><MenuCheckGlyph /> {t("commodore.reference.taken")}</span> : undefined,
        onSelect: () => pickInlineRef(toInlineRef({ id: owner.id, title: owner.label, kind: "commodore" })),
      };
    };

    // 2. 태스크포스 및 사령관(제독 전용). 지휘관은 싣지 않는다.
    if (isAdmiral) {
      const crewItem = (tf: { readonly id: string; readonly name: string; readonly topic: string }): UnifiedDeckItem => {
        const key = `taskforce:${tf.id}`;
        const isTaken = takenKeys.has(key);
        return {
          id: key,
          label: tf.name,
          desc: tf.topic,
          tone: "indigo",
          icon: <TaskforceRefMark taskforceId={tf.id} size={16} />,
          disabled: isTaken || totalFull || entityFull,
          ariaLabel: [tf.name, tf.topic, isTaken ? t("commodore.reference.taken") : ""].filter(Boolean).join(", "),
          meta: isTaken ? <span className="objectives-commodore-ref-taken"><MenuCheckGlyph /> {t("commodore.reference.taken")}</span> : undefined,
          onSelect: () => pickInlineRef(toInlineRef({ id: tf.id, title: tf.name, kind: "taskforce" })),
        };
      };
      const crewItems = taskforces.map(crewItem);
      for (const owner of mentionableCommodores) crewItems.push({ ...commodoreItem(owner), searchText: owner.aliases.join(" ") });
      for (const { kind, id, label, description } of farCrew ?? []) {
        crewItems.push(kind === "commodore" ? { ...commodoreItem({ id, label, description, aliases: [], running: false }), searchText: description }
          : crewItem({ id, name: label, topic: description }));
      }
      sections.push({ id: "crew", title: ct("composer.deck.section.crew"), items: crewItems });
    }

    // 3. 열린 브라우저 탭은 바로 고를 수 있도록 플러그인보다 앞에 둔다. 내장 도구와 설치 플러그인은 같은 섹션에 표시하되 참조 종류를 구분한다.
    const builtins = isTaskforce ? { plugins: [], tabs: [] } : composerToolItems(withChromeShortcutDismiss(tools, clearTriggerRange), ct, takenKeys, totalFull, pickInlineRef);
    sections.push(...builtins.tabs);
    if (builtins.plugins.length || installedPlugins.length) {
      const pluginItems: UnifiedDeckItem[] = installedPlugins.map((plugin) => {
        const key = `plugin:${plugin.id}`;
        const isTaken = takenKeys.has(key);
        return {
          id: key,
          label: plugin.label,
          desc: plugin.description,
          searchText: plugin.id,
          tone: plugin.tone,
          icon: <ComposerPluginIcon iconUrl={plugin.iconUrl} />,
          disabled: isTaken || totalFull,
          meta: isTaken ? <span className="objectives-commodore-ref-taken"><MenuCheckGlyph /> {t("commodore.reference.taken")}</span> : undefined,
          onSelect: () => pickInlineRef({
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
    }

    // 4. 사령관 채팅은 동료 사령관 아래에 자기 지휘관을 따로 표시한다.
    if (commodores.hits.length) {
      sections.push({
        id: "commodores",
        title: ct("composer.deck.section.commodores"),
        hint: commodores.abbreviated ? ct("composer.deck.searchAll") : undefined,
        prefiltered: true,
        items: commodores.hits.map(({ row, match }) => commodoreItem(row, match?.matchedIndices)),
      });
    }
    if (commanders.hits.length) {
      const items = commanders.hits.map(({ row: objective, match }): UnifiedDeckItem => {
        const ref: CommodoreReference = { id: objective.id, title: objective.title };
        const key = referenceKey(ref);
        const isTaken = takenKeys.has(key);
        const { done: doneMissions, total: missions } = objectiveProgress({ ...objective, missions: objective.missions ?? [] });
        const clusterRow = clusterRowById.get(objective.id);
        const record = objectiveRecordById.get(objective.id);
        const mark = record
          ? resolveObjectiveMarkVisual({
            activity: resolveObjectiveActivity(record, consoleState.objectiveRecordRuntime),
            objectiveId: record.id,
            idleArrivalIds,
          })
          : undefined;
        const started = isObjectiveStarted(
          { commander: { started: objective.started ?? objective.running }, commenced: objective.commenced, planning: objective.planning },
          mark === "unseen" ? "idle" : mark,
        );
        const fallbackState = objective.done ? "done"
          : objective.awaitingReview ? "review"
          : objective.running ? "running"
          : !started ? "fresh"
          : "idle";
        const rowState = clusterRow?.glyph
          ?? (!objective.done && !objective.awaitingReview && !started ? "fresh" : mark)
          ?? fallbackState;
        const toneSource = clusterRow ?? (objective.inboxHolds.length > 0 ? { personTurnAt: objective.inboxHolds[0]!.at } : undefined);
        const tone = objectiveChipTone(objective, compactObjectiveTone(toneSource, rowState));
        const chipLabel = coreT(COMPACT_STATUS_CHIP_KEY[tone]);
        const progress = clusterRow?.progress && clusterRow.progress.total > 0
          ? clusterRow.progress
          : missions > 0 ? { done: doneMissions, total: missions } : null;

        return {
          id: key,
          labelPrefix: <SwarmGlyph mode={objective.executionMode} />,
          label: objective.title,
          matchedIndices: match?.matchedIndices,
          desc: isTaken || progress ? chipLabel : undefined,
          tone: "amber",
          icon: <ReferenceMark theaterId={theaterId} objectiveId={objective.id} size={16} />,
          disabled: isTaken || totalFull || entityFull,
          ariaLabel: [objective.title, t("commodore.reference.kindObjective"), chipLabel, progress ? `${progress.done}/${progress.total}` : "", isTaken ? t("commodore.reference.taken") : ""].filter(Boolean).join(", "),
          meta: isTaken ? (
            <span className="objectives-commodore-ref-taken"><MenuCheckGlyph /> {t("commodore.reference.taken")}</span>
          ) : progress ? (
            <span className="side-bar-cluster-row-progress-static" aria-hidden="true">
              <ClusterRowProgressRing progress={progress} />
            </span>
          ) : (
            <CompactObjectiveStatusChip tone={tone} label={chipLabel} />
          ),
          onSelect: () => pickInlineRef(toInlineRef(ref)),
        };
      });
      sections.push({
        id: "commanders",
        title: ct("composer.deck.section.commanders"),
        hint: commanders.abbreviated ? ct("composer.deck.searchAll") : undefined,
        prefiltered: true,
        items,
      });
    }

    addOperations("past-operations", ct("composer.deck.section.pastOperations"), operationMentions.past);

    return sections;
  }, [
    atOpen,
    audience,
    tools,
    onAttachImage,
    onAttachQuote,
    isTaskforce,
    installedPlugins,
    operationMentions,
    commodores,
    commanders,
    taskforces,
    mentionableCommodores,
    farCrew,
    query,
    theaterId,
    isAdmiral,
    takenKeys,
    totalFull,
    entityFull,
    clusterRowById,
    objectiveRecordById,
    consoleState.objectiveRecordRuntime,
    idleArrivalIds,
    ct,
    coreT,
    t,
    clearTriggerRange,
    pickInlineRef,
  ]);

  // ── `/` 섹션: 명령(사령관 /clear) · 설정(실제 제어만, 하위 화살표 > 드릴다운) ──
  const slashSections = useMemo((): readonly UnifiedDeckSection[] => {
    if (!slashOpen) return [];
    if (commands) return [{
      id: "commands", title: commands.title,
      items: commands.items.map((command) => ({
        id: `cmd:${command.id}`, label: command.label, desc: command.desc,
        searchText: [command.id, ...(command.aliases ?? [])].join(" "),
        icon: command.icon ?? <ComposerRefIcon name="terminal" />,
        onSelect: () => {
          dismissedKeyRef.current = `${trigger.mode}:${trigger.start}`;
          editorRef.current?.replaceRange(trigger.start, trigger.end, command.takesArgument ? `/${command.id} ` : "");
          setTrigger(null);
          if (!command.takesArgument) command.run();
        },
      })),
    }];
    const sections: UnifiedDeckSection[] = [];

    // 1. 명령 — 사령관·제독 `/clear` (태스크포스에는 절대 노출하지 않음!)
    if (!isTaskforce && onPickSlashClear) {
      sections.push({
        id: "commands",
        title: ct("composer.deck.section.commands"),
        items: [
          {
            id: "cmd:clear",
            label: CLEAR_COMMAND,
            searchText: "clear",
            desc: t("commodore.clear.hint"),
            icon: <ComposerRefIcon name="terminal" />,
            onSelect: () => {
              if (!trigger) return;
              dismissedKeyRef.current = `${trigger.mode}:${trigger.start}`;
              editorRef.current?.replaceRange(trigger.start, trigger.end, CLEAR_COMMAND);
              setTrigger(null);
              onPickSlashClear();
            },
          },
        ],
      });
    }

    // 2. 설정(실제 제어 연결)
    const settingItems: UnifiedDeckItem[] = [];

    const effectiveRoster = isAdmiral ? (slashOverrides?.roster ?? rawRoster) : rawRoster;
    const currentModelId = isAdmiral
      ? slashOverrides?.currentModelId
      : commodoreView ? (commodoreView.state.model ?? commodoreView.defaults.model) : undefined;
    const currentEffort = isAdmiral
      ? slashOverrides?.currentEffort
      : commodoreView ? (commodoreView.state.effort ?? commodoreView.defaults.effort) : undefined;

    if (!isTaskforce && currentModelId && currentEffort) {
      const sortedRoster = effectiveRoster
        ? [...effectiveRoster].sort((left, right) => compareModelProviders(launchProviderFromGroupId(left.id), launchProviderFromGroupId(right.id)))
        : [];
      const canonicalCurrent = canonicalModelId(currentModelId);
      const allRows = sortedRoster.flatMap((group) => group.rows.map((row) => ({ groupLabel: group.label, row })));
      const currentRow = allRows.find(({ row }) => canonicalModelId(row.launch.model ?? row.id) === canonicalCurrent)?.row;

      if (allRows.length > 0) {
        settingItems.push({
          id: "set:model",
          label: "/model",
          searchText: "model",
          desc: ct("composer.deck.setting.model"),
          value: currentRow?.label ?? currentModelId,
          icon: <ComposerRefIcon name="sliders" />,
          children: allRows.map(({ groupLabel, row }) => {
            const targetModel = row.launch.model ?? row.id;
            const checked = canonicalModelId(targetModel) === canonicalCurrent;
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
                if (isAdmiral) {
                  slashOverrides?.onSelectModel?.(targetModel);
                  return;
                }
                if (!commodoreView) return;
                const coords = commodoreCoordinates(commodoreView.state, commodoreView.defaults, { model: targetModel });
                void setCommodoreCoordinates(theaterId, coords, server).catch((err) => onSettingError?.(err));
              },
            };
          }),
        });
      }

      const supportedEfforts = currentRow?.chips?.length
        ? currentRow.chips.map((chip) => chip.launch.effort).filter((e): e is (typeof COMMODORE_EFFORTS)[number] => typeof e === "string")
        : COMMODORE_EFFORTS.filter((effort) => effort !== "persistent");
      if (supportedEfforts.length > 0) {
        settingItems.push({
          id: "set:effort",
          label: "/effort",
          searchText: "effort reasoning",
          desc: ct("composer.deck.setting.effort"),
          value: effortLabel(currentEffort),
          icon: <ComposerRefIcon name="sliders" />,
          children: supportedEfforts.map((level) => ({
            id: `effort:${level}`,
            label: effortLabel(level),
            desc: ct(effortDescriptionKey(level)),
            icon: <ComposerRefIcon name="sliders" />,
            checked: currentEffort === level,
            onSelect: () => {
              clearTriggerRange();
              if (isAdmiral) {
                slashOverrides?.onSelectEffort?.(level);
                return;
              }
              if (!commodoreView) return;
              const coords = commodoreCoordinates(commodoreView.state, commodoreView.defaults, { effort: level });
              void setCommodoreCoordinates(theaterId, coords, server).catch((err) => onSettingError?.(err));
            },
          })),
        });
      }
    }

    if (!threadObjectiveId && (!isAdmiral || slashOverrides?.chatWidth)) settingItems.push({
      id: "set:width",
      label: "/width",
      searchText: "width wide narrow",
      desc: ct("composer.deck.setting.width"),
      value: chatWidth === "narrow" ? ct("composer.deck.setting.widthNarrow") : ct("composer.deck.setting.widthWide"),
      icon: <ComposerRefIcon name="sliders" />,
      children: [
        {
          id: "width:full",
          label: ct("composer.deck.setting.widthWide"),
          desc: ct("composer.deck.setting.widthWideDesc"),
          icon: <ComposerRefIcon name="desktop" />,
          checked: chatWidth === "full",
          onSelect: () => {
            clearTriggerRange();
            void setGlobalSettingsField("commodoreChatWidth", "full");
          },
        },
        {
          id: "width:narrow",
          label: ct("composer.deck.setting.widthNarrow"),
          desc: ct("composer.deck.setting.widthNarrowDesc"),
          icon: <ComposerRefIcon name="desktop" />,
          checked: chatWidth === "narrow",
          onSelect: () => {
            clearTriggerRange();
            void setGlobalSettingsField("commodoreChatWidth", "narrow");
          },
        },
      ],
    });

    if (!isTaskforce && !threadObjectiveId && (!isAdmiral || slashOverrides?.onSetPanelOpen)) {
      const hasActive = isAdmiral ? false : hasActiveCommanderSession(objectives);
      const panelOpen = isAdmiral
        ? Boolean(slashOverrides?.panelOpen)
        : isObjectivePanelVisible(theaterId, hasActive, panelIsDrawer);
      const setPanel = (nextOpen: boolean) => {
        clearTriggerRange();
        if (isAdmiral) {
          slashOverrides?.onSetPanelOpen?.(nextOpen);
          return;
        }
        setObjectivePanelOpen(theaterId, nextOpen, panelIsDrawer);
      };
      settingItems.push({
        id: "set:panel",
        label: "/panel",
        searchText: "panel objectives activity",
        desc: slashOverrides?.panelCopy?.desc ?? ct("composer.deck.setting.panel"),
        value: panelOpen ? ct("composer.deck.setting.panelOpen") : ct("composer.deck.setting.panelClose"),
        icon: <ComposerRefIcon name="sliders" />,
        children: [
          {
            id: "panel:open",
            label: slashOverrides?.panelCopy?.openAction ?? ct("composer.deck.setting.panelOpenAction"),
            desc: slashOverrides?.panelCopy?.openAction ?? ct("composer.deck.setting.panelOpenDesc"),
            icon: <ComposerRefIcon name="desktop" />,
            checked: panelOpen,
            onSelect: () => setPanel(true),
          },
          {
            id: "panel:close",
            label: slashOverrides?.panelCopy?.closeAction ?? ct("composer.deck.setting.panelCloseAction"),
            desc: ct("composer.deck.setting.panelCloseDesc"),
            icon: <ComposerRefIcon name="desktop" />,
            checked: !panelOpen,
            onSelect: () => setPanel(false),
          },
        ],
      });
    }

    settingItems.push(themeDeckItem(ct, activeTheme, clearTriggerRange));

    if (settingItems.length > 0) {
      sections.push({ id: "settings", title: ct("composer.deck.section.settings"), items: settingItems });
    }
    return sections;
  }, [
    slashOpen,
    commands,
    threadObjectiveId,
    isAdmiral,
    isTaskforce,
    slashOverrides,
    commodoreView,
    rawRoster,
    theaterId,
    chatWidth,
    objectives,
    panelState,
    panelIsDrawer,
    activeTheme,
    trigger,
    ct,
    t,
    clearTriggerRange,
    onPickSlashClear,
    onSettingError,
  ]);

  const rawDeckSections = trigger.mode === "at" ? atSections : trigger.mode === "slash" ? slashSections : [];
  const deckController = useUnifiedDeckController({
    open: deckOpen,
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
  useEffect(() => () => { deckBridgeRef.current = null; }, [deckBridgeRef]);

  const activeDescendantId = deckController.activeIndex >= 0
    ? `${deckId}-opt-${deckController.activeIndex}`
    : undefined;
  useEffect(() => {
    onActiveDescendantChange(activeDescendantId);
  }, [activeDescendantId, onActiveDescendantChange]);

  const limitNote = atOpen && totalFull
    ? t("commodore.reference.limit", { count: MAX_COMMODORE_REFERENCES })
    : undefined;

  return (
    <UnifiedComposerDeck
      id={deckId}
      t={ct}
      query={query}
      controller={deckController}
      note={limitNote}
      className="objectives-commodore-ref-list"
    />
  );
}

function PluginRefMark({ pluginId, fallbackUrl }: { readonly pluginId: string; readonly fallbackUrl?: string }) {
  const catalogUrl = useComposerPluginIconUrl(pluginId);
  return <ComposerPluginIcon iconUrl={fallbackUrl ?? catalogUrl} />;
}

/** 지워졌거나 아직 읽지 못한 태스크포스는 사람들 아이콘으로 남긴다. */
function TaskforceRefMark({ taskforceId, size }: { readonly taskforceId: string; readonly size: number }) {
  const members = useTaskforces().find((taskforce) => taskforce.id === taskforceId)?.members;
  return members?.length ? <TaskforceStack members={members} size={size} /> : <ComposerRefIcon name="users" />;
}

/**
 * 지휘관(목표)·동료 사령관·태스크포스·플러그인·파일의 16px 표식 — 목록 행·입력 토큰·기록 말풍선이 같이 쓴다.
 */
export function ReferenceMark({ theaterId, objectiveId, size }: { readonly theaterId: string; readonly objectiveId: string; readonly size: number }) {
  useObjectiveTheater(theaterId);
  if (objectiveId.startsWith("commodore:")) return <CommodoreAvatar commodoreId={objectiveId.slice("commodore:".length)} state="idle" size={size} label="" decorative />;
  if (objectiveId.startsWith("taskforce:")) return <TaskforceRefMark taskforceId={objectiveId.slice("taskforce:".length)} size={size} />;
  if (objectiveId.startsWith("plugin:")) return <PluginRefMark pluginId={objectiveId.slice("plugin:".length)} />;
  if (objectiveId.startsWith("file:")) return <ComposerRefIcon name="folder" />;
  return renderObjectiveAvatar(theaterId, objectiveId, size);
}

/**
 * 데스크톱 기록 토큰이 여는 목표 — 팔레트의 목표 결과와 같은 착지(`goToObjective`)다.
 */
export function openReferencedObjective(commodoreId: string, objectiveId: string): void {
  const server = serverOfCommodore(commodoreId);
  const objective = readTheater(commodoreId, server).objectives.find((row) => row.id === objectiveId) ?? findFinishedObjective(objectiveId, server);
  goToObjective(objectiveId, objective?.theaterId ?? "", server);
}

/**
 * 기록 말풍선의 참조 토큰 — 표식은 지휘관 얼굴·플러그인 아이콘·파일 아이콘이고, 목표·사령관 토큰은 누르면 연다.
 */
export function useCommodoreReferenceHost(t: T, theaterId: string): AgentChatReferenceHost {
  const links = useContext(CommodoreLinkNavigation);
  const here = useContext(InPlaceNavigationContext);
  const navigation = links ?? here;
  const server = useMachine();
  useEffect(() => { if (!finishedObjectivesLoaded(theaterId, server)) loadFinishedObjectives(theaterId, server); }, [server, theaterId]);
  return useMemo(() => ({
    open: (id: string) => {
      if (id.startsWith("plugin:") || id.startsWith("file:")) return;
      if (id.startsWith("commodore:")) {
        (navigation?.openCommodore ?? openCommodoreConversation)(id.slice("commodore:".length));
        return;
      }
      if (navigation) navigation.openObjective(id);
      else openReferencedObjective(theaterId, id);
    },
    mark: (id: string, owner = theaterId) => <ReferenceMark theaterId={owner} objectiveId={id} size={16} />,
    describe: (reference: { readonly label: string }) => t("commodore.reference.open", { title: reference.label }),
  }), [t, theaterId, navigation]);
}
