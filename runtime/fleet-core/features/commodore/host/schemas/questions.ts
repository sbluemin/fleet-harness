import { z } from "zod";
import {
  MAX_DECISION_ANSWER_INPUT,
  MAX_DECISION_HEADER_INPUT,
  MAX_DECISION_LABEL,
  MAX_DECISION_OPTIONS,
  MAX_DECISION_QUESTION_INPUT,
  MAX_DECISION_QUESTIONS,
  MAX_SHORT_INPUT,
  type DecisionAnswersInput,
  type DecisionQuestionInput,
} from "@fleet-console/protocol/features/commodore/shared/contracts/questions";

const ids = z.string().min(1).max(128);

/**
 * 지휘관이 올리는 질문 — 머리말 칩, 질문 문장, 선택지는 0개(직접 쓰기만) 또는 2개 이상. 선택지가 있어도 사람은 늘 직접 쓴 답을
 * 함께 보낼 수 있다. 임무·구성원은 같은 목표의 id 다.
 */
export const decisionQuestionSchema = z.object({
  header: z.string().trim().min(1).max(MAX_DECISION_HEADER_INPUT).describe(`Very short label shown as a chip above the question (max ${MAX_DECISION_HEADER_INPUT} chars), e.g. "Scope" or "Release".`),
  text: z.string().trim().min(1).max(MAX_DECISION_QUESTION_INPUT).describe("The complete question, clear and specific."),
  options: z.array(z.object({ label: z.string().trim().min(1).max(MAX_SHORT_INPUT), description: z.string().trim().max(MAX_SHORT_INPUT).optional() }).strict()).max(MAX_DECISION_OPTIONS).refine((options) => options.length !== 1, { message: "one_option" }),
  multiSelect: z.boolean().optional(),
  missionId: ids.optional(),
  memberId: ids.optional(),
}).strict();

/** 사람이 보드에서 보내는 답 — 요청의 모든 질문에 한 번에. 직접 쓴 말은 다듬지 않고 그대로 싣는다. */
export const decisionAnswersSchema = z.object({
  requestId: ids,
  answers: z.array(z.object({ questionId: ids, selectedOptionIds: z.array(ids).max(MAX_DECISION_OPTIONS), text: z.string().max(MAX_DECISION_ANSWER_INPUT) }).strict()).min(1).max(MAX_DECISION_QUESTIONS),
}).strict();

/** 저장된 머리말 — 머리말이 없던 때의 요청·기록은 그대로 읽는다. */
export const storedDecisionHeader = z.string().min(1).max(MAX_DECISION_LABEL);

type AssertSame<SchemaOut, Protocol> = [SchemaOut] extends [Protocol]
  ? [Protocol] extends [SchemaOut] ? true : never
  : never;
const _questionSchemasMatchProtocol: readonly [
  AssertSame<z.output<typeof decisionQuestionSchema>, DecisionQuestionInput>,
  AssertSame<z.output<typeof decisionAnswersSchema>, DecisionAnswersInput>,
] = [true, true];
void _questionSchemasMatchProtocol;
