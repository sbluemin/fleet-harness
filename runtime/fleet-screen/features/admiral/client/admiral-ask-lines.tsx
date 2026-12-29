import { useCallback, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import type { AdmiralAnswer, AdmiralAnswerFix } from "@fleet-console/protocol/features/admiral/shared/contracts";
import { commodoreAvatarKey } from "@fleet-console/protocol/features/commodore/shared/avatars";
import { CommodoreAvatar } from "../../commodore/client/commodore-avatar.js";
import { useAvatarAccent } from "../../commodore/client/avatars/avatar-accent.js";
import type { AdmiralAskLine } from "./admiral-answers.js";
import { ADMIRAL_CONNECTION_CHANGED, retryAdmiralQuestion, setAdmiralError } from "./admiral-state.js";
import { getAdmiralT, type AdmiralLanguage } from "./i18n.js";

/** 접어 둔 첫 답을 펴거나 다시 접는 단추. */
export interface EarlierReplyToggle {
  readonly open: boolean;
  readonly toggle: () => void;
}

export function AdmiralRetryButton({ questionId, language }: { readonly questionId: string; readonly language: AdmiralLanguage }) {
  const t = getAdmiralT(language);
  const [busy, setBusy] = useState(false);
  const retry = async () => {
    setBusy(true);
    const res = await retryAdmiralQuestion(questionId);
    if (!res.ok && res.error !== ADMIRAL_CONNECTION_CHANGED) setAdmiralError(t("admiral.ask.retryFailed"));
    setBusy(false);
  };
  return <button type="button" className="admiral-ask-side is-retry" disabled={busy} onClick={() => void retry()}>{t("admiral.ask.retry")}</button>;
}

function AskLine({ line, earlier, retry, onOpen, language }: {
  readonly line: AdmiralAskLine;
  readonly earlier: EarlierReplyToggle | undefined;
  readonly retry: boolean;
  readonly onOpen: (seq: number) => void;
  readonly language: AdmiralLanguage;
}) {
  const t = getAdmiralT(language);
  const accent = useAvatarAccent(commodoreAvatarKey(line.commodoreId));
  const [expanded, setExpanded] = useState(false);
  const target = line.state === "answered" ? line.answerSeq : undefined;
  return (
    <div className="admiral-ask" data-state={line.state} style={accent}>
      <CommodoreAvatar commodoreId={line.commodoreId} state="idle" size={18} label="" decorative />
      <button
        type="button"
        className="admiral-ask-main"
        title={line.question}
        aria-expanded={target === undefined ? expanded : undefined}
        onClick={() => target === undefined ? setExpanded(!expanded) : onOpen(target)}
      >
        <strong>{t(`admiral.ask.${line.state}`, { name: line.alias })}{target === undefined ? null : <span aria-hidden="true">{"\u00a0↓"}</span>}</strong>
        <span>{line.joined ? t("admiral.ask.joined", { question: line.question }) : line.question}</span>
      </button>
      {retry && line.state === "failed" ? <AdmiralRetryButton questionId={line.questionId} language={language} /> : null}
      {earlier ? (
        <button type="button" className="admiral-ask-side" aria-expanded={earlier.open} aria-label={t(earlier.open ? "admiral.ask.hideFirst" : "admiral.ask.showFirst")} onClick={earlier.toggle}>
          {t("admiral.ask.first")}
          <svg viewBox="0 0 12 12" aria-hidden="true"><path d="M2.6 4.4 6 7.8l3.4-3.4" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" /></svg>
        </button>
      ) : null}
    </div>
  );
}

/** 물어본 자리에 남는 줄. 누구에게 무엇을 물었고 답이 왔는지가 여기서 끝난다. */
export function AdmiralAskLines({ lines, earlier, retry = false, onOpen, language }: {
  readonly lines: readonly AdmiralAskLine[];
  readonly earlier?: EarlierReplyToggle | undefined;
  readonly retry?: boolean;
  readonly onOpen: (seq: number) => void;
  readonly language: AdmiralLanguage;
}) {
  return (
    <div className="admiral-asks">
      {lines.map((line, index) => (
        <AskLine key={line.questionId} line={line} earlier={index === lines.length - 1 ? earlier : undefined} retry={retry} onOpen={onOpen} language={language} />
      ))}
    </div>
  );
}

/** 합친 답이 풀어 주는 사람의 말. 누르면 그 말로 간다. */
export function AdmiralAnswerQuotes({ asked, onOpen }: { readonly asked: AdmiralAnswer["asked"]; readonly onOpen: (seq: number) => void }) {
  return (
    <div className="admiral-answer-quotes">
      {asked.map(({ seq, text }) => (
        <button key={seq} type="button" title={text} onClick={() => onOpen(seq)}><span aria-hidden="true">↳</span><span>{text}</span></button>
      ))}
    </div>
  );
}

export function AdmiralAnswerFixes({ fixes, language }: { readonly fixes: readonly AdmiralAnswerFix[]; readonly language: AdmiralLanguage }) {
  const t = getAdmiralT(language);
  return (
    <div className="admiral-answer-fixes" role="group" aria-label={t("admiral.ask.fixed")}>
      {fixes.map((fix) => <p key={fix.before}><s>{fix.before}</s><span>{fix.after}</span></p>)}
    </div>
  );
}

/**
 * 합친 답이 온 첫 답을 접는다. 보던 글은 화면을 벗어난 뒤에 접고, 벗어나 있거나 처음부터 답이 와 있던 글은 바로 접는다.
 * 사람이 펴 둔 글은 다시 접을 때까지 둔다. `texts`는 지금 불러온 글 전부다.
 */
export function useEarlierReplies(root: RefObject<HTMLElement | null>, replaced: readonly number[], texts: readonly number[]) {
  const known = useRef<ReadonlySet<number>>(new Set());
  const [folded, setFolded] = useState<ReadonlySet<number>>(new Set());
  const [opened, setOpened] = useState<ReadonlySet<number>>(new Set());
  const key = replaced.join();
  useLayoutEffect(() => {
    const before = known.current;
    const waiting = replaced.filter((seq) => !folded.has(seq) && !opened.has(seq));
    if (!waiting.length) return undefined;
    const log = root.current?.querySelector<HTMLElement>(".group-chat-log");
    const box = log?.getBoundingClientRect();
    const onScreen = (row: Element) => {
      const at = row.getBoundingClientRect();
      return !!box && at.height > 0 && at.bottom > box.top && at.top < box.bottom;
    };
    const rows = new Map(waiting.flatMap((seq) => {
      const row = log?.querySelector(`[data-entry-id="a${seq}"]`);
      return row && before.has(seq) && onScreen(row) ? [[row, seq] as const] : [];
    }));
    const kept = new Set(rows.values());
    const gone = waiting.filter((seq) => !kept.has(seq));
    if (gone.length) setFolded((current) => new Set([...current, ...gone]));
    if (!rows.size || typeof IntersectionObserver === "undefined") return undefined;
    const observer = new IntersectionObserver((changes) => {
      const left = changes.flatMap((change) => change.isIntersecting ? [] : [rows.get(change.target)!]);
      if (left.length) setFolded((current) => new Set([...current, ...left]));
    }, { root: log ?? null });
    for (const row of rows.keys()) observer.observe(row);
    return () => observer.disconnect();
    // 글의 번호가 같으면 다시 살피지 않는다.
  }, [key, folded, opened, root]);
  // 답이 온 그리기에서는 바로 앞 그리기에 있던 글을 봐야 하므로 뒤에 적는다.
  useLayoutEffect(() => { known.current = new Set(texts); }, [texts]);
  const toggle = useCallback((seqs: readonly number[]) => {
    const open = seqs.some((seq) => !opened.has(seq));
    setOpened((current) => new Set(open ? [...current, ...seqs] : [...current].filter((seq) => !seqs.includes(seq))));
    setFolded((current) => new Set(open ? [...current].filter((seq) => !seqs.includes(seq)) : [...current, ...seqs]));
  }, [opened]);
  return useMemo(() => ({ folded, opened, toggle }), [folded, opened, toggle]);
}
