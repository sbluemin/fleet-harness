import { useId, useState } from "react";
import { COMMODORE_ADMIRAL_STEPS } from "@fleet-console/protocol/features/commodore/shared/admiral-exchange";
import { previewPlainText } from "@fleet-console/protocol/features/commodore/shared/last-message";
import { AdmiralAvatar } from "../../admiral/client/admiral-avatar.js";
import { ChatDispatchAttachments } from "../../execution/client/agent/chat/chat-dispatch-attachments.js";
import { StreamedMarkdown } from "../../execution/client/agent/streamed-markdown.js";
import type { AdmiralExchange } from "./commodore-admiral.js";
import { failureWord } from "./commodore-chat.js";
import type { getT } from "./i18n/index.js";
import "./commodore-admiral.css";

type T = ReturnType<typeof getT>;

/** 펼친 자리. 가상 목록이 줄을 거뒀다 다시 세워도 사람이 펼친 것은 펼친 채로 둔다. */
const opened = new Set<string>();

/** 맡긴 글의 첫머리. 제독은 「# 목표」처럼 머리말을 나눠 적으므로 머리말은 건너뛴다. */
const requestLine = (text: string): string => previewPlainText(text.replace(/^[ \t]{0,3}#{1,6}[ \t].*$/gmu, "")) || previewPlainText(text);

const timeWord = (at: number, language: "en" | "ko"): string => new Date(at).toLocaleTimeString(language, { hour: "2-digit", minute: "2-digit" });

function stateWord(t: T, exchange: AdmiralExchange): string | null {
  switch (exchange.state) {
    case null: return null;
    case "failed": {
      if (exchange.request?.question) return t("commodore.admiral.unanswered");
      return exchange.error || exchange.detail
        ? `${t("commodore.admiral.failed")} · ${failureWord(t, exchange.error, exchange.detail)}`
        : t("commodore.admiral.failed");
    }
    default: return t(`commodore.admiral.${exchange.state}`);
  }
}

/** 이름표. 두 이름 가운데 넓은 쪽만큼 자리를 잡아 펼쳐도 글이 옆으로 밀리지 않는다. */
function Who({ t, to = false }: { readonly t: T; readonly to?: boolean }) {
  return (
    <span className="commodore-admiral-who">
      <span>{t(to ? "commodore.admiral.to" : "commodore.admiral.from")}</span>
      <span aria-hidden="true">{t(to ? "commodore.admiral.from" : "commodore.admiral.to")}</span>
    </span>
  );
}

function State({ t, exchange }: { readonly t: T; readonly exchange: AdmiralExchange }) {
  const word = stateWord(t, exchange);
  return word ? (
    <span className="commodore-admiral-state" data-state={exchange.state}>
      {word}
      {exchange.state === "running" ? <span className="commodore-admiral-dots" aria-hidden="true"><i /><i /><i /></span> : null}
    </span>
  ) : null;
}

/** 제독과 주고받은 말 — 윗줄은 받은 말, 아랫줄은 보낸 말. 말풍선이 없어 사람과 나눈 말과 섞이지 않는다. */
export function AdmiralExchangeRow({ t, commodoreId, exchange, language }: {
  readonly t: T;
  readonly commodoreId: string;
  readonly exchange: AdmiralExchange;
  readonly language: "en" | "ko";
}) {
  const stored = `${commodoreId}\0${exchange.key}`;
  const [open, setOpen] = useState(() => opened.has(stored));
  const bodyId = useId();
  const { request, continued } = exchange;
  const reports = exchange.said.filter((item) => item.kind === "report");
  const report = reports.at(-1);
  const steps = COMMODORE_ADMIRAL_STEPS.flatMap((step) => exchange.counts[step] ? [t(`commodore.admiral.step.${step}`, { n: exchange.counts[step] })] : []);
  const showRequest = request !== undefined && (open || !continued);
  // 여러 줄로 맡긴 글은 아래에 제 모양대로 펼친다. 한 줄이면 그 자리에서 다 보인다.
  const structured = request !== undefined && /\n/u.test(request.text.trim());
  const answer = report
    ? <><Who t={t} to /><span className="commodore-admiral-answer">
        <span className="commodore-admiral-line is-report">{previewPlainText(report.text)}</span>
        {reports.length > 1 ? <span className="commodore-admiral-more">{t("commodore.admiral.reports", { n: reports.length })}</span> : null}
        {exchange.state ? <span className="commodore-admiral-more"><State t={t} exchange={exchange} /></span> : null}
      </span></>
    : exchange.state ? <>{showRequest ? <span /> : <Who t={t} to />}<State t={t} exchange={exchange} /></> : null;
  const attachments = request?.messageId ? request.attachmentIds?.map((id) => ({
    preview: { id, url: `/api/v1/commodore/attachment?${new URLSearchParams({ commodoreId, messageId: request.messageId!, attachmentId: id })}` },
  })) : undefined;
  return (
    <div className="commodore-admiral" data-open={open || undefined}>
      <button
        type="button"
        className="commodore-admiral-head"
        aria-expanded={open}
        aria-controls={open ? bodyId : undefined}
        onClick={() => {
          if (open) opened.delete(stored); else opened.add(stored);
          setOpen(!open);
        }}
      >
        <AdmiralAvatar state="idle" size={22} decorative />
        <span className="commodore-admiral-rows">
          {showRequest ? <><Who t={t} />{open && structured
            ? <time className="commodore-admiral-more" dateTime={new Date(request.at).toISOString()}>{timeWord(request.at, language)}</time>
            : <span className="commodore-admiral-line">{open ? request.text.trim() : requestLine(request.text)}</span>}</> : null}
          {open && showRequest ? null : answer}
        </span>
        <svg className="commodore-admiral-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg>
      </button>
      {open ? (
        <div id={bodyId} className="commodore-admiral-body">
          {request && structured ? <StreamedMarkdown text={request.text} streaming={false} className="commodore-admiral-text agent-chat-answer-body markdown-body group-chat-md is-aside" language={language} siteLinks /> : null}
          {attachments?.length ? <ChatDispatchAttachments attachments={attachments} language={language} hideLapsed /> : null}
          {steps.length ? <div className="commodore-admiral-steps">{steps.join(" · ")}</div> : null}
          {exchange.said.map((item, index) => (
            <div key={index}>
              {item.kind === "report" ? <div className="commodore-admiral-label">{t("commodore.admiral.to")}<time dateTime={new Date(item.at).toISOString()}>{timeWord(item.at, language)}</time></div> : null}
              <StreamedMarkdown text={item.text} streaming={false} className={`commodore-admiral-text agent-chat-answer-body markdown-body group-chat-md${item.kind === "text" ? " is-aside" : ""}`} language={language} siteLinks />
            </div>
          ))}
          <State t={t} exchange={exchange} />
        </div>
      ) : null}
    </div>
  );
}
