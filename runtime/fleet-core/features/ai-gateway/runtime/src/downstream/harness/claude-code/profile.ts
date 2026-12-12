import type { GatewayModel } from "../../../models.js";
import type { AnthropicMessagesRequest } from "../../wire/anthropic-messages/protocol.js";
import type { GatewayHarnessProfile } from "../contract.js";

import {
  GATEWAY_TRANSIENT_ERROR_STATUS,
  claudeDecisiveRefusalHeaders,
  claudeDecisiveRefusalStatus,
  claudeRetryableUpstreamStatus,
  formatClaudeCompactReply,
  readClaudeCompactContinuation,
  readClaudeCompactRequest,
  stripClaudeCompactBlock,
  stripClaudeUsageLimitDirectives,
} from "./context.js";
import {
  GATEWAY_MODEL_ALIAS_PREFIX,
  buildAnthropicModelList,
  findClaudeGatewayModel,
} from "./discovery.js";

/** Claude Code가 claude.ai 구독으로 붙을 때 보내는 자격증명 접두. OAuth 토큰도 이 접두를 쓴다. */
const ANTHROPIC_CREDENTIAL_PREFIX = "sk-ant-";
/** `models.ts`의 카탈로그 예약 구분자(`<provider>--<model>`). */
const GATEWAY_SCOPED_MODEL_SEPARATOR = "--";

function isScopedGatewayModelId(id: string): boolean {
  const separator = id.indexOf(GATEWAY_SCOPED_MODEL_SEPARATOR);
  return separator > 0 && separator + GATEWAY_SCOPED_MODEL_SEPARATOR.length < id.length;
}

/**
 * Claude Code as a gateway client.
 *
 * Every field here was an inline assumption in `router.ts` before a second harness
 * existed. Nothing about the behaviour changed when it moved: this profile is the
 * gateway's current serving contract, written down where the next client can state a
 * different answer beside it instead of adding a branch to the router.
 */
export const claudeCodeHarnessProfile: GatewayHarnessProfile = {
  id: "claude-code",
  wire: "anthropic-messages",
  // Claude Code는 base URL 뒤에 자기 경로를 붙인다. 연결 프로브는 /api/hello다.
  probePaths: ["/api/hello"],
  acceptsCredential: (credential) => credential.startsWith(ANTHROPIC_CREDENTIAL_PREFIX),
  findModel: findClaudeGatewayModel,
  // 게이트웨이 접두(`claude-gateway--`)나 예약 구분자 `--`를 쓰는 `<provider>--<model>` 형식은
  // 카탈로그에 없을 때 미등록 게이트웨이 id로 거절한다(별칭 문법 이전 저장 기본값 포함). 그 밖의
  // 접두·구분자 없는 id는 Claude Code가 자기 네이티브 모델을 부르는 표기로 보아 중계한다.
  relaysUnmatchedModel: (id) => !id.startsWith(GATEWAY_MODEL_ALIAS_PREFIX) && !isScopedGatewayModelId(id),
  buildModelList: (models: readonly GatewayModel[]) => buildAnthropicModelList(models),
  sanitizeRequest: (request: AnthropicMessagesRequest) => {
    // 하네스가 자기 Anthropic 계정의 한도 임박을 근거로 대화에 끼워 넣는 마무리 지시는 여기서 끊는다.
    // 그 지시는 이 턴을 실제로 결제하는 구독을 설명하지 않으므로, 목적지를 가리지 않고 전량 제거한다 —
    // 근거와 모양 판정은 이 폴더의 context.ts가 갖는다. 공급자별 판단이 아니므로 공급자 정책으로
    // 내려가지 않는다: 게이트웨이 대상이 없는 네이티브 Anthropic까지 덮어야 하는 유일한 다듬기다.
    const stripped = stripClaudeUsageLimitDirectives(request.messages);
    return stripped.changed ? { ...request, messages: [...stripped.messages] } : request;
  },
  compaction: {
    readRequest: (request) => (request.tools?.length ?? 0) === 0 ? readClaudeCompactRequest(request.messages) : undefined,
    readContinuation: readClaudeCompactContinuation,
    stripBlock: stripClaudeCompactBlock,
    formatReply: formatClaudeCompactReply,
    childIdentity: (headers) => headers["x-claude-code-agent-id"],
  },
  retryableStatus: claudeRetryableUpstreamStatus,
  decisiveRefusalHeaders: claudeDecisiveRefusalHeaders,
  decisiveRefusalStatus: claudeDecisiveRefusalStatus,
  transientErrorStatus: GATEWAY_TRANSIENT_ERROR_STATUS,
  asyncToolNames: [],
};

export { ANTHROPIC_CREDENTIAL_PREFIX };
