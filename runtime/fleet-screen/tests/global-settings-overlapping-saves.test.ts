import { DEFAULT_FONTS } from "@fleet-console/protocol/features/settings/shared/fonts";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { DEFAULT_EXPERIMENT_SETTINGS } from "@fleet-console/protocol/features/settings/shared/experiments";

import type { GlobalSettingsState } from "../core/client/src/integration/types.js";

const deferred = new Map<string, { resolve: (value: unknown) => void; reject: (reason: unknown) => void }>();

vi.mock("../features/settings/client/global-settings-api.js", () => ({
  fetchGlobalSettingsState: vi.fn(),
  updateGlobalSettings: vi.fn((patch: Record<string, unknown>) => {
    const field = Object.keys(patch)[0] as string;
    return new Promise((resolve, reject) => {
      deferred.set(field, { resolve, reject });
    });
  }),
}));

const BASE: GlobalSettingsState = {
  consolePortMode: "dynamic",
  consoleStaticPort: null,
  seenFeatureTours: [],
  theme: "dark",
  motion: "default",
  lightMotion: false,
  avatarFuzz: 1.05,
  sidebarCommanderAvatar: true,
  sidebarHideCommanders: false,
  commodoreChatWidth: "full",
  lowerUnfocusedFrameRate: true,
  taskforceBubbleColor: false,
  shortcuts: {},
  fonts: DEFAULT_FONTS,
  uiFont: { source: "builtin", id: "manrope", size: 14 },
  language: "auto",
  experiments: DEFAULT_EXPERIMENT_SETTINGS,
  archiveRetentionDays: null,
};

/**
 * 필드별 잠금으로 두 저장이 겹칠 수 있게 되면서 생긴 경합. 성공한 요청이 공유 error를 지우면
 * 실패한 쪽의 되돌림이 다시 무음이 된다 — 이 PR이 없애려던 바로 그 증상이다.
 */
describe("overlapping global settings saves", () => {
  beforeEach(() => {
    vi.resetModules();
    deferred.clear();
  });

  it("keeps a failed field's error when an unrelated field succeeds afterwards", async () => {
    const store = await import("../features/settings/client/global-settings-store.js");
    store.hydrateGlobalSettings(BASE, null);

    const failing = store.setGlobalSettingsField("theme", "light");
    const succeeding = store.setGlobalSettingsField("language", "ko");

    deferred.get("theme")!.reject(new Error("theme write refused"));
    await expect(failing).resolves.toBe(false);
    expect(store.getGlobalSettingsStoreState(null).error).toBe("theme write refused");

    deferred.get("language")!.resolve({ state: { ...BASE, language: "ko" } });
    await expect(succeeding).resolves.toBe(true);

    // 성공한 language 저장이 theme 실패를 지우면, 되돌아간 theme은 아무 말 없이 사라진다.
    expect(store.getGlobalSettingsStoreState(null).error).toBe("theme write refused");
    expect(store.getGlobalSettingsStoreState(null).state?.theme).toBe("dark");
    expect(store.getGlobalSettingsStoreState(null).state?.language).toBe("ko");
  });

  it("clears the error once that same field is retried", async () => {
    const store = await import("../features/settings/client/global-settings-store.js");
    store.hydrateGlobalSettings(BASE, null);

    const first = store.setGlobalSettingsField("theme", "light");
    deferred.get("theme")!.reject(new Error("theme write refused"));
    await first;
    expect(store.getGlobalSettingsStoreState(null).error).toBe("theme write refused");

    const retry = store.setGlobalSettingsField("theme", "light");
    // 재시도를 시작하는 순간 그 필드의 지난 실패는 더 이상 유효한 사실이 아니다.
    expect(store.getGlobalSettingsStoreState(null).error).toBeNull();
    deferred.get("theme")!.resolve({ state: { ...BASE, theme: "light" } });
    await expect(retry).resolves.toBe(true);
    expect(store.getGlobalSettingsStoreState(null).error).toBeNull();
  });

  it("drops field failures once an authoritative reload replaces the state", async () => {
    const store = await import("../features/settings/client/global-settings-store.js");
    store.hydrateGlobalSettings(BASE, null);

    const failing = store.setGlobalSettingsField("theme", "light");
    deferred.get("theme")!.reject(new Error("theme write refused"));
    await failing;
    expect(store.getGlobalSettingsStoreState(null).error).toBe("theme write refused");

    // 설정 화면을 떠났다 돌아오면 서버가 권위 있는 상태를 다시 준다. 그 순간 이전 실패는
    // 화면이 말할 사실이 아니게 되므로, 뒤이은 다른 필드의 성공이 그것을 되살리면 안 된다.
    store.hydrateGlobalSettings(BASE, null);
    expect(store.getGlobalSettingsStoreState(null).error).toBeNull();

    const succeeding = store.setGlobalSettingsField("language", "ko");
    deferred.get("language")!.resolve({ state: { ...BASE, language: "ko" } });
    await expect(succeeding).resolves.toBe(true);
    expect(store.getGlobalSettingsStoreState(null).error).toBeNull();
  });

  it("does not let a read started before a save restore the old value", async () => {
    const api = await import("../features/settings/client/global-settings-api.js");
    let resolveRead!: (state: GlobalSettingsState) => void;
    vi.mocked(api.fetchGlobalSettingsState).mockImplementationOnce(() => new Promise((resolve) => { resolveRead = resolve; }));
    const store = await import("../features/settings/client/global-settings-store.js");
    store.hydrateGlobalSettings(BASE, null);
    const reading = store.loadGlobalSettings(undefined, null);
    const saving = store.setGlobalSettingsField("language", "ko");
    expect(store.getGlobalSettingsStoreState(null).savingFields.has("language")).toBe(true);
    expect(store.getGlobalSettingsStoreState(null).savingFields.has("theme")).toBe(false);
    deferred.get("language")!.resolve({ state: { ...BASE, language: "ko" } });
    await saving;
    resolveRead(BASE);
    await reading;
    expect(store.getGlobalSettingsStoreState(null).state?.language).toBe("ko");
    expect(store.getGlobalSettingsStoreState(null).loading).toBe(false);
    expect(store.getGlobalSettingsStoreState(null).savingFields.size).toBe(0);
  });

  it("still refuses a second write to the same field while one is in flight", async () => {
    const store = await import("../features/settings/client/global-settings-store.js");
    store.hydrateGlobalSettings(BASE, null);

    const first = store.setGlobalSettingsField("theme", "light");
    await expect(store.setGlobalSettingsField("theme", "dark")).resolves.toBe(false);
    deferred.get("theme")!.resolve({ state: { ...BASE, theme: "light" } });
    await expect(first).resolves.toBe(true);
  });

  it("applies external motion updates without clobbering in-flight saves or letting an earlier read revert them", async () => {
    const api = await import("../features/settings/client/global-settings-api.js");
    let resolveRead!: (state: GlobalSettingsState) => void;
    vi.mocked(api.fetchGlobalSettingsState).mockImplementationOnce(() => new Promise((resolve) => { resolveRead = resolve; }));
    const store = await import("../features/settings/client/global-settings-store.js");
    store.hydrateGlobalSettings({ ...BASE, motion: "light", lightMotion: true, lowerUnfocusedFrameRate: true }, null);

    const reading = store.loadGlobalSettings(undefined, null);
    const savingMotion = store.setGlobalSettingsField("motion", "smooth");

    // External motion update arrives while motion save is in flight and an older GET is still pending.
    store.applyExternalMotion({ motion: "default", lightMotion: false, lowerUnfocusedFrameRate: true }, null);
    expect(store.getGlobalSettingsStoreState(null).state?.motion).toBe("smooth");
    expect(store.getGlobalSettingsStoreState(null).state?.lightMotion).toBe(false);
    expect(store.getGlobalSettingsStoreState(null).state?.lowerUnfocusedFrameRate).toBe(false);

    // The stale read started before save must not revert motion back to light.
    resolveRead({ ...BASE, motion: "light", lightMotion: true, lowerUnfocusedFrameRate: true });
    await reading;
    expect(store.getGlobalSettingsStoreState(null).state?.motion).toBe("smooth");

    deferred.get("motion")!.resolve({ state: { ...BASE, motion: "smooth", lightMotion: false, lowerUnfocusedFrameRate: false } });
    await expect(savingMotion).resolves.toBe(true);
    expect(store.getGlobalSettingsStoreState(null).state).toMatchObject({ motion: "smooth", lightMotion: false, lowerUnfocusedFrameRate: false });

    // Once idle, an external motion event (including legacy payload) updates motion and derived flags immediately.
    store.applyExternalMotion({ lightMotion: true, lowerUnfocusedFrameRate: true }, null);
    expect(store.getGlobalSettingsStoreState(null).state).toMatchObject({ motion: "light", lightMotion: true, lowerUnfocusedFrameRate: true });
  });
});
