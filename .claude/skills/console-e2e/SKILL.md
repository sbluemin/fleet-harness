---
name: console-e2e
description: Reproduce and verify Fleet Console in a real browser, Electron Desktop or the native Fleet Mobile apps (iOS and Android). Use Fleet Browser first for web checks, falling back to agent-browser only when Fleet Browser is unavailable or lacks a required capability; keep Electron CDP/native workflows for Desktop. Use console-handoff when the user will try the instance themselves.
---

# Console E2E

Reproduce the person's action in the build you changed. Match the reported screen state before assuming a bug is host-specific. Testing ⌘K on the web with the Objective list visible missed the focus loss when returning with a detail open in the right panel. Start with the symptom: a menu that looks right but swallows clicks needs a real click and its result, not another screenshot.

Before scoping a visual bug, compare the affected view side by side with a working example under the same input. For avatar animations, trace the activity value from each platform's caller to the shader branch. In [#3427](https://github.com/sbluemin/fleet-harness/pull/3427), web, iOS and Android all suppressed it. The quaker avatar lacked props and held its default pose across all nine activities.

**Keep the person's Console, `~/.fleet`, credentials and canary on 47470 out of the experiment.** A different checkout alone didn't do that: child processes inherited the running Console's data paths. Use a [fresh run](references/setup.md#isolate-the-console) with synthetic data. Leave other people's windows, input and processes alone.

| What are you testing? | Start here |
|---|---|
| Browser UI | [Build and serve](references/setup.md) → [Fleet Browser](references/fleet-browser.md). Use [agent-browser](references/agent-browser.md) only if Fleet Browser is unavailable or lacks a required capability (e.g. direct CDP, pre-navigation scripts or a clean profile). Record why. |
| Electron windows, native input, packaged app | [Desktop](references/desktop.md). A web pass missed bugs in the native view layered above the page. |
| An existing board, conversation, large group or first boot | [Seed profiles](references/seed.md) or [migration and onboarding](references/setup.md#first-start-with-existing-data) |
| Agent launch, tools or provider traffic | [Claude state](references/claude-state.md), [fake turns](references/setup.md#no-cost-fake-claude), [real routing](references/live-agent-prompt-testing.md) |
| A transient frame, wrong hit, theme or FPS difference | [Compare what the person saw](references/verification.md); [exact keys and touch](references/cdp-input.md) |
| Fleet Mobile on iOS or Android | [Build, launch and pair the native app](references/mobile-shell.md). A narrow browser doesn't exercise it. |
| Special surfaces | [Remote pairing](references/remote-access-testing.md) · [Companion](references/companion-harness.md) · [update worker](references/console-update-fixture.md) · [Windows ARM64](references/platform-automation.md) |

Save the first failure before changing the scene. Replay the same starting state and input after the fix, including the reverse action when relevant. Report the build, surface, steps, expected vs observed result and the smallest capture or source value that shows the difference. When a probe fails, use another observation of the same behavior; distinguish what it shows from what it can't see. [Close the test run](references/setup.md#run-lifetime-and-reclamation) unless the person is trying it via [console-handoff](../console-handoff/SKILL.md).
