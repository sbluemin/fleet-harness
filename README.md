<p align="center">
  <img src=".github/logo.webp" width="96" alt="Fleet logo" />
</p>

<h1 align="center">Fleet</h1>

<p align="center">
  Run coding agents on your own machine. Give them a goal and review their work in one place.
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
  <a href="#quick-start">Quick start</a> ·
  <a href="#features">Features</a> ·
  <a href="#accounts-and-models">Accounts and models</a> ·
  <a href="#remote-access">Remote access</a> ·
  <a href="#documentation">Documentation</a>
</p>

<p align="center">
  <img src=".github/commodore.webp" alt="Atlas reporting buoy status beside the Goals panel in Fleet Console" width="100%" />
</p>

## Quick start

Fleet needs at least one agent CLI on the host computer. Choose Claude Code, Codex, or Antigravity (`agy`). On macOS and Windows, you can install a CLI from Models → CLI runtimes.

### Desktop app

Download [Fleet Console Desktop for macOS or Windows](https://github.com/sbluemin/fleet-harness/releases/latest). On first launch, the app sets up Node.js and starts your local Console.

### Terminal and browser

With Node.js 20.19 or later, run these commands and open the address printed by `fleet console`.

```bash
npm i -g https://github.com/sbluemin/fleet-harness/releases/latest/download/fleet-console.tgz
fleet console
```

### Your first Objective

1. Open Models in the sidebar. Connect your account under Provider connections and add a model to the routing pool.
2. Create or select a Commodore and add your project folder as a Theater. Each Commodore keeps its own folders and memory.
3. Describe the outcome you want. For example, “Keep each buoy on the map when it goes offline. Test it with the North Sound data.”

## Features

### Objectives

A Commander splits each Objective into up to 50 missions and assigns them to agents. Review the plan, progress, and results beside the conversation.

Select a Commander in the sidebar to open the Objective panel. Select the same row again to open chat.

<p align="center">
  <img src=".github/objective.webp" alt="Mission progress and test results for the North Sound buoy map" width="100%" />
</p>

### The World

Meet your Commodores in a 3D village. Open the Quest Board to see which Objectives are in progress.

Turn on The World in Settings → Experiments.

<p align="center">
  <img src=".github/world.webp" alt="A Commodore exploring a snow-covered village in The World" width="100%" />
</p>

### Desktop Companion

See what needs your approval, answer or review, hand off work, and plan an operation from your desktop without opening the main window. Commodores and Objectives open in Fleet Console.

In Fleet Desktop, turn on Desktop Companion in Settings → Experiments. The World and Admiral turn on with it. The default chat shortcut is `Alt+Shift+M`.

<p align="center">
  <img src=".github/companion.webp" alt="Admiral asking how to display offline buoys in Desktop Companion" width="100%" />
</p>

### Network

Search a Commodore’s memory to find a past decision. Follow its source back to the original Objective conversation.

<p align="center">
  <img src=".github/neural-atlas.webp" alt="Atlas’s memory map linking a buoy’s last known position to field notes" width="100%" />
</p>

### TaskForce

Bring Commodores from different projects into one discussion. Once you agree on a plan, turn it into an Objective.

<p align="center">
  <img src=".github/taskforce.webp" alt="Three Commodores discussing how to mark an offline buoy on the map" width="100%" />
</p>

### Fleet Browser and Computer Use

In Fleet Desktop, type `@` in chat to point an agent to a browser tab. Each Commodore has its own tabs. Sign-ins are shared.

Computer Use lets agents work in different apps at the same time on macOS and Windows. It’s on by default, but each Objective needs permission. Manage it in Settings → Computer Use.

<p align="center">
  <img src=".github/browser.webp" alt="The @ menu in chat beside a buoy map in Fleet Browser" width="100%" />
</p>

### Mobile

The iOS and Android apps are available to testers. See Commodores from all paired Consoles in one list. With full control, you can review results and approve requests from your phone.

<p align="center">
  <img src=".github/mobile.webp" alt="Fleet on iOS showing each Commodore’s status and latest message" width="320" />
</p>

## Accounts and models

Use the role recommendations in Models to choose a model and reasoning effort, or let Fleet choose automatically.

- Claude Code and Codex use a separate CLI home per account. Antigravity uses one dedicated home.
- Anthropic API keys go to a separate, signed-out Claude Code session through the launch environment. Fast mode is disabled.
- Fleet doesn’t import sign-ins or plugins from your personal CLI home. After upgrading, sign in again for each subscription account.

Switching accounts or providers starts a new CLI conversation, as does restarting Console. Fleet keeps your history and Objective boards.

## Remote access

Console listens on localhost by default. It stores sessions, memory, and settings under `~/.fleet` on the host computer.

To pair another device, turn on Remote access in Settings. Pairing requires the desktop or mobile app. Browsers can only open a local Console.

Scan the QR code on your phone or paste the single-use `fleet://join?code=...` link into the app within 15 minutes. The app checks the TLS certificate fingerprint before sending the pairing request.

## CLI reference

```bash
fleet models [--json]  # List models (read-only, edit in Models)
fleet console          # Start local Console server (start | stop | restart | status)
fleet update           # Update Fleet Console (add --check to inspect without installing)
fleet status           # Check local Console server status
```

## Documentation

- [Project Website](https://sbluemin.github.io/fleet-harness/)
- [Console Guide](runtime/fleet-console/README.md)
- [Desktop Guide](runtime/fleet-desktop/README.md)
- [Fleet Development Reference](docs/fleet-development-reference.md)
- [Changelog](CHANGELOG.md)
- [Latest Release](https://github.com/sbluemin/fleet-harness/releases/latest)

<sub>Screenshots show Fleet running with sample data.</sub>

## License

[MIT](LICENSE)
