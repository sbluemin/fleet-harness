import { referencePlainText } from "@fleet-console/protocol/features/execution/shared/conversation/references";

import type { AdmiralEvent } from "@fleet-console/protocol/features/admiral/shared/contracts";

/** 제독 곁에 띄울 말. 사람이 건넨 말, 그 말에 온 답, 답 없이 끝남, 작전을 개시했다는 알림이다. */
export type AdmiralSpeech =
  | { readonly kind: "said"; readonly text: string }
  | { readonly kind: "replied"; readonly text: string }
  /** 사령관의 답으로 합친 답. `fixes`는 첫 답에서 바로잡은 말의 수다. */
  | { readonly kind: "relayed"; readonly text: string; readonly fixes: number }
  | { readonly kind: "silent" }
  | { readonly kind: "launched"; readonly text: string };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * 제독 사건에서 사람의 말과 그 답을 짝짓는다.
 * 보고와 작전 입안의 말은 저마다 보이는 곳이 있어 답으로 세지 않는다.
 */
export function createAdmiralSpeechReader(): (event: AdmiralEvent | unknown) => AdmiralSpeech | null {
  /** 지금 흐르는 턴. 사람이 말하기 전부터 돌던 턴의 말은 그 말의 답이 아니다. */
  let turn: string | null = null;
  let before: string | null = null;
  let asked: number | null = null;
  let waiting = false;
  let text = "";
  /** 이번 턴이 맡긴 일의 보고를 전했다. */
  let reported = false;
  /** 사령관의 답을 받아 합친 답을 쓴 턴. 그 사이 새로 온 말의 답이 아니다. */
  let relayed: string | null = null;
  return (event) => {
    if (!isRecord(event)) return null;
    if (event.op === "live") {
      if (isRecord(event.event) && typeof event.event.turnId === "string") turn = event.event.turnId;
      return null;
    }
    if (event.op === "run") {
      // 돌던 턴이 이 말을 받았다. 이제부터는 그 턴의 말이 답이다.
      if (waiting && asked !== null && isRecord(event.run) && event.run.messageSeq === asked) before = null;
      return null;
    }
    if (event.op !== "transcript" || !isRecord(event.entry)) return null;
    const { entry } = event;
    const turnId = typeof entry.turnId === "string" ? entry.turnId : null;
    if (entry.kind === "message") {
      if (entry.planId !== undefined || typeof entry.text !== "string") return null;
      waiting = true;
      before = turn;
      asked = typeof entry.seq === "number" ? entry.seq : null;
      text = "";
      const names = Array.isArray(entry.references) ? entry.references.flatMap((item) => isRecord(item) && typeof item.title === "string" ? [{ id: "", label: item.title }] : []) : [];
      return { kind: "said", text: referencePlainText(entry.text, names) };
    }
    if (entry.kind === "text" && entry.launched === true && typeof entry.text === "string") return { kind: "launched", text: entry.text };
    // 합친 답은 물은 말의 답이 끝난 뒤에 온다. 사람이 새로 말하지 않았어도 알린다.
    if (entry.kind === "text" && isRecord(entry.answer) && typeof entry.text === "string" && entry.text.trim()) {
      relayed = turnId;
      const fixes = Array.isArray(entry.answer.fixes) ? entry.answer.fixes.length : 0;
      return { kind: "relayed", text: entry.text, fixes };
    }
    if (entry.kind === "clear") {
      const wasWaiting = waiting;
      waiting = false;
      return wasWaiting ? { kind: "silent" } : null;
    }
    if (entry.kind !== "result") {
      if (turnId !== null) turn = turnId;
      if (entry.reportDelegationIds !== undefined) reported = true;
      if (entry.kind === "text" && waiting && turnId !== before && entry.planId === undefined && entry.reportDelegationIds === undefined && typeof entry.text === "string") {
        text = entry.text;
      }
      return null;
    }
    const answers = waiting && (turnId === null || turnId !== before && turnId !== relayed);
    const onlyReported = reported;
    turn = null;
    reported = false;
    if (!answers) {
      // 먼저 돌던 턴이 끝났다. 다음 턴부터가 이 말의 답이다.
      before = null;
      return null;
    }
    if (text) {
      waiting = false;
      const reply = text;
      text = "";
      return { kind: "replied", text: reply };
    }
    // 보고만 전한 턴이면 답은 다음 턴에 온다.
    if (entry.outcome === "ok" && onlyReported) return null;
    // 다시 보낼 말은 아직 답을 기다린다.
    if (isRecord(entry.undelivered) && entry.undelivered.retrying === true) return null;
    waiting = false;
    return { kind: "silent" };
  };
}
