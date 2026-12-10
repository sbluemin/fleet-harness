import { promises as fs } from "node:fs";

import type { AgentSession, CapturedAgentSession } from "./types.js";

export type CapturedProviderSession = CapturedAgentSession | {
  readonly harness: "codex";
  readonly id: string;
  readonly transcriptPath?: string;
  readonly source?: string;
  readonly capturedAt: string;
};

export function readAgentSession(payload: Record<string, unknown> | null | undefined): AgentSession | undefined {
  const value = payload?.session;
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const candidate = value as Record<string, unknown>;
  if (candidate.harness !== "claude-code") return undefined;
  return {
    harness: "claude-code",
    ...(readString(candidate.model) ? { model: readString(candidate.model)! } : {}),
    ...(readString(candidate.effort) ? { effort: readString(candidate.effort)! } : {}),
    ...(readString(candidate.sessionName) ? { sessionName: readString(candidate.sessionName)! } : {}),
    ...(typeof candidate.disableAutoMemory === "boolean" ? { disableAutoMemory: candidate.disableAutoMemory } : {}),
    ...(readModelSpeed(candidate.modelSpeed) ? { modelSpeed: readModelSpeed(candidate.modelSpeed)! } : {}),
    ...(readString(candidate.id) ? { id: readString(candidate.id)! } : {}),
    ...(candidate.runtime === "antigravity" ? { runtime: "antigravity" as const } : {}),
    ...(readString(candidate.transcriptPath) ? { transcriptPath: readString(candidate.transcriptPath)! } : {}),
    ...(candidate.defaultClaudeProfile === true && candidate.source === "chat-mode" && candidate.runtime === undefined
      && readString(candidate.id) && readString(candidate.transcriptPath) ? { defaultClaudeProfile: true as const } : {}),
    ...(readString(candidate.source) ? { source: readString(candidate.source)! } : {}),
    ...(readString(candidate.capturedAt) ? { capturedAt: readString(candidate.capturedAt)! } : {}),
    ...(Array.isArray(candidate.previousSessions) ? { previousSessions: candidate.previousSessions.filter(isCapturedSession).map(normalizeCapturedSession) } : {}),
  };
}

function isCapturedSession(value: unknown): value is CapturedAgentSession {
  if (!value || typeof value !== "object") return false;
  const s = value as Record<string, unknown>;
  const harnessValid = s.harness === undefined || s.harness === "claude-code";
  return harnessValid && typeof s.id === "string" && typeof s.capturedAt === "string";
}

function normalizeCapturedSession(item: CapturedAgentSession): CapturedAgentSession {
  return {
    ...item,
    harness: "claude-code",
  };
}

export function readProviderSession(payload: Record<string, unknown> | null | undefined): CapturedAgentSession | undefined {
  const session = readAgentSession(payload);
  if (!session?.id || !session.capturedAt) return undefined;
  return { ...session, id: session.id, capturedAt: session.capturedAt };
}

export function readCapturedProviderSession(value: unknown): CapturedProviderSession | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const candidate = value as Record<string, unknown>;
  if (candidate.harness === "claude-code") return readProviderSession({ session: value });
  if (candidate.harness !== "codex") return undefined;
  const id = readString(candidate.id);
  const capturedAt = readString(candidate.capturedAt);
  if (!id || !capturedAt) return undefined;
  return {
    harness: "codex",
    id,
    capturedAt,
    ...(readString(candidate.transcriptPath) ? { transcriptPath: readString(candidate.transcriptPath)! } : {}),
    ...(readString(candidate.source) ? { source: readString(candidate.source)! } : {}),
  };
}

export function mergeCapturedAgentSession(
  payload: Record<string, unknown> | null | undefined,
  captured: Pick<CapturedAgentSession, "id" | "capturedAt" | "transcriptPath" | "source" | "runtime">,
): CapturedAgentSession {
  const existing = readAgentSession(payload);
  return {
    harness: "claude-code",
    ...(existing?.model ? { model: existing.model } : {}),
    ...(existing?.effort ? { effort: existing.effort } : {}),
    ...(existing?.sessionName ? { sessionName: existing.sessionName } : {}),
    ...(existing?.disableAutoMemory !== undefined ? { disableAutoMemory: existing.disableAutoMemory } : {}),
    ...(existing?.modelSpeed ? { modelSpeed: existing.modelSpeed } : {}),
    id: captured.id,
    ...(captured.runtime ? { runtime: captured.runtime } : {}),
    ...(captured.transcriptPath ? { transcriptPath: captured.transcriptPath } : {}),
    // Metadata refreshes may keep existing proof for the exact same binding. An incoming
    // capture cannot create it or transfer it to a different path, provider, or session.
    ...(existing?.defaultClaudeProfile && !captured.runtime && captured.source === "chat-mode"
      && existing.id === captured.id && existing.transcriptPath === captured.transcriptPath ? { defaultClaudeProfile: true as const } : {}),
    ...(captured.source ? { source: captured.source } : {}),
    capturedAt: captured.capturedAt,
    ...(existing?.previousSessions ? { previousSessions: existing.previousSessions } : {}),
  };
}

function readModelSpeed(value: unknown): { readonly model: string; readonly speed: "standard" | "fast" | "ultrafast" } | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const { model, speed, fast } = value as Record<string, unknown>;
  if (!readString(model)) return undefined;
  // 옛 저장값은 Fast 불리언이다 — `fast: true`는 Fast, `false`는 일반.
  if (speed === "standard" || speed === "fast" || speed === "ultrafast") return { model: model as string, speed };
  if (typeof fast === "boolean") return { model: model as string, speed: fast ? "fast" : "standard" };
  return undefined;
}

function readString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

// 이전에는 SessionStart 시점의 임시 세션 ID와 실제 대화 트랜스크립트 ID가 어긋날 수 있어
// 같은 디렉터리의 .jsonl을 생성 시각으로 폴백 채택했다. 현재는 --session-id 고정과
// UserPromptSubmit 캡처로 정확한 경로가 보장되므로, 저장된 경로 자체가 존재할 때만 반환한다.
// 파일이 사라졌을 때 같은 폴더의 다른 목표·세션 기록을 대신 집지 않기 위해 폴백을 두지 않는다.
export async function resolveTranscriptPath(capturePath: string): Promise<string | null> {
  return (await transcriptFileExists(capturePath)) ? capturePath : null;
}

async function transcriptFileExists(filePath: string): Promise<boolean> {
  const stat = await fs.stat(filePath).catch(() => null);
  return stat?.isFile() ?? false;
}
