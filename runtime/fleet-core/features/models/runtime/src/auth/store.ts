import { createDurableJsonStore } from "@fleet-console/infra";

import type { AuthService, AuthStorageData, CreateProviderAuthServiceDeps } from "./types.js";

// 저장 키(공급자 id) 문자열은 사용자의 로그인 상태 그 자체다. 바꾸면 조용히 로그아웃되므로 이 패키지가 옮겨 다녀도
// 고정이다. 파일의 자리는 호스트가 정해 넘긴다. 기본값을 두면 넘기는 것을 잊은 호출자가 다른 자격증명 파일을 덮어쓴다.
const AUTH_LOCK_TIMEOUT_MS = 5_000;

/**
 * LLM 공급자 자격증명 저장소.
 *
 * 쓰기·읽기 안전성(0600 원자쓰기·advisory lock·symlink 방어·0700 부모)은 전부
 * core-infra의 durable JSON 원시가 소유한다. 이 모듈은 그 위에 공급자 도메인 —
 * 파일 정체성, 저장 키 네임스페이스, 항목 병합 규칙 — 만 얹는다.
 */
export function createProviderAuthService(deps: CreateProviderAuthServiceDeps): AuthService {
  const store = createDurableJsonStore<AuthStorageData>({
    filePath: deps.authPath,
    sanitize: sanitizeAuthStore,
    sensitivity: "sensitive",
    timeoutMs: deps.timeoutMs ?? AUTH_LOCK_TIMEOUT_MS,
    tempCleanupPrefix: "auth.json.",
  });
  const load = (): AuthStorageData => store.load();
  const update = (mutate: (current: AuthStorageData) => AuthStorageData | undefined): void => { store.update(mutate); };

  return {
    async deleteApiKey(providerId: string): Promise<boolean> {
      let deleted = false;
      update((data) => {
        if (!Object.prototype.hasOwnProperty.call(data, providerId)) return undefined;
        const next = { ...data };
        delete next[providerId];
        deleted = true;
        return next;
      });
      return deleted;
    },

    async getApiKey(providerId: string): Promise<string | undefined> {
      const entry = load()[providerId];
      return typeof entry?.key === "string" ? entry.key : undefined;
    },

    async getEntry(providerId: string) {
      const entry = load()[providerId];
      return entry === undefined ? undefined : structuredClone(entry);
    },

    async readDocument(): Promise<AuthStorageData> {
      return structuredClone(load());
    },

    async setEntry(providerId, entry): Promise<void> {
      const snapshot = structuredClone(entry);
      update((data) => ({ ...data, [providerId]: snapshot }));
    },

    async updateEntry(providerId, mutate): Promise<boolean> {
      let written = false;
      update((data) => {
        const current = data[providerId];
        const next = mutate(current === undefined ? undefined : structuredClone(current));
        if (next === undefined) return undefined;
        written = true;
        return { ...data, [providerId]: structuredClone(next) };
      });
      return written;
    },

    async updateDocument(mutate): Promise<boolean> {
      let written = false;
      update((data) => {
        const next = mutate(structuredClone(data));
        if (next === undefined) return undefined;
        written = true;
        return structuredClone(next);
      });
      return written;
    },

    async listProviderIds(): Promise<string[]> {
      return Object.keys(load()).sort();
    },

    async setApiKey(providerId: string, key: string): Promise<void> {
      update((data) => ({
        ...data,
        [providerId]: {
          ...(data[providerId] ?? {}),
          key,
        },
      }));
    },
  };
}

/**
 * 최상위가 객체가 아닌 문서만 버리고, 항목은 손대지 않고 그대로 통과시킨다.
 * sanitize 결과가 곧 다음 쓰기의 내용이라, 여기서 모르는 항목을 걸러 내면 한 공급자에
 * 로그인하는 것만으로 다른 공급자의 저장 항목이 사라진다. 키 모양 검증은 읽는 쪽
 * (`getApiKey`)의 몫이다.
 */
function sanitizeAuthStore(value: unknown): AuthStorageData {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return {};
  return value as AuthStorageData;
}
