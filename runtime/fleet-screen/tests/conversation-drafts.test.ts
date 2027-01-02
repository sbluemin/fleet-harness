// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { OBJECTIVE_PURGED_EVENT } from "@fleet-console/protocol/features/objectives/shared/records/archive";
import { ensureServerSseConnected, resetConsoleChannelsForTest } from "../core/client/src/integration/objective-records-sse.js";
import { bindTestStorage, createFakeDeviceStorage, createFakeServerConnection, type BoundTestStorage } from "../core/client/src/runtime/fake-slots.js";
import { bindFleetForTest } from "../core/client/src/runtime/fleet.js";
import { createScreenStorage } from "../core/client/src/runtime/screen-storage.js";
import { createServerStore, type ServerStore } from "../core/client/src/runtime/server-store.js";
import { drainComposerInbox, pushComposerInbox } from "../features/execution/client/agent/chat/composer-inbox.js";
import { fillGroupComposerDraft, getGroupComposerDraft, readGroupComposerDraftText } from "../features/execution/client/agent/chat/group/group-composer.js";
import { installAgentExecution } from "../features/execution/client/agent/index.js";
import { getComposerDraft } from "../features/execution/client/objective-view-state.js";
import { cardDraftKey, getQuickDraft } from "../features/flow/client/command-board-store.js";

/** What a person wrote and attached but has not sent yet. */
describe("unsent words and images", () => {
  let storage: BoundTestStorage;
  let revoked: string[];
  const cleanups: (() => void)[] = [];

  beforeEach(() => {
    storage = bindTestStorage();
    revoked = [];
    let blobs = 0;
    vi.stubGlobal("URL", Object.assign(class extends URL {}, { createObjectURL: () => `blob:${++blobs}`, revokeObjectURL: (url: string) => { revoked.push(url); } }));
  });

  afterEach(() => {
    for (const cleanup of cleanups.splice(0).reverse()) cleanup();
    resetConsoleChannelsForTest();
    storage.unbind();
    vi.unstubAllGlobals();
  });

  function makeMachine(id: string, onUpload: () => Promise<Response> | Response = () => Response.json({ id: `att-${id}` })) {
    const sent: string[] = [];
    const connection = createFakeServerConnection({
      id, kind: id === "home" ? "home" : "remote", accessPath: id === "home" ? "loopback" : "ssh",
      onRequest: (path, init) => {
        const method = init?.method ?? "GET";
        if (path.startsWith("/api/v1/agent/attachments")) sent.push(`${method} ${path}`);
        return method === "POST" && path === "/api/v1/agent/attachments" ? onUpload() : Response.json({});
      },
    });
    const server = createServerStore({ connection, screenStorage: storage.storage });
    cleanups.push(() => server.dispose());
    return { connection, server, sent };
  }
  const image = (name: string) => new File(["png"], name, { type: "image/png" });
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

  it("restores a quick instruction only for its conversation and removes sent, discarded and revoked drafts across reloads", async () => {
    const sessionBackend = createFakeDeviceStorage();
    const connection = createFakeServerConnection({ id: "home" });
    const reload = (conn = connection) => {
      const screenStorage = createScreenStorage({ backend: createFakeDeviceStorage(), sessionBackend });
      const server = createServerStore({ connection: conn, screenStorage });
      return {
        draft: getQuickDraft("card:a:one", server),
        other: getQuickDraft("card:a:two", server),
        close() { server.dispose(); screenStorage.dispose(); },
      };
    };
    const first = reload();
    first.draft.edit("unsent");
    first.other.edit("discard me");
    first.close();
    const remote = reload(createFakeServerConnection({ id: "remote", kind: "remote" }));
    expect(remote.draft.read().text).toBe("");
    remote.close();
    const second = reload();
    expect(second.draft.read().text).toBe("unsent");
    expect(second.other.read().text).toBe("discard me");
    second.other.edit("");
    await second.draft.send(async () => {});
    second.close();
    const third = reload();
    expect(third.draft.read().text).toBe("");
    expect(third.other.read().text).toBe("");
    third.draft.edit("private");
    connection.status.set("unauthorized");
    expect(third.draft.read().text).toBe("");
    third.close();
    connection.status.set("open");
    const fourth = reload();
    expect(fourth.draft.read().text).toBe("");
    fourth.close();
  });

  it("clears only the card instruction that was sent, even after the same words are typed again, and keeps it when sending fails", async () => {
    const { server } = makeMachine("home");
    const other = makeMachine("box").server;
    const key = cardDraftKey("comm", "objective");
    const draft = getQuickDraft(key, server);
    draft.edit("resume");
    const pending = draft.send(async () => {});
    getQuickDraft(key, other).edit("another machine");
    draft.edit("");
    draft.edit("resume");
    await pending;
    expect(getQuickDraft(key, server).read().text).toBe("resume");
    await expect(draft.send(async () => { throw new Error("offline"); })).rejects.toThrow("offline");
    expect(draft.read().text).toBe("resume");
    await draft.send(async () => {});
    expect(draft.read().text).toBe("");
    expect(getQuickDraft(key, other).read().text).toBe("another machine");
  });

  it("finishes and takes back uploads only on the machine they began on, and deletes nothing there when that machine goes away", async () => {
    const waiting: ((response: Response) => void)[] = [];
    const box = makeMachine("box", () => new Promise<Response>((resolve) => { waiting.push(resolve); }));
    const home = makeMachine("home");
    const goal = getComposerDraft("goal", box.server);
    goal.addFile(image("kept.png"));
    goal.addFile(image("taken-back.png"));
    goal.removeAttachment(goal.read().attachments[1]!.key);
    const talk = getGroupComposerDraft("goal", box.server);
    talk.attachments.add([image("talk.png")]);
    await vi.waitFor(() => expect(waiting).toHaveLength(3));
    for (const [index, id] of ["att-kept", "att-taken-back", "att-talk"].entries()) waiting[index]!(Response.json({ id }));
    await vi.waitFor(() => expect(box.sent).toContain("DELETE /api/v1/agent/attachments/att-taken-back"));
    expect(goal.read()).toMatchObject({ attachments: [{ id: "att-kept", uploading: false }], attachmentNotice: null });
    expect(talk.attachments.read()).toMatchObject({ items: [{ id: "att-talk", uploading: false }], notice: null });
    expect(getComposerDraft("goal", home.server).read().attachments).toEqual([]);

    // The machine may come back, so its unsent images stay there. Only the previews held here are let go.
    const before = [...box.sent];
    const previews = revoked.length;
    box.server.dispose();
    await settle();
    expect(box.sent).toEqual(before);
    expect(revoked.length).toBeGreaterThan(previews);
    expect(home.sent).toEqual([]);
  });

  it("keeps an archived objective's unsent words and images, and drops them for good only when that machine deletes it", async () => {
    const home = makeMachine("home");
    const box = makeMachine("box");
    cleanups.push(bindFleetForTest([home.server, box.server]));
    for (const { server } of [home, box]) ensureServerSseConnected(server);
    cleanups.push(installAgentExecution({
      conversation: { isActive: () => true, subscribe: () => () => undefined },
    } as never));
    const servers: readonly ServerStore[] = [home.server, box.server];
    for (const server of servers) for (const id of ["gone", "stays"]) {
      fillGroupComposerDraft(id, `unsent ${id}`, server);
      pushComposerInbox(id, { files: [image("inbox.png")] }, server);
    }
    getGroupComposerDraft("gone", box.server).attachments.add([image("gone.png")]);
    await vi.waitFor(() => expect(getGroupComposerDraft("gone", box.server).attachments.read().items[0]?.uploading).toBe(false));

    box.connection.emitEvent("objective:cluster-changed", JSON.stringify({ removedIds: ["gone"] }));
    expect(readGroupComposerDraftText("gone", box.server)).toBe("unsent gone");
    expect(getGroupComposerDraft("gone", box.server).attachments.read().items).toHaveLength(1);
    expect(revoked).toEqual([]);

    box.connection.emitEvent(OBJECTIVE_PURGED_EVENT, JSON.stringify({ objectiveId: "gone" }));
    expect(readGroupComposerDraftText("gone", box.server)).toBe("");
    expect(drainComposerInbox("gone", box.server)).toEqual([]);
    expect(revoked).toHaveLength(1);
    // Deleting the objective already removed its files, so nothing is asked twice.
    expect(box.sent.filter((line) => line.startsWith("DELETE"))).toEqual([]);
    expect(readGroupComposerDraftText("stays", box.server)).toBe("unsent stays");
    expect(readGroupComposerDraftText("gone", home.server)).toBe("unsent gone");
    expect(drainComposerInbox("gone", home.server)).toHaveLength(1);
  });
});
