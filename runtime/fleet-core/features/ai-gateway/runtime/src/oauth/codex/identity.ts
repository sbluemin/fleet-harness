import { createHash } from "node:crypto";

import { jwtPayload, oauthRecord } from "../device-code.js";

export const CODEX_JWT_AUTH_CLAIM = "https://api.openai.com/auth";
export const CODEX_JWT_PROFILE_CLAIM = "https://api.openai.com/profile";

/** Console-local 표시용 정제 메타데이터. 이메일은 표시 전용이며 식별·중복·구분값 시드에 쓰지 않는다. */
export interface StoredCodexDisplay {
  readonly email?: string;
  readonly workspace?: string;
}

/**
 * 동일 구독 풀 안에서 사람 구분용 비가역 해시(신뢰할 개인 식별자만).
 * 이메일 해시는 포함하지 않는다.
 */
export interface StoredPersonFingerprint {
  readonly userId?: string;
  readonly sub?: string;
}

export interface CodexAccountIdentity {
  readonly accountId: string;
  readonly person?: StoredPersonFingerprint;
}

export interface ExtractedCodexClaims {
  readonly display?: StoredCodexDisplay;
  readonly person?: StoredPersonFingerprint;
}

const SHORT_TAG_ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
const SHORT_TAG_PATTERN = /^[2-9A-HJ-NP-Z]{4}$/u;
const SHA256_HEX_PATTERN = /^[0-9a-f]{64}$/u;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const PREFIXED_ID_PATTERN = /^(?:org|acct|account|ws|workspace|user|usr|sub|sess|sk|proj|auth0|google-oauth2|chatgpt)[-_|:][A-Za-z0-9_|-]+$/iu;
const JWT_LIKE_PATTERN = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/u;
const HEX_TOKEN_PATTERN = /^[0-9a-f]{12,}$/iu;
const OPAQUE_TOKEN_PATTERN = /^[A-Za-z0-9_-]{20,}$/u;
// eslint-disable-next-line no-control-regex
const CONTROL_CHAR_PATTERN = /[\u0000-\u001f\u007f]/u;
// eslint-disable-next-line no-control-regex
const UNSAFE_EMAIL_CHAR_PATTERN = /[\s\u0000-\u001f\u007f<>"'`\\]/u;
const EMAIL_DOMAIN_PATTERN = /^[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/u;

function nonEmptyTrimmed(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function hashClaim(kind: "userId" | "sub", value: string): string {
  return createHash("sha256").update(`codex-person:v1\0${kind}\0${value}`).digest("hex");
}

export function isSha256Hex(value: unknown): value is string {
  return typeof value === "string" && SHA256_HEX_PATTERN.test(value);
}

/** 정제된 표시용 이메일만 남긴다. 구독 ID·토큰·제어문자·공백이 섞인 값은 버린다. */
export function sanitizeCodexEmail(value: unknown, accountId: string): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (trimmed.length < 3 || trimmed.length > 254) return undefined;
  if (UNSAFE_EMAIL_CHAR_PATTERN.test(trimmed)) return undefined;
  if (/^bearer /i.test(trimmed) || trimmed.includes("://")) return undefined;
  if (trimmed.toLowerCase() === accountId.trim().toLowerCase()) return undefined;
  const at = trimmed.indexOf("@");
  if (at <= 0 || at !== trimmed.lastIndexOf("@") || at > 64) return undefined;
  const domain = trimmed.slice(at + 1);
  if (!EMAIL_DOMAIN_PATTERN.test(domain)) return undefined;
  const tld = domain.slice(domain.lastIndexOf(".") + 1);
  if (tld.length < 2) return undefined;
  return trimmed;
}

/**
 * 확인된 워크스페이스 이름만 남긴다. 구독 ID(`chatgpt_account_id`), UUID, `org-`/`acct-` 같은
 * 내부 식별자, 토큰·이메일 형태는 공간명으로 취급하지 않고 버린다.
 */
export function sanitizeCodexWorkspace(
  value: unknown,
  accountId: string,
  email?: string,
): string | undefined {
  if (typeof value !== "string") return undefined;
  if (CONTROL_CHAR_PATTERN.test(value)) return undefined;
  const normalized = value.replace(/\s+/gu, " ").trim();
  if (normalized.length === 0 || normalized.length > 40) return undefined;
  if (/^bearer /i.test(normalized) || normalized.includes("://") || normalized.includes("@")) return undefined;
  const lower = normalized.toLowerCase();
  if (lower === accountId.trim().toLowerCase()) return undefined;
  if (email !== undefined && lower === email.trim().toLowerCase()) return undefined;
  if (
    UUID_PATTERN.test(normalized)
    || PREFIXED_ID_PATTERN.test(normalized)
    || JWT_LIKE_PATTERN.test(normalized)
    || HEX_TOKEN_PATTERN.test(normalized)
    || OPAQUE_TOKEN_PATTERN.test(normalized)
  ) {
    return undefined;
  }
  return normalized;
}

/**
 * 확인된 공간명만 꺼낸다. 플랜 이름(`chatgpt_plan_type`)이나 `accountId`와 일치하지 않는
 * 기본 조직(`is_default`)은 워크스페이스 이름으로 추정하지 않는다.
 */
function workspaceFromAuthClaim(
  authClaim: Record<string, unknown> | undefined,
  accountId: string,
  email: string | undefined,
): string | undefined {
  if (!authClaim) return undefined;
  for (const field of ["workspace_name", "workspace_title", "organization_name", "org_title"] as const) {
    const direct = sanitizeCodexWorkspace(authClaim[field], accountId, email);
    if (direct !== undefined) return direct;
  }
  if (Array.isArray(authClaim.organizations)) {
    for (const item of authClaim.organizations) {
      const org = oauthRecord(item);
      if (!org) continue;
      if (
        org.chatgpt_account_id !== accountId
        && org.account_id !== accountId
        && org.workspace_id !== accountId
        && org.id !== accountId
      ) {
        continue;
      }
      const label = sanitizeCodexWorkspace(org.title, accountId, email)
        ?? sanitizeCodexWorkspace(org.name, accountId, email);
      if (label !== undefined) return label;
    }
  }
  return undefined;
}

/**
 * OAuth `access_token`과 선택 `id_token`에서 정제된 표시 정보와 신뢰할 개인 식별 해시만 꺼낸다.
 * 서명 검증은 하지 않으며, 원문 클레임·`id_token`·이메일 해시는 식별자로 남기지 않는다.
 */
export function extractCodexClaims(input: {
  readonly accessToken: string;
  readonly idToken?: string;
  readonly accountId: string;
}): ExtractedCodexClaims {
  const accessPayload = jwtPayload(input.accessToken);
  const idPayload = input.idToken ? jwtPayload(input.idToken) : undefined;
  const accessAuth = oauthRecord(accessPayload?.[CODEX_JWT_AUTH_CLAIM]);
  const idAuth = oauthRecord(idPayload?.[CODEX_JWT_AUTH_CLAIM]);
  const accessProfile = oauthRecord(accessPayload?.[CODEX_JWT_PROFILE_CLAIM]);
  const idProfile = oauthRecord(idPayload?.[CODEX_JWT_PROFILE_CLAIM]);

  const email = sanitizeCodexEmail(idPayload?.email, input.accountId)
    ?? sanitizeCodexEmail(accessProfile?.email, input.accountId)
    ?? sanitizeCodexEmail(idProfile?.email, input.accountId)
    ?? sanitizeCodexEmail(accessPayload?.email, input.accountId);

  const workspace = workspaceFromAuthClaim(accessAuth, input.accountId, email)
    ?? workspaceFromAuthClaim(idAuth, input.accountId, email);

  const rawUserId = nonEmptyTrimmed(accessAuth?.chatgpt_user_id)
    ?? nonEmptyTrimmed(idAuth?.chatgpt_user_id)
    ?? nonEmptyTrimmed(accessAuth?.user_id)
    ?? nonEmptyTrimmed(idAuth?.user_id);
  const rawSub = nonEmptyTrimmed(idPayload?.sub) ?? nonEmptyTrimmed(accessPayload?.sub);

  const person: StoredPersonFingerprint | undefined = rawUserId !== undefined || rawSub !== undefined
    ? {
        ...(rawUserId !== undefined ? { userId: hashClaim("userId", rawUserId) } : {}),
        ...(rawSub !== undefined ? { sub: hashClaim("sub", rawSub) } : {}),
      }
    : undefined;

  const display: StoredCodexDisplay | undefined = email !== undefined || workspace !== undefined
    ? {
        ...(email !== undefined ? { email } : {}),
        ...(workspace !== undefined ? { workspace } : {}),
      }
    : undefined;

  return {
    ...(display !== undefined ? { display } : {}),
    ...(person !== undefined ? { person } : {}),
  };
}

export function sanitizeStoredDisplay(value: unknown, accountId: string): StoredCodexDisplay | undefined {
  const record = oauthRecord(value);
  if (!record) return undefined;
  const email = sanitizeCodexEmail(record.email, accountId);
  const workspace = sanitizeCodexWorkspace(record.workspace, accountId, email);
  if (email === undefined && workspace === undefined) return undefined;
  return {
    ...(email !== undefined ? { email } : {}),
    ...(workspace !== undefined ? { workspace } : {}),
  };
}

export function sanitizeStoredPerson(value: unknown): StoredPersonFingerprint | undefined {
  const record = oauthRecord(value);
  if (!record) return undefined;
  const userId = isSha256Hex(record.userId) ? record.userId : undefined;
  const sub = isSha256Hex(record.sub) ? record.sub : undefined;
  if (userId === undefined && sub === undefined) return undefined;
  return {
    ...(userId !== undefined ? { userId } : {}),
    ...(sub !== undefined ? { sub } : {}),
  };
}

export function mergeCodexDisplay(
  previous: StoredCodexDisplay | undefined,
  next: StoredCodexDisplay | undefined,
  accountId: string,
): StoredCodexDisplay | undefined {
  const email = sanitizeCodexEmail(next?.email ?? previous?.email, accountId);
  const workspace = sanitizeCodexWorkspace(next?.workspace ?? previous?.workspace, accountId, email);
  if (email === undefined && workspace === undefined) return undefined;
  return {
    ...(email !== undefined ? { email } : {}),
    ...(workspace !== undefined ? { workspace } : {}),
  };
}

export function mergePersonFingerprint(
  previous: StoredPersonFingerprint | undefined,
  next: StoredPersonFingerprint | undefined,
): StoredPersonFingerprint | undefined {
  const userId = next?.userId ?? previous?.userId;
  const sub = next?.sub ?? previous?.sub;
  if (userId === undefined && sub === undefined) return undefined;
  return {
    ...(userId !== undefined ? { userId } : {}),
    ...(sub !== undefined ? { sub } : {}),
  };
}

/**
 * 같은 사람 + 같은 구독 공간(`accountId`)이면 중복이다.
 * 같은 구독 공간에서 신뢰할 개인 식별(`userId`·`sub`)을 양쪽 모두 대조할 수 없으면 보수적으로 중복 거부한다.
 * 이메일은 표시 전용이며 사람 판정에 쓰지 않는다.
 */
export function isDuplicateCodexAccount(a: CodexAccountIdentity, b: CodexAccountIdentity): boolean {
  if (a.accountId !== b.accountId) return false;
  let compared = false;
  if (a.person?.userId !== undefined && b.person?.userId !== undefined) {
    if (a.person.userId === b.person.userId) return true;
    compared = true;
  }
  if (a.person?.sub !== undefined && b.person?.sub !== undefined) {
    if (a.person.sub === b.person.sub) return true;
    compared = true;
  }
  return !compared;
}

/**
 * 재인증 대상 일치 판정: 같은 구독 공간이어야 하며, 양쪽 모두 신뢰할 개인 식별(`userId`·`sub`)을
 * 대조해 일치함을 증명해야 한다. 대조 불가나 불일치는 잘못된 교체를 막기 위해 거부한다.
 */
export function matchesCodexReauthTarget(candidate: CodexAccountIdentity, target: CodexAccountIdentity): boolean {
  if (candidate.accountId !== target.accountId) return false;
  let compared = false;
  if (candidate.person?.userId !== undefined && target.person?.userId !== undefined) {
    if (candidate.person.userId !== target.person.userId) return false;
    compared = true;
  }
  if (candidate.person?.sub !== undefined && target.person?.sub !== undefined) {
    if (candidate.person.sub !== target.person.sub) return false;
    compared = true;
  }
  return compared;
}

export function isValidShortTag(value: unknown): value is string {
  return typeof value === "string" && SHORT_TAG_PATTERN.test(value);
}

export function deriveShortTag(seed: string, attempt = 0): string {
  const digest = createHash("sha256").update(`codex-short-tag:v1\0${seed}\0${attempt}`).digest();
  let tag = "";
  for (let index = 0; index < 4; index += 1) {
    tag += SHORT_TAG_ALPHABET[digest[index]! & 31]!;
  }
  return tag;
}

export function allocateShortTag(seed: string, used: ReadonlySet<string>): string {
  for (let attempt = 0; attempt < 1_024; attempt += 1) {
    const candidate = deriveShortTag(seed, attempt);
    if (!used.has(candidate)) return candidate;
  }
  return deriveShortTag(`${seed}\0fallback`, used.size);
}
