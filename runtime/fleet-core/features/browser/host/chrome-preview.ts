import { randomUUID } from "node:crypto";
import type { FleetChromeCommand, FleetChromeResult } from "@fleet-console/protocol/desktop";
import type { BrowserChatPreview } from "@fleet-console/protocol/features/browser/shared/chat-preview";

export type ChromePreviewContext = Pick<BrowserChatPreview, "spaceId" | "actorLabel">;
type Send = (command: FleetChromeCommand, signal?: AbortSignal) => Promise<FleetChromeResult>;

interface Watch {
  owner: string;
  participant: string;
  context: ChromePreviewContext;
  lifetime: AbortController;
  target?: { opaque: string; id: string };
  timer?: NodeJS.Timeout;
  calls: number;
  revision: number;
  busy: boolean;
  nextFrame: number;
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
  async function read(watch: Watch, frame: boolean): Promise<Buffer | undefined> {
    if (watch.busy || watch.lifetime.signal.aborted) return;
    clearTimeout(watch.timer);
    watch.busy = true;
    const { owner, participant, revision } = watch;
    try {
      const signal = AbortSignal.any([watch.lifetime.signal, AbortSignal.timeout(3000)]);
      const result = await send({ action: "preview", owner, participant, input: { frame } }, signal);
      if (watch.lifetime.signal.aborted || watch.revision !== revision) return;
      if (result.error === "chrome_busy") return;
      const value = result.value as { tabId?: unknown; data?: unknown } | null;
      const opaque = !result.error && typeof value?.tabId === "string" ? value.tabId : null;
      if (!opaque) {
        if (watch.target) {
          watch.target = undefined;
          changed?.();
        }
        return;
      }
      if (watch.target?.opaque !== opaque) {
        watch.target = { opaque, id: randomUUID() };
        changed?.();
        return;
      }
      if (frame) return jpeg(value?.data);
    } finally {
      watch.busy = false;
      if (!watch.lifetime.signal.aborted) {
        if (watch.revision !== revision) void read(watch, false);
        else if (!watch.calls && !watch.target) stop(watch);
        else watch.timer = setTimeout(() => void read(watch, false), 1000).unref();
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
    void read(watch, false);
    const cancel = () => stop(watch);
    signal?.addEventListener("abort", cancel, { once: true });
    return () => {
      signal?.removeEventListener("abort", cancel);
      watch.calls--;
      watch.revision++;
      void read(watch, false);
    };
  }

  function previews(): BrowserChatPreview[] {
    const result: BrowserChatPreview[] = [];
    for (const { owner, participant, context, target } of watches.values()) {
      if (target) result.push({
        ...context, ownerId: owner, participantId: participant, tabId: target.id,
        source: "chrome", title: "Chrome", url: "", action: null,
      });
    }
    return result;
  }

  async function previewFrame(tabId: string): Promise<Buffer | null | undefined> {
    const watch = [...watches.values()].find((item) => item.target?.id === tabId);
    if (!watch) return null;
    const now = performance.now();
    if (watch.busy || now < watch.nextFrame) return;
    watch.nextFrame = now + 200;
    const frame = await read(watch, true);
    return watch.lifetime.signal.aborted || watch.target?.id !== tabId ? null : frame;
  }

  return { release, track, previews, previewFrame };
}
