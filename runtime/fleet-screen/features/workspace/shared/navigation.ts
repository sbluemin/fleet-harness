import type { ChatFilePreview } from "@fleet-console/protocol/features/workspace/shared/chat-file";

export interface OpenFileRequest {
  readonly objectiveId?: string;
  /** 여러 작전 구역 중 하나를 추측할 수 없는 사령관의 절대 경로만 생략한다. */
  readonly theaterId?: string;
  /**
   * 파일을 품은 Theater를 소유한 사령관. 출처 문맥(Shell 세션·표면 문맥, 창 params)이
   * 아는 경우에만 싣는다 — Theater에서 주인을 추정하지 않는다. 목표 문맥이면 objectiveId만
   * 보내고, 둘 다 모르면 생략해서 서버가 거절하게 한다.
   */
  readonly commodoreId?: string;
  readonly path: string;
  readonly pathKind: "theater-relative" | "absolute";
  readonly line?: number;
  readonly column?: number;
  readonly source: "palette" | "agent-chat" | "other";
}

export type FilePreview = Extract<ChatFilePreview, { kind: "text" | "image" }>;
export type OpenResult = { readonly ok: true; readonly preview?: FilePreview } | {
  readonly ok: false;
  readonly reason: "no_handler" | "not_found" | "outside_theater" | "unsupported" | "local_only" | "too_large";
};

export interface ClientNavigateCapability {
  openFile(request: OpenFileRequest, gesture?: MouseEvent | KeyboardEvent): Promise<OpenResult>;
}
