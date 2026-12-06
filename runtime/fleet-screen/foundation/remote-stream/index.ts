/**
 * Public leaf export `@fleet-console/screen/remote-stream`.
 *
 * Pure remote stream receiver, FRS1 framing splitter, WebCodecs/JPEG canvas renderer,
 * and `<RemoteStreamCanvas>` component — zero dependencies on `fleet-screen` core,
 * features, slots, or connection modules.
 */

export {
  createRemoteStreamRenderer,
  detectRemoteStreamCapabilities,
  resetCachedRemoteStreamCapabilitiesForTest,
  type ImageBitmapLike,
  type RemoteStreamFrameMetrics,
  type RemoteStreamRenderer,
  type RemoteStreamRendererCallbacks,
  type RemoteStreamRendererDeps,
  type WebCodecsEncodedVideoChunkCtorLike,
  type WebCodecsEncodedVideoChunkLike,
  type WebCodecsVideoDecoderConfigLike,
  type WebCodecsVideoDecoderCtorLike,
  type WebCodecsVideoDecoderLike,
  type WebCodecsVideoFrameLike,
} from "./decoder.js";
export {
  createRemoteStreamPacketSplitter,
  RemoteStreamFramingError,
  type RemoteStreamPacketSplitterOptions,
} from "./framing.js";
export {
  createRemoteStreamClient,
  createRemoteStreamTargetSession,
  type RemoteStreamClient,
  type RemoteStreamClientOptions,
  type RemoteStreamSocketLike,
  type RemoteStreamTargetSession,
  type RemoteStreamTargetSessionOptions,
  type RemoteStreamTargetSnapshot,
} from "./session.js";
export { RemoteStreamCanvas, type RemoteStreamCanvasProps } from "./RemoteStreamCanvas.js";
