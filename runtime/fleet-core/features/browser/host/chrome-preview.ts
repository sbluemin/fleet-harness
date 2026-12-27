import { randomUUID } from "node:crypto";
import type { FleetChromeCommand, FleetChromeResult } from "@fleet-console/protocol/desktop";
import type { BrowserChatPreview } from "@fleet-console/protocol/features/browser/shared/chat-preview";

/** `ownerId` names the real owner when the command runs under the shared group's identity. */
export type ChromePreviewContext = Pick<BrowserChatPreview, "spaceId" | "actorLabel"> & Partial<Pick<BrowserChatPreview, "ownerId">>;
type Send = (command: FleetChromeCommand, signal?: AbortSignal) => Promise<FleetChromeResult>;

export interface ChromePreviewOptions {
  mode?: string | null;
  maxWidth?: number | string | null;
  maxHeight?: number | string | null;
}

function frameOptions(options: ChromePreviewOptions) {
  const mode = options.mode === "expanded" ? "expanded" : "compact";
  const limit = mode === "compact" ? 640 : 16384;
  const pixels = (value: number | string | null | undefined) => {
    const n = typeof value === "string" && /^\d+$/.test(value) ? Number(value) : value;
    return typeof n === "number" && Number.isSafeInteger(n) ? Math.max(1, Math.min(limit, n)) : 480;
  };
  return { mode, maxWidth: pixels(options.maxWidth), maxHeight: pixels(options.maxHeight) } as const;
}

interface Watch {
  owner: string;
  participant: string;
  context: ChromePreviewContext;
  lifetime: AbortController;
  target?: { opaque: string; id: string; paused: boolean; activity?: BrowserChatPreview["chromeActivity"]; label?: string };
  timer?: NodeJS.Timeout;
  calls: number;
  revision: number;
  busy: boolean;
  nextFrame: number;
  lastMode?: "compact" | "expanded";
}

const MAX_JPEG = 700 * 1024;

function jpeg(data: unknown): Buffer | undefined {
  if (typeof data !== "string" || data.length > Math.ceil(MAX_JPEG / 3) * 4 || !data.startsWith("/9j/")) return;
  const bytes = Buffer.from(data, "base64");
  if (bytes.length <= MAX_JPEG && bytes.at(-2) === 0xff && bytes.at(-1) === 0xd9 && bytes.toString("base64") === data) return bytes;
}

/** A watch belongs to a control lifetime. Neither extension tab ids nor pixels enter state events. */
export function createChromePreviews(send: Send, changed?: () => void) {
  const watches = new Map<string, Watch>();

  function stop(watch: Watch) {
    if (watch.lifetime.signal.aborted) return;
    watches.delete(watch.participant);
    clearTimeout(watch.timer);
    watch.lifetime.abort();
    if (watch.target) changed?.();
  }

  function release(owner?: string, participant?: string) {
    for (const watch of watches.values()) {
      if ((owner === undefined || owner === watch.owner) && (participant === undefined || participant === watch.participant)) stop(watch);
    }
  }

  // One outstanding read per participant. A control change during a read coalesces into one fresh probe.
  async function read(watch: Watch, frame?: ReturnType<typeof frameOptions>): Promise<Buffer | undefined> {
    if (watch.busy || watch.lifetime.signal.aborted) return;
    clearTimeout(watch.timer);
    watch.busy = true;
    const { owner, participant, revision } = watch;
    try {
      const signal = AbortSignal.any([watch.lifetime.signal, AbortSignal.timeout(3000)]);
      const input = frame ? { frame: true, ...frame } : { frame: false };
      const result = await send({ action: "preview", owner, participant, input }, signal);
      if (watch.lifetime.signal.aborted || watch.revision !== revision) return;
      // The relay reports the 3s deadline as chrome_cancelled. Lifetime cancellation
      // was handled above, so keep the current target for the next frame or probe.
      if (result.error === "chrome_busy" || result.error === "chrome_cancelled" ||
          result.error === "chrome_timeout" || result.error === "timeout") return;
      const value = result.value as { tabId?: unknown; data?: unknown; paused?: unknown; activity?: unknown; activityLabel?: unknown } | null;
      const opaque = !result.error && typeof value?.tabId === "string" ? value.tabId : null;
      if (!opaque) {
        if (watch.target) {
          watch.target = undefined;
          changed?.();
        }
        return;
      }
      const paused = value?.paused === true;
      const raw = paused ? undefined : value?.activity;
      const activity = raw === "input" || raw === "link" || raw === "button" || raw === "click" ||
        raw === "scroll" || raw === "read" || raw === "capture" ? raw : undefined;
      const name = value?.activityLabel;
      const label = (activity === "input" || activity === "button" || activity === "link") &&
        typeof name === "string" && /^[\p{L}\p{M} '’()-]{1,20}$/u.test(name) ? name.trim() || undefined : undefined;
      if (watch.target?.opaque !== opaque) {
        watch.target = { opaque, id: randomUUID(), paused, activity, label };
        changed?.();
        return;
      }
      if (watch.target.paused !== paused || watch.target.activity !== activity || watch.target.label !== label) {
        watch.target.paused = paused;
        watch.target.label = label;
        watch.target.activity = activity;
        changed?.();
      }
      if (frame && !paused) return jpeg(value?.data);
    } finally {
      watch.busy = false;
      if (!watch.lifetime.signal.aborted) {
        if (watch.revision !== revision) void read(watch);
        else if (!watch.calls && !watch.target) stop(watch);
        else watch.timer = setTimeout(() => void read(watch), 1000).unref();
      }
    }
  }

  function track({ owner, participant }: FleetChromeCommand, context: ChromePreviewContext, signal?: AbortSignal) {
    const previous = watches.get(participant);
    if (previous && (previous.owner !== owner || previous.context.spaceId !== context.spaceId)) stop(previous);
    const watch: Watch = watches.get(participant) ?? {
      owner, participant, context, lifetime: new AbortController(), calls: 0, revision: 0, busy: false, nextFrame: 0,
    };
    watches.set(participant, watch);
    watch.calls++;
    watch.revision++;
    void read(watch);
    const cancel = () => stop(watch);
    signal?.addEventListener("abort", cancel, { once: true });
    return () => {
      signal?.removeEventListener("abort", cancel);
      watch.calls--;
      watch.revision++;
      void read(watch);
    };
  }

  function previews(): BrowserChatPreview[] {
    const result: BrowserChatPreview[] = [];
    for (const { owner, participant, context, target } of watches.values()) {
      if (target) result.push({
        ownerId: owner, ...context, participantId: participant, tabId: target.id,
        ...(target.activity && { chromeActivity: target.activity }),
        ...(target.label && { chromeActivityLabel: target.label }),
        source: "chrome", title: "Chrome", url: "", action: target.paused ? "handoff" : null,
      });
    }
    return result;
  }

  async function previewFrame(tabId: string, options: ChromePreviewOptions = {}): Promise<Buffer | null | undefined> {
    const watch = [...watches.values()].find((item) => item.target?.id === tabId);
    if (!watch) return null;
    if (watch.target?.paused) return; // Metadata probes keep running until control returns.
    const now = performance.now();
    const settings = frameOptions(options);
    const promote = watch.lastMode === "compact" && settings.mode === "expanded";
    if (watch.busy || (!promote && now < watch.nextFrame)) return;
    watch.lastMode = settings.mode;
    // Allow for jitter in the card's 500/200 ms polling intervals.
    watch.nextFrame = now + (settings.mode === "compact" ? 450 : 180);
    const frame = await read(watch, settings);
    return watch.lifetime.signal.aborted || watch.target?.id !== tabId ? null : frame;
  }

  return { release, track, previews, previewFrame };
}
