<p align="center">
  <img src=".github/logo.webp" width="96" alt="Fleet logo" />
</p>

<h1 align="center">Fleet</h1>

<p align="center">
  <b>Command a fleet of coding agents from one calm, local-first console.</b><br/>
  Delegate to standing Commodores, orchestrate autonomous Objectives across Claude Code and Antigravity,<br/>
  and oversee work from your desktop, a 3D village, your desktop overlay, or your phone.
</p>

<p align="center">
  <a href="https://github.com/sbluemin/fleet-harness/releases/latest"><img src="https://img.shields.io/github/v/release/sbluemin/fleet-harness?style=flat-square&color=c9a455&label=release" alt="Latest release"></a>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/license-MIT-5c9e92?style=flat-square" alt="MIT license"></a>
  <a href="https://sbluemin.github.io/fleet-harness/"><img src="https://img.shields.io/badge/site-sbluemin.github.io-2b2f38?style=flat-square" alt="Project site"></a>
  <img src="https://img.shields.io/badge/node-20.19%2B-3b5998?style=flat-square" alt="Node.js 20.19+">
  <img src="https://img.shields.io/badge/desktop-macOS%20%7C%20Windows-4a5568?style=flat-square" alt="Desktop for macOS and Windows">
</p>

<p align="center">
  <b>English</b> · <a href="README.ko.md">한국어</a>
</p>

<p align="center">
  <a href="#why-fleet">At a Glance</a> ·
  <a href="#feature-showcase">Feature Showcase</a> ·
  <a href="#quick-start">Quick Start</a> ·
  <a href="#local-first-by-default">Security</a> ·
  <a href="#documentation">Docs</a>
</p>

<p align="center">
  <img src=".github/commodore.webp" alt="Fleet Console Desktop: standing Commodore workspace with status chips, aligned mission progress rings, active Goals card, and sidebar listing Commodores, Objectives, and TaskForces" width="100%" />
</p>

---

## Why Fleet

Most agent tools trap you in one chat tab per task. **Fleet** turns your machine into a structured command bridge where persistent coordinators plan, delegate, remember, and execute across every frontier model—bringing you only the decisions that matter.

| Pillar | What it does |
| :--- | :--- |
| **Commodores & Objectives** | Standing coordinators own project folders (**Theaters**), persistent memory, plugins, and routines. They open **Objectives** where Commanders plan up to 50 missions, track live dependency graphs, and return with sealed evidence and retrospectives. |
| **TaskForce (GA)** | Gather multiple Commodores in one full-width decision room—no experiment toggle needed. Each speaks from its own Theaters and turns conclusions directly into Objectives. |
| **The World & Desktop Companion** | Explore your fleet in an opt-in 3D snow-covered village (**The World**) with a War Room, Roundtable meetings, and 3D Git worktree flags—or keep Commodores right on your macOS/Windows desktop via **Desktop Companion** (`Alt+Shift+M`). |
| **Neural Map** | Inspect and search each Commodore's persistent memory graph, jump straight to source objective conversations, filter entries due for review, and consolidate memories while keeping your own words protected. |
| **Shared Browser & Computer Use** | Share space-isolated **Fleet Browser** tabs with live chat previews and guarded batches, and run **multi-agent Computer Use** concurrently across native macOS and Windows apps in the background without moving your pointer. |
| **Dual Runtime & Model Gateway** | Run natively on **Claude Agent SDK** (Claude Code CLI) **and** **Antigravity (`agy` CLI)**—Antigravity chats need no Claude Code CLI—and route across Codex, Gemini, Grok (xAI), Muse Code, OpenCode Go, Anthropic API, and Claude with quota-aware selection. |

### Command Architecture

```text
You (Web Browser · macOS/Windows Desktop · Desktop Companion · Android/iOS)
  │
  ▼
Commodores (Standing Coordinators · Theaters · Neural Map · Routines · Plugins)
  ├── TaskForce (GA) ──────► Multi-Commodore consensus ──► Instant Objectives
  └── Objectives ──────────► Commander (Mission Graph Dock · Vertical Flow · OpenUI)
                               └── Members (Per-role Model & Reasoning Effort)
                                     ├── Dual Runtime: Claude Agent SDK · Antigravity (agy CLI)
                                     ├── Model Gateway: Claude · Anthropic · Codex · Gemini · xAI · Muse Code · OpenCode Go
                                     └── Shared Surfaces: Fleet Browser · Multi-Agent Computer Use
```

---

## Feature Showcase

### 1. Objectives, Live Mission Graph & OpenUI

Hand a high-level goal to a Commodore and let the Objective's Commander break it into up to **50 missions**, propose concise success criteria, and coordinate specialist members across different models and effort levels.

- **Mission Graph Dock:** Dock the live mission dependency graph beside or below Commander chat, toggle between vertical and horizontal layouts, and drag its edge to resize without leaving the conversation.
- **Vertical Progression Line:** Group conversations trace a clear vertical flow from instruction and orchestration through member reports to the Commander's response—rendered as readable inline prose with expandable long records instead of cramped chat bubbles.
- **At-a-Glance Triage:** Status chips beside objective names flag replies or reviews immediately, mission progress rings align across rows, and completed/idle runs automatically reclaim memory without losing history.
- **OpenUI Visualization Blocks:** Commodores and Commanders reply with interactive cards—live Commodore/Objective links, stats, proportional breakdowns, copyable diffs and paths, tabs, checklists, and draft-to-input actions—whenever structured visuals beat walls of text.

<p align="center">
  <img src=".github/objective.webp" alt="Objective Commander workspace showing the resizable Mission Graph Dock beside a vertical progression line group conversation with member reports, inline Commander prose, and an OpenUI visual card" width="100%" />
</p>

### 2. The World — 3D Fleet Village

Turn on **The World** in Settings → Experiments to step into a living 3D desktop village where every Commodore, Commander, and member has a physical presence—complete with **snow weather by default**, adaptive time-of-day glass HUD, smooth parabolic flight movement, and **18 distinct Commodore silhouettes** plus promoted Quaker caps.

- **War Room & Shared Theater Atlas:** Inspect your entire fleet's shared workspaces from a unified War Room, filter dirty repositories, and jump directly into joint workflows.
- **Theater Git Pulse & 3D Flag Pennants:** Spot each Theater's active Git branch, uncommitted dirty count, and active worktrees directly on **3D flag pennants** in-world, and launch one-click Git inspection drafts.
- **Roundtable, Morning Standup & Windmill Routines:** Convene TaskForce **Roundtable** meetings, gather all 18 Commodores in rows for **Morning Standup**, and manage recurring village routines straight from each village's **Windmill**.
- **Fleet Memory Archive & In-World Approvals:** Search, compare, consolidate, and quote Commodore memories across shared Theaters in the **Fleet Memory Archive**, track live progress on the real-time work ticker, and approve tool permissions without leaving the village.

<p align="center">
  <img src=".github/world.webp" alt="The World 3D snow-covered Fleet village showing distinct Commodore silhouettes, 3D Theater Git branch and worktree flag pennants, the War Room Shared Theater Atlas, live work ticker, and in-world HUD" width="100%" />
</p>

### 3. Desktop Companion — 3D Overlay on Your Desktop

Keep your fleet beside every app you use on **macOS and Windows**. Enable **Desktop Companion** under The World experimental settings to float lightweight, click-through 3D Commodores right on your desktop.

- **Seamless Window Handoff & Global Controls:** Automatically enters Companion mode when you close the main window; toggle or temporarily hide companions from the tray, menu, or a customizable global shortcut (**`Alt+Shift+M`** by default); gather or reset dragged positions across multiple monitors.
- **Actionable Desktop Chat (Local, Remote & WSL):** Click any Commodore to review objectives, inspect sealed evidence, handle follow-up handoffs, approve inline success criteria, and respond to pending tool permission prompts—unified across local, remote, and Windows-managed WSL Consoles.
- **Attention-First Navigation:** Spot who needs you from desktop attention and error badges, hover nameplates, and an attention-first switcher with keyboard cycling that jumps straight to the conversation or main window.

<p align="center">
  <img src=".github/companion.webp" alt="Desktop Companion 3D overlay on macOS/Windows showing floating Commodores with attention badges, hover nameplates, and a desktop chat popover displaying inline objective criteria approval and tool permission controls" width="100%" />
</p>

### 4. Neural Map — Persistent Commodore Memory

Every Commodore builds a structured **Neural Map** across branches, topics, and past objectives—accessible right from the conversation's right rail without losing sight of active context, goals, or routines.

- **Search & Source Jump:** Search across memory body text and jump straight to the matching node, or follow any memory's source directly back to its originating objective conversation.
- **Freshness & Review Workflows:** Filter the map to **recently updated** memories or entries **due for review**, and draft a verification request directly into chat from a memory's detail card.
- **Safe Consolidation:** Commodores consolidate memories across branches while idle or on request. Your own words stay protected, and archived entries can always be restored.

<p align="center">
  <img src=".github/neural-atlas.webp" alt="Commodore Neural Map showing the interactive memory graph with right-hand detail card, full-text memory search, recently updated and due-for-review filters, and direct source objective links" width="100%" />
</p>

### 5. TaskForce — Multi-Commodore Decision Room (GA)

**TaskForce** is now generally available—no experimental switch required. Put several Commodores into one room whenever architecture, releases, or cross-repo changes span multiple Theaters.

- **Full-Width Collaboration:** Discussion settings and members open from sleek cards without narrowing the conversation stream.
- **Theater-Grounded Consensus to Action:** Each Commodore responds from its own project folders and shared images; once you steer the decision, turn the conclusion directly into Objectives right from the room.

<p align="center">
  <img src=".github/taskforce.webp" alt="TaskForce decision room with multiple Commodores collaborating in a full-width conversation, card-based discussion settings and member controls, and an Objective created directly from the discussion" width="100%" />
</p>

### 6. Fleet Browser & Multi-Agent Computer Use

Give agents real eyes and hands on your desktop—safely, transparently, and without hijacking your keyboard or mouse.

- **Fleet Browser (Desktop):**
  - Open docked beside a conversation or in a detached window, with per-Commodore isolated **agent spaces** sharing your tabs and sign-ins.
  - Watch **live tab previews directly in Commodore chat** to see who is using each tab across objectives and click to jump straight in.
  - Agents run **guarded batches** that stop when a condition fails, **compare two work tabs** in a single request, and read controls inside **Shadow DOM**.
  - Annotate pages to hand them off, or respond to agent **handoff requests** by extending time or returning control without marking the task complete.
- **Multi-Agent Computer Use (macOS & Windows):**
  - Multiple agents operate **different native apps simultaneously** on macOS and Windows (including Windows-managed WSL Consoles) in the background without moving your pointer.
  - Follow each active session via its **operator label and live window preview** inside Commodore chat, and stop any single agent without interrupting the others.
  - Ships a Swift helper on macOS and both x64 and **native ARM64 Windows** self-contained helpers inside the Windows Desktop app—no extra runtime install required.

<p align="center">
  <img src=".github/browser.webp" alt="Fleet Browser opened beside a Commodore conversation showing live tab previews with active agent badges, space-isolated tab rail, page handoff controls, and docked/detached workspace view" width="100%" />
</p>

### 7. Dual Runtime & Model Gateway

Fleet is no longer tied to a single agent runtime or provider. Combine the best coding runtimes and frontier models under one roof using the subscriptions and keys you already own.

- **Claude Agent SDK + Antigravity (`agy` CLI) Dual Runtime:** Run Claude Code sessions alongside native **Antigravity** sessions (such as Gemini 4 Neon / Carbon / Hydrogen and Claude models via `agy`) with on-demand Fleet tool loading. **Antigravity Commodore and Commander chats work without Claude Code CLI installed.** Both runtimes automatically pick up the skills, plugins, and MCP servers in your own CLI homes alongside Fleet plugins.
- **Unified Model Gateway:** Route across **Claude**, **Anthropic API**, **Codex** (with live credit balance), **Gemini**, **Grok (xAI)**, **Muse Code**, **OpenCode Go**, and **Antigravity**. Configure per-role models and reasoning effort, and let routing prioritize enabled models by remaining quota while credentials stay local.
- **Predictable API Budgets:** Gemini and Anthropic API key budgets track cumulative spend without automatic weekly resets—saving a budget starts spending cleanly at zero.
- **Multi-Server Bundled Screen:** Fleet Desktop (`fleet-desktop://app`) and Mobile bundle the Console UI directly inside the app and switch between your local home Console, managed WSL Consoles, and remote HTTPS Consoles without reloading.

<p align="center">
  <img src=".github/gateway.webp" alt="Model Gateway settings showing Dual Runtime configuration for Claude Agent SDK and Antigravity CLI, enabled frontier providers, per-provider quota rings, and non-resetting Gemini and Anthropic API budgets" width="100%" />
</p>

### 8. Anywhere, From Desktop to Phone

Sessions live on your machine—not in a fragile browser tab. Close the window, switch computers, or walk away from your desk; your fleet keeps working.

- **Desktop App (macOS & Windows):** Native Electron shell with Fleet Browser, Multi-Agent Computer Use, Desktop Companion, self-updating runtime management, and managed **WSL Consoles** on Windows. *(Linux Desktop is not supported.)*
- **Remote Browser & Multi-Console Access:** Pair another computer or phone browser securely over HTTPS in seconds.
- **Android & iOS Apps (Tester Distribution):** View Commodores from **every paired Console in one unified home list**, approve criteria or tool calls, and jump straight into live conversations on the go.

<p align="center">
  <img src=".github/mobile.webp" alt="Fleet on a phone showing the unified mobile home and Commodore chat reporting live Objective progress and approval controls" width="320" />
</p>

---

## Quick Start

### Option A: Desktop App (Recommended for macOS & Windows)

Download the latest **Fleet Console Desktop** installer for **macOS** or **Windows** from [GitHub Releases](https://github.com/sbluemin/fleet-harness/releases/latest). On first launch, Desktop automatically provisions the managed Console runtime and opens straight into the bundled Console—with Fleet Browser, Computer Use, The World, and Desktop Companion ready out of the box.

### Option B: CLI & Browser Console

```bash
npm i -g https://github.com/sbluemin/fleet-harness/releases/latest/download/fleet-console.tgz
fleet console
```

`fleet console` starts the local Console server and prints its loopback URL to open in any browser.

### Prerequisites

- **Node.js 20.19+** (for CLI installation; Desktop manages its own verified Node runtime)
- **At least one signed-in agent CLI:** **Claude Code CLI** and/or **Antigravity CLI (`agy`)**

### Essential CLI Commands

```bash
fleet console          # Start local Console server (also: start | stop | restart | status)
fleet gateway          # Configure Model Gateway interactively (also: models | status | set)
fleet update           # Update Fleet Console (add --check to inspect without installing)
fleet status           # Check local Console server status
```

---

## Local-First by Default

- **Loopback only until you opt in:** The Console server binds exclusively to localhost until you explicitly enable Remote Access.
- **15-minute one-use pairing links:** Remote Access pairs devices using QR codes and one-use `fleet://join?code=...` links that expire in 15 minutes, with live TLS certificate fingerprint verification and explicit confirmation before any remote traffic is sent.
- **Your data stays on your disk:** Sessions, Neural Map memories, settings, gateway credentials, and history remain locally under `~/.fleet`. In Desktop, server origins, pins, lock tokens, and encrypted relay cookies stay isolated in the main process away from renderer code.

---

## Documentation

- [Project Website](https://sbluemin.github.io/fleet-harness/)
- [Desktop Guide](runtime/fleet-desktop/README.md)
- [Fleet Development Reference](docs/fleet-development-reference.md)
- [Changelog](CHANGELOG.md)
- [Latest Release](https://github.com/sbluemin/fleet-harness/releases/latest)

<sub>Screenshots come from an isolated demo Console with sample data.</sub>

## License

[MIT](LICENSE)
