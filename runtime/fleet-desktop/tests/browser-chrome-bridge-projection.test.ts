import { describe, expect, it, vi } from "vitest";
import type { DesktopBrowserViewerSnapshot } from "@fleet-console/protocol/desktop";
import type { DesktopBrowserChrome } from "@fleet-console/protocol/desktop/browser-chrome";

import { CHROME_BRIDGE_TOPICS, type ChromeSnapshot } from "../bridge/chrome.js";
import type { PasswordPrompt } from "../src/browser-password-page.js";
import {
  createChromeSnapshotPublisher,
  projectChromeSnapshot,
  sanitizeChromeNotice,
  sanitizeExecutionHostLabel,
} from "../src/browser-chrome-bridge/index.js";

function sampleChrome(overrides: Partial<DesktopBrowserChrome> = {}): DesktopBrowserChrome {
  return {
    browserId: "global",
    available: true,
    reason: null,
    profile: "default",
    defaultProfile: "default",
    driving: true,
    viewport: { preset: "responsive", width: 1280, height: 800, setBy: null },
    activeTabId: "tab-1",
    tabs: [
      {
        id: "tab-1",
        spaceId: "default",
        title: "Public Docs",
        url: "https://docs.example.org/guide",
        favicon: null,
        loading: false,
        canGoBack: true,
        canGoForward: false,
      },
    ],
    spaces: [
      {
        id: "default",
        kind: "default",
        label: "Default",
        viewportPreset: "responsive",
        driving: true,
        agentTabIds: ["tab-1"],
        control: "agent",
        pointer: { tabId: "tab-1", x: 250, y: 125, kind: "click", seq: 7, actor: "Claude" },
      },
    ],
    ...overrides,
  };
}

describe("ChromeSnapshot projection & security redaction invariants", () => {
  it("never leaks password plaintext or server origin/host/port/address/fingerprint anywhere in serialized snapshot", () => {
    const plaintextSecret = "S3cr3t-P@ssw0rd-991827!";
    const serverOrigin = "https://console-box.internal:62593";
    const serverHost = "console-box.internal";
    const serverIp = "10.42.99.7";
    const serverPort = "62593";
    const serverFingerprint = "sha256:9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08";
    const bareFingerprint = "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08";

    // 1. Local managed snapshot with a real PasswordSavePrompt containing plaintext + entryId,
    //    plus a notice/info accidentally carrying server coordinates & fingerprint.
    const localPrompt: PasswordPrompt = {
      kind: "save-prompt",
      viewId: "tab-1",
      origin: "https://login.example.org",
      username: "alice@example.org",
      password: plaintextSecret,
      mode: "update",
      entryId: "vault-entry-secret-id",
    };

    const managedSnapshot = projectChromeSnapshot({
      surface: { connectionId: "home", surfaceId: "s-1" },
      lang: "en",
      platform: "darwin",
      mode: "pane",
      chrome: sampleChrome(),
      spaceId: "default",
      pinned: true,
      orientation: "vertical",
      autoExpand: false,
      zoom: 1.25,
      busy: false,
      notice: `Connect failed to ${serverOrigin} (${serverIp}) fp=${serverFingerprint}`,
      info: { text: `Reconnecting to ${serverHost}:${serverPort}` },
      suggest: { enabled: false, prompted: false, saving: false, failed: false },
      draft: null,
      localPasswordPrompt: localPrompt,
      serverIdentity: {
        origin: serverOrigin,
        host: serverHost,
        port: serverPort,
        address: serverIp,
        fingerprint: serverFingerprint,
      },
      machineName: "build-box",
    });
    // The person named this machine. Another fleet's name can be its address, so that one is dropped below.
    expect(managedSnapshot.machineName).toBe("build-box");

    const managedJson = JSON.stringify(managedSnapshot);
    expect(managedJson).not.toContain(plaintextSecret);
    expect(managedJson).not.toContain("vault-entry-secret-id");
    expect(managedJson).not.toContain(serverOrigin);
    expect(managedJson).not.toContain(serverHost);
    expect(managedJson).not.toContain(serverIp);
    expect(managedJson).not.toContain(serverPort);
    expect(managedJson).not.toContain(serverFingerprint);
    expect(managedJson).not.toContain(bareFingerprint);

    // Server tokens are stripped in place while surrounding notice/info context stays intact;
    // info NEVER turns into the error message ("requestFailed").
    expect(managedSnapshot.notice).toContain("Connect failed to");
    expect(managedSnapshot.info?.text).toContain("Reconnecting to");
    expect(managedSnapshot.info?.text).not.toContain("could not complete");

    // Masked password summary preserves only length, presence, and local reveal capability.
    expect(managedSnapshot.passwordPrompt).toEqual({
      id: "password-tab-1",
      tabId: "tab-1",
      mode: "update",
      origin: "https://login.example.org",
      username: "alice@example.org",
      maskedLength: plaintextSecret.length,
      hasPassword: true,
      canReveal: true,
    });
    expect("password" in (managedSnapshot.passwordPrompt as unknown as Record<string, unknown>)).toBe(false);
    // Browsed page URL in tabs stays intact.
    expect(managedSnapshot.chrome?.tabs[0]?.url).toBe("https://docs.example.org/guide");
    // Agent cursor coordinates are scaled by zoom (250 / 1.25 = 200, 125 / 1.25 = 100).
    expect(managedSnapshot.control).toEqual({
      holder: "agent",
      spaceId: "default",
      reason: null,
      targetScope: "current-tab",
      targetTabId: "tab-1",
      activeActor: "Claude",
      activeActors: ["Claude"],
      pointer: { x: 200, y: 100, kind: "click", seq: 7, actor: "Claude" },
    });

    // 2. Remote viewer snapshot with hostile hostLabel values (URL, IP, port, IPv6, fingerprint)
    //    and a stray `password` field injected on the remote passwordPrompt object.
    const hostileHostLabels = [
      serverOrigin,
      `${serverHost}:${serverPort}`,
      `${serverIp}:${serverPort}`,
      "[fd00::1]:62593",
      serverFingerprint,
      "localhost",
    ];
    for (const hostileLabel of hostileHostLabels) {
      const hostilePasswordPrompt = {
        kind: "save-prompt",
        id: "password-tab-1",
        tabId: "tab-1",
        origin: "https://login.example.org",
        username: "bob",
        mode: "save",
        password: plaintextSecret,
      } as unknown as NonNullable<DesktopBrowserViewerSnapshot["passwordPrompt"]>;

      const remoteSnapshot = projectChromeSnapshot({
        machineName: serverHost,
        surface: { connectionId: "remote-1", surfaceId: "viewer-1" },
        lang: "en",
        platform: "win32",
        mode: "window",
        chrome: sampleChrome(),
        spaceId: "default",
        pinned: false,
        orientation: "horizontal",
        autoExpand: true,
        zoom: 1,
        busy: false,
        notice: null,
        info: null,
        suggest: null,
        draft: null,
        localPasswordPrompt: localPrompt,
        viewerSnapshot: {
          chrome: sampleChrome(),
          executionHost: {
            managed: true,
            connected: true,
            status: "connected",
            platform: "darwin",
            accessPath: "loopback",
            hostLabel: hostileLabel,
          },
          remoteControl: true,
          shortcuts: ["Mod+KeyK"],
          passwordPrompt: hostilePasswordPrompt,
        },
        viewerQuality: "high",
        serverIdentity: {
          origin: serverOrigin,
          host: serverHost,
          port: serverPort,
          address: serverIp,
          fingerprint: serverFingerprint,
        },
      });

      const remoteJson = JSON.stringify(remoteSnapshot);
      expect(remoteJson).not.toContain(plaintextSecret);
      expect(remoteJson).not.toContain(hostileLabel);
      expect(remoteJson).not.toContain(serverOrigin);
      expect(remoteJson).not.toContain(serverHost);
      expect(remoteJson).not.toContain(serverIp);
      expect(remoteJson).not.toContain(serverPort);
      expect(remoteJson).not.toContain(bareFingerprint);
      expect(remoteSnapshot.viewOnly?.place).toBe("Managing Desktop");
      expect(remoteSnapshot.passwordPrompt).toBeNull();
      expect(remoteSnapshot.passwordPicker).toBeNull();
      expect("password" in ((remoteSnapshot.viewOnly?.passwordPrompt ?? {}) as Record<string, unknown>)).toBe(false);
    }
  });

  it("preserves benign display host labels and computes cutouts, WSL labels, and view-only control", () => {
    expect(sanitizeExecutionHostLabel("MacBook Pro")).toBe("MacBook Pro");
    expect(sanitizeExecutionHostLabel("Office Workstation 2")).toBe("Office Workstation 2");
    expect(sanitizeExecutionHostLabel("192.168.1.25")).toBeNull();
    expect(sanitizeExecutionHostLabel("aa:bb:cc:dd:ee:ff:00:11")).toBeNull();

    const wslViewOnly = projectChromeSnapshot({
      surface: { connectionId: "remote-wsl", surfaceId: "v-1" },
      lang: "ko",
      platform: "darwin",
      mode: "window",
      chrome: sampleChrome(),
      spaceId: "default",
      pinned: false,
      orientation: "vertical",
      autoExpand: true,
      zoom: 2,
      busy: false,
      notice: null,
      info: null,
      suggest: null,
      draft: "example",
      viewerSnapshot: {
        chrome: sampleChrome(),
        executionHost: {
          managed: true,
          connected: true,
          status: "connected",
          platform: "win32",
          accessPath: "wsl",
          hostLabel: "Office PC",
        },
        remoteControl: false,
      },
      viewerQuality: "low",
    });

    // View-only (remoteControl=false) hides control guard and omits remote card fields.
    expect(wslViewOnly.control).toBeNull();
    expect(wslViewOnly.viewOnly).toEqual({
      place: "Windows 관리 Desktop (WSL) · Office PC",
      status: "connected",
      viewerQuality: "low",
    });
    // macOS detached window default leading cutout scales inversely with zoom (76 / 2 = 38).
    expect(wslViewOnly.leading).toBe(38);
    expect(wslViewOnly.trailing).toBe(0);
    expect(wslViewOnly.importUnavailable).toBe(false);
  });

  it("preserves web page URLs and clock times in notice/info while stripping only exact server identity tokens", () => {
    const serverIdentity = {
      origin: "https://console-box.internal:62593",
      host: "console-box.internal",
      port: "62593",
      address: "10.42.99.7",
      fingerprint: "sha256:9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08",
    };

    // 1. Notices and info carrying browsed web page URLs, ports, timestamps ("12:30"), or hashes pass verbatim.
    const pageNotice = "Could not open https://docs.example.org:8443/guide at 12:30";
    const pageInfo = "Imported cookies for https://app.example.com/login at 14:05 (id abcdef0123456789abcdef0123456789)";
    const benignSnap = projectChromeSnapshot({
      surface: { connectionId: "remote-1", surfaceId: "s-1" },
      lang: "en",
      platform: "darwin",
      mode: "pane",
      chrome: sampleChrome(),
      spaceId: "default",
      pinned: false,
      orientation: "vertical",
      autoExpand: true,
      zoom: 1,
      busy: false,
      notice: pageNotice,
      info: { text: pageInfo },
      suggest: null,
      draft: null,
      serverIdentity,
    });
    expect(benignSnap.notice).toBe(pageNotice);
    expect(benignSnap.info).toEqual({ text: pageInfo });

    // 2. When server host/port/fingerprint appear inside a message, ONLY those server tokens are removed
    //    (or replaced with displayLabel), keeping the rest of the message and timestamps intact.
    const stripped = sanitizeChromeNotice(
      "Sync delayed for console-box.internal:62593 (fp 9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08) at 12:30",
      null,
      serverIdentity,
    );
    expect(stripped).toContain("Sync delayed for");
    expect(stripped).toContain("at 12:30");
    expect(stripped).not.toContain("console-box.internal");
    expect(stripped).not.toContain("62593");
    expect(stripped).not.toContain("9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08");

    const labeled = sanitizeChromeNotice(
      "Reconnecting to console-box.internal:62593 at 12:30",
      null,
      { ...serverIdentity, displayLabel: "Office Mac" },
    );
    expect(labeled).toBe("Reconnecting to Office Mac at 12:30");

    // 3. Info toast containing ONLY a server origin omits info (`null`) and NEVER becomes "requestFailed",
    //    whereas an error notice containing ONLY a server origin falls back to "requestFailed".
    const emptiedSnap = projectChromeSnapshot({
      surface: { connectionId: "remote-1", surfaceId: "s-1" },
      lang: "en",
      platform: "darwin",
      mode: "pane",
      chrome: sampleChrome(),
      spaceId: "default",
      pinned: false,
      orientation: "vertical",
      autoExpand: true,
      zoom: 1,
      busy: false,
      notice: serverIdentity.origin,
      info: { text: serverIdentity.origin },
      suggest: null,
      draft: null,
      serverIdentity,
    });
    expect(emptiedSnap.info).toBeNull();
    expect(emptiedSnap.notice).toBe("The browser could not complete that request.");
  });
});

describe("ChromeSnapshotPublisher", () => {
  it("deduplicates unchanged snapshots, hydrates late targets, and isolates detached windows to their surface", () => {
    const publisher = createChromeSnapshotPublisher();
    const screenMain = vi.fn<(topic: string, snap: ChromeSnapshot) => void>();
    const screenOther = vi.fn<(topic: string, snap: ChromeSnapshot) => void>();
    const detachedS1 = vi.fn<(topic: string, snap: ChromeSnapshot) => void>();

    const snap1 = projectChromeSnapshot({
      surface: { connectionId: "home", surfaceId: "s-1" },
      lang: "en",
      platform: "darwin",
      mode: "pane",
      chrome: sampleChrome(),
      spaceId: "default",
      pinned: false,
      orientation: "vertical",
      autoExpand: true,
      zoom: 1,
      busy: false,
      notice: null,
      info: null,
      suggest: null,
      draft: null,
    });
    const snap2 = projectChromeSnapshot({
      surface: { connectionId: "home", surfaceId: "s-2" },
      lang: "en",
      platform: "darwin",
      mode: "pane",
      chrome: sampleChrome(),
      spaceId: "default",
      pinned: false,
      orientation: "vertical",
      autoExpand: true,
      zoom: 1,
      busy: false,
      notice: null,
      info: null,
      suggest: null,
      draft: null,
    });

    const unsubMain = publisher.registerTarget({ kind: "screen", windowId: "win-main", send: screenMain });
    publisher.registerTarget({ kind: "screen", windowId: "win-other", send: screenOther });

    publisher.publish("win-main", snap1);
    publisher.publish("win-main", snap1); // identical payload -> deduplicated
    expect(screenMain).toHaveBeenCalledTimes(1);
    expect(screenMain).toHaveBeenLastCalledWith(CHROME_BRIDGE_TOPICS.snapshot, snap1);
    expect(screenOther).not.toHaveBeenCalled();

    // Register detached window target after publish -> hydrates immediately with s-1 only.
    publisher.registerTarget({
      kind: "detached-window",
      windowId: "win-main",
      surface: { connectionId: "home", surfaceId: "s-1" },
      send: detachedS1,
    });
    expect(detachedS1).toHaveBeenCalledTimes(1);

    // Publishing s-2 reaches win-main screen, NOT detached window bound to s-1.
    publisher.publish("win-main", snap2);
    expect(screenMain).toHaveBeenCalledTimes(2);
    expect(detachedS1).toHaveBeenCalledTimes(1);

    // Publishing updated s-1 reaches both win-main screen and detached s-1.
    const snap1Updated: ChromeSnapshot = { ...snap1, busy: true };
    publisher.publish("win-main", snap1Updated);
    expect(screenMain).toHaveBeenCalledTimes(3);
    expect(detachedS1).toHaveBeenCalledTimes(2);
    expect(publisher.getLatest(snap1.surface)?.busy).toBe(true);

    unsubMain();
    publisher.removeSurface(snap1.surface);
    expect(publisher.getLatest(snap1.surface)).toBeNull();
    publisher.dispose();
  });

  it("preserves displayNumber, attention.kind, and attention.sameSiteOtherTabCount in both local and remote ChromeSnapshot while stripping stray fields", () => {
    const rawChrome = sampleChrome({
      tabs: [
        {
          id: "tab-1",
          spaceId: "default",
          title: "Sign in",
          url: "https://auth.example.org/login",
          favicon: null,
          loading: false,
          canGoBack: false,
          canGoForward: false,
          activeActor: "Worker A",
          activeParticipantId: "part-1",
          displayNumber: 71,
          alias: "Seoul",
          ...({ strayTabSecret: "drop-me" } as Record<string, unknown>),
        } as DesktopBrowserChrome["tabs"][number],
      ],
      spaces: [
        {
          id: "default",
          kind: "default",
          label: "Default",
          viewportPreset: "responsive",
          driving: false,
          agentTabIds: ["tab-1"],
          control: "user",
          attention: {
            reason: "Sign in to continue",
            tabId: "tab-1",
            tabTitle: "Sign in",
            actor: "M3",
            kind: "login",
            sameSiteOtherTabCount: 2,
            ...({ strayCookie: "session=secret" } as Record<string, unknown>),
          } as NonNullable<DesktopBrowserChrome["spaces"][number]["attention"]>,
          activeOperators: [
            {
              participantId: "part-1",
              actor: "Worker A",
              tabId: "tab-1",
              active: true,
              ...({ strayOpSecret: "drop-me" } as Record<string, unknown>),
            } as NonNullable<DesktopBrowserChrome["spaces"][number]["activeOperators"]>[number],
          ],
        },
      ],
    });

    const localSnap = projectChromeSnapshot({
      surface: { connectionId: "home", surfaceId: "s-1" },
      lang: "en",
      platform: "darwin",
      mode: "pane",
      chrome: rawChrome,
      spaceId: "default",
      pinned: true,
      orientation: "vertical",
      autoExpand: false,
      zoom: 1,
      busy: false,
      notice: null,
      info: null,
      suggest: null,
      draft: null,
    });

    expect(localSnap.chrome?.tabs[0]?.displayNumber).toBe(71);
    expect(localSnap.chrome?.tabs[0]?.alias).toBe("Seoul");
    expect(localSnap.chrome?.tabs[0]?.activeParticipantId).toBe("part-1");
    expect(localSnap.chrome?.spaces[0]?.activeOperators).toEqual([
      { participantId: "part-1", actor: "Worker A", tabId: "tab-1", active: true },
    ]);
    expect(localSnap.chrome?.spaces[0]?.attention?.kind).toBe("login");
    expect(localSnap.chrome?.spaces[0]?.attention?.sameSiteOtherTabCount).toBe(2);
    expect(localSnap.control?.attention?.kind).toBe("login");
    expect(localSnap.control?.attention?.sameSiteOtherTabCount).toBe(2);
    expect(JSON.stringify(localSnap)).not.toContain("drop-me");
    expect(JSON.stringify(localSnap)).not.toContain("session=secret");

    const remoteSnap = projectChromeSnapshot({
      surface: { connectionId: "remote-1", surfaceId: "v-1" },
      lang: "ko",
      platform: "win32",
      mode: "window",
      chrome: rawChrome,
      spaceId: "default",
      pinned: false,
      orientation: "horizontal",
      autoExpand: true,
      zoom: 1,
      busy: false,
      notice: null,
      info: null,
      suggest: null,
      draft: null,
      viewerSnapshot: {
        chrome: rawChrome,
        executionHost: {
          managed: true,
          connected: true,
          status: "connected",
          platform: "darwin",
          accessPath: "loopback",
          hostLabel: "Office Mac",
        },
        remoteControl: true,
      },
      viewerQuality: "balanced",
    });

    expect(remoteSnap.chrome?.tabs[0]?.displayNumber).toBe(71);
    expect(remoteSnap.chrome?.tabs[0]?.alias).toBe("Seoul");
    expect(remoteSnap.chrome?.spaces[0]?.attention?.kind).toBe("login");
    expect(remoteSnap.chrome?.spaces[0]?.attention?.sameSiteOtherTabCount).toBe(2);
    expect(remoteSnap.control?.attention?.kind).toBe("login");
    expect(remoteSnap.control?.attention?.sameSiteOtherTabCount).toBe(2);
    expect(JSON.stringify(remoteSnap)).not.toContain("drop-me");
    expect(JSON.stringify(remoteSnap)).not.toContain("session=secret");
  });

  it("whitelists and sanitizes commodore space.avatar across local and remote projections", () => {
    const base = sampleChrome();
    const rawChrome: DesktopBrowserChrome = {
      ...base,
      spaces: [
        {
          ...base.spaces[0]!,
          id: "default",
          kind: "default",
          avatar: { base: 4, tone: "teal" },
        },
        {
          id: "commodore:cmd-plain",
          kind: "commodore",
          label: "Alpha",
          viewportPreset: "responsive",
          driving: false,
          agentTabIds: [],
          avatar: { base: 6, tone: "moss", extraField: "strip-me" } as unknown as { base: number; tone: "moss" },
        },
        {
          id: "commodore:cmd-promoted",
          kind: "commodore",
          label: "Bori",
          viewportPreset: "responsive",
          driving: false,
          agentTabIds: [],
          avatar: { base: 17, tone: "rose" },
        },
        {
          id: "commodore:cmd-bad",
          kind: "commodore",
          label: "Bad",
          viewportPreset: "responsive",
          driving: false,
          agentTabIds: [],
          avatar: { base: 99, tone: "invalid" as unknown as null },
        },
      ],
    };

    const projected = projectChromeSnapshot({
      surface: { connectionId: "home", surfaceId: "s-1" },
      lang: "en",
      platform: "darwin",
      mode: "pane",
      chrome: rawChrome,
      spaceId: "commodore:cmd-promoted",
      pinned: true,
      orientation: "vertical",
      autoExpand: false,
      zoom: 1,
      busy: false,
      notice: null,
      info: null,
      suggest: null,
      draft: null,
    });

    expect(projected.chrome?.spaces[0]?.avatar).toBeUndefined();
    expect(projected.chrome?.spaces[1]?.avatar).toEqual({ base: 6, tone: "moss" });
    expect(projected.chrome?.spaces[2]?.avatar).toEqual({ base: 17, tone: null });
    expect(projected.chrome?.spaces[3]?.avatar).toBeUndefined();
    expect(JSON.stringify(projected)).not.toContain("strip-me");
  });

  it("keeps agent input guard active on unrelated agent-driven tabs during tab-scoped handoff", () => {
    const base = sampleChrome();
    const spaceId = "commodore:cmd-tab-scope";
    const tabScopeChrome: DesktopBrowserChrome = {
      ...base,
      activeTabId: "tab-b",
      tabs: [
        { ...base.tabs[0]!, id: "tab-a", spaceId },
        { ...base.tabs[0]!, id: "tab-b", spaceId },
        { ...base.tabs[0]!, id: "tab-idle", spaceId },
      ],
      spaces: [
        {
          id: spaceId,
          kind: "commodore",
          label: "Seed 1",
          viewportPreset: "responsive",
          driving: true,
          agentTabIds: ["tab-a", "tab-b"],
          control: "user",
          controlScope: "tab",
          controlTabId: "tab-a",
          attention: { reason: "Pick option", tabId: "tab-a" },
          pointer: null,
        },
      ],
    };
    const project = (chrome: DesktopBrowserChrome) => projectChromeSnapshot({
      surface: { connectionId: "home", surfaceId: "s-tab-scope" },
      lang: "en",
      platform: "darwin",
      mode: "pane",
      chrome,
      spaceId,
      pinned: true,
      orientation: "vertical",
      autoExpand: false,
      zoom: 1,
      busy: false,
      notice: null,
      info: null,
      suggest: null,
      draft: null,
    });

    // Unrelated agent-driven tab stays guarded (holder: "agent", current-tab) while requested tab and idle tab stay holder: "user".
    expect(project(tabScopeChrome).control).toMatchObject({ holder: "agent", targetScope: "current-tab", targetTabId: "tab-b", spaceId });
    expect(project({ ...tabScopeChrome, activeTabId: "tab-a" }).control).toMatchObject({ holder: "user", spaceId, reason: "Pick option" });
    expect(project({ ...tabScopeChrome, activeTabId: "tab-idle" }).control).toMatchObject({ holder: "user", spaceId, reason: "Pick option" });
    // When activeActions targets only hidden tab-b, viewing tab-b keeps current-tab agent guard while viewing tab-idle keeps user handoff.
    const withHiddenActiveAction: DesktopBrowserChrome = {
      ...tabScopeChrome,
      spaces: [
        {
          ...tabScopeChrome.spaces[0]!,
          activeActions: [
            { tabId: "tab-b", actor: "Worker B", tool: "wait_for", summary: "wait", startedAt: 1000, participantId: "p-b" },
          ],
        },
      ],
    };
    expect(project({ ...withHiddenActiveAction, activeTabId: "tab-b" }).control).toMatchObject({ holder: "agent", targetScope: "current-tab", targetTabId: "tab-b", activeActor: "Worker B" });
    expect(project({ ...withHiddenActiveAction, activeTabId: "tab-idle" }).control).toMatchObject({ holder: "user", spaceId, reason: "Pick option" });
    // Space-wide control (manual takeover or login handoff) keeps holder: "user" on every tab.
    expect(project({
      ...tabScopeChrome,
      spaces: [{ ...tabScopeChrome.spaces[0]!, controlScope: "space", controlTabId: null }],
    }).control).toMatchObject({ holder: "user", spaceId });
  });

  it("projects activeActions (max 32, whitelisted) and resolves current-tab vs other-tab agent control (V1 + V2)", () => {
    const base = sampleChrome({
      activeTabId: "tab-1",
      tabs: [
        {
          id: "tab-1",
          spaceId: "commodore:ops",
          title: "Dashboard",
          url: "https://app.example.org/1",
          favicon: null,
          loading: false,
          canGoBack: false,
          canGoForward: false,
          activeActor: "Worker A",
          activeParticipantId: "p-a",
        },
        {
          id: "tab-2",
          spaceId: "commodore:ops",
          title: "Docs",
          url: "https://app.example.org/2",
          favicon: null,
          loading: false,
          canGoBack: false,
          canGoForward: false,
        },
      ],
      spaces: [
        {
          id: "commodore:ops",
          kind: "commodore",
          label: "Ops Commodore",
          viewportPreset: "responsive",
          driving: true,
          agentTabIds: ["tab-1"],
          control: "agent",
          activeAction: {
            tabId: "tab-1",
            actor: "Worker A",
            tool: "wait_for",
            summary: "selector #ready",
            startedAt: 1000,
            participantId: "p-a",
            straySecret: "strip-active-action",
          } as unknown as NonNullable<DesktopBrowserChrome["spaces"][number]["activeAction"]>,
          activeActions: Array.from({ length: 35 }, (_, idx) => ({
            tabId: "tab-1",
            actor: idx === 0 ? "Worker A" : idx === 1 ? "Worker B" : `Extra ${idx}`,
            tool: "wait_for",
            summary: `wait ${idx}`,
            startedAt: 1000 + idx,
            participantId: `p-${idx}`,
            strayField: "strip-array-stray",
          })) as unknown as NonNullable<DesktopBrowserChrome["spaces"][number]["activeActions"]>,
          activeOperators: [
            { participantId: "p-a", actor: "Worker A", tabId: "tab-1", active: true },
            { participantId: "p-b", actor: "Worker B", tabId: "tab-2", active: false },
          ],
          pointer: { tabId: "tab-1", x: 100, y: 50, kind: "click", seq: 2, actor: "Worker A" },
        },
      ],
    });

    const project = (chrome: DesktopBrowserChrome) =>
      projectChromeSnapshot({
        surface: { connectionId: "home", surfaceId: "s-1" },
        lang: "en",
        platform: "darwin",
        mode: "pane",
        chrome,
        spaceId: "commodore:ops",
        pinned: true,
        orientation: "vertical",
        autoExpand: false,
        zoom: 1,
        busy: false,
        notice: null,
        info: null,
        suggest: null,
        draft: null,
      });

    // 1. Whitelists participantId + caps activeActions at 32 + strips stray fields.
    const cappedSnap = project(base);
    expect(cappedSnap.chrome?.spaces[0]?.activeAction?.participantId).toBe("p-a");
    expect(cappedSnap.chrome?.spaces[0]?.activeActions).toHaveLength(32);
    expect(JSON.stringify(cappedSnap)).not.toContain("strip-active-action");
    expect(JSON.stringify(cappedSnap)).not.toContain("strip-array-stray");
    expect(cappedSnap.control?.targetScope).toBe("current-tab");
    expect(cappedSnap.control?.activeActor).toBe("Worker A");
    expect(cappedSnap.control?.activeActors?.slice(0, 2)).toEqual(["Worker A", "Worker B"]);

    // 2. V1 between-actions (`activeActions: []`): retains worker name from activeOperators on tab-1.
    const idleOnTab1 = project({
      ...base,
      activeTabId: "tab-1",
      tabs: base.tabs.map((tab) => ({ ...tab, activeActor: undefined, activeParticipantId: undefined })),
      spaces: [
        {
          ...base.spaces[0]!,
          activeAction: null,
          activeActions: [],
          pointer: null,
          activeOperators: [
            { participantId: "p-a", actor: "Worker A", tabId: "tab-1", active: false },
          ],
        },
      ],
    });
    expect(idleOnTab1.control).toMatchObject({
      holder: "agent",
      targetScope: "current-tab",
      targetTabId: "tab-1",
      activeActor: "Worker A",
      activeActors: ["Worker A"],
      pointer: null,
    });

    // 3. V2 other-tab (user views tab-2 while Worker A acts on tab-1): non-blocking other-tab scope, no pointer.
    const otherTabWorking = project({
      ...base,
      activeTabId: "tab-2",
      spaces: [
        {
          ...base.spaces[0]!,
          activeActions: [
            { tabId: "tab-1", actor: "Worker A", tool: "wait_for", summary: "selector #ready", startedAt: 1000, participantId: "p-a" },
          ],
        },
      ],
    });
    expect(otherTabWorking.control).toMatchObject({
      holder: "agent",
      targetScope: "other-tab",
      targetTabId: "tab-1",
      activeActor: "Worker A",
      activeActors: ["Worker A"],
      pointer: null,
    });
    expect(otherTabWorking.control?.activeAction?.tool).toBe("wait_for");

    // 4. V2 other-tab between actions (`activeActions: []`, `agentTabIds: ["tab-1"]`): still other-tab with Worker A.
    const otherTabIdle = project({
      ...base,
      activeTabId: "tab-2",
      tabs: base.tabs.map((tab) => ({ ...tab, activeActor: undefined, activeParticipantId: undefined })),
      spaces: [
        {
          ...base.spaces[0]!,
          activeAction: null,
          activeActions: [],
          pointer: null,
          agentTabIds: ["tab-1"],
          activeOperators: [
            { participantId: "p-a", actor: "Worker A", tabId: "tab-1", active: false },
          ],
        },
      ],
    });
    expect(otherTabIdle.control).toMatchObject({
      holder: "agent",
      targetScope: "other-tab",
      targetTabId: "tab-1",
      activeActor: "Worker A",
      activeActors: ["Worker A"],
      pointer: null,
    });
    expect(otherTabIdle.control?.activeAction).toBeUndefined();
  });

  it("whitelists tab pageEpoch and presenceMask while stripping unexpected fields", () => {
    const rawTab = {
      id: "tab-1",
      spaceId: "default",
      title: "Sign In",
      url: "https://example.org/login",
      favicon: null,
      loading: false,
      canGoBack: false,
      canGoForward: false,
      pageEpoch: 7,
      extraServerField: "must-be-dropped",
      presenceMask: {
        pageEpoch: 7,
        state: "ready" as const,
        extraMaskField: "must-be-dropped",
        regions: [
          {
            x: 0.1,
            y: 0.2,
            width: 0.3,
            height: 0.15,
            selector: "input[type=password]",
            value: "secret-value",
          },
        ],
      },
    } as unknown as DesktopBrowserChrome["tabs"][number];

    const projected = projectChromeSnapshot({
      surface: { connectionId: "remote-1", surfaceId: "s-1" },
      lang: "en",
      platform: "darwin",
      mode: "pane",
      chrome: sampleChrome({ tabs: [rawTab] }),
      spaceId: "default",
      pinned: false,
      orientation: "vertical",
      autoExpand: false,
      zoom: 1,
      busy: false,
      notice: null,
      info: null,
      suggest: null,
      draft: null,
    });

    const tab = projected.chrome?.tabs[0];
    expect(tab?.pageEpoch).toBe(7);
    expect(tab?.presenceMask).toEqual({
      pageEpoch: 7,
      state: "ready",
      regions: [{ x: 0.1, y: 0.2, width: 0.3, height: 0.15 }],
    });
    const serialized = JSON.stringify(projected);
    expect(serialized).not.toContain("must-be-dropped");
    expect(serialized).not.toContain("input[type=password]");
    expect(serialized).not.toContain("secret-value");
  });
});
