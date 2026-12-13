import { useEffect, useRef, useState } from "react";
import {
  CHAT_FILE_SUGGEST_PATH,
  MAX_CHAT_FILE_SUGGEST_QUERY,
  type ChatFileSuggestResponse,
  type ChatFileSuggestion,
} from "@fleet-console/protocol/features/workspace/shared/chat-file";
import { useOptionalActiveServerStore } from "../../../../core/client/src/runtime/screen-context.js";
import { getActiveServer } from "../../../../core/client/src/runtime/server-bucket.js";

export type ChatFileSuggestTarget =
  | { readonly commodoreId: string; readonly theaterId?: string }
  | { readonly objectiveId: string };

export interface ChatFileSuggestState {
  readonly available: boolean;
  readonly files: readonly ChatFileSuggestion[];
  readonly loading: boolean;
}

const EMPTY_SUGGEST: ChatFileSuggestState = { available: false, files: [], loading: false };
const QUERY_DEBOUNCE_MS = 120;

function targetKey(target: ChatFileSuggestTarget | null): string {
  if (!target) return "";
  if ("objectiveId" in target) return `obj:${target.objectiveId}`;
  return `comm:${target.commodoreId}:${target.theaterId ?? ""}`;
}

function isValidSuggestion(value: unknown): value is ChatFileSuggestion {
  if (!value || typeof value !== "object") return false;
  const rec = value as Record<string, unknown>;
  return (
    typeof rec.path === "string"
    && rec.path.length > 0
    && typeof rec.name === "string"
    && rec.name.length > 0
    && typeof rec.dir === "string"
    && typeof rec.ext === "string"
  );
}

/**
 * 작전 구역 / 목표 파일 자동완성 훅 — `POST /api/v1/theaters/chat-file-suggest`.
 *
 * - `enabled === false` 이거나 `target === null` 이면(예: 태스크포스) 절대 호출하지 않는다.
 * - 서버가 `available !== true` 를 돌려주거나 오류가 나면 파일 섹션을 숨긴다(`available: false`).
 * - 서버 전환·닫힘 시 진행 중 요청을 중단하고 결과를 버려 교차 오염을 막는다.
 */
export function useChatFileSuggestions(options: {
  readonly enabled: boolean;
  readonly target: ChatFileSuggestTarget | null;
  readonly query: string;
}): ChatFileSuggestState {
  const { enabled, target, query } = options;
  const activeServer = useOptionalActiveServerStore();
  const [state, setState] = useState<ChatFileSuggestState>(EMPTY_SUGGEST);
  const key = targetKey(target);
  const targetRef = useRef(target);
  targetRef.current = target;

  useEffect(() => {
    if (!enabled || !key) {
      setState(EMPTY_SUGGEST);
      return;
    }
    const server = activeServer ?? getActiveServer();
    if (!server) {
      setState(EMPTY_SUGGEST);
      return;
    }
    const trimmed = query.trim().slice(0, MAX_CHAT_FILE_SUGGEST_QUERY);
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout> | null = null;

    const run = () => {
      const currentTarget = targetRef.current;
      if (!currentTarget) return;
      setState((prev) => ({ ...prev, loading: true }));
      void server.request(CHAT_FILE_SUGGEST_PATH, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...currentTarget, query: trimmed }),
        signal: abort.signal,
      }).then(async (response) => {
        if (abort.signal.aborted || server !== (activeServer ?? getActiveServer())) return;
        if (!response.ok) {
          setState(EMPTY_SUGGEST);
          return;
        }
        const payload = await response.json().catch(() => null) as ChatFileSuggestResponse | null;
        if (abort.signal.aborted || server !== (activeServer ?? getActiveServer())) return;
        if (!payload || payload.available !== true || !Array.isArray(payload.files)) {
          setState(EMPTY_SUGGEST);
          return;
        }
        const files = payload.files.filter(isValidSuggestion);
        setState({ available: true, files, loading: false });
      }).catch(() => {
        if (!abort.signal.aborted) setState(EMPTY_SUGGEST);
      });
    };

    if (trimmed.length === 0) {
      run();
    } else {
      timer = setTimeout(run, QUERY_DEBOUNCE_MS);
    }

    return () => {
      if (timer !== null) clearTimeout(timer);
      abort.abort();
    };
  }, [enabled, key, query, activeServer]);

  return state;
}
