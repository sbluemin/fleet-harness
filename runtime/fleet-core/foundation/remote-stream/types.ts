import type {
  RemoteStreamChannel,
  RemoteStreamErrorCode,
  RemoteStreamMediaMode,
  RemoteStreamQuality,
} from "@fleet-console/protocol/foundation/remote-stream/contract";

export type RemoteStreamSocketData = Buffer | ArrayBuffer | Buffer[] | Uint8Array;

export interface RemoteStreamSocket {
  readonly readyState: number;
  readonly bufferedAmount: number;
  send(data: Uint8Array | Buffer, options?: { readonly binary?: boolean }): void;
  close(code?: number, reason?: string): void;
  on(event: "message", listener: (data: RemoteStreamSocketData, isBinary: boolean) => void): void;
  on(event: "close", listener: () => void): void;
  on(event: "error", listener: (error: Error) => void): void;
  once(event: "close", listener: () => void): void;
}

export const REMOTE_STREAM_SOCKET_OPEN = 1;

export type RemoteStreamClientKind = "desktop" | "browser" | "objective-browser";

export interface RemoteStreamViewerContext {
  readonly viewerId: string;
  readonly audience: "local" | "remote";
  readonly sessionHandle: string | null;
  readonly access: "full" | "monitoring" | null;
  readonly client: RemoteStreamClientKind;
  readonly canViewBrowser: boolean;
  readonly isLive: () => boolean;
  readonly touch: () => boolean;
}

export interface RemoteStreamPublisherContext {
  readonly publisherId: string;
  readonly authorizedChannels: ReadonlySet<RemoteStreamChannel>;
  /** Live check for the publisher's manager proof; returning false revokes the socket and purges its channels. */
  readonly isLive?: () => boolean;
}

export type RemoteStreamViewerAuthResult =
  | { readonly ok: true; readonly publisherTargetId: string }
  | { readonly ok: false; readonly code: RemoteStreamErrorCode; readonly detail?: string };

export type RemoteStreamPublisherAuthResult =
  | { readonly ok: true; readonly viewerTargetId: string }
  | { readonly ok: false; readonly code: RemoteStreamErrorCode; readonly detail?: string };

export interface RemoteStreamTargetDemandSnapshot {
  readonly viewerCount: number;
  readonly remoteViewerCount?: number;
  readonly mode: RemoteStreamMediaMode;
  readonly quality: RemoteStreamQuality;
}

export interface RemoteStreamChannelAdapter {
  readonly channel: RemoteStreamChannel;
  /**
   * Authorize a viewer control action (subscribe, set-quality, request-keyframe, fallback-request)
   * and translate viewer-facing targetId into the publisher-facing targetId.
   */
  readonly authorizeViewer: (
    viewer: RemoteStreamViewerContext,
    viewerTargetId: string,
    options?: { readonly existingSessionActive?: boolean; readonly activeSessionCount?: number },
  ) => RemoteStreamViewerAuthResult;
  /**
   * Authorize an incoming publisher packet and translate publisher-facing targetId into the
   * viewer-facing targetId.
   */
  readonly authorizePublisher: (
    publisher: RemoteStreamPublisherContext,
    publisherTargetId: string,
  ) => RemoteStreamPublisherAuthResult;
  /** Called whenever active viewer demand changes for one publisher-facing targetId. */
  readonly onTargetDemandChanged?: (
    publisherTargetId: string,
    demand: RemoteStreamTargetDemandSnapshot,
  ) => void;
  /** Called whenever the distinct active viewer session count changes on this channel. */
  readonly onChannelViewersChanged?: (distinctSessionCount: number) => void;
}
