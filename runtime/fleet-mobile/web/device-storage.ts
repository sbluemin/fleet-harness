import type { DeviceStorage } from "@fleet-console/screen/slots";
import type { NativeAppearanceOutMessage } from "./bridge.js";

/** Device storage caps fixed by mobile-internal-spec v1.1 §4.1–§4.2. */
export const DEVICE_STORAGE_MAX_KEY_LENGTH = 256;
export const DEVICE_STORAGE_MAX_VALUE_BYTES = 512 * 1024;
export const DEVICE_STORAGE_MAX_TOTAL_BYTES = 4 * 1024 * 1024;
/** Native `store` bridge message ceiling (Android `MAX_STORE_BODY` / iOS `maxStoreBody`). */
export const DEVICE_STORAGE_MAX_STORE_MESSAGE_BYTES = 2 * 1024 * 1024;

// Control characters 0x00–0x1f and 0x7f are disallowed in storage keys.
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;
const utf8Encoder = new TextEncoder();

export function utf8ByteLength(text: string): number {
  return utf8Encoder.encode(text).byteLength;
}

export function isValidStorageKey(key: string): boolean {
  return (
    typeof key === "string" &&
    key.length >= 1 &&
    key.length <= DEVICE_STORAGE_MAX_KEY_LENGTH &&
    !CONTROL_CHAR_RE.test(key)
  );
}

function createQuotaExceededError(message: string): Error {
  if (typeof DOMException === "function") {
    return new DOMException(message, "QuotaExceededError");
  }
  const err = new Error(message);
  err.name = "QuotaExceededError";
  return err;
}

export interface MobileDeviceStorage extends DeviceStorage {
  /** Remove keys matching [prefix] from the local mirror only (native already purged them on server forget). */
  removeByPrefixLocal(prefix: string): void;
  /** Current total UTF-8 byte count across all mirrored keys and values. */
  readonly totalBytes: number;
}

export interface CreateMobileDeviceStorageOptions {
  readonly initialValues?: Readonly<Record<string, string>>;
  readonly postMessage: (message: NativeAppearanceOutMessage) => void;
  readonly maxKeyLength?: number;
  readonly maxValueBytes?: number;
  readonly maxTotalBytes?: number;
  readonly maxStoreMessageBytes?: number;
}

/**
 * Synchronous device-level key-value mirror backed by native `fleet-mobile-device-storage.json`
 * (mobile-internal-spec v1.1 §4.2, contract §6.2).
 *
 * Cap violations throw a `QuotaExceededError` `DOMException` without mutating memory or notifying native.
 */
export function createMobileDeviceStorage(options: CreateMobileDeviceStorageOptions): MobileDeviceStorage {
  const maxKeyLength = options.maxKeyLength ?? DEVICE_STORAGE_MAX_KEY_LENGTH;
  const maxValueBytes = options.maxValueBytes ?? DEVICE_STORAGE_MAX_VALUE_BYTES;
  const maxTotalBytes = options.maxTotalBytes ?? DEVICE_STORAGE_MAX_TOTAL_BYTES;
  const maxStoreMessageBytes = options.maxStoreMessageBytes ?? DEVICE_STORAGE_MAX_STORE_MESSAGE_BYTES;

  const entries = new Map<string, { value: string; bytes: number }>();
  let totalBytes = 0;

  if (options.initialValues) {
    for (const [key, value] of Object.entries(options.initialValues)) {
      if (typeof value !== "string") continue;
      if (key.length < 1 || key.length > maxKeyLength || CONTROL_CHAR_RE.test(key)) continue;
      const valueBytes = utf8ByteLength(value);
      if (valueBytes > maxValueBytes) continue;
      const entryBytes = utf8ByteLength(key) + valueBytes;
      if (totalBytes + entryBytes > maxTotalBytes) continue;
      entries.set(key, { value, bytes: entryBytes });
      totalBytes += entryBytes;
    }
  }

  return {
    get totalBytes(): number {
      return totalBytes;
    },

    get(key: string): string | null {
      return entries.get(key)?.value ?? null;
    },

    set(key: string, value: string | null): void {
      if (typeof key !== "string" || key.length < 1 || key.length > maxKeyLength || CONTROL_CHAR_RE.test(key)) {
        throw createQuotaExceededError("DeviceStorage key is invalid or exceeds key length cap");
      }

      const existing = entries.get(key);

      if (value === null) {
        if (!existing) return;
        entries.delete(key);
        totalBytes -= existing.bytes;
        options.postMessage({ v: 1, type: "store", key, value: null });
        return;
      }

      if (typeof value !== "string") {
        throw createQuotaExceededError("DeviceStorage value must be a string or null");
      }

      if (existing && existing.value === value) {
        return;
      }

      const valueBytes = utf8ByteLength(value);
      if (valueBytes > maxValueBytes) {
        throw createQuotaExceededError("DeviceStorage value exceeds per-entry cap");
      }

      const nextEntryBytes = utf8ByteLength(key) + valueBytes;
      const nextTotalBytes = totalBytes - (existing?.bytes ?? 0) + nextEntryBytes;
      if (nextTotalBytes > maxTotalBytes) {
        throw createQuotaExceededError("DeviceStorage total cap exceeded");
      }

      const message: NativeAppearanceOutMessage = { v: 1, type: "store", key, value };
      // Guard against JSON escaping inflation (e.g. control chars `\u0000` -> 6 bytes) exceeding
      // native `store` cap, while avoiding redundant double-JSON.stringify on small normal writes.
      if (nextEntryBytes * 6 + 64 > maxStoreMessageBytes) {
        const serialized = JSON.stringify(message);
        if (serialized.length > maxStoreMessageBytes || utf8ByteLength(serialized) > maxStoreMessageBytes) {
          throw createQuotaExceededError("DeviceStorage serialized store message exceeds native bridge cap");
        }
      }

      entries.set(key, { value, bytes: nextEntryBytes });
      totalBytes = nextTotalBytes;
      options.postMessage(message);
    },

    removeByPrefixLocal(prefix: string): void {
      for (const [key, entry] of [...entries.entries()]) {
        if (key.startsWith(prefix)) {
          entries.delete(key);
          totalBytes -= entry.bytes;
        }
      }
    },
  };
}
