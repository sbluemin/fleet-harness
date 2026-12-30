import { useContext } from "react";
import { MobileAskContext } from "./mobile-ask-context.js";
import type { ConsoleLocale } from "@fleet-console/i18n";
import type { AskCardEntry } from "../../../../shared/conversation/ask-card.js";
import { StreamedMarkdown } from "../../streamed-markdown.js";
import type { DispatchExchange } from "./dispatch-flow-model.js";
import "./ask-card.css";

export function AskCardBody({ exchange, language, answerLabel }: {
  readonly exchange: Extract<DispatchExchange, { kind: "ask" }>;
  readonly language: ConsoleLocale | undefined;
  readonly answerLabel: string;
}) {
  const ask: AskCardEntry | null = exchange.askEntry;
  const reply: AskCardEntry | null = exchange.answerEntry;
  const mobile = useContext(MobileAskContext);
  const id = ask?.correlationId ?? reply?.correlationId;
  const body = ask?.askBody;
  const answers = reply?.askAnswers;
  // 페이지 경계에서는 답만 올 수 있다. 질문 순서·내용이 다르면 양쪽 기록을 모두 남긴다.
  const paired = body && answers && body.questions.length === answers.length
    && body.questions.every(({ question }, index) => question === answers[index]?.question);
  const markdown = (text: string) => (
    <StreamedMarkdown text={text} streaming={false} className="group-chat-md markdown-body" language={language} />
  );
  function item(index: number, question: string, options?: string, answer?: string) {
    const numbered = (answer === undefined || paired) && body && body.questions.length > 1;
    return (
      <div className="dispatch-ask-item" key={index}>
        {numbered && <span className="dispatch-ask-number">{index + 1}.</span>}
        <div className="dispatch-ask-question">{markdown(question)}</div>
        {options && <div className="dispatch-ask-options">{markdown(options)}</div>}
        {answer !== undefined && (
          <div className="dispatch-ask-answer"><span aria-hidden="true">→</span>{markdown(answer)}</div>
        )}
      </div>
    );
  }

  return (
    <div data-person-only="" className="dispatch-ask-body">
      {body ? (
        <>
          {body.reason && <div className="dispatch-ask-reason">{markdown(body.reason)}</div>}
          {!paired && body.questions.map(({ question, options }, index) => item(index, question, options))}
        </>
      ) : exchange.askText && markdown(exchange.askText)}
      {exchange.answerText && (
        <div className="dispatch-ask-answers">
          <span className="dispatch-ask-label">{answerLabel}</span>
          {answers?.length ? answers.map(({ question, answer }, index) =>
            item(index, question, paired ? body.questions[index]?.options : undefined, answer)
          ) : markdown(exchange.answerText)}
        </div>
      )}
      {id && mobile?.action(id, answers)}
    </div>
  );
}
