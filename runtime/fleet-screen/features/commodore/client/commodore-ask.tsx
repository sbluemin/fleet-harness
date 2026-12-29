import { askEvidence } from "./ask-evidence.js";
import { useContext, useMemo, useState } from "react";

import type { ConversationDecision, ConversationSpeaker } from "../../execution/shared/conversation/types.js";
import type { Translate } from "@fleet-console/i18n";
import { useOptionalActiveServerStore } from "../../../core/client/src/runtime/screen-context.js";
import type { ServerStore } from "../../../core/client/src/runtime/server-store.js";

import type { CommodoreAsk } from "@fleet-console/protocol/features/commodore/shared/contracts/types";
import { MAX_DECISION_ANSWER_INPUT } from "@fleet-console/protocol/features/commodore/shared/contracts/questions";
import { answerCommodoreAsk, askObjectiveTitle, commodoreAskDraft, commodoreDecisionCardRenderer, useCommodoreView, useCommodoreName } from "./commodore-state.js";
import type { CommodoreMessageKey } from "./i18n/index.js";
import { openObjectiveFromCluster, useObjectiveTheater } from "./board.js";
import { InPlaceNavigationContext } from "../../workspace/client/conversation/in-place-navigation.js";
import "./commodore-ask.css";

type T = Translate<CommodoreMessageKey>;

/**
 * 질문이 이미 끝났다는 거절 — 상태를 다시 읽으면 카드가 곧 걷히므로 그 사유는 카드 밖(기록 칸의 실패 줄)이 말한다.
 * 기록 칸의 실패 문구 함수가 이 코드를 그 사유 낱말(`errorWord`)로 옮긴다.
 */
export const ENDED_ASK_CODES: ReadonlySet<string> = new Set(["ask_withdrawn", "ask_already_answered"]);

/**
 * 사령관의 질문 한 장 — 대기함이 펼친 행 안에 세운다. 카드는 그룹 대화의 결정 카드(호스트 `ctx.chat.DecisionCard`)다.
 * 보내는 길은 사령관 질문 답하기 하나다. `onEnded`는 이미 끝난 질문의 거절을 카드 밖에 남긴다.
 */
export function CommodoreAskCard({ ask, theaterId, contextTheaterId = "", t, language, onEnded, onAnswered }: {
  readonly ask: CommodoreAsk;
  readonly theaterId: string;
  readonly contextTheaterId?: string;
  readonly t: T;
  readonly language: "en" | "ko";
  readonly onEnded?: (error: unknown) => void;
  readonly onAnswered?: (id: string) => void;
}) {
  const view = useCommodoreView(theaterId);
  const board = useObjectiveTheater(theaterId);
  const name = useCommodoreName(theaterId, t);
  const asker = useMemo<ConversationSpeaker>(() => ({ kind: "commodore", name }), [name]);
  const here = useContext(InPlaceNavigationContext);
  const server = useOptionalActiveServerStore() ?? undefined;
  const Card = commodoreDecisionCardRenderer();
  if (!Card) return null;
  const titleOf = (objectiveId: string) => askObjectiveTitle(board, view?.asks?.objectives, objectiveId);
  return (
    <Card
      decision={askDecision(ask, view?.state.asks ?? [], { server, theaterId, contextTheaterId: board.objectives.find((row) => row.id === ask.objectiveId)?.theaterId ?? contextTheaterId, t, onEnded, openHere: here?.openObjective, objectiveOnBoard: ask.objectiveId ? titleOf(ask.objectiveId) !== null : false })}
      asker={asker}
      language={language}
      commodoreId={theaterId}
      onAnswered={(id) => onAnswered?.(id)}
    />
  );
}

/** 사령관의 질문 → 그룹 대화 결정 카드의 계약. 질문·선택지는 그대로 옮기고, 이미 끝난 질문의 거절만 카드 밖으로 돌린다. */
function askDecision(ask: CommodoreAsk, history: readonly CommodoreAsk[], { server, theaterId, contextTheaterId, t, onEnded, openHere, objectiveOnBoard }: {
  /** 카드가 그려진 자리의 서버. 답은 그 사령관의 머신으로 간다. */
  readonly server: ServerStore | undefined;
  readonly theaterId: string;
  readonly contextTheaterId: string;
  readonly t: T;
  readonly onEnded: ((error: unknown) => void) | undefined;
  readonly openHere: ((objectiveId: string, commodoreId?: string | null) => void) | undefined;
  readonly objectiveOnBoard: boolean;
}): ConversationDecision {
  const objectiveId = ask.objectiveId;
  return {
    draft: commodoreAskDraft(theaterId, ask, server),
    id: ask.id,
    title: ask.questions[0]?.text ?? "",
    createdAt: ask.at,
    questions: ask.questions.map((question) => ({
      id: question.id,
      evidence: askEvidence(ask, question, history),
      ...(question.header ? { header: question.header } : {}),
      text: question.text,
      multiSelect: question.multiSelect,
      options: question.options.map((option) => ({ id: option.id, label: option.label, ...(option.description ? { description: option.description } : {}) })),
    })),
    answerMaxLength: MAX_DECISION_ANSWER_INPUT,
    handed: { label: t("commodore.board.ask.reason"), reason: ask.reason },
    ...(objectiveId && objectiveOnBoard ? {
      open: () => {
        if (openHere) openHere(objectiveId, theaterId);
        else openObjectiveFromCluster(contextTheaterId, objectiveId);
      },
    } : {}),
    answer: async (answers) => {
      try {
        await answerCommodoreAsk(theaterId, ask.id, answers, server);
      } catch (error) {
        // 이미 끝난 질문 — 카드는 곧 걷히므로 사유는 기록 칸이 말하고 카드는 내린다. 그 밖의 거절은 카드가 고른 것을 지키며 말한다.
        const code = error instanceof Error ? error.message : "";
        if (onEnded && ENDED_ASK_CODES.has(code)) { onEnded(error); return; }
        throw error;
      }
    },
  };
}

/** 원래 답은 그대로 남기고, 질문을 인용한 새 메시지로 정정을 요청한다. */
export function AskCorrection({ answers, t, send, onFailed }: {
  readonly answers: readonly { question: string }[];
  readonly t: T;
  readonly send: (text: string) => Promise<unknown>;
  readonly onFailed: (error: unknown) => void;
}) {
  const [state, setState] = useState<"closed" | "editing" | "sending" | "sent">("closed");
  const [answer, setAnswer] = useState("");
  const busy = state === "sending";
  const label = t("commodore.board.ask.correct");
  if (state === "closed" || state === "sent") return (
    <div>
      {state === "sent" && <span role="status">{t("commodore.board.ask.sent")}</span>}
      <button type="button" className="commodore-ask-action" onClick={() => setState("editing")}>{label}</button>
    </div>
  );
  const submit = async () => {
    if (busy || !answer.trim()) return;
    setState("sending");
    const original = answers.map(row => row.question).join("\n");
    try {
      await send(t("commodore.board.ask.correction", { original, answer: answer.trim() }));
      setAnswer("");
      setState("sent");
    } catch (error) {
      setState("editing");
      onFailed(error);
    }
  };
  const hint = t("commodore.board.ask.replacement");
  return (
    <div className="commodore-ask-correction">
      <input autoFocus aria-label={hint} placeholder={hint} value={answer} disabled={busy}
        maxLength={MAX_DECISION_ANSWER_INPUT} onChange={event => setAnswer(event.target.value)} />
      <button type="button" className="commodore-ask-action" disabled={busy || !answer.trim()} onClick={() => void submit()}>{label}</button>
      <button type="button" className="commodore-ask-action" disabled={busy} onClick={() => setState("closed")}>{t("commodore.description.cancel")}</button>
    </div>
  );
}
