import type { NativeImage, Rectangle, WebContents } from "electron";

import { VIEWER_CAPTURE_PROFILES } from "@fleet-console/protocol/desktop";
import {
  DESKTOP_OFFSCREEN_PREVIEW_STILL_PATH,
  REMOTE_PREVIEW_TARGET_PARAM,
} from "@fleet-console/protocol/features/computer-use/shared/remote-preview";
import {
  REMOTE_STREAM_MAX_MEDIA_PAYLOAD_BYTES,
  REMOTE_STREAM_PROTOCOL_VERSION,
  REMOTE_STREAM_QUALITY_PROFILES,
  type RemoteStreamCapabilities,
  type RemoteStreamChannel,
  type RemoteStreamControlMessage,
  type RemoteStreamQuality,
  type RemoteStreamTargetDemandMessage,
} from "@fleet-console/protocol/foundation/remote-stream/contract";
import {
  createRemoteStreamPublisherState,
  transitionRemoteStreamPublisher,
  type RemoteStreamPublisherAction,
  type RemoteStreamPublisherEvent,
  type RemoteStreamPublisherState,
} from "@fleet-console/protocol/foundation/remote-stream/fallback";
import {
  decodeRemoteStreamPacket,
  encodeRemoteStreamPacket,
} from "@fleet-console/protocol/foundation/remote-stream/wire";

import type {
  BridgeComputerStreamTargetMeta,
  BridgeStreamSenderAckFrameInput,
  BridgeStreamSenderCommand,
  BridgeStreamSenderRawFrame,
  BridgeStreamSenderTargetEvent,
} from "../bridge/stream-sender.js";
import { managedBrowserHeaders, type ManagedBrowserConnection } from "./browser-connection.js";
import type {
  BrowserStreamJpegFallbackOptions,
  BrowserViewStreamInfo,
  ViewerFrame,
} from "./browser-views.js";
import type { ManagedStreamWebSocket } from "./connection-socket-relay.js";
import { isLoopbackConsoleOrigin } from "./console-links.js";

/**
 * 관리 Desktop 통합 원격 스트림 송신 조정기 (`src/remote-stream-publisher.ts`).
 *
 * - 관리 증명된 루프백 콘솔마다 `/api/v1/desktop/remote-stream/ws` publisher 업링크를 1개 유지한다.
 * - 컴퓨터 유즈는 기존 화면 공유 MediaStream 트랙을 재사용하며(렌더러 송신기), offscreen 허용 창은
 *   기존 루프백 스틸 경로(`/api/v1/desktop/computer-preview/still`)에서 받아 같은 WS로 보낸다.
 *   권한·대상 폐기·세대 변경 뒤 늦게 완료된 스틸 결과는 절대 전송하지 않는다.
 * - 브라우저 감시 탭은 관리 증명 + 현재 `view.attached && view.watching && !view.emulated` +
 *   정확한 `view.webContents` 검증 아래 `webContents.beginFrameSubscription(false, cb)`(full frame)로
 *   앱 소유 프레젠테이션 픽셀을 받아 품질/면적 상한(종횡비 유지) + `1 in-flight + latest 1` 배압으로
 *   등록된 주 화면 렌더러의 공용 `TargetStreamEncoder`에 전달한다.
 *   비디오 경로에서는 CDP 스크린캐스트를 동시에 실행하지 않으며, 2초 안에 `decoder-config`+`key`
 *   패킷의 실제 업링크 송신이 성립하지 않으면 즉시 CDP JPEG 폴백으로 전환한다.
 * - 폴백 전이는 `@fleet-console/protocol/foundation/remote-stream/fallback` 상태 머신만 사용한다.
 */

const RECONNECT_DELAYS_MS = [1_000, 2_000, 5_000] as const;
const OFFSCREEN_STILL_MIN_INTERVAL_MS = 250;
const OFFSCREEN_STILL_IDLE_RETRY_MS = 1_000;
const DEFAULT_CAPABILITY_PROBE_WAIT_MS = 2_000;
const DEFAULT_FIRST_USABLE_VIDEO_TIMEOUT_MS = 2_000;
const INITIAL_BROWSER_FRAME_BOOTSTRAP_MS = 80;
const DEFAULT_RAW_FRAME_ACK_TIMEOUT_MS = 1_000;
const RAW_FRAME_PACING_JITTER_TOLERANCE_MS = 4;
const HARD_MAX_RAW_FRAME_LONG_EDGE = 1920;
const HARD_MAX_RAW_FRAME_PIXELS = 1920 * 1080;
const HARD_MAX_RAW_FRAME_BYTES = HARD_MAX_RAW_FRAME_PIXELS * 4;
const FALLBACK_JPEG_CAPABILITIES: RemoteStreamCapabilities = {
  codecs: [],
  jpeg: true,
  maxWidth: 1920,
  maxHeight: 1080,
};

export interface SubscribableNativeImage {
  isEmpty?: () => boolean;
  getSize: (scaleFactor?: number) => { readonly width: number; readonly height: number };
  resize: (options: { readonly width?: number; readonly height?: number; readonly quality?: "good" | "better" | "best" }) => SubscribableNativeImage;
  toBitmap: (options?: { readonly scaleFactor?: number }) => Buffer | Uint8Array;
}

export interface SubscribableWebContents {
  isDestroyed?: () => boolean;
  beginFrameSubscription?: (
    onlyDirty: boolean,
    callback: (image: NativeImage | SubscribableNativeImage, dirtyRect: Rectangle) => void,
  ) => void;
  endFrameSubscription?: () => void;
  invalidate?: () => void;
  capturePage?: (
    rect?: Rectangle,
    opts?: { readonly stayHidden?: boolean; readonly stayAwake?: boolean },
  ) => Promise<NativeImage | SubscribableNativeImage>;
}

export interface ResolvedConnectionForPublisher {
  readonly id: string;
  readonly origin: string | null;
  readonly requiresJoin: boolean;
  readonly approved: boolean;
  readonly closed: boolean;
}

export interface RemoteStreamPublisherDeps {
  readonly openPublisherSocket: (params: {
    readonly connectionId: string;
    readonly origin: string;
    readonly extraHeaders: Readonly<Record<string, string>>;
    readonly onMessage: (data: Uint8Array | string) => void;
    readonly onClose: (event: { readonly code: number; readonly reason: string }) => void;
  }) => Promise<ManagedStreamWebSocket>;
  readonly resolveConnection: (connectionId: string) => ResolvedConnectionForPublisher | null;
  readonly resolveConnectionIdByOrigin: (origin: string) => string | null;
  readonly getConsoleContents: () => WebContents | null;
  readonly getBrowserView: (origin: string, viewId: string) => BrowserViewStreamInfo | null;
  readonly setBrowserJpegFallback: (
    origin: string,
    viewId: string,
    options: BrowserStreamJpegFallbackOptions | null,
  ) => void;
  readonly emitCommand: (command: BridgeStreamSenderCommand) => void;
  readonly emitRawFrame?: (frame: BridgeStreamSenderRawFrame) => void;
  readonly userAgent: () => string;
  readonly fetch?: typeof fetch;
  readonly now?: () => number;
  readonly schedule?: (callback: () => void, delayMs: number) => ReturnType<typeof setTimeout>;
  readonly cancel?: (handle: ReturnType<typeof setTimeout>) => void;
  /**
   * 렌더러의 첫 WebCodecs 능력 probe 결과를 기다리는 최대 시간(기본 2초).
   * 만료 시까지 보고가 없으면 JPEG 전용 능력(`codecs: []`)으로 확정해 발행 연결을 시작한다.
   */
  readonly capabilityProbeTimeoutMs?: number;
  /**
   * 브라우저 탭 비디오 시작 후 첫 사용 가능 영상(`decoder-config`+`key` 업링크 송신 성공) 대기 상한(기본 2초).
   */
  readonly firstUsableVideoTimeoutMs?: number;
  /** 렌더러 `ackFrame` 응답 대기 상한(기본 1초). */
  readonly rawFrameAckTimeoutMs?: number;
  readonly log?: (message: string) => void;
}

export interface RemoteStreamPublisher {
  syncManagedConnections(connections: readonly ManagedBrowserConnection[]): void;
  reportCapabilities(capabilities: RemoteStreamCapabilities): { readonly ok: true };
  syncComputerTargets(input: {
    readonly connectionId: string;
    readonly targets: readonly BridgeComputerStreamTargetMeta[];
  }): { readonly ok: true };
  sendPacket(input: { readonly streamKey: string; readonly packet: Uint8Array }): { readonly ok: boolean };
  reportTargetEvent(input: BridgeStreamSenderTargetEvent): { readonly ok: true };
  ackFrame(input: BridgeStreamSenderAckFrameInput): { readonly ok: true };
  onBrowserWatchChanged(origin: string, viewId: string, watching: boolean): void;
  onBrowserViewClosed(origin: string, viewId: string): void;
  onBrowserViewViewportChanged(
    origin: string,
    viewId: string,
    info: { readonly cssWidth: number; readonly cssHeight: number; readonly emulated: boolean },
  ): void;
  dispose(): void;
}

/** JPEG 바이너리에서 SOF0/SOF1/SOF2 마커의 너비·높이를 디코딩 없이 읽는다. */
export function parseJpegDimensions(bytes: Uint8Array): { readonly width: number; readonly height: number } | null {
  if (bytes.byteLength < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) {
    return null;
  }
  let offset = 2;
  while (offset + 4 <= bytes.byteLength) {
    while (offset < bytes.byteLength && bytes[offset] !== 0xff) {
      offset += 1;
    }
    while (offset < bytes.byteLength && bytes[offset] === 0xff) {
      offset += 1;
    }
    if (offset >= bytes.byteLength) break;
    const marker = bytes[offset]!;
    offset += 1;
    if (marker === 0xd9 || marker === 0xda) break; // EOI / SOS
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue; // standalone
    if (offset + 2 > bytes.byteLength) break;
    const segmentLength = (bytes[offset]! << 8) | bytes[offset + 1]!;
    if (segmentLength < 2 || offset + segmentLength > bytes.byteLength) break;
    const isSof = (marker >= 0xc0 && marker <= 0xc3)
      || (marker >= 0xc5 && marker <= 0xc7)
      || (marker >= 0xc9 && marker <= 0xcb)
      || (marker >= 0xcd && marker <= 0xcf);
    if (isSof && segmentLength >= 7) {
      const height = (bytes[offset + 3]! << 8) | bytes[offset + 4]!;
      const width = (bytes[offset + 5]! << 8) | bytes[offset + 6]!;
      if (width >= 1 && width <= 16_384 && height >= 1 && height <= 16_384) {
        return { width, height };
      }
      return null;
    }
    offset += segmentLength;
  }
  return null;
}

function makeEvenDimension(value: number): number {
  const rounded = Math.max(2, Math.round(value));
  return rounded % 2 === 0 ? rounded : Math.max(2, rounded - 1);
}

/**
 * 품질 프로필의 면적 상한(`maxWidth * maxHeight`)과 장변 상한을 준수하면서
 * 가로·세로 탭 모두 종횡비를 보존하는 짝수 픽셀 크기를 계산한다.
 */
export function computeBrowserRawFrameDimensions(
  sourceWidth: number,
  sourceHeight: number,
  quality: RemoteStreamQuality,
): { readonly width: number; readonly height: number } | null {
  if (!Number.isFinite(sourceWidth) || !Number.isFinite(sourceHeight)) return null;
  const srcW = Math.round(sourceWidth);
  const srcH = Math.round(sourceHeight);
  if (srcW < 2 || srcH < 2) return null;

  const profile = REMOTE_STREAM_QUALITY_PROFILES[quality];
  const maxLongEdge = Math.min(HARD_MAX_RAW_FRAME_LONG_EDGE, Math.max(profile.maxWidth, profile.maxHeight));
  const maxPixels = Math.min(HARD_MAX_RAW_FRAME_PIXELS, profile.maxWidth * profile.maxHeight);
  const scale = Math.min(
    1,
    profile.maxWidth / srcW,
    profile.maxHeight / srcH,
    maxLongEdge / Math.max(srcW, srcH),
    Math.sqrt(maxPixels / (srcW * srcH)),
  );
  let width = makeEvenDimension(srcW * scale);
  let height = makeEvenDimension(srcH * scale);
  if (width > maxLongEdge) width = makeEvenDimension(maxLongEdge);
  if (height > maxLongEdge) height = makeEvenDimension(maxLongEdge);
  while (width * height > maxPixels && (width > 2 || height > 2)) {
    if (width >= height && width > 2) width -= 2;
    else if (height > 2) height -= 2;
  }
  return { width, height };
}

function bytesEqual(left: Uint8Array | null, right: Uint8Array): boolean {
  if (!left || left.byteLength !== right.byteLength) return false;
  for (let i = 0; i < left.byteLength; i += 1) {
    if (left[i] !== right[i]) return false;
  }
  return true;
}

type ActiveTargetMode = "idle" | "video" | "jpeg-renderer" | "jpeg-browser-cdp" | "jpeg-computer-still";

interface BrowserFrameSubscriptionState {
  readonly subGen: number;
  readonly streamEpoch: number;
  readonly contents: SubscribableWebContents;
  firstVideoTimer: ReturnType<typeof setTimeout> | null;
  bootstrapTimer: ReturnType<typeof setTimeout> | null;
  viewportSyncTimer: ReturnType<typeof setTimeout> | null;
  pacingTimer: ReturnType<typeof setTimeout> | null;
  sentDecoderConfigForEpoch: boolean;
  sentUsableKeyframeForEpoch: boolean;
  pendingImage: SubscribableNativeImage | null;
  lastDispatchedAtMs: number;
  nextFrameSeq: number;
  lastTimestampUs: number;
}

interface PublisherTargetSlot {
  readonly connOrigin: string;
  readonly streamKey: string;
  readonly channel: RemoteStreamChannel;
  readonly targetId: string;
  fsm: RemoteStreamPublisherState;
  seq: number;
  lastSentJpeg: Uint8Array | null;
  activeMode: ActiveTargetMode;
  waitingBrowserWatch: boolean;
  browserWatchPaused: boolean;
  lastDemand: RemoteStreamTargetDemandMessage | null;
  browserSub: BrowserFrameSubscriptionState | null;
  offscreenAbort: AbortController | null;
  offscreenTimer: ReturnType<typeof setTimeout> | null;
  offscreenInFlight: boolean;
  offscreenGen: number;
}

interface InFlightRawFrameState {
  readonly streamKey: string;
  readonly streamEpoch: number;
  readonly frameSeq: number;
  readonly subGen: number;
}

interface ManagedConnectionSlot {
  connection: ManagedBrowserConnection;
  connectionId: string | null;
  readonly generation: number;
  socket: ManagedStreamWebSocket | null;
  connecting: boolean;
  reconnectAttempt: number;
  reconnectTimer: ReturnType<typeof setTimeout> | null;
  readonly computerTargets: Map<string, BridgeComputerStreamTargetMeta>;
  readonly targets: Map<string, PublisherTargetSlot>;
}

function targetMapKey(channel: RemoteStreamChannel, targetId: string): string {
  return `${channel}\u0000${targetId}`;
}

export function createRemoteStreamPublisher(deps: RemoteStreamPublisherDeps): RemoteStreamPublisher {
  const fetchImpl = deps.fetch ?? globalThis.fetch;
  const now = deps.now ?? (() => Date.now());
  const schedule = deps.schedule ?? ((cb, ms) => setTimeout(cb, ms));
  const cancel = deps.cancel ?? ((handle) => clearTimeout(handle));
  const capabilityProbeTimeoutMs = deps.capabilityProbeTimeoutMs ?? DEFAULT_CAPABILITY_PROBE_WAIT_MS;
  const firstUsableVideoTimeoutMs = deps.firstUsableVideoTimeoutMs ?? DEFAULT_FIRST_USABLE_VIDEO_TIMEOUT_MS;
  const rawFrameAckTimeoutMs = deps.rawFrameAckTimeoutMs ?? DEFAULT_RAW_FRAME_ACK_TIMEOUT_MS;
  const log = deps.log ?? (() => {});

  let disposed = false;
  let nextConnGeneration = 0;
  let nextBrowserSubGen = 0;
  // `null`은 렌더러 probe 전 미확정 상태(실제 WebCodecs 비지원 `codecs: []`과 구분한다).
  let capabilities: RemoteStreamCapabilities | null = null;
  let capabilityWaitTimer: ReturnType<typeof setTimeout> | null = null;

  // Main↔신뢰 렌더러 전체 구간에서 raw BGRA 프레임 in-flight를 1개로 제한한다.
  let inFlightRawFrame: InFlightRawFrameState | null = null;
  let inFlightAckTimer: ReturnType<typeof setTimeout> | null = null;
  // 여러 브라우저 대상이 동시에 pending을 가질 때 공정한 라운드로빈 선택을 유지한다.
  let lastDrainedStreamKey: string | null = null;

  const managedSlots = new Map<string, ManagedConnectionSlot>();
  const streamKeyIndex = new Map<string, { readonly connSlot: ManagedConnectionSlot; readonly slot: PublisherTargetSlot }>();

  const clearInFlightRawFrame = (): void => {
    inFlightRawFrame = null;
    if (inFlightAckTimer !== null) {
      cancel(inFlightAckTimer);
      inFlightAckTimer = null;
    }
  };

  const clearSubTimers = (sub: BrowserFrameSubscriptionState): void => {
    if (sub.firstVideoTimer !== null) {
      cancel(sub.firstVideoTimer);
      sub.firstVideoTimer = null;
    }
    if (sub.bootstrapTimer !== null) {
      cancel(sub.bootstrapTimer);
      sub.bootstrapTimer = null;
    }
    if (sub.viewportSyncTimer !== null) {
      cancel(sub.viewportSyncTimer);
      sub.viewportSyncTimer = null;
    }
    if (sub.pacingTimer !== null) {
      cancel(sub.pacingTimer);
      sub.pacingTimer = null;
    }
  };

  const isSubscriptionAuthorized = (
    connSlot: ManagedConnectionSlot,
    slot: PublisherTargetSlot,
    sub: BrowserFrameSubscriptionState,
  ): BrowserViewStreamInfo | null => {
    if (disposed) return null;
    if (managedSlots.get(connSlot.connection.origin) !== connSlot) return null;
    if (!connSlot.socket?.isOpen()) return null;
    if (slot.browserSub !== sub) return null;
    if (slot.activeMode !== "video" || slot.fsm.status !== "live" || slot.fsm.viewerCount <= 0) return null;
    if (slot.fsm.streamEpoch !== sub.streamEpoch) return null;
    const consoleContents = deps.getConsoleContents();
    if (!consoleContents || (typeof consoleContents.isDestroyed === "function" && consoleContents.isDestroyed())) {
      return null;
    }
    const info = deps.getBrowserView(connSlot.connection.origin, slot.targetId);
    if (!info || !info.attached || !info.watching || info.emulated) return null;
    const wc = info.view.webContents as unknown as SubscribableWebContents;
    if (wc !== sub.contents) return null;
    if (typeof sub.contents.isDestroyed === "function" && sub.contents.isDestroyed()) return null;
    return info;
  };

  const minRawFrameIntervalMsFor = (quality: RemoteStreamQuality): number => {
    const maxFps = REMOTE_STREAM_QUALITY_PROFILES[quality].maxFps;
    // upstream `frame_subscriber.cc` 자체가 30fps 제한이므로 30fps 이상에서는 추가 스로틀을 걸지 않는다.
    if (maxFps >= 30) return 0;
    return Math.max(1, Math.round(1000 / maxFps));
  };

  const stopBrowserFrameSubscription = (slot: PublisherTargetSlot): void => {
    const sub = slot.browserSub;
    if (!sub) return;
    slot.browserSub = null;
    clearSubTimers(sub);
    sub.pendingImage = null;
    const releasedGlobalSlot = inFlightRawFrame?.subGen === sub.subGen;
    if (releasedGlobalSlot) {
      clearInFlightRawFrame();
    }
    try {
      if (typeof sub.contents.isDestroyed !== "function" || !sub.contents.isDestroyed()) {
        sub.contents.endFrameSubscription?.();
      }
    } catch {
      // ignore destroyed/already-unsubscribed WebContents
    }
    if (releasedGlobalSlot && !disposed) {
      drainPendingRawFrames();
    }
  };

  const schedulePendingFlush = (
    connSlot: ManagedConnectionSlot,
    slot: PublisherTargetSlot,
    sub: BrowserFrameSubscriptionState,
    delayMs: number,
  ): void => {
    if (sub.pacingTimer !== null || disposed || slot.browserSub !== sub) return;
    sub.pacingTimer = schedule(() => {
      sub.pacingTimer = null;
      if (disposed || slot.browserSub !== sub) return;
      const info = isSubscriptionAuthorized(connSlot, slot, sub);
      if (!info) {
        stopBrowserFrameSubscription(slot);
        return;
      }
      if (inFlightRawFrame !== null || sub.pendingImage === null) return;
      drainPendingRawFrames();
    }, Math.max(1, delayMs));
  };

  const dispatchNativeImage = (
    connSlot: ManagedConnectionSlot,
    slot: PublisherTargetSlot,
    sub: BrowserFrameSubscriptionState,
    image: SubscribableNativeImage,
    info: BrowserViewStreamInfo,
  ): boolean => {
    if (!deps.emitRawFrame || inFlightRawFrame !== null) return false;
    if (typeof image.isEmpty === "function" && image.isEmpty()) return false;

    // upstream `frame_subscriber.cc`는 `gfx::Image::CreateFrom1xBitmap(copy)`로 1x 물리 픽셀 NativeImage를 출력한다.
    const rawSize = image.getSize(1);
    const dims = computeBrowserRawFrameDimensions(rawSize.width, rawSize.height, slot.fsm.quality);
    if (!dims) return false;

    const needsResize = dims.width !== Math.round(rawSize.width) || dims.height !== Math.round(rawSize.height);
    let working: SubscribableNativeImage = image;
    if (needsResize) {
      try {
        working = image.resize({ width: dims.width, height: dims.height, quality: "good" });
      } catch {
        return false;
      }
    }

    let bitmap: Buffer | Uint8Array;
    try {
      bitmap = working.toBitmap({ scaleFactor: 1 });
    } catch {
      return false;
    }

    const expectedBytes = dims.width * dims.height * 4;
    if (bitmap.byteLength !== expectedBytes) {
      // 고DPI/표현 불일치 시 목표 짝수 크기로 1회 재조정 후 stride를 엄격 검증한다.
      if (!needsResize) {
        try {
          working = image.resize({ width: dims.width, height: dims.height, quality: "good" });
          bitmap = working.toBitmap({ scaleFactor: 1 });
        } catch {
          return false;
        }
      }
      if (bitmap.byteLength !== expectedBytes) {
        return false;
      }
    }
    if (bitmap.byteLength > HARD_MAX_RAW_FRAME_BYTES) return false;

    const currentMs = now();
    const candidateTs = Math.max(0, Math.round(currentMs * 1000));
    const timestampUs = candidateTs > sub.lastTimestampUs ? candidateTs : sub.lastTimestampUs + 1;
    sub.lastTimestampUs = timestampUs;
    sub.lastDispatchedAtMs = currentMs;
    const frameSeq = ++sub.nextFrameSeq;

    const bgra = bitmap instanceof Uint8Array
      ? new Uint8Array(bitmap.buffer, bitmap.byteOffset, bitmap.byteLength)
      : new Uint8Array(bitmap);

    const flight: InFlightRawFrameState = {
      streamKey: slot.streamKey,
      streamEpoch: sub.streamEpoch,
      frameSeq,
      subGen: sub.subGen,
    };
    lastDrainedStreamKey = slot.streamKey;
    inFlightRawFrame = flight;
    if (inFlightAckTimer !== null) {
      cancel(inFlightAckTimer);
      inFlightAckTimer = null;
    }
    inFlightAckTimer = schedule(() => {
      inFlightAckTimer = null;
      if (
        inFlightRawFrame !== null
        && inFlightRawFrame.subGen === flight.subGen
        && inFlightRawFrame.frameSeq === flight.frameSeq
      ) {
        inFlightRawFrame = null;
        const binding = streamKeyIndex.get(flight.streamKey);
        if (
          binding
          && managedSlots.get(binding.connSlot.connection.origin) === binding.connSlot
          && binding.slot.browserSub?.subGen === flight.subGen
          && binding.slot.fsm.streamEpoch === flight.streamEpoch
        ) {
          // 정지된 렌더러에 1초마다 대용량 프레임을 영구 재전송하지 않고 해당 구독만 안전하게 중단·JPEG 복구한다.
          log(`remote-stream browser raw frame ack timed out viewId=${binding.slot.targetId} epoch=${flight.streamEpoch} seq=${flight.frameSeq}`);
          stopBrowserFrameSubscription(binding.slot);
          dispatchFsm(binding.connSlot, binding.slot, {
            type: "capture-unavailable",
            reason: "capture-unavailable",
          });
        }
        drainPendingRawFrames();
      }
    }, rawFrameAckTimeoutMs);

    deps.emitRawFrame({
      streamKey: slot.streamKey,
      streamEpoch: sub.streamEpoch,
      frameSeq,
      width: dims.width,
      height: dims.height,
      timestampUs,
      pixelFormat: "BGRA",
      bgra,
      cssWidth: info.cssWidth,
      cssHeight: info.cssHeight,
    });
    return true;
  };

  const drainPendingRawFrames = (): void => {
    if (disposed || inFlightRawFrame !== null) return;
    const candidates: Array<{
      readonly connSlot: ManagedConnectionSlot;
      readonly slot: PublisherTargetSlot;
      readonly sub: BrowserFrameSubscriptionState;
    }> = [];
    for (const connSlot of managedSlots.values()) {
      for (const slot of connSlot.targets.values()) {
        const sub = slot.browserSub;
        if (sub && sub.pendingImage !== null) {
          candidates.push({ connSlot, slot, sub });
        }
      }
    }
    if (candidates.length === 0) return;

    const lastIdx = lastDrainedStreamKey !== null
      ? candidates.findIndex((c) => c.slot.streamKey === lastDrainedStreamKey)
      : -1;
    const startIdx = lastIdx >= 0 ? (lastIdx + 1) % candidates.length : 0;

    for (let offset = 0; offset < candidates.length; offset += 1) {
      const { connSlot, slot, sub } = candidates[(startIdx + offset) % candidates.length]!;
      if (slot.browserSub !== sub || sub.pendingImage === null) continue;
      const info = isSubscriptionAuthorized(connSlot, slot, sub);
      if (!info) {
        stopBrowserFrameSubscription(slot);
        continue;
      }
      const minIntervalMs = minRawFrameIntervalMsFor(slot.fsm.quality);
      const elapsedMs = sub.lastDispatchedAtMs > 0 ? now() - sub.lastDispatchedAtMs : minIntervalMs;
      if (minIntervalMs > 0 && elapsedMs + RAW_FRAME_PACING_JITTER_TOLERANCE_MS < minIntervalMs) {
        schedulePendingFlush(connSlot, slot, sub, minIntervalMs - elapsedMs);
        continue;
      }
      if (sub.pacingTimer !== null) {
        cancel(sub.pacingTimer);
        sub.pacingTimer = null;
      }
      const pending = sub.pendingImage;
      sub.pendingImage = null;
      if (dispatchNativeImage(connSlot, slot, sub, pending, info)) {
        return;
      }
    }
  };

  const startBrowserFrameSubscription = (
    connSlot: ManagedConnectionSlot,
    slot: PublisherTargetSlot,
    info: BrowserViewStreamInfo,
    streamEpoch: number,
  ): boolean => {
    const wc = info.view.webContents as unknown as SubscribableWebContents;
    if (
      !deps.emitRawFrame
      || !wc
      || typeof wc.beginFrameSubscription !== "function"
      || (typeof wc.isDestroyed === "function" && wc.isDestroyed())
    ) {
      return false;
    }

    stopBrowserFrameSubscription(slot);
    const sub: BrowserFrameSubscriptionState = {
      subGen: ++nextBrowserSubGen,
      streamEpoch,
      contents: wc,
      firstVideoTimer: null,
      bootstrapTimer: null,
      viewportSyncTimer: null,
      pacingTimer: null,
      sentDecoderConfigForEpoch: false,
      sentUsableKeyframeForEpoch: false,
      pendingImage: null,
      lastDispatchedAtMs: 0,
      nextFrameSeq: 0,
      lastTimestampUs: -1,
    };
    slot.browserSub = sub;

    if (firstUsableVideoTimeoutMs > 0) {
      sub.firstVideoTimer = schedule(() => {
        sub.firstVideoTimer = null;
        if (disposed || slot.browserSub !== sub || sub.sentUsableKeyframeForEpoch) return;
        if (managedSlots.get(connSlot.connection.origin) !== connSlot || slot.fsm.streamEpoch !== sub.streamEpoch) {
          stopBrowserFrameSubscription(slot);
          return;
        }
        log(`remote-stream browser first usable video timed out viewId=${slot.targetId} epoch=${sub.streamEpoch}`);
        stopBrowserFrameSubscription(slot);
        dispatchFsm(connSlot, slot, { type: "capture-unavailable", reason: "capture-unavailable" });
      }, firstUsableVideoTimeoutMs);
    }

    try {
      // onlyDirty = false: 전체 프레임을 구독해 dirty 크롭을 전체 장면처럼 쓰지 않는다.
      wc.beginFrameSubscription(false, (image, _dirtyRect) => {
        const currentInfo = isSubscriptionAuthorized(connSlot, slot, sub);
        if (!currentInfo) {
          if (slot.browserSub === sub) {
            stopBrowserFrameSubscription(slot);
          }
          return;
        }
        const nativeImg = image as unknown as SubscribableNativeImage;
        if (!nativeImg || (typeof nativeImg.isEmpty === "function" && nativeImg.isEmpty())) {
          return;
        }
        if (sub.bootstrapTimer !== null) {
          cancel(sub.bootstrapTimer);
          sub.bootstrapTimer = null;
        }
        if (sub.viewportSyncTimer !== null) {
          cancel(sub.viewportSyncTimer);
          sub.viewportSyncTimer = null;
        }
        // in-flight 1건이 진행 중이면 변환(resize/toBitmap) 없이 최신 1장만 유지한다.
        if (inFlightRawFrame !== null) {
          sub.pendingImage = nativeImg;
          return;
        }
        const minIntervalMs = minRawFrameIntervalMsFor(slot.fsm.quality);
        const elapsedMs = sub.lastDispatchedAtMs > 0 ? now() - sub.lastDispatchedAtMs : minIntervalMs;
        if (minIntervalMs > 0 && elapsedMs + RAW_FRAME_PACING_JITTER_TOLERANCE_MS < minIntervalMs) {
          // 드롭된 마지막 정지 프레임이 stale로 남지 않도록 최신 1장을 보존하고 pacing 타이머로 배출한다.
          sub.pendingImage = nativeImg;
          schedulePendingFlush(connSlot, slot, sub, minIntervalMs - elapsedMs);
          return;
        }
        if (sub.pacingTimer !== null) {
          cancel(sub.pacingTimer);
          sub.pacingTimer = null;
        }
        sub.pendingImage = null;
        dispatchNativeImage(connSlot, slot, sub, nativeImg, currentInfo);
      });
      wc.invalidate?.();
      // 주차된 정적 페이지는 invalidate 만으로 첫 컴포지터 프레임이 늦거나 안 올 수 있어 단발 capturePage 로 첫 키프레임을 보장한다.
      if (typeof wc.capturePage === "function") {
        sub.bootstrapTimer = schedule(() => {
          sub.bootstrapTimer = null;
          if (disposed || slot.browserSub !== sub || sub.nextFrameSeq > 0 || sub.pendingImage !== null) return;
          if (!isSubscriptionAuthorized(connSlot, slot, sub)) return;
          void wc.capturePage!({ x: 0, y: 0, width: 0, height: 0 }, { stayHidden: false, stayAwake: true })
            .then((image) => {
              if (disposed || slot.browserSub !== sub || sub.nextFrameSeq > 0) return;
              const currentInfo = isSubscriptionAuthorized(connSlot, slot, sub);
              if (!currentInfo) return;
              const nativeImg = image as unknown as SubscribableNativeImage;
              if (!nativeImg || (typeof nativeImg.isEmpty === "function" && nativeImg.isEmpty())) return;
              if (inFlightRawFrame !== null) {
                if (sub.pendingImage === null) sub.pendingImage = nativeImg;
                return;
              }
              dispatchNativeImage(connSlot, slot, sub, nativeImg, currentInfo);
            })
            .catch(() => undefined);
        }, INITIAL_BROWSER_FRAME_BOOTSTRAP_MS);
      }
      return true;
    } catch {
      stopBrowserFrameSubscription(slot);
      return false;
    }
  };

  const sendControl = (connSlot: ManagedConnectionSlot, message: RemoteStreamControlMessage): boolean => {
    if (!connSlot.socket?.isOpen()) return false;
    try {
      const bytes = encodeRemoteStreamPacket({
        kind: "control",
        message,
      });
      return connSlot.socket.send(bytes);
    } catch {
      return false;
    }
  };

  const stopOffscreenStillPoller = (slot: PublisherTargetSlot): void => {
    slot.offscreenGen += 1;
    if (slot.offscreenTimer !== null) {
      cancel(slot.offscreenTimer);
      slot.offscreenTimer = null;
    }
    if (slot.offscreenAbort !== null) {
      try {
        slot.offscreenAbort.abort();
      } catch {
        // ignore
      }
      slot.offscreenAbort = null;
    }
    slot.offscreenInFlight = false;
  };

  const stopTargetActivity = (connSlot: ManagedConnectionSlot, slot: PublisherTargetSlot): void => {
    stopBrowserFrameSubscription(slot);
    stopOffscreenStillPoller(slot);
    slot.waitingBrowserWatch = false;
    slot.browserWatchPaused = false;
    if (slot.channel === "browser") {
      deps.setBrowserJpegFallback(connSlot.connection.origin, slot.targetId, null);
    }
    if (slot.activeMode === "video" || slot.activeMode === "jpeg-renderer") {
      deps.emitCommand({
        op: "stop",
        streamKey: slot.streamKey,
      });
    }
    slot.lastSentJpeg = null;
    slot.activeMode = "idle";
  };

  const clearCapabilityWaitTimer = (): void => {
    if (capabilityWaitTimer !== null) {
      cancel(capabilityWaitTimer);
      capabilityWaitTimer = null;
    }
  };

  const resolvedCapabilities = (): RemoteStreamCapabilities => capabilities ?? FALLBACK_JPEG_CAPABILITIES;

  const ensureCapabilityProbeFallbackTimer = (): void => {
    if (disposed || capabilities !== null || managedSlots.size === 0 || capabilityWaitTimer !== null) {
      return;
    }
    capabilityWaitTimer = schedule(() => {
      capabilityWaitTimer = null;
      if (disposed || capabilities !== null) return;
      capabilities = FALLBACK_JPEG_CAPABILITIES;
      log("remote-stream publisher capability probe timed out; falling back to jpeg-only hello");
      for (const connSlot of managedSlots.values()) {
        if (!connSlot.socket?.isOpen() && !connSlot.connecting && connSlot.reconnectTimer === null) {
          void connectPublisherSocket(connSlot);
        }
      }
    }, capabilityProbeTimeoutMs);
  };

  const getOrCreateSlot = (
    connSlot: ManagedConnectionSlot,
    channel: RemoteStreamChannel,
    targetId: string,
  ): PublisherTargetSlot => {
    const mapKey = targetMapKey(channel, targetId);
    let slot = connSlot.targets.get(mapKey);
    if (!slot) {
      const streamKey = `rs-${connSlot.generation}-${channel}-${targetId}`;
      slot = {
        connOrigin: connSlot.connection.origin,
        streamKey,
        channel,
        targetId,
        fsm: createRemoteStreamPublisherState({ channel, targetId }, resolvedCapabilities()),
        seq: 0,
        lastSentJpeg: null,
        activeMode: "idle",
        waitingBrowserWatch: false,
        browserWatchPaused: false,
        lastDemand: null,
        browserSub: null,
        offscreenAbort: null,
        offscreenTimer: null,
        offscreenInFlight: false,
        offscreenGen: 0,
      };
      connSlot.targets.set(mapKey, slot);
      streamKeyIndex.set(streamKey, { connSlot, slot });
    }
    return slot;
  };

  const effectiveConnectionId = (connSlot: ManagedConnectionSlot): string => {
    if (connSlot.connectionId) {
      const resolved = deps.resolveConnection(connSlot.connectionId);
      if (resolved && !resolved.requiresJoin && resolved.approved && !resolved.closed && resolved.origin === connSlot.connection.origin) {
        return connSlot.connectionId;
      }
      connSlot.connectionId = null;
    }
    const lookedUp = deps.resolveConnectionIdByOrigin(connSlot.connection.origin);
    if (lookedUp) {
      connSlot.connectionId = lookedUp;
      return lookedUp;
    }
    return connSlot.connection.key;
  };

  const startComputerOffscreenStillPoller = (
    connSlot: ManagedConnectionSlot,
    slot: PublisherTargetSlot,
    streamEpoch: number,
  ): void => {
    stopOffscreenStillPoller(slot);
    slot.activeMode = "jpeg-computer-still";
    const capturedConnGen = connSlot.generation;
    const capturedOffscreenGen = slot.offscreenGen;
    const origin = connSlot.connection.origin;
    const targetId = slot.targetId;

    const isStillAuthorized = (): boolean => {
      if (disposed) return false;
      const currentConn = managedSlots.get(origin);
      if (!currentConn || currentConn !== connSlot || currentConn.generation !== capturedConnGen) return false;
      if (!currentConn.socket?.isOpen()) return false;
      if (slot.offscreenGen !== capturedOffscreenGen) return false;
      if (slot.activeMode !== "jpeg-computer-still") return false;
      if (slot.fsm.status !== "fallback" || slot.fsm.mode !== "jpeg" || slot.fsm.streamEpoch !== streamEpoch || slot.fsm.viewerCount <= 0) {
        return false;
      }
      const target = currentConn.computerTargets.get(targetId);
      if (!target || !target.offscreen || target.minimized === true) return false;
      return true;
    };

    const nextIntervalMs = (receivedFrame: boolean): number => {
      const profile = VIEWER_CAPTURE_PROFILES[slot.fsm.quality];
      const base = Math.max(OFFSCREEN_STILL_MIN_INTERVAL_MS, profile.intervalMs);
      return receivedFrame ? base : Math.max(base, OFFSCREEN_STILL_IDLE_RETRY_MS);
    };

    const scheduleNext = (delayMs: number): void => {
      if (!isStillAuthorized()) return;
      if (slot.offscreenTimer !== null) {
        cancel(slot.offscreenTimer);
      }
      slot.offscreenTimer = schedule(() => {
        slot.offscreenTimer = null;
        void pollOnce();
      }, delayMs);
    };

    const pollOnce = async (): Promise<void> => {
      if (!isStillAuthorized() || slot.offscreenInFlight) return;
      slot.offscreenInFlight = true;
      const controller = new AbortController();
      slot.offscreenAbort = controller;
      let sent = false;
      try {
        const url = `${origin}${DESKTOP_OFFSCREEN_PREVIEW_STILL_PATH}?${REMOTE_PREVIEW_TARGET_PARAM}=${encodeURIComponent(targetId)}`;
        const response = await fetchImpl(url, {
          method: "POST",
          headers: {
            Origin: origin,
            "User-Agent": deps.userAgent(),
          },
          signal: controller.signal,
        });
        if (!isStillAuthorized()) return;
        if (response.status === 200) {
          const buf = new Uint8Array(await response.arrayBuffer());
          // 완료 후 권한·대상·세대·연결 상태를 한 번 더 검증해 폐기 이후 늦은 결과 전달을 차단한다.
          if (!isStillAuthorized()) return;
          if (
            buf.byteLength >= 3
            && buf.byteLength <= REMOTE_STREAM_MAX_MEDIA_PAYLOAD_BYTES
            && buf[0] === 0xff
            && buf[1] === 0xd8
            && buf[2] === 0xff
          ) {
            // 정적 화면에서 동일한 스틸 JPEG 가 반복되면 중복 송신을 건너뛰고 유휴 주기로 완화한다.
            if (!bytesEqual(slot.lastSentJpeg, buf)) {
              const dims = parseJpegDimensions(buf) ?? { width: 1280, height: 720 };
              slot.seq += 1;
              const packet = encodeRemoteStreamPacket({
                kind: "jpeg",
                header: {
                  channel: "computer-use",
                  targetId,
                  streamEpoch,
                  seq: slot.seq,
                  capturedAtMs: Math.max(0, Math.round(now())),
                  width: dims.width,
                  height: dims.height,
                },
                data: buf,
              });
              if (isStillAuthorized()) {
                connSlot.socket?.send(packet);
                slot.lastSentJpeg = buf;
                sent = true;
              }
            }
          }
        }
      } catch {
        // 중단 또는 일시 오류는 다음 주기로 넘긴다.
      } finally {
        if (slot.offscreenAbort === controller) {
          slot.offscreenAbort = null;
        }
        slot.offscreenInFlight = false;
        if (isStillAuthorized()) {
          scheduleNext(nextIntervalMs(sent));
        }
      }
    };

    void pollOnce();
  };

  const applyBrowserJpegFallback = (
    connSlot: ManagedConnectionSlot,
    slot: PublisherTargetSlot,
    streamEpoch: number,
    quality: RemoteStreamQuality,
  ): void => {
    const origin = connSlot.connection.origin;
    const info = deps.getBrowserView(origin, slot.targetId);
    if (!info || !info.attached) {
      deps.setBrowserJpegFallback(origin, slot.targetId, null);
      slot.activeMode = "idle";
      return;
    }
    if (!info.watching) {
      deps.setBrowserJpegFallback(origin, slot.targetId, null);
      slot.waitingBrowserWatch = true;
      slot.activeMode = "idle";
      return;
    }
    slot.activeMode = "jpeg-browser-cdp";
    deps.setBrowserJpegFallback(origin, slot.targetId, {
      quality,
      onFrame: (frame: ViewerFrame) => {
        if (disposed) return;
        const currentConn = managedSlots.get(origin);
        if (!currentConn || currentConn !== connSlot || !currentConn.socket?.isOpen()) return;
        if (slot.activeMode !== "jpeg-browser-cdp") return;
        if (slot.fsm.status !== "fallback" || slot.fsm.mode !== "jpeg" || slot.fsm.streamEpoch !== streamEpoch || slot.fsm.viewerCount <= 0) {
          return;
        }
        const currentInfo = deps.getBrowserView(origin, slot.targetId);
        if (!currentInfo || !currentInfo.attached || !currentInfo.watching) return;
        const jpeg = new Uint8Array(frame.jpeg.buffer, frame.jpeg.byteOffset, frame.jpeg.byteLength);
        if (jpeg.byteLength < 3 || jpeg.byteLength > REMOTE_STREAM_MAX_MEDIA_PAYLOAD_BYTES) return;
        if (jpeg[0] !== 0xff || jpeg[1] !== 0xd8 || jpeg[2] !== 0xff) return;
        if (bytesEqual(slot.lastSentJpeg, jpeg)) return;
        slot.seq += 1;
        try {
          const packet = encodeRemoteStreamPacket({
            kind: "jpeg",
            header: {
              channel: "browser",
              targetId: slot.targetId,
              streamEpoch,
              seq: slot.seq,
              capturedAtMs: Math.max(0, Math.round(now())),
              width: Math.max(1, Math.min(16_384, Math.round(frame.width))),
              height: Math.max(1, Math.min(16_384, Math.round(frame.height))),
              ...(frame.cssWidth !== undefined ? { cssWidth: Math.max(1, Math.min(16_384, Math.round(frame.cssWidth))) } : {}),
              ...(frame.cssHeight !== undefined ? { cssHeight: Math.max(1, Math.min(16_384, Math.round(frame.cssHeight))) } : {}),
            },
            data: jpeg,
          });
          if (currentConn.socket.send(packet)) {
            slot.lastSentJpeg = new Uint8Array(jpeg);
          }
        } catch {
          // ignore invalid frame metadata
        }
      },
    });
  };

  const executeActions = (
    connSlot: ManagedConnectionSlot,
    slot: PublisherTargetSlot,
    actions: readonly RemoteStreamPublisherAction[],
  ): void => {
    const origin = connSlot.connection.origin;
    for (const action of actions) {
      switch (action.type) {
        case "send-stream-state": {
          sendControl(connSlot, action.message);
          break;
        }
        case "stop-capture": {
          stopTargetActivity(connSlot, slot);
          break;
        }
        case "start-video": {
          // GPU 비디오 시작 전 모든 폴백 경로(CDP 스크린캐스트·offscreen 스틸)를 먼저 끈다.
          stopTargetActivity(connSlot, slot);
          slot.seq = 0;

          if (slot.channel === "computer-use") {
            const target = connSlot.computerTargets.get(slot.targetId);
            if (!target || target.minimized === true) {
              slot.activeMode = "idle";
              break;
            }
            if (!target.hasTrack) {
              if (target.offscreen) {
                dispatchFsm(connSlot, slot, { type: "capture-unavailable", reason: "offscreen-capture" });
              } else {
                slot.activeMode = "idle";
              }
              break;
            }
            slot.activeMode = "video";
            deps.emitCommand({
              op: "start-video",
              streamKey: slot.streamKey,
              connectionId: effectiveConnectionId(connSlot),
              channel: "computer-use",
              targetId: slot.targetId,
              streamEpoch: action.streamEpoch,
              codec: action.codec,
              quality: action.quality,
            });
            break;
          }

          // channel === "browser"
          const info = deps.getBrowserView(origin, slot.targetId);
          if (!info) {
            dispatchFsm(connSlot, slot, { type: "target-ended", reason: "target-closed" });
            break;
          }
          if (!info.attached) {
            dispatchFsm(connSlot, slot, { type: "capture-unavailable", reason: "capture-unavailable" });
            break;
          }
          if (info.emulated) {
            dispatchFsm(connSlot, slot, { type: "capture-unavailable", reason: "offscreen-capture" });
            break;
          }
          if (!info.watching) {
            // 브라우저 감시 탭 구독은 watch 확인 뒤에만 연다. watch 알림이 오면 즉시 재시도한다.
            slot.waitingBrowserWatch = true;
            slot.activeMode = "idle";
            break;
          }
          const consoleContents = deps.getConsoleContents();
          if (!consoleContents || (typeof consoleContents.isDestroyed === "function" && consoleContents.isDestroyed())) {
            dispatchFsm(connSlot, slot, { type: "capture-unavailable", reason: "capture-unavailable" });
            break;
          }
          slot.activeMode = "video";
          deps.emitCommand({
            op: "start-video",
            streamKey: slot.streamKey,
            connectionId: effectiveConnectionId(connSlot),
            channel: "browser",
            targetId: slot.targetId,
            streamEpoch: action.streamEpoch,
            codec: action.codec,
            quality: action.quality,
            cssWidth: info.cssWidth,
            cssHeight: info.cssHeight,
          });
          if (!startBrowserFrameSubscription(connSlot, slot, info, action.streamEpoch)) {
            slot.activeMode = "idle";
            deps.emitCommand({ op: "stop", streamKey: slot.streamKey });
            dispatchFsm(connSlot, slot, { type: "capture-unavailable", reason: "capture-unavailable" });
          }
          break;
        }
        case "start-jpeg": {
          stopTargetActivity(connSlot, slot);
          slot.seq = 0;

          if (slot.channel === "browser") {
            const info = deps.getBrowserView(origin, slot.targetId);
            if (!info) {
              dispatchFsm(connSlot, slot, { type: "target-ended", reason: "target-closed" });
              break;
            }
            applyBrowserJpegFallback(connSlot, slot, action.streamEpoch, action.quality);
            break;
          }

          // channel === "computer-use"
          const target = connSlot.computerTargets.get(slot.targetId);
          if (!target || target.minimized === true) {
            slot.activeMode = "idle";
            break;
          }
          if (target.hasTrack && !target.offscreen) {
            slot.activeMode = "jpeg-renderer";
            deps.emitCommand({
              op: "start-jpeg",
              streamKey: slot.streamKey,
              connectionId: effectiveConnectionId(connSlot),
              channel: "computer-use",
              targetId: slot.targetId,
              streamEpoch: action.streamEpoch,
              quality: action.quality,
              reason: action.reason,
            });
          } else if (target.offscreen) {
            startComputerOffscreenStillPoller(connSlot, slot, action.streamEpoch);
          } else {
            slot.activeMode = "idle";
          }
          break;
        }
        case "emit-keyframe": {
          if (slot.activeMode === "video") {
            deps.emitCommand({
              op: "emit-keyframe",
              streamKey: slot.streamKey,
              streamEpoch: action.streamEpoch,
            });
          }
          break;
        }
        case "reconfigure-quality": {
          if (slot.activeMode === "video" || slot.activeMode === "jpeg-renderer") {
            deps.emitCommand({
              op: "reconfigure-quality",
              streamKey: slot.streamKey,
              streamEpoch: action.streamEpoch,
              mode: action.mode,
              quality: action.quality,
            });
          } else if (slot.activeMode === "jpeg-browser-cdp") {
            applyBrowserJpegFallback(connSlot, slot, action.streamEpoch, action.quality);
          }
          break;
        }
      }
    }
  };

  const dispatchFsm = (
    connSlot: ManagedConnectionSlot,
    slot: PublisherTargetSlot,
    event: RemoteStreamPublisherEvent,
  ): void => {
    const prevEpoch = slot.fsm.streamEpoch;
    const { state, actions } = transitionRemoteStreamPublisher(slot.fsm, event);
    slot.fsm = state;
    if (state.streamEpoch !== prevEpoch) {
      slot.seq = 0;
      slot.lastSentJpeg = null;
    }
    executeActions(connSlot, slot, actions);
  };

  const handleHubMessage = (connSlot: ManagedConnectionSlot, raw: Uint8Array | string): void => {
    if (disposed || managedSlots.get(connSlot.connection.origin) !== connSlot) return;
    if (typeof raw === "string") return;
    const decoded = decodeRemoteStreamPacket(raw);
    if (!decoded.ok || decoded.packet.kind !== "control") return;
    const msg = decoded.packet.message;
    switch (msg.type) {
      case "hello-ack":
      case "error":
        return;
      case "target-demand": {
        const mapKey = targetMapKey(msg.channel, msg.targetId);
        const existing = connSlot.targets.get(mapKey);
        if (!existing && msg.viewerCount <= 0) return;
        const slot = existing ?? getOrCreateSlot(connSlot, msg.channel, msg.targetId);
        // 이전 타깃 종료 후 새 수요가 들어오면 fresh FSM 으로 재개한다.
        if (slot.fsm.status === "ended" && msg.viewerCount > 0) {
          slot.fsm = createRemoteStreamPublisherState(
            { channel: msg.channel, targetId: msg.targetId },
            resolvedCapabilities(),
            msg.quality,
          );
        }
        if (msg.viewerCount > slot.fsm.viewerCount || msg.keyframeRequestSeq > slot.fsm.lastKeyframeRequestSeq) {
          slot.lastSentJpeg = null;
        }
        slot.lastDemand = msg;
        dispatchFsm(connSlot, slot, { type: "demand", message: msg });
        const targetMissing = slot.channel === "browser"
          ? !deps.getBrowserView(connSlot.connection.origin, slot.targetId)
          : !connSlot.computerTargets.has(slot.targetId);
        if (slot.fsm.status === "ended" || (msg.viewerCount <= 0 && targetMissing)) {
          stopTargetActivity(connSlot, slot);
          slot.lastSentJpeg = null;
          connSlot.targets.delete(mapKey);
          streamKeyIndex.delete(slot.streamKey);
        }
        return;
      }
      case "request-keyframe": {
        const slot = connSlot.targets.get(targetMapKey(msg.channel, msg.targetId));
        if (!slot) return;
        slot.lastSentJpeg = null;
        dispatchFsm(connSlot, slot, {
          type: "request-keyframe",
          reason: msg.reason,
        });
        return;
      }
      default:
        return;
    }
  };

  const stopAllTargetsForConnection = (connSlot: ManagedConnectionSlot): void => {
    for (const slot of connSlot.targets.values()) {
      stopTargetActivity(connSlot, slot);
      streamKeyIndex.delete(slot.streamKey);
    }
    connSlot.targets.clear();
  };

  const scheduleReconnect = (connSlot: ManagedConnectionSlot): void => {
    if (disposed || managedSlots.get(connSlot.connection.origin) !== connSlot) return;
    if (connSlot.reconnectTimer !== null || connSlot.connecting || connSlot.socket?.isOpen()) return;
    const delay = RECONNECT_DELAYS_MS[Math.min(connSlot.reconnectAttempt, RECONNECT_DELAYS_MS.length - 1)]!;
    connSlot.reconnectAttempt += 1;
    connSlot.reconnectTimer = schedule(() => {
      connSlot.reconnectTimer = null;
      void connectPublisherSocket(connSlot);
    }, delay);
  };

  const connectPublisherSocket = async (connSlot: ManagedConnectionSlot): Promise<void> => {
    if (disposed || managedSlots.get(connSlot.connection.origin) !== connSlot) return;
    if (capabilities === null) return;
    if (connSlot.connecting || connSlot.socket?.isOpen()) return;
    if (!isLoopbackConsoleOrigin(connSlot.connection.origin)) return;

    connSlot.connecting = true;
    let shouldReconnect = false;
    try {
      const socket = await deps.openPublisherSocket({
        connectionId: effectiveConnectionId(connSlot),
        origin: connSlot.connection.origin,
        extraHeaders: {
          ...managedBrowserHeaders(connSlot.connection),
          "User-Agent": deps.userAgent(),
        },
        onMessage: (data) => handleHubMessage(connSlot, data),
        onClose: () => {
          if (connSlot.socket === socket) {
            connSlot.socket = null;
          }
          stopAllTargetsForConnection(connSlot);
          scheduleReconnect(connSlot);
        },
      });
      if (disposed || managedSlots.get(connSlot.connection.origin) !== connSlot) {
        socket.close(1001, "connection_removed");
        return;
      }
      connSlot.socket = socket;
      connSlot.reconnectAttempt = 0;
      sendControl(connSlot, {
        type: "hello",
        version: REMOTE_STREAM_PROTOCOL_VERSION,
        capabilities: resolvedCapabilities(),
      });
    } catch (error) {
      log(`remote-stream publisher connect failed key=${connSlot.connection.key}: ${error instanceof Error ? error.message : "unknown"}`);
      shouldReconnect = true;
    } finally {
      connSlot.connecting = false;
    }
    if (shouldReconnect) {
      scheduleReconnect(connSlot);
    }
  };

  const teardownConnectionSlot = (connSlot: ManagedConnectionSlot): void => {
    if (connSlot.reconnectTimer !== null) {
      cancel(connSlot.reconnectTimer);
      connSlot.reconnectTimer = null;
    }
    stopAllTargetsForConnection(connSlot);
    const socket = connSlot.socket;
    connSlot.socket = null;
    if (socket) {
      socket.close(1001, "managed_connection_removed");
    }
    connSlot.computerTargets.clear();
  };

  const reevaluateComputerTarget = (
    connSlot: ManagedConnectionSlot,
    targetId: string,
    prev: BridgeComputerStreamTargetMeta | undefined,
    next: BridgeComputerStreamTargetMeta | undefined,
  ): void => {
    const mapKey = targetMapKey("computer-use", targetId);
    const slot = connSlot.targets.get(mapKey);
    if (!slot) return;

    if (!next) {
      stopTargetActivity(connSlot, slot);
      if (slot.fsm.viewerCount > 0 || (slot.fsm.status !== "idle" && slot.fsm.status !== "ended")) {
        dispatchFsm(connSlot, slot, { type: "target-ended", reason: "target-closed" });
      }
      slot.lastSentJpeg = null;
      connSlot.targets.delete(mapKey);
      streamKeyIndex.delete(slot.streamKey);
      return;
    }

    if (next.minimized === true) {
      stopTargetActivity(connSlot, slot);
      return;
    }

    if (slot.fsm.viewerCount <= 0) {
      stopTargetActivity(connSlot, slot);
      return;
    }

    const wasMinimized = prev?.minimized === true;
    const trackLost = prev?.hasTrack === true && !next.hasTrack;
    const trackGained = prev?.hasTrack !== true && next.hasTrack;
    const offscreenChanged = prev?.offscreen !== next.offscreen;

    if (trackLost) {
      stopTargetActivity(connSlot, slot);
      if (next.offscreen) {
        if (slot.fsm.status === "live") {
          dispatchFsm(connSlot, slot, { type: "capture-unavailable", reason: "offscreen-capture" });
        } else if (slot.fsm.status === "fallback") {
          startComputerOffscreenStillPoller(connSlot, slot, slot.fsm.streamEpoch);
        }
      }
      return;
    }

    if (wasMinimized || trackGained || offscreenChanged || slot.activeMode === "idle") {
      if (slot.fsm.status === "live" && slot.fsm.mode !== "jpeg") {
        if (next.hasTrack) {
          executeActions(connSlot, slot, [{
            type: "start-video",
            codec: slot.fsm.mode,
            quality: slot.fsm.quality,
            streamEpoch: slot.fsm.streamEpoch,
          }]);
        } else if (next.offscreen) {
          dispatchFsm(connSlot, slot, { type: "capture-unavailable", reason: "offscreen-capture" });
        } else {
          stopTargetActivity(connSlot, slot);
        }
      } else if (slot.fsm.status === "fallback") {
        if (trackGained && !next.offscreen && slot.fsm.fallbackReason === "offscreen-capture") {
          dispatchFsm(connSlot, slot, { type: "capture-available" });
        }
        executeActions(connSlot, slot, [{
          type: "start-jpeg",
          quality: slot.fsm.quality,
          streamEpoch: slot.fsm.streamEpoch,
          reason: slot.fsm.fallbackReason ?? "offscreen-capture",
        }]);
      } else if (slot.fsm.status === "ended" && slot.lastDemand && slot.lastDemand.viewerCount > 0) {
        slot.fsm = createRemoteStreamPublisherState(
          { channel: "computer-use", targetId },
          resolvedCapabilities(),
          slot.lastDemand.quality,
        );
        dispatchFsm(connSlot, slot, { type: "demand", message: slot.lastDemand });
      }
    }
  };

  return {
    syncManagedConnections(connections) {
      if (disposed) return;
      const wanted = new Map<string, ManagedBrowserConnection>();
      for (const conn of connections) {
        if (isLoopbackConsoleOrigin(conn.origin)) {
          wanted.set(conn.origin, conn);
        }
      }
      for (const [origin, slot] of [...managedSlots.entries()]) {
        const next = wanted.get(origin);
        if (next && next.token === slot.connection.token && next.ownerId === slot.connection.ownerId) {
          continue;
        }
        managedSlots.delete(origin);
        teardownConnectionSlot(slot);
      }
      for (const [origin, conn] of wanted.entries()) {
        if (managedSlots.has(origin)) continue;
        const connSlot: ManagedConnectionSlot = {
          connection: conn,
          connectionId: deps.resolveConnectionIdByOrigin(origin),
          generation: ++nextConnGeneration,
          socket: null,
          connecting: false,
          reconnectAttempt: 0,
          reconnectTimer: null,
          computerTargets: new Map(),
          targets: new Map(),
        };
        managedSlots.set(origin, connSlot);
        if (capabilities !== null) {
          void connectPublisherSocket(connSlot);
        }
      }
      if (managedSlots.size === 0) {
        clearCapabilityWaitTimer();
      } else if (capabilities === null) {
        ensureCapabilityProbeFallbackTimer();
      }
    },

    reportCapabilities(nextCapabilities) {
      if (disposed) {
        return { ok: true };
      }
      const wasUnprobed = capabilities === null;
      const changed = wasUnprobed || JSON.stringify(nextCapabilities) !== JSON.stringify(capabilities);
      capabilities = nextCapabilities;
      clearCapabilityWaitTimer();
      if (!changed) {
        return { ok: true };
      }
      for (const connSlot of managedSlots.values()) {
        for (const slot of connSlot.targets.values()) {
          // 실제 수요별 폴백 잠금(`fallbackLockedForDemand`)은 유지하고, 새 수요·협상에만 최신 능력을 반영한다.
          slot.fsm = {
            ...slot.fsm,
            capabilities: nextCapabilities,
          };
        }
        if (connSlot.socket?.isOpen()) {
          sendControl(connSlot, {
            type: "hello",
            version: REMOTE_STREAM_PROTOCOL_VERSION,
            capabilities: nextCapabilities,
          });
        } else if (!connSlot.connecting && connSlot.reconnectTimer === null) {
          void connectPublisherSocket(connSlot);
        }
      }
      return { ok: true };
    },

    syncComputerTargets(input) {
      if (disposed) return { ok: true };
      const record = deps.resolveConnection(input.connectionId);
      if (!record || record.requiresJoin || !record.approved || record.closed || !record.origin) {
        return { ok: true };
      }
      const connSlot = managedSlots.get(record.origin);
      if (!connSlot) {
        return { ok: true };
      }
      connSlot.connectionId = input.connectionId;

      const prevTargets = new Map(connSlot.computerTargets);
      const nextTargets = new Map<string, BridgeComputerStreamTargetMeta>();
      for (const target of input.targets) {
        nextTargets.set(target.targetId, target);
      }
      connSlot.computerTargets.clear();
      for (const [id, target] of nextTargets.entries()) {
        connSlot.computerTargets.set(id, target);
      }

      const allTargetIds = new Set([...prevTargets.keys(), ...nextTargets.keys()]);
      for (const targetId of allTargetIds) {
        reevaluateComputerTarget(connSlot, targetId, prevTargets.get(targetId), nextTargets.get(targetId));
      }
      return { ok: true };
    },

    sendPacket(input) {
      if (disposed) return { ok: false };
      const binding = streamKeyIndex.get(input.streamKey);
      if (!binding) return { ok: false };
      const { connSlot, slot } = binding;
      if (managedSlots.get(connSlot.connection.origin) !== connSlot) return { ok: false };
      if (!connSlot.socket?.isOpen()) return { ok: false };
      if (slot.fsm.viewerCount <= 0 || slot.fsm.status === "idle" || slot.fsm.status === "ended") {
        return { ok: false };
      }
      if (slot.activeMode !== "video" && slot.activeMode !== "jpeg-renderer") {
        return { ok: false };
      }

      const decoded = decodeRemoteStreamPacket(input.packet);
      if (!decoded.ok) {
        return { ok: false };
      }
      const { packet } = decoded;
      // 렌더러는 제어 패킷을 위조할 수 없다. 미디어/디코더 구성만 통과한다.
      if (packet.kind === "control") {
        return { ok: false };
      }
      if (
        packet.header.channel !== slot.channel
        || packet.header.targetId !== slot.targetId
        || packet.header.streamEpoch !== slot.fsm.streamEpoch
      ) {
        return { ok: false };
      }
      if (slot.fsm.status === "live" && packet.kind === "jpeg") {
        return { ok: false };
      }
      if (slot.fsm.status === "fallback" && packet.kind !== "jpeg") {
        return { ok: false };
      }

      if (slot.channel === "computer-use") {
        const target = connSlot.computerTargets.get(slot.targetId);
        if (!target || !target.hasTrack || target.minimized === true) {
          return { ok: false };
        }
      } else {
        const info = deps.getBrowserView(connSlot.connection.origin, slot.targetId);
        if (!info || !info.attached || !info.watching) {
          return { ok: false };
        }
      }

      const sent = connSlot.socket.send(input.packet);
      if (sent && slot.channel === "browser" && slot.browserSub && slot.browserSub.streamEpoch === slot.fsm.streamEpoch) {
        // 2초 안전망은 현재 epoch 검증을 통과한 decoder-config + key 패킷이 실제 업링크 송신에 성공했을 때만 해제한다.
        if (packet.kind === "decoder-config") {
          slot.browserSub.sentDecoderConfigForEpoch = true;
        } else if (
          packet.kind === "video-chunk"
          && packet.header.chunkType === "key"
          && slot.browserSub.sentDecoderConfigForEpoch
        ) {
          slot.browserSub.sentUsableKeyframeForEpoch = true;
          if (slot.browserSub.firstVideoTimer !== null) {
            cancel(slot.browserSub.firstVideoTimer);
            slot.browserSub.firstVideoTimer = null;
          }
        }
      }
      return { ok: sent };
    },

    reportTargetEvent(input) {
      if (disposed) return { ok: true };
      const binding = streamKeyIndex.get(input.streamKey);
      if (!binding) return { ok: true };
      const { connSlot, slot } = binding;
      if (managedSlots.get(connSlot.connection.origin) !== connSlot) return { ok: true };
      if (input.streamEpoch !== slot.fsm.streamEpoch) {
        return { ok: true };
      }
      if (input.event === "capture-unavailable") {
        stopBrowserFrameSubscription(slot);
        dispatchFsm(connSlot, slot, { type: "capture-unavailable", reason: input.reason });
        return { ok: true };
      }
      if (input.event === "encoder-failed") {
        stopBrowserFrameSubscription(slot);
        dispatchFsm(connSlot, slot, { type: "encoder-failed", codec: input.codec, reason: input.reason });
        return { ok: true };
      }
      if (input.event === "keyframe-emitted") {
        dispatchFsm(connSlot, slot, { type: "keyframe-emitted" });
        return { ok: true };
      }
      return { ok: true };
    },

    ackFrame(input) {
      if (disposed || !inFlightRawFrame) return { ok: true };
      if (
        inFlightRawFrame.streamKey !== input.streamKey
        || inFlightRawFrame.streamEpoch !== input.streamEpoch
        || inFlightRawFrame.frameSeq !== input.frameSeq
      ) {
        return { ok: true };
      }
      const binding = streamKeyIndex.get(input.streamKey);
      if (!binding) {
        clearInFlightRawFrame();
        return { ok: true };
      }
      const { connSlot, slot } = binding;
      const sub = slot.browserSub;
      if (!sub || sub.subGen !== inFlightRawFrame.subGen || !isSubscriptionAuthorized(connSlot, slot, sub)) {
        clearInFlightRawFrame();
        if (sub) stopBrowserFrameSubscription(slot);
        drainPendingRawFrames();
        return { ok: true };
      }
      clearInFlightRawFrame();
      drainPendingRawFrames();
      return { ok: true };
    },

    onBrowserWatchChanged(origin, viewId, watching) {
      if (disposed) return;
      const connSlot = managedSlots.get(origin);
      if (!connSlot) return;
      const slot = connSlot.targets.get(targetMapKey("browser", viewId));
      if (!slot) return;
      if (!watching) {
        const alreadyPaused = slot.browserWatchPaused;
        const alreadyWaitingInitial = slot.waitingBrowserWatch && !alreadyPaused;
        stopTargetActivity(connSlot, slot);
        if (slot.fsm.viewerCount > 0 && (slot.fsm.status === "live" || slot.fsm.status === "fallback")) {
          if (alreadyWaitingInitial) {
            // 초기 demand 뒤 첫 watch 전이므로 wire paused를 보내지 않고 초기 대기만 유지한다.
            slot.waitingBrowserWatch = true;
            slot.browserWatchPaused = false;
            return;
          }
          if (!alreadyPaused) {
            // 활성 감시 철회 시 즉시 wire epoch를 올려 허브 캐시·latestVideoSeq/latestJpegSeq를 폐기하고 paused를 알린다.
            const pausedEpoch = slot.fsm.streamEpoch + 1;
            slot.fsm = {
              ...slot.fsm,
              streamEpoch: pausedEpoch,
              pendingKeyframe: slot.fsm.mode !== "jpeg",
            };
            slot.seq = 0;
            slot.lastSentJpeg = null;
            sendControl(connSlot, {
              type: "stream-state",
              channel: "browser",
              targetId: slot.targetId,
              streamEpoch: pausedEpoch,
              mode: slot.fsm.mode,
              status: "paused",
            });
          }
          slot.waitingBrowserWatch = true;
          slot.browserWatchPaused = true;
        }
        return;
      }

      if (!slot.waitingBrowserWatch || slot.fsm.viewerCount <= 0) return;
      if (slot.fsm.status !== "live" && slot.fsm.status !== "fallback") return;
      const currentInfo = deps.getBrowserView(origin, slot.targetId);
      if (!currentInfo || !currentInfo.watching) return;

      const wasPaused = slot.browserWatchPaused;
      slot.waitingBrowserWatch = false;
      slot.browserWatchPaused = false;

      // 재승인 시에는 반드시 새 wire epoch로 올려 새 encoder seq=1/config+key·새 JPEG seq=1이
      // 허브 latestVideoSeq/latestJpegSeq에 무시되지 않고 이전 ack(frameSeq=1)와도 충돌하지 않게 한다.
      const nextEpoch = wasPaused ? slot.fsm.streamEpoch + 1 : slot.fsm.streamEpoch;
      if (wasPaused) {
        slot.fsm = {
          ...slot.fsm,
          streamEpoch: nextEpoch,
          pendingKeyframe: slot.fsm.mode !== "jpeg",
        };
      }

      if (slot.fsm.status === "live" && slot.fsm.mode !== "jpeg") {
        executeActions(connSlot, slot, [{
          type: "start-video",
          codec: slot.fsm.mode,
          quality: slot.fsm.quality,
          streamEpoch: nextEpoch,
        }]);
        if (wasPaused && slot.activeMode === "video" && slot.fsm.status === "live" && slot.fsm.streamEpoch === nextEpoch) {
          sendControl(connSlot, {
            type: "stream-state",
            channel: "browser",
            targetId: slot.targetId,
            streamEpoch: nextEpoch,
            mode: slot.fsm.mode,
            status: "live",
          });
        }
        return;
      }

      const reason = slot.fsm.fallbackReason ?? "viewer-fallback";
      executeActions(connSlot, slot, [{
        type: "start-jpeg",
        quality: slot.fsm.quality,
        streamEpoch: nextEpoch,
        reason,
      }]);
      if (wasPaused && slot.activeMode === "jpeg-browser-cdp" && slot.fsm.status === "fallback" && slot.fsm.streamEpoch === nextEpoch) {
        sendControl(connSlot, {
          type: "stream-state",
          channel: "browser",
          targetId: slot.targetId,
          streamEpoch: nextEpoch,
          mode: "jpeg",
          status: "fallback",
          reason,
        });
      }
    },

    onBrowserViewClosed(origin, viewId) {
      if (disposed) return;
      const connSlot = managedSlots.get(origin);
      if (!connSlot) return;
      const mapKey = targetMapKey("browser", viewId);
      const slot = connSlot.targets.get(mapKey);
      if (!slot) return;
      stopTargetActivity(connSlot, slot);
      dispatchFsm(connSlot, slot, { type: "target-ended", reason: "target-closed" });
      slot.lastSentJpeg = null;
      connSlot.targets.delete(mapKey);
      streamKeyIndex.delete(slot.streamKey);
    },

    onBrowserViewViewportChanged(origin, viewId, info) {
      if (disposed) return;
      const connSlot = managedSlots.get(origin);
      if (!connSlot) return;
      const slot = connSlot.targets.get(targetMapKey("browser", viewId));
      if (!slot || slot.fsm.viewerCount <= 0) return;
      if (slot.activeMode === "video") {
        if (info.emulated) {
          dispatchFsm(connSlot, slot, { type: "capture-unavailable", reason: "offscreen-capture" });
          return;
        }
        deps.emitCommand({
          op: "update-viewport",
          streamKey: slot.streamKey,
          cssWidth: info.cssWidth,
          cssHeight: info.cssHeight,
        });
        const sub = slot.browserSub;
        if (sub && !(typeof sub.contents.isDestroyed === "function" && sub.contents.isDestroyed())) {
          try {
            sub.contents.invalidate?.();
          } catch {
            // ignore destroyed/already-unsubscribed WebContents
          }
          if (typeof sub.contents.capturePage === "function") {
            if (sub.viewportSyncTimer !== null) {
              cancel(sub.viewportSyncTimer);
              sub.viewportSyncTimer = null;
            }
            const seqAtChange = sub.nextFrameSeq;
            sub.viewportSyncTimer = schedule(() => {
              sub.viewportSyncTimer = null;
              if (disposed || slot.browserSub !== sub || sub.nextFrameSeq !== seqAtChange || sub.pendingImage !== null) {
                return;
              }
              if (!isSubscriptionAuthorized(connSlot, slot, sub)) return;
              void sub.contents.capturePage!({ x: 0, y: 0, width: 0, height: 0 }, { stayHidden: false, stayAwake: true })
                .then((image) => {
                  if (disposed || slot.browserSub !== sub || sub.nextFrameSeq !== seqAtChange) return;
                  const currentInfo = isSubscriptionAuthorized(connSlot, slot, sub);
                  if (!currentInfo) return;
                  const nativeImg = image as unknown as SubscribableNativeImage;
                  if (!nativeImg || (typeof nativeImg.isEmpty === "function" && nativeImg.isEmpty())) return;
                  if (inFlightRawFrame !== null) {
                    if (sub.pendingImage === null) sub.pendingImage = nativeImg;
                    return;
                  }
                  dispatchNativeImage(connSlot, slot, sub, nativeImg, currentInfo);
                })
                .catch(() => undefined);
            }, INITIAL_BROWSER_FRAME_BOOTSTRAP_MS);
          }
        }
      }
    },

    dispose() {
      if (disposed) return;
      disposed = true;
      clearCapabilityWaitTimer();
      clearInFlightRawFrame();
      for (const connSlot of [...managedSlots.values()]) {
        teardownConnectionSlot(connSlot);
      }
      managedSlots.clear();
      streamKeyIndex.clear();
    },
  };
}
