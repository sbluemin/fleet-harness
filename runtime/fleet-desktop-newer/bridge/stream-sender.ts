/**
 * `streamSender` domain bridge contract for the managed Desktop remote stream publisher.
 *
 * Pure TypeScript only — MUST NOT import Node, DOM, or Electron modules.
 * Restricted strictly to the registered main screen document (`allowedRoles: ["main"]`,
 * `detachedAllowed: false`). Carries zero server origins, hosts, ports, lock tokens, or cookies.
 */

import {
  REMOTE_STREAM_ENVELOPE_HEADER_BYTES,
  REMOTE_STREAM_MAX_PACKET_BYTES,
  isRemoteStreamCapabilities,
  isRemoteStreamTargetId,
  isRemoteStreamVideoCodec,
  type RemoteStreamCapabilities,
  type RemoteStreamChannel,
  type RemoteStreamFallbackReason,
  type RemoteStreamMediaMode,
  type RemoteStreamQuality,
  type RemoteStreamVideoCodec,
} from "@fleet-console/protocol/foundation/remote-stream/contract";

import { isValidConnectionId } from "./connections.js";
import type { BridgeActionSpec, BridgeEventSpec } from "./shell.js";

export const MAX_STREAM_KEY_LENGTH = 128;
export const MAX_SYNCED_COMPUTER_TARGETS = 32;

const STREAM_KEY_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/u;

export interface BridgeComputerStreamTargetMeta {
  readonly targetId: string;
  readonly hasTrack: boolean;
  readonly offscreen: boolean;
  readonly minimized?: boolean;
}

export interface BridgeStreamSenderSyncComputerTargetsInput {
  readonly connectionId: string;
  readonly targets: readonly BridgeComputerStreamTargetMeta[];
}

export interface BridgeStreamSenderSendPacketInput {
  readonly streamKey: string;
  readonly packet: Uint8Array;
}

export interface BridgeStreamSenderAckFrameInput {
  readonly streamKey: string;
  readonly streamEpoch: number;
  readonly frameSeq: number;
}

export interface BridgeStreamSenderRawFrame {
  readonly streamKey: string;
  readonly streamEpoch: number;
  readonly frameSeq: number;
  readonly width: number;
  readonly height: number;
  readonly timestampUs: number;
  readonly pixelFormat: "BGRA";
  readonly bgra?: Uint8Array;
  /** App-origin frame lane path (`/__frame/<id>`) fetched as Uint8Array by the screen adapter. */
  readonly frameUrl?: string;
  /** Bare frame id under `/__frame/<id>` (alternative to `frameUrl`). */
  readonly frameId?: string;
  readonly cssWidth?: number;
  readonly cssHeight?: number;
}

export type BridgeStreamSenderTargetEvent =
  | {
      readonly streamKey: string;
      readonly streamEpoch: number;
      readonly event: "capture-unavailable";
      readonly reason: "capture-unavailable" | "offscreen-capture";
    }
  | {
      readonly streamKey: string;
      readonly streamEpoch: number;
      readonly event: "encoder-failed";
      readonly codec: RemoteStreamVideoCodec;
      readonly reason: "encoder-init-failed" | "encoder-error";
    }
  | {
      readonly streamKey: string;
      readonly streamEpoch: number;
      readonly event: "keyframe-emitted";
    };

export type BridgeStreamSenderCommand =
  | {
      readonly op: "start-video";
      readonly streamKey: string;
      readonly connectionId: string;
      readonly channel: RemoteStreamChannel;
      readonly targetId: string;
      readonly streamEpoch: number;
      readonly codec: RemoteStreamVideoCodec;
      readonly quality: RemoteStreamQuality;
      readonly cssWidth?: number;
      readonly cssHeight?: number;
    }
  | {
      readonly op: "start-jpeg";
      readonly streamKey: string;
      readonly connectionId: string;
      readonly channel: RemoteStreamChannel;
      readonly targetId: string;
      readonly streamEpoch: number;
      readonly quality: RemoteStreamQuality;
      readonly reason: RemoteStreamFallbackReason;
      readonly cssWidth?: number;
      readonly cssHeight?: number;
    }
  | {
      readonly op: "reconfigure-quality";
      readonly streamKey: string;
      readonly streamEpoch: number;
      readonly mode: RemoteStreamMediaMode;
      readonly quality: RemoteStreamQuality;
    }
  | {
      readonly op: "emit-keyframe";
      readonly streamKey: string;
      readonly streamEpoch: number;
    }
  | {
      readonly op: "update-viewport";
      readonly streamKey: string;
      readonly cssWidth: number;
      readonly cssHeight: number;
    }
  | {
      readonly op: "stop";
      readonly streamKey: string;
    };

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isValidStreamKey(value: unknown): value is string {
  return typeof value === "string" && value.length <= MAX_STREAM_KEY_LENGTH && STREAM_KEY_PATTERN.test(value);
}

function isNonNegativeSafeInt(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function validateReportCapabilitiesArgs(raw: unknown): { readonly capabilities: RemoteStreamCapabilities } | null {
  if (!isPlainRecord(raw)) return null;
  if (!isRemoteStreamCapabilities(raw.capabilities)) return null;
  return { capabilities: raw.capabilities };
}

function validateSyncComputerTargetsArgs(raw: unknown): BridgeStreamSenderSyncComputerTargetsInput | null {
  if (!isPlainRecord(raw) || !isValidConnectionId(raw.connectionId) || !Array.isArray(raw.targets)) return null;
  if (raw.targets.length > MAX_SYNCED_COMPUTER_TARGETS) return null;
  const targets: BridgeComputerStreamTargetMeta[] = [];
  const seen = new Set<string>();
  for (const item of raw.targets) {
    if (!isPlainRecord(item)) return null;
    if (!isRemoteStreamTargetId(item.targetId) || seen.has(item.targetId)) return null;
    if (typeof item.hasTrack !== "boolean" || typeof item.offscreen !== "boolean") return null;
    if (item.minimized !== undefined && typeof item.minimized !== "boolean") return null;
    seen.add(item.targetId);
    targets.push({
      targetId: item.targetId,
      hasTrack: item.hasTrack,
      offscreen: item.offscreen,
      ...(item.minimized === true ? { minimized: true } : {}),
    });
  }
  return { connectionId: raw.connectionId, targets };
}

function validateSendPacketArgs(raw: unknown): BridgeStreamSenderSendPacketInput | null {
  if (!isPlainRecord(raw) || !isValidStreamKey(raw.streamKey)) return null;
  const { packet } = raw;
  if (!(packet instanceof Uint8Array)) return null;
  if (packet.byteLength < REMOTE_STREAM_ENVELOPE_HEADER_BYTES || packet.byteLength > REMOTE_STREAM_MAX_PACKET_BYTES) {
    return null;
  }
  return { streamKey: raw.streamKey, packet };
}

function validateReportTargetEventArgs(raw: unknown): BridgeStreamSenderTargetEvent | null {
  if (!isPlainRecord(raw) || !isValidStreamKey(raw.streamKey) || !isNonNegativeSafeInt(raw.streamEpoch)) return null;
  if (raw.event === "keyframe-emitted") {
    return { streamKey: raw.streamKey, streamEpoch: raw.streamEpoch, event: "keyframe-emitted" };
  }
  if (raw.event === "capture-unavailable") {
    if (raw.reason !== "capture-unavailable" && raw.reason !== "offscreen-capture") return null;
    return { streamKey: raw.streamKey, streamEpoch: raw.streamEpoch, event: "capture-unavailable", reason: raw.reason };
  }
  if (raw.event === "encoder-failed") {
    if (!isRemoteStreamVideoCodec(raw.codec)) return null;
    if (raw.reason !== "encoder-init-failed" && raw.reason !== "encoder-error") return null;
    return {
      streamKey: raw.streamKey,
      streamEpoch: raw.streamEpoch,
      event: "encoder-failed",
      codec: raw.codec,
      reason: raw.reason,
    };
  }
  return null;
}

function isPositiveSafeInt(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 1;
}

function validateAckFrameArgs(raw: unknown): BridgeStreamSenderAckFrameInput | null {
  if (
    !isPlainRecord(raw)
    || !isValidStreamKey(raw.streamKey)
    || !isNonNegativeSafeInt(raw.streamEpoch)
    || !isPositiveSafeInt(raw.frameSeq)
  ) {
    return null;
  }
  return {
    streamKey: raw.streamKey,
    streamEpoch: raw.streamEpoch,
    frameSeq: raw.frameSeq,
  };
}

function defineStreamSenderAction<TName extends string, TArgs, TResult>(
  spec: Omit<BridgeActionSpec<TName, TArgs, TResult>, "_result">,
): BridgeActionSpec<TName, TArgs, TResult> {
  return spec;
}

function defineStreamSenderEvent<TTopic extends string, TSubscribeMethod extends string, TPayload>(
  topic: TTopic,
  subscribeMethod: TSubscribeMethod,
): BridgeEventSpec<TTopic, TSubscribeMethod, TPayload> {
  return {
    topic,
    subscribeMethod,
    audience: "main",
  };
}

export const STREAM_SENDER_BRIDGE_ACTIONS = {
  reportCapabilities: defineStreamSenderAction<
    "streamSender.reportCapabilities",
    { readonly capabilities: RemoteStreamCapabilities },
    { readonly ok: true }
  >({
    name: "streamSender.reportCapabilities",
    budget: { capacity: 10, refillPerSecond: 2 },
    detachedAllowed: false,
    allowedRoles: ["main"],
    validate: validateReportCapabilitiesArgs,
  }),
  syncComputerTargets: defineStreamSenderAction<
    "streamSender.syncComputerTargets",
    BridgeStreamSenderSyncComputerTargetsInput,
    { readonly ok: true }
  >({
    name: "streamSender.syncComputerTargets",
    budget: { capacity: 60, refillPerSecond: 20 },
    detachedAllowed: false,
    allowedRoles: ["main"],
    validate: validateSyncComputerTargetsArgs,
  }),
  sendPacket: defineStreamSenderAction<
    "streamSender.sendPacket",
    BridgeStreamSenderSendPacketInput,
    { readonly ok: boolean }
  >({
    name: "streamSender.sendPacket",
    budget: { capacity: 300, refillPerSecond: 240 },
    detachedAllowed: false,
    allowedRoles: ["main"],
    validate: validateSendPacketArgs,
  }),
  reportTargetEvent: defineStreamSenderAction<
    "streamSender.reportTargetEvent",
    BridgeStreamSenderTargetEvent,
    { readonly ok: true }
  >({
    name: "streamSender.reportTargetEvent",
    budget: { capacity: 60, refillPerSecond: 20 },
    detachedAllowed: false,
    allowedRoles: ["main"],
    validate: validateReportTargetEventArgs,
  }),
  ackFrame: defineStreamSenderAction<
    "streamSender.ackFrame",
    BridgeStreamSenderAckFrameInput,
    { readonly ok: true }
  >({
    name: "streamSender.ackFrame",
    budget: { capacity: 120, refillPerSecond: 60 },
    detachedAllowed: false,
    allowedRoles: ["main"],
    validate: validateAckFrameArgs,
  }),
} as const;

export const STREAM_SENDER_BRIDGE_EVENTS = {
  "streamSender.command": defineStreamSenderEvent<
    "streamSender.command",
    "streamSenderCommand",
    BridgeStreamSenderCommand
  >("streamSender.command", "streamSenderCommand"),
  "streamSender.frame": defineStreamSenderEvent<
    "streamSender.frame",
    "streamSenderFrame",
    BridgeStreamSenderRawFrame
  >("streamSender.frame", "streamSenderFrame"),
} as const;
