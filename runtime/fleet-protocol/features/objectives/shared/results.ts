/** 결과물 계약 — 서버 저장과 공개 DTO가 공유한다. 절대 경로와 실행 세션 식별자는 담지 않는다. */
export const RESULT_LIMITS = {
  count: 40,
  evidenceCount: 20,
  imageBytes: 10 * 1024 * 1024,
  textBytes: 1024 * 1024,
  totalEvidenceBytes: 100 * 1024 * 1024,
  /** 동영상은 항해의 봉인에만 담고 다른 증거와 따로 센다. */
  videoBytes: 50 * 1024 * 1024,
  totalVideoBytes: 300 * 1024 * 1024,
  pendingEvidence: 20,
  pendingEvidenceTtlMs: 24 * 60 * 60 * 1000,
  evidenceGcMs: 60 * 60 * 1000,
  label: 120,
  note: 300,
  url: 2048,
  sourcePath: 4096,
  prRefreshMs: 60 * 1000,
  prSettledRefreshMs: 15 * 60 * 1000,
  prTimeoutMs: 15 * 1000,
  prResponseBytes: 1024 * 1024,
  prTitle: 200,
  prConcurrency: 2,
  prBackoffMs: [60 * 1000, 2 * 60 * 1000, 5 * 60 * 1000],
} as const;

export type CompletionResultInput =
  | { kind: "pr"; label?: string | undefined; note?: string | undefined; url: string }
  | { kind: "evidence"; label?: string | undefined; note?: string | undefined; evidenceId: string }
  | { kind: "artifact"; label?: string | undefined; note?: string | undefined; url: string };

export type ResultInput =
  | { kind: "pr"; label?: string | undefined; note?: string | undefined; url: string; sourceMissionId?: string | undefined }
  | { kind: "evidence"; label?: string | undefined; note?: string | undefined; evidenceId: string; sourceMissionId?: string | undefined }
  | { kind: "artifact"; label?: string | undefined; note?: string | undefined; url: string; sourceMissionId?: string | undefined };

/** kind 는 바뀌지 않는다. null 은 선택 필드만 지우고, 없는 필드는 유지한다. */
export interface ResultPatch {
  label?: string | null | undefined;
  note?: string | null | undefined;
  sourceMissionId?: string | null | undefined;
  url?: string | undefined;
  evidenceId?: string | undefined;
}

export type PrObservation =
  | {
    state: "unchecked";
    checkedAt: null;
    stale: boolean;
    title?: string | undefined;
    lastSuccess?: { state: "open" | "merged" | "closed"; checkedAt: number } | undefined;
  }
  | {
    state: "open" | "merged" | "closed";
    checkedAt: number;
    stale: boolean;
    title?: string | undefined;
    lastSuccess?: { state: "open" | "merged" | "closed"; checkedAt: number } | undefined;
  }
  | {
    state: "error";
    checkedAt: number;
    stale: boolean;
    title?: string | undefined;
    lastSuccess?: { state: "open" | "merged" | "closed"; checkedAt: number } | undefined;
    error: {
      code:
        | "gh_unavailable"
        | "auth_required"
        | "forbidden"
        | "not_found_or_forbidden"
        | "rate_limited"
        | "timeout"
        | "network"
        | "invalid_response"
        | "lookup_failed";
    };
  };

/** 파일 형식·크기는 seal 서비스가 확인한 값만 저장한다. 원본 경로는 없다. */
export interface EvidenceMetadata {
  evidenceId: string;
  name: string;
  mediaType: "image/png" | "image/jpeg" | "image/webp" | "image/gif" | "text/plain";
  bytes: number;
  sha256: string;
  width?: number | undefined;
  height?: number | undefined;
  capturedAt: number;
}

export const VIDEO_EXTENSIONS = { "video/mp4": "mp4", "video/webm": "webm", "video/quicktime": "mov" } as const;
export type VideoMediaType = keyof typeof VIDEO_EXTENSIONS;
/**
 * 봉인한 동영상 — 옛 버전은 결과물 목록의 모르는 형식을 손상으로 보고 목표를 격리하므로 `results`가 아니라 기준의 봉인 안에 둔다.
 * `id`는 파일 이름이자 `result/file`이 받는 주소다.
 */
export interface SealedVideo {
  readonly id: string;
  readonly name: string;
  readonly label?: string;
  readonly mediaType: VideoMediaType;
  readonly bytes: number;
  readonly sha256: string;
  readonly capturedAt: number;
}

/** 미첨부 증거도 목표가 보존한다. 소유 Objective은 서버 manifest에만 남는다. */
export interface StoredEvidence extends EvidenceMetadata {
  ownerObjectiveId: string;
}

export type ObjectiveResult =
  | {
    kind: "pr";
    id: string;
    label?: string | undefined;
    note?: string | undefined;
    sourceMissionId?: string | undefined;
    createdAt: number;
    updatedAt: number;
    url: string;
    host: "github.com";
    owner: string;
    repo: string;
    number: number;
    observation: PrObservation;
  }
  | (EvidenceMetadata & {
    kind: "evidence";
    id: string;
    label?: string | undefined;
    note?: string | undefined;
    sourceMissionId?: string | undefined;
    createdAt: number;
    updatedAt: number;
  })
  | {
    kind: "artifact";
    id: string;
    label?: string | undefined;
    note?: string | undefined;
    sourceMissionId?: string | undefined;
    createdAt: number;
    updatedAt: number;
    url: string;
  };
