import { COMMAND_TRUST_IS_PERSON_ONLY } from "@fleet-console/protocol/features/console-use/shared/contract";

/** 플러그인과 로컬 MCP 서버의 명령을 믿는 단추. 사람만 누르는지는 계약의 한 값이 정한다. */
export const commandTrust: { readonly "data-person-only"?: "" } = COMMAND_TRUST_IS_PERSON_ONLY ? { "data-person-only": "" } : {};
