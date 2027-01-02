import { DeliveryNotice } from "../../execution/client/composer-primitives/delivery-notice.js";
import { type DeliveryDraft, DeliveryDismissed, DeliveryRejected, DeliveryReturned, useMessageDelivery } from "../../execution/client/composer-primitives/message-delivery.js";
import { memo, Suspense, useCallback, useContext, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import { ADMIRAL_DEFAULT_COORDINATES, type AdmiralCommandMode } from "@fleet-console/protocol/features/admiral/shared/contracts";
import { CONVERSATION_REFERENCE_MARK } from "@fleet-console/protocol/features/execution/shared/conversation/references";
import type { AgentEffort } from "@fleet-console/protocol/features/models/shared/models";
import { captureConversationDraft, restoreConversationDraft } from "../../commodore/client/conversation-draft.js";
import { CLEAR_COMMAND, useClearConfirmation, useReleasedKey, type ClearConfirmation } from "../../commodore/client/clear-confirmation.js";
import { ComposerAttachmentMenu } from "../../commodore/client/composer-attachment-menu.js";
import {
  CommodoreReferenceInput,
  EMPTY_REFERENCE_VALUE,
  outgoingReference,
  type CommodoreReferenceInputHandle,
  type CommodoreReferenceValue,
  type SlashCommandOverrides,
} from "../../commodore/client/commodore-reference-input.js";
import { getT as getCommodoreT } from "../../commodore/client/i18n/index.js";
import { useComposerAttachmentSnapshot } from "../../execution/client/composer-primitives/attachment-input.js";
import { isComposerAttachmentCandidate } from "../../execution/client/composer-primitives/attachments.js";
import { ComposerAttachmentTray, ComposerNotice, ComposerSendButton } from "../../execution/client/composer-primitives/attachment-surface.js";
import { isPhoneTouchEnterNewline } from "../../execution/client/composer-primitives/input.js";
import { composerAttachmentNoticeText, composerT } from "../../execution/client/composer-primitives/messages.js";
import { SentBubbleContext } from "../../execution/client/composer-primitives/sent-bubble.js";
import { useAdmiralModelRoster } from "./admiral-context-rail.js";
import { readAdmiralDraft, useAdmiralDraft } from "./admiral-draft.js";
import { useFleetLead } from "../../../core/client/src/runtime/fleet.js";
import { machineText } from "./machines.js";
import { useAdmiralOperationMentions } from "./admiral-operation-mentions.js";
import { LazyAdmiralComposerRing } from "./ring/lazy.js";
import {
  clearAdmiralPendingDraft,
  clearAdmiralPlanError,
  loadAdmiralState,
  sendAdmiralMessage,
  setAdmiralCommandMode,
  setAdmiralComposing,
  setAdmiralCoordinates,
  setAdmiralError,
  stopAdmiralTurn,
  useAdmiralSettled,
} from "./admiral-state.js";
import { formatAdmiralTurnFailure, getAdmiralT, type AdmiralLanguage } from "./i18n.js";
import type { AdmiralComposerRingHandle } from "./ring/admiral-composer-ring.js";
import type { ComposerRingMode } from "./ring/composer-ring.js";

type AdmiralComposerMode = "ask" | "full" | "plan";

const MODES: readonly AdmiralComposerMode[] = ["ask", "full", "plan"];

/** 부르는 쪽이 더하는 `/` 명령. 넘기지 않은 명령은 목록에 없다. */
export type AdmiralComposerSlashCommands = Pick<SlashCommandOverrides, "chatWidth" | "panelOpen" | "onSetPanelOpen" | "panelCopy"> & {
  /** `/clear`가 한 번 더 확인받은 뒤 부른다. */
  readonly onClear?: () => Promise<void>;
};

interface AdmiralComposerControl {
  readonly inputRef: RefObject<CommodoreReferenceInputHandle | null>;
  readonly attachInput: (handle: CommodoreReferenceInputHandle | null) => void;
}

interface AdmiralComposerSharedProps {
  readonly composer: AdmiralComposerControl;
  readonly language: AdmiralLanguage;
  /** 보내기 단추 앞에 놓을 부르는 쪽의 단추. */
  readonly actions?: ReactNode;
  readonly slashCommands?: AdmiralComposerSlashCommands | undefined;
  /** 보낸 말을 서버가 받았다. */
  readonly onSent?: (() => void) | undefined;
}

interface AdmiralComposerProps extends AdmiralComposerSharedProps {
  /** 질문에 답하는 동안에도 초안과 선택 범위를 가진 입력칸을 유지한다. */
  readonly hidden?: boolean;
  readonly compact?: boolean;
  /** 작전 입안을 골랐다. 고른 모드를 켜거나 다른 자리로 넘기는 것은 부르는 쪽이 정한다. */
  readonly onPlanPick: () => void;
  /** 입안의 말을 보내기 시작했다. 넘기지 않으면 입안을 이 자리에서 쓰지 않으며, 늘 보통 말로 보내고 테두리 눈금과 금색 선도 그리지 않는다. */
  readonly onPlanSend?: (() => void) | undefined;
  /** 금색 선과 눈금을 두를 틀. 입력창이 더 큰 한 몸의 일부일 때만 준다. */
  readonly ringHost?: HTMLElement | null | undefined;
}

interface AdmiralComposerRowProps extends AdmiralComposerSharedProps {
  readonly placeholder: string;
  /** 보내는 말이 작전 입안의 말이다. */
  readonly plan: boolean;
  /** 입안 중에 이 사령관에게 직접 말한다. */
  readonly planTo?: string | undefined;
  /** `/clear`의 두 번째 확인. 없으면 이 자리에서는 대화를 비우지 않는다. */
  readonly clear?: ClearConfirmation | undefined;
  readonly onType: () => void;
  readonly onSend: () => void;
}

/**
 * 입력창을 두는 자리가 부른다. 제독 상태를 불러오고, 초점과 채울 글의 요청을 입력창에 잇는다.
 * 입력창이 다른 틀로 옮겨 새로 생겨도 이 훅은 남아 있어야 초점이 따라간다.
 */
export function useAdmiralComposer(language: AdmiralLanguage): AdmiralComposerControl {
  const { focusComposerNonce, installed, pendingDraft } = useAdmiralSettled();
  const inputRef = useRef<CommodoreReferenceInputHandle | null>(null);
  // 입력칸은 틀을 옮길 때 새로 만들어진다. 쓰던 중이었으면 초점도 옮겨, 그때 친 글자를 잃지 않는다.
  const inputElementRef = useRef<HTMLElement | null>(null);
  const carryInputFocusRef = useRef(false);
  const attachInput = useCallback((handle: CommodoreReferenceInputHandle | null) => {
    inputRef.current = handle;
    if (!handle) {
      const prevEl = inputElementRef.current;
      const doc = prevEl?.ownerDocument ?? document;
      carryInputFocusRef.current = prevEl !== null && prevEl === doc.activeElement;
      inputElementRef.current = null;
      return;
    }
    const nextEl = handle.getElement();
    inputElementRef.current = nextEl;
    const doc = nextEl?.ownerDocument ?? document;
    const free = doc.activeElement === null || doc.activeElement === doc.body;
    if (carryInputFocusRef.current && free) handle.focus({ preventScroll: true });
    carryInputFocusRef.current = false;
  }, []);

  useEffect(() => {
    if (installed) void loadAdmiralState(language);
  }, [installed, language]);

  useEffect(() => {
    if (focusComposerNonce > 0) inputRef.current?.focus({ preventScroll: true });
  }, [focusComposerNonce]);

  useEffect(() => {
    if (!pendingDraft) return;
    const safeText = pendingDraft.text.replaceAll(CONVERSATION_REFERENCE_MARK, "");
    const draft = readAdmiralDraft();
    const prev = draft.read();
    draft.set({
      text: prev.text.trim() ? `${prev.text}\n${safeText}` : safeText,
      references: prev.references,
    });
    clearAdmiralPendingDraft(pendingDraft.nonce);
    inputRef.current?.focus({ preventScroll: true });
  }, [pendingDraft]);

  return useMemo(() => ({ inputRef, attachInput }), [attachInput]);
}

function admiralEditor(draft: ReturnType<typeof readAdmiralDraft>) {
  return {
    read: () => captureConversationDraft({ ...draft.read(), composing: draft.composing }),
    ready: draft.compositionSettled,
    attachments: draft.attachments,
    hasReport: () => !!draft.read().report,
    write(value: DeliveryDraft) {
      const next = restoreConversationDraft(value);
      draft.set(next);
      draft.setReport(next.report ?? null);
      setAdmiralComposing(next.composing ?? "chat");
    },
  };
}

/** 입력창 위에 서는 안내. 보내지 못한 까닭과 첨부하지 못한 까닭을 보인다. */
export const AdmiralComposerNotices = memo(function AdmiralComposerNotices({ language }: { readonly language: AdmiralLanguage }) {
  const t = getAdmiralT(language);
  const compT = composerT(language);
  const { error } = useAdmiralSettled();
  const delivery = useMessageDelivery("admiral", useFleetLead());
  const { draft, value } = useAdmiralDraft();
  const notice = composerAttachmentNoticeText(useComposerAttachmentSnapshot(draft.attachments).notice, compT);
  return (
    <>
      <DeliveryNotice delivery={delivery} editor={admiralEditor(draft)} language={language} hasDraft={!!value.text || !!value.report} />
      {error ? (
        <p className="objectives-commodore-failure" role="alert">
          {error === "desktop_transport_unreachable" || error === "desktop_transport_unreachable:unreachable"
            ? t("admiral.conversation.reconnecting")
            : error === "attachment_budget_exceeded"
            ? compT("composer.attach.commodoreBudget")
            : error === "unknown_report"
              ? t("admiral.reports.missing")
            : error === "unknown_operation"
              ? compT("composer.deck.invalidReference")
            : error === "approval_limit"
              ? t("admiral.approval.error.approval_limit")
              // 코드는 안내 문구로 바꾸고, 이미 문장인 오류는 그대로 둔다.
              : /^[\w-]+$/u.test(error)
                ? formatAdmiralTurnFailure(error, undefined, language)
                : `${t("admiral.conversation.errorPrefix")} ${error}`}
        </p>
      ) : null}
      {notice ? <ComposerNotice tone="warn" text={notice} dismissLabel={compT("composer.notice.dismiss")} onDismiss={() => draft.attachments.clearNotice()} /> : null}
    </>
  );
});

/** 모드 캡슐까지 갖춘 입력창. */
export const AdmiralComposer = memo(function AdmiralComposer({ hidden, compact, composer, language, actions, slashCommands, onSent, onPlanPick, onPlanSend, ringHost = null }: AdmiralComposerProps) {
  const t = getAdmiralT(language);
  const onClear = slashCommands?.onClear;
  const clear = useClearConfirmation(async () => { await onClear?.(); });
  const snap = useAdmiralSettled();
  const { draft, value } = useAdmiralDraft();
  const attachments = useComposerAttachmentSnapshot(draft.attachments);
  const { inputRef } = composer;
  const reportTask = value.report && snap.state?.tasks.find((task) => task.delegationIds.includes(value.report!.delegationId));
  const capsuleRef = useRef<HTMLDivElement | null>(null);
  const ringHostRef = useMemo(() => ringHost ? { current: ringHost } : capsuleRef, [ringHost]);
  const modeBarRef = useRef<HTMLDivElement | null>(null);
  const modeNoteId = useId();
  const ringRef = useRef<AdmiralComposerRingHandle | null>(null);
  const command = snap.state?.command;
  // 화면에 보이는 모드로 정하지 않는다. 전권 위임을 끄는 요청이 도는 동안에는 입안을 골랐어도 전권 위임으로 보이고, 그때 보통 말로 나가면 승인 없이 일이 시작된다.
  const plan = onPlanSend !== undefined && snap.composing === "plan";
  // 전권 위임이 켜져 있는 동안에는 입안을 골랐어도 전권 위임으로 보인다.
  const mode: AdmiralComposerMode = command === "full" ? "full" : plan ? "plan" : "ask";

  const handleSelectMode = useCallback((nextMode: AdmiralComposerMode) => {
    if (nextMode === "plan") {
      onPlanPick();
      return;
    }
    setAdmiralComposing("chat");
    const targetCommand: AdmiralCommandMode = nextMode;
    if ((command ?? "ask") !== targetCommand) {
      void setAdmiralCommandMode(targetCommand);
    }
    inputRef.current?.focus({ preventScroll: true });
  }, [command, inputRef, onPlanPick]);

  const handleModeKeyDown = useCallback((event: KeyboardEvent<HTMLDivElement>) => {
    const delta = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
    if (!delta) return;
    event.preventDefault();
    const buttons = [...(modeBarRef.current?.querySelectorAll<HTMLButtonElement>('[role="radio"]') ?? [])];
    const focused = buttons.indexOf(event.target as HTMLButtonElement);
    const from = focused < 0 ? MODES.indexOf(mode) : focused;
    // 화살표는 초점만 옮긴다. 지나가기만 해도 전권 위임이 켜지면 승인 없이 일이 나간다. 고르는 것은 Enter나 스페이스다.
    buttons[(from + delta + MODES.length) % MODES.length]?.focus();
  }, [mode]);

  const handleType = useCallback(() => { ringRef.current?.pulseKey(); }, []);
  const handleSend = useCallback(() => {
    if (plan) onPlanSend?.();
    else ringRef.current?.pulseSend();
  }, [onPlanSend, plan]);

  // 전권 위임 중 새 위임이 나가면 입력창 둘레의 선에 빛을 한 바퀴 돌린다.
  const delegationCount = snap.state?.delegations.length ?? 0;
  const prevDelegationCountRef = useRef(0);
  useEffect(() => {
    const prev = prevDelegationCountRef.current;
    prevDelegationCountRef.current = delegationCount;
    if (prev > 0 && delegationCount > prev && command === "full") {
      ringRef.current?.pulseDeed();
    }
  }, [command, delegationCount]);

  const placeholder = mode === "full"
    ? t("admiral.composer.placeholderFull")
    : mode === "plan"
      ? t("admiral.composer.placeholderPlan")
      : t("admiral.composer.placeholder");
  const modeNoteText = mode === "full" ? t("admiral.composer.modeNoteFull") : null;

  // 대화로 바꾸면 눈금은 바로 떼지만, 전권 위임의 선은 다 거두어들인 뒤에 뗀다.
  // 입안에서 전권 위임을 고르면 켜졌다는 답이 올 때까지 잠깐 대화로 보인다. 그동안 눈금을 두어야 선으로 이어진다.
  const [ringMode, setRingMode] = useState<ComposerRingMode>("talk");
  const nextRingMode: ComposerRingMode = mode === "full" ? "auto"
    : mode === "plan" || (ringMode === "plan" && snap.commandPending) ? "plan"
      : "talk";
  const [ringLeaving, setRingLeaving] = useState(false);
  if (nextRingMode !== ringMode) {
    setRingMode(nextRingMode);
    setRingLeaving(ringMode === "auto" && nextRingMode === "talk");
  }

  const ring = onPlanSend && (nextRingMode !== "talk" || ringLeaving) ? (
    <Suspense fallback={null}>
      <LazyAdmiralComposerRing
        key={ringHost ? "host" : "capsule"}
        hostRef={ringHostRef}
        mode={nextRingMode}
        onCleared={() => setRingLeaving(false)}
        working={snap.state?.run.phase === "turn" || snap.sending || value.sending}
        ringRef={ringRef}
      />
    </Suspense>
  ) : null;

  return (
    <>
    <div
      data-person-only=""
      ref={capsuleRef}
      hidden={hidden}
      className={`fc-composer-capsule objectives-commodore-composer admiral-composer-with-modes${attachments.items.length ? " has-attachments" : ""}${mode === "full" ? " is-admiral-mode-full" : mode === "plan" ? " is-admiral-mode-plan" : ""}`}
      data-admiral-mode={mode}
      onClick={(event) => {
        if (event.target === event.currentTarget) inputRef.current?.focus();
      }}
    >
      {ring}
      {value.report && !plan && (
        <div className="admiral-report-reference">
          <span>↳ {reportTask ? `${reportTask.emoji} ${reportTask.title}` : value.report.title}</span>
          <button type="button" aria-label={t("admiral.reports.unlink")} disabled={value.sending} onClick={() => {
            draft.setReport(null);
            if (snap.error === "unknown_report") setAdmiralError(null);
            inputRef.current?.focus({ preventScroll: true });
          }}>×</button>
        </div>
      )}
      <div className="admiral-composer-modebar">
        <div
          ref={modeBarRef}
          className="admiral-composer-modes"
          role="radiogroup"
          aria-label={t("admiral.composer.modesAria")}
          aria-describedby={modeNoteText ? modeNoteId : undefined}
          onKeyDown={handleModeKeyDown}
        >
          {MODES.map((modeKey) => {
            const checked = mode === modeKey;
            const label = modeKey === "ask"
              ? t("admiral.composer.modeAsk")
              : modeKey === "full"
                ? t("admiral.composer.modeFull")
                : t("admiral.composer.modePlan");
            return (
              <button
                key={modeKey}
                type="button"
                role="radio"
                aria-checked={checked}
                tabIndex={checked ? 0 : -1}
                disabled={snap.commandPending}
                className="admiral-composer-mode-btn"
                data-mode={modeKey}
                data-label={label}
                data-testid={`admiral-mode-${modeKey}`}
                onClick={() => handleSelectMode(modeKey)}
              >
                {label}
              </button>
            );
          })}
        </div>
        {modeNoteText ? (
          <span
            id={modeNoteId}
            className={`admiral-composer-mode-note${compact ? " is-sr-only" : ""}`}
            aria-live={compact ? "polite" : undefined}
          >
            {modeNoteText}
          </span>
        ) : null}
      </div>
      <div className="admiral-composer-input-row">
        <AdmiralComposerRow
          composer={composer}
          language={language}
          actions={actions}
          slashCommands={slashCommands}
          clear={onClear ? clear : undefined}
          onSent={onSent}
          placeholder={placeholder}
          plan={plan}
          onType={handleType}
          onSend={handleSend}
        />
      </div>
    </div>
    {clear.armed && !hidden ? <p className="objectives-commodore-clear-confirm" role="status">{getCommodoreT(language)("commodore.clear.enterConfirm")}</p> : null}
    </>
  );
});

/** 캡슐 없는 입력 한 줄. 자기 틀을 가진 자리가 직접 쓴다. */
export function AdmiralComposerRow({ composer, language, actions, slashCommands, onSent, placeholder, plan, planTo, clear, onType, onSend }: AdmiralComposerRowProps) {
  const t = getAdmiralT(language);
  const ct = getCommodoreT(language);
  const compT = composerT(language);
  const { state, sending: snapSending, planError } = useAdmiralSettled();
  const roster = useAdmiralModelRoster();
  const operations = useAdmiralOperationMentions(language);
  const farCrew = useMemo(() => [
    ...(state?.taskforces ?? []).flatMap((row) => row.machine ? [{ kind: "taskforce" as const, id: row.taskforceId, label: row.name, description: [machineText(row.machine, state, language === "ko"), row.topic].filter(Boolean).join(" · ") }] : []),
    ...(state?.commodores ?? []).flatMap((row) => row.machine ? [{ kind: "commodore" as const, id: row.commodoreId, label: row.label, description: [machineText(row.machine, state, language === "ko"), row.description?.split("\n", 1)[0]].filter(Boolean).join(" · ") }] : []),
  ], [language, state]);
  const { draft, value: draftValue } = useAdmiralDraft();
  const delivery = useMessageDelivery("admiral", useFleetLead());
  const sending = snapSending || draftValue.sending || !!delivery?.busy;
  const attachments = useComposerAttachmentSnapshot(draft.attachments);
  const { inputRef, attachInput } = composer;
  const beginSend = useContext(SentBubbleContext);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const addFiles = (files: readonly File[]) => {
    // 보내는 동안 붙인 파일은 다음 말의 첨부로 남는다.
    draft.attachments.add(files, (file) => file.name.trim() ? file.name : compT("composer.attach.pasted"));
  };

  const clearKey = useReleasedKey();
  const isClear = clear !== undefined && draftValue.text.trim() === CLEAR_COMMAND;
  const composingRef = useRef(false);
  // 조합하던 입력칸이 사라지면 끝났다는 알림이 오지 않는다.
  useEffect(() => () => { if (composingRef.current) draft.setComposition(false); }, [draft]);

  const handleSend = useCallback(async () => {
    const sent = draft.attachments.read();
    if (sending || draft.read().sending || delivery?.busy || sent.uploading) return;
    inputRef.current?.flush();
    const value = draft.read();
    const text = value.text.trim();
    if (!text) return;
    if (clear && text === CLEAR_COMMAND) {
      if (!(await clear.request()) || draft.read().text.trim() !== CLEAR_COMMAND) return;
      draft.set(EMPTY_REFERENCE_VALUE);
      inputRef.current?.finishComposition(EMPTY_REFERENCE_VALUE);
      return;
    }
    const report = !plan ? value.report : null;
    // 과거 보고를 읽던 자리에서 직접 보낸 질문만 새 말풍선으로 따라간다.
    const flight = report ? beginSend(inputRef.current?.getElement()?.closest<HTMLElement>(".fc-composer-capsule") ?? null) : null;
    let acceptedId: string | undefined;
    onSend();
    // 보낸 원문은 접수 확인 쪽이 맡고, 이 칸은 다음 글만 받는다.
    const editor = admiralEditor(draft);
    const original = captureConversationDraft({ ...value, report, composing: plan ? "plan" : "chat" });
    const parked = delivery?.begin(original);
    if (parked) {
      editor.write(parked);
      inputRef.current?.finishComposition(restoreConversationDraft(parked));
    } else {
      draft.set(EMPTY_REFERENCE_VALUE);
      if (report) draft.setReport(null);
      inputRef.current?.finishComposition(EMPTY_REFERENCE_VALUE);
    }
    // 초점은 지금만 돌려놓는다. 답을 기다리는 동안 월드나 카드를 눌렀으면 뺏지 않는다.
    inputRef.current?.focus({ preventScroll: true });
    const ok = await sendAdmiralMessage(text, language, {
      delivery,
      references: value.references.map(outgoingReference),
      ...(report ? {
        reportRef: { seq: report.seq, delegationId: report.delegationId },
        onAccepted: (seq: number) => { acceptedId = `a${seq}`; },
      } : {}),
      attachmentIds: sent.items.flatMap((item) => item.id === null ? [] : [item.id]),
      ...(plan ? { plan: true, ...(planTo ? { planTo } : {}) } : {}),
    }).catch(async error => {
      if (error instanceof DeliveryRejected) {
        await delivery?.recoverChips(editor, sent.items.map(item => item.key));
        return "rejected" as const;
      }
      if (error instanceof DeliveryReturned) return false;
      if (error instanceof DeliveryDismissed) return null;
      throw error;
    });
    flight?.finish(acceptedId);
    if (ok === "rejected") return;
    if (ok !== false) {
      draft.attachments.releaseSent(sent.items.map((item) => item.key));
      if (ok === null) return;
      // 입안의 말은 갑판에서 답하므로 제독 곁의 보낸 말로 세지 않는다.
      if (!plan) onSent?.();
    } else {
      await draft.compositionSettled();
      if (!draft.read().text && !draft.read().report) {
        draft.set(value);
        if (report) draft.setReport(report);
      } else delivery?.keepRejected(original);
    }
  }, [beginSend, clear, delivery, draft, inputRef, language, onSend, onSent, plan, planTo, sending]);

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (isClear && !clearKey.down(event)) return;
    if (event.key === "Enter" && !event.shiftKey && !composingRef.current && !event.nativeEvent.isComposing && event.keyCode !== 229 && !isPhoneTouchEnterNewline()) {
      event.preventDefault();
      if (!event.repeat) void handleSend();
    }
  };

  const handleChange = (next: CommodoreReferenceValue) => {
    draft.set(next);
    clear?.disarm();
    if (attachments.notice) draft.attachments.clearNotice();
    if (planError) clearAdmiralPlanError();
    onType();
  };

  const coords = state?.coordinates ?? state?.defaults ?? ADMIRAL_DEFAULT_COORDINATES;
  const slashOverrides = useMemo<SlashCommandOverrides>(() => ({
    roster,
    currentModelId: coords.model,
    currentEffort: coords.effort,
    onSelectModel: (model) => {
      void setAdmiralCoordinates({
        model,
        effort: coords.effort,
        ...(coords.speed ? { speed: coords.speed } : {}),
      });
    },
    onSelectEffort: (effort) => {
      void setAdmiralCoordinates({
        model: coords.model,
        effort: effort as AgentEffort,
        ...(coords.speed ? { speed: coords.speed } : {}),
      });
    },
    ...slashCommands,
  }), [roster, coords.model, coords.effort, coords.speed, slashCommands]);

  const armed = draftValue.text.trim().length > 0 && !sending && !attachments.uploading;
  const stopMode = state?.run.phase === "turn" && !draftValue.text.trim() && !attachments.items.length && !sending;

  return (
    <>
      <ComposerAttachmentTray store={draft.attachments} t={compT} disabled={sending} />
      <ComposerAttachmentMenu t={ct} ct={compT} referenceLabel={t("admiral.composer.mention")} disabled={false} fileRef={fileRef} inputRef={inputRef} addFiles={addFiles} />
      <CommodoreReferenceInput
        ref={attachInput}
        selectionMemory={draft.selectionMemory}
        onFiles={addFiles}
        isFile={isComposerAttachmentCandidate}
        onAttachImage={() => fileRef.current?.click()}
        t={ct}
        theaterId="admiral"
        surface="admiral"
        operations={operations}
        farCrew={farCrew}
        slashOverrides={slashOverrides}
        className="fc-composer-input objectives-commodore-composer-input"
        value={draftValue}
        placeholder={placeholder}
        ariaLabel={t("admiral.composer.aria")}
        testId="admiral-composer-input"
        {...(clear ? { onPickSlashClear: clear.arm } : {})}
        onChange={handleChange}
        onCompositionStart={() => { composingRef.current = true; draft.setComposition(true); }}
        onCompositionEnd={() => { composingRef.current = false; draft.setComposition(false); }}
        onKeyDown={handleKeyDown}
        onKeyUp={clearKey.up}
        onBlur={() => { clearKey.up(); clear?.disarm(); }}
      />
      {actions ? <div className="objectives-commodore-composer-actions">{actions}</div> : null}
      {stopMode ? (
        <ComposerSendButton
          className="is-stop"
          aria-label={t("admiral.composer.stop")}
          title={t("admiral.composer.stop")}
          data-testid="admiral-stop-button"
          onClick={() => void stopAdmiralTurn()}
        >
          <svg viewBox="0 0 16 16" aria-hidden="true"><rect x="3.5" y="3.5" width="9" height="9" rx="1.5" fill="currentColor" /></svg>
        </ComposerSendButton>
      ) : (
        <ComposerSendButton
          className={armed ? undefined : "is-idle"}
          aria-busy={sending || undefined}
          aria-label={t("admiral.composer.send")}
          title={t("admiral.composer.send")}
          disabled={!armed}
          data-testid="admiral-send-button"
          onKeyDown={(event) => { if (isClear) clearKey.down(event); }}
          onKeyUp={clearKey.up}
          onClick={() => void handleSend()}
        />
      )}
    </>
  );
}
