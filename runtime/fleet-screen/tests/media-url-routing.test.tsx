// @vitest-environment jsdom

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { bindFleetForTest, bindTestStorage, createFakeServerConnection, type BoundTestStorage } from "../core/client/src/runtime/fake-slots.js";
import { createServerStore } from "../core/client/src/runtime/server-store.js";
import { commodoreConversationEntries } from "../features/commodore/client/commodore-chat.js";
import { ChatDispatchAttachments } from "../features/execution/client/agent/chat/chat-dispatch-attachments.js";
import type { AgentChatAttachment } from "../features/execution/client/agent/chat/chat-events.js";
import { removeObjectiveLocally, upsertObjectiveLocally } from "../features/objectives/client/objectives-state.js";
import { safeExternalResultUrl } from "../features/objectives/client/result-content.js";
import {
  openAttachmentViewer,
  openResultViewer,
  openSharedFolderViewer,
  resetEvidenceViewer,
} from "../features/objectives/client/evidence-viewer.js";
import { UnifiedMediaViewerHost } from "../core/client/src/chrome/media-viewer/unified-media-viewer.js";
import { resetUnifiedViewer } from "../core/client/src/chrome/media-viewer/unified-media-viewer-store.js";
import type { SharedFolderEntry } from "@fleet-console/protocol/features/objectives/shared/shared-folder";
import type { Objective } from "@fleet-console/protocol/features/objectives/shared/types";

let testStorage: BoundTestStorage | null = null;
let container: HTMLDivElement | null = null;
let root: Root | null = null;
const cleanups: Array<() => void> = [];

beforeEach(() => {
  testStorage = bindTestStorage();
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  resetEvidenceViewer();
  resetUnifiedViewer();
  act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
  testStorage?.unbind();
  testStorage = null;
  vi.unstubAllGlobals();
});

function bindPrefixedServer(options: {
  readonly id: string;
  readonly mediaUrl: (path: string) => string;
  readonly onRequest?: (path: string, init?: RequestInit) => Response | Promise<Response>;
}) {
  const conn = createFakeServerConnection({
    id: options.id,
    kind: "remote",
    status: "open",
    onRequest: options.onRequest,
  });
  const prefixedConn = { ...conn, mediaUrl: options.mediaUrl };
  const server = createServerStore({ connection: prefixedConn, screenStorage: testStorage!.storage });
  const unbind = bindFleetForTest(server);
  cleanups.push(() => { unbind(); server.dispose(); });
  return { conn, server };
}

describe("document media URL routing through serverMediaUrl", () => {
  it("renders commodore, taskforce, objectives, and agent chat attachments under prefixed relay (/s/<id>/...) and app-scheme mediaUrl while rejecting untrusted URLs", () => {
    // 1) Commodore transcript projection emits raw contract path, then ChatDispatchAttachments resolves mediaUrl once after allowlist check.
    const commodoreTranscript = commodoreConversationEntries(
      ((key: string) => key) as never,
      "th-1",
      [{
        seq: 1,
        at: 100,
        kind: "message",
        messageId: "msg-1",
        text: "look",
        attachments: [{ id: "cm-img-1", preview: true }],
      }],
      [],
      [],
    );
    const dispatchEvent = commodoreTranscript.find((item) => item.kind === "message");
    const commodoreAttachments = (dispatchEvent && "attachments" in dispatchEvent ? dispatchEvent.attachments : []) as readonly AgentChatAttachment[];
    expect(commodoreAttachments).toEqual([
      { preview: { id: "cm-img-1", url: "/api/v1/commodore/attachment?commodoreId=&messageId=msg-1&attachmentId=cm-img-1" } },
    ]);

    const mixedAttachments: readonly AgentChatAttachment[] = [
      ...commodoreAttachments,
      { preview: { id: "tf-img-1", url: "/api/v1/taskforce/image?taskforceId=tf-1&seq=2&imageId=tf-img-1" } },
      { preview: { id: "obj-img-1", url: "/api/v1/objectives/attachment/file?objectiveId=op-1&attachmentId=obj-img-1" } },
      { id: "launch-img-1" },
      { preview: { id: "evil-origin", url: "https://evil.example/a.png" } },
      { preview: { id: "evil-slash", url: "/api/v1/commodore/attachment?x=\\y" } },
    ];

    const scenarios = [
      { id: "srv-remote", format: (path: string) => `/s/srv-remote${path}` },
      { id: "srv-desktop", format: (path: string) => `fleet-media://srv-desktop${path}` },
    ];

    for (const scenario of scenarios) {
      bindPrefixedServer({ id: scenario.id, mediaUrl: scenario.format });
      act(() => {
        root!.render(createElement(ChatDispatchAttachments, { attachments: mixedAttachments, language: "en" }));
      });
      const srcs = [...container!.querySelectorAll<HTMLImageElement>("img")].map((img) => img.getAttribute("src"));
      expect(srcs).toEqual([
        scenario.format("/api/v1/commodore/attachment?commodoreId=&messageId=msg-1&attachmentId=cm-img-1"),
        scenario.format("/api/v1/taskforce/image?taskforceId=tf-1&seq=2&imageId=tf-img-1"),
        scenario.format("/api/v1/objectives/attachment/file?objectiveId=op-1&attachmentId=obj-img-1"),
        scenario.format("/api/v1/agent/attachments/launch-img-1/preview"),
      ]);
      // The two rejected untrusted attachments stay out of <img> and count as lapsed.
      expect(srcs.some((src) => src?.includes("evil"))).toBe(false);
      expect(container!.querySelector(".agent-chat-dispatch-attachment-lapsed")?.textContent).toContain("2");
    }

    // Dispatched attachments open read-only in UnifiedMediaViewer (no edit button), support multi-navigation & download,
    // survive resetEvidenceViewer(), and mark lapsed + close on image load error.
    act(() => {
      root!.render(createElement("div", null,
        createElement(ChatDispatchAttachments, { attachments: mixedAttachments, language: "en" }),
        createElement(UnifiedMediaViewerHost, { language: "en" }),
      ));
    });
    const firstThumb = container!.querySelector<HTMLButtonElement>(".agent-chat-dispatch-attachment")!;
    act(() => { firstThumb.click(); });
    const viewer = document.body.querySelector<HTMLElement>('.media-viewer[data-context="chat-attachment"]')!;
    expect(viewer).not.toBeNull();
    expect(viewer.querySelector(".media-viewer-edit")).toBeNull();
    expect(viewer.querySelector("a[download]")?.getAttribute("href")).toBe(
      "fleet-media://srv-desktop/api/v1/commodore/attachment?commodoreId=&messageId=msg-1&attachmentId=cm-img-1",
    );
    expect(viewer.querySelector(".media-viewer-footer [role='status']")?.textContent).toBe("1 of 4");
    act(() => { resetEvidenceViewer(); });
    expect(document.body.querySelector('.media-viewer[data-context="chat-attachment"]')).not.toBeNull();
    act(() => {
      viewer.querySelector<HTMLImageElement>(".media-viewer-image")!.dispatchEvent(new Event("error"));
    });
    expect(document.body.querySelector(".media-viewer")).toBeNull();
    expect(container!.querySelector(".agent-chat-dispatch-attachment-lapsed")?.textContent).toContain("3");
  });

  it("rewrites viewer img src and shared download href through serverMediaUrl without double-prefixing EvidenceTextContent serverRequest", async () => {
    const sharedEntries: readonly SharedFolderEntry[] = [
      { path: "captures/ui.png", kind: "image", bytes: 300, modifiedAt: 3 },
      { path: "bundle.zip", kind: "file", bytes: 400, modifiedAt: 2 },
      { path: "notes/report.md", kind: "text", bytes: 100, modifiedAt: 1 },
    ];
    const requestedPaths: string[] = [];
    const { server } = bindPrefixedServer({
      id: "srv-remote",
      mediaUrl: (path) => `/s/srv-remote${path}`,
      onRequest: (path) => {
        requestedPaths.push(path);
        if (path.startsWith("/api/v1/objectives/shared/list")) {
          return new Response(JSON.stringify({ entries: sharedEntries, truncated: false }), { status: 200 });
        }
        return new Response("plain evidence text", { status: 200, headers: { "content-type": "text/plain" } });
      },
    });

    const objective: Objective = {
      id: "op-media-1",
      commodoreId: "comm-1",
      title: "Media Test",
      brief: "",
      status: "running",
      createdAt: 1,
      updatedAt: 2,
      missions: [{ id: "m-1", title: "Verify", status: "done", assignee: null, dependsOn: [], records: [], createdAt: 1, updatedAt: 2 }],
      criteria: [],
      members: [],
      decisions: [],
      attachments: [
        { id: "att-1", n: 1, name: "brief.png", mediaType: "image/png", bytes: 120, addedAt: 1 },
      ],
      results: [
        { id: "res-img", kind: "evidence", evidenceId: "ev-1", name: "shot.png", mediaType: "image/png", bytes: 200, capturedAt: 1, sourceMissionId: "m-1" },
        { id: "res-txt", kind: "evidence", evidenceId: "ev-2", name: "trace.log", mediaType: "text/plain", bytes: 50, capturedAt: 2, sourceMissionId: "m-1" },
      ],
    } as unknown as Objective;

    upsertObjectiveLocally(objective, server);
    cleanups.push(() => removeObjectiveLocally(objective.id, server));

    // 1) A single attachment has no strip; its full-size image uses serverMediaUrl.
    act(() => {
      openAttachmentViewer(objective.id, "att-1", null, { server });
      root!.render(createElement(UnifiedMediaViewerHost, { language: "en" }));
    });
    const attSrcs = [...document.body.querySelectorAll<HTMLImageElement>(".media-viewer img")].map((img) => img.getAttribute("src"));
    expect(attSrcs).toEqual([
      "/s/srv-remote/api/v1/objectives/attachment/file?objectiveId=op-media-1&attachmentId=att-1",
    ]);
    expect(document.body.querySelector(".media-viewer-edit")).toBeNull();

    // 2) Shared folder mode: image <img> and <a download> use serverMediaUrl; text file requests raw contract path via serverRequest.
    act(() => { openSharedFolderViewer(objective.id, sharedEntries, "captures/ui.png", null, { server }); });
    const sharedImgSrcs = [...document.body.querySelectorAll<HTMLImageElement>(".media-viewer img")].map((img) => img.getAttribute("src"));
    expect(sharedImgSrcs).toEqual([
      "/s/srv-remote/api/v1/objectives/shared/file?objectiveId=op-media-1&path=captures%2Fui.png",
      "/s/srv-remote/api/v1/objectives/shared/file?objectiveId=op-media-1&path=captures%2Fui.png",
    ]);

    act(() => { openSharedFolderViewer(objective.id, sharedEntries, "bundle.zip", null, { server }); });
    const downloadLinks = [...document.body.querySelectorAll<HTMLAnchorElement>(".media-viewer a[download]")];
    expect(downloadLinks).toHaveLength(1);
    for (const link of downloadLinks) {
      expect(link.getAttribute("href")).toBe("/s/srv-remote/api/v1/objectives/shared/file?objectiveId=op-media-1&path=bundle.zip&download=1");
      expect(link.hasAttribute("download")).toBe(true);
    }

    act(() => { openSharedFolderViewer(objective.id, sharedEntries, "notes/report.md", null, { server }); });
    await vi.waitFor(() => {
      expect(requestedPaths).toContain("/api/v1/objectives/shared/file?objectiveId=op-media-1&path=notes%2Freport.md");
    });

    // 3) Sealed evidence mode: PNG <img> uses serverMediaUrl; text/plain uses raw contract path via serverRequest.
    const onSelectResult = vi.fn();
    act(() => { openResultViewer(objective.id, "res-img", null, { onSelectResult, server }); });
    const resImgSrcs = [...document.body.querySelectorAll<HTMLImageElement>(".media-viewer img")].map((img) => img.getAttribute("src"));
    expect(resImgSrcs).toEqual([
      "/s/srv-remote/api/v1/objectives/result/file?objectiveId=op-media-1&resultId=res-img&v=ev-1",
      "/s/srv-remote/api/v1/objectives/result/file?objectiveId=op-media-1&resultId=res-img&v=ev-1",
    ]);

    act(() => { document.querySelector(".media-viewer")!.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "ArrowRight" })); });
    expect(onSelectResult).toHaveBeenCalledWith("res-txt");
    await vi.waitFor(() => {
      expect(requestedPaths).toContain("/api/v1/objectives/result/file?objectiveId=op-media-1&resultId=res-txt&v=ev-2");
    });
    // Ensure EvidenceTextContent never double-prefixed a serverRequest path.
    expect(requestedPaths.every((path) => path.startsWith("/api/v1/"))).toBe(true);
  });

  it("validates PR and Artifact result.url to external http(s) only, rendering rejected relay/same-origin/script URLs as plain text", () => {
    const appOrigin = window.location.origin;

    // Pass cases: external http(s) URLs.
    expect(safeExternalResultUrl("https://github.com/org/repo/pull/42")).toBe("https://github.com/org/repo/pull/42");
    expect(safeExternalResultUrl("http://example.com/artifact/1")).toBe("http://example.com/artifact/1");

    // Reject cases: relative relay/control paths, same-origin URLs, non-http(s) schemes, credentialed URLs.
    for (const bad of [
      "/s/srv-other/api/v1/status",
      "/_multi/diagnostics",
      "//example.com/s/foo",
      `${appOrigin}/s/home/api/v1/status`,
      `${appOrigin}/console/objectives`,
      "javascript:alert(1)",
      "data:text/html,<script>alert(1)</script>",
      "https://user:pass@github.com/org/repo/pull/1",
      "",
    ]) {
      expect(safeExternalResultUrl(bad), `expected reject for ${bad}`).toBeNull();
    }

    const { server } = bindPrefixedServer({ id: "srv-remote", mediaUrl: (path) => `/s/srv-remote${path}` });
    const objective: Objective = {
      id: "op-result-url-sec",
      commodoreId: "comm-1",
      title: "Result URL Defense",
      brief: "",
      status: "running",
      createdAt: 1,
      updatedAt: 2,
      missions: [{ id: "m-1", title: "Check", status: "done", assignee: null, dependsOn: [], records: [], createdAt: 1, updatedAt: 2 }],
      criteria: [],
      members: [],
      decisions: [],
      attachments: [],
      results: [
        {
          id: "pr-ok",
          kind: "pr",
          owner: "org",
          repo: "repo",
          number: 42,
          url: "https://github.com/org/repo/pull/42",
          label: "Safe PR",
          sourceMissionId: "m-1",
          observation: { state: "open", stale: false, checkedAt: 10 },
        },
        {
          id: "pr-relay",
          kind: "pr",
          owner: "org",
          repo: "repo",
          number: 43,
          url: "/s/home/api/v1/status",
          label: "Relay PR",
          sourceMissionId: "m-1",
          observation: { state: "open", stale: false, checkedAt: 10 },
        },
        {
          id: "pr-same-origin",
          kind: "pr",
          owner: "org",
          repo: "repo",
          number: 44,
          url: `${appOrigin}/s/home/api/v1/status`,
          label: "Same Origin PR",
          sourceMissionId: "m-1",
          observation: { state: "open", stale: false, checkedAt: 10 },
        },
        {
          id: "art-ok",
          kind: "artifact",
          url: "https://claude.ai/public/artifacts/safe-id",
          label: "Safe Artifact",
          sourceMissionId: "m-1",
        },
        {
          id: "art-bad-js",
          kind: "artifact",
          url: "javascript:alert(1)",
          label: "Script Artifact",
          sourceMissionId: "m-1",
        },
        {
          id: "art-bad-relay",
          kind: "artifact",
          url: "/s/srv-other/api/v1/secret",
          label: "Relay Artifact",
          sourceMissionId: "m-1",
        },
      ],
    } as unknown as Objective;

    upsertObjectiveLocally(objective, server);
    cleanups.push(() => removeObjectiveLocally(objective.id, server));

    // Safe PR -> renders external <a href> with target="_blank".
    act(() => {
      openResultViewer(objective.id, "pr-ok", null, { server });
      root!.render(createElement(UnifiedMediaViewerHost, { language: "en" }));
    });
    const okPrLink = document.body.querySelector<HTMLAnchorElement>(".media-viewer-external a.objectives-result-title");
    expect(okPrLink?.getAttribute("href")).toBe("https://github.com/org/repo/pull/42");
    expect(okPrLink?.getAttribute("target")).toBe("_blank");

    // Rejected PRs (relative /s/... and same-origin) -> plain text span, zero <a>.
    for (const [id, label] of [["pr-relay", "Relay PR"], ["pr-same-origin", "Same Origin PR"]] as const) {
      act(() => { openResultViewer(objective.id, id, null, { server }); });
      const card = document.body.querySelector<HTMLElement>(".media-viewer-external")!;
      expect(card.querySelector("a")).toBeNull();
      expect(card.querySelector("span.objectives-result-title")?.textContent).toContain(label);
    }

    // Safe Artifact -> renders external <a href> with target="_blank".
    act(() => { openResultViewer(objective.id, "art-ok", null, { server }); });
    const okArtLink = document.body.querySelector<HTMLAnchorElement>(".objectives-viewer-artifact a");
    expect(okArtLink?.getAttribute("href")).toBe("https://claude.ai/public/artifacts/safe-id");
    expect(okArtLink?.getAttribute("target")).toBe("_blank");

    // Rejected Artifacts (javascript: and /s/...) -> plain text only, zero <a>.
    for (const [id, rawUrl] of [["art-bad-js", "javascript:alert(1)"], ["art-bad-relay", "/s/srv-other/api/v1/secret"]] as const) {
      act(() => { openResultViewer(objective.id, id, null, { server }); });
      const artCard = document.body.querySelector<HTMLElement>(".objectives-viewer-artifact")!;
      expect(artCard.querySelector("a")).toBeNull();
      expect(artCard.textContent).toContain(rawUrl);
    }
  });
});
