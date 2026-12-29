# Fleet Core

The Fleet Console server without its browser screen. Install it on a computer that runs your agents while you use Fleet from another device.

Fleet Desktop installs this package for you when you add a Linux server over SSH, so most people never install it by hand. If you want the screen in a browser on the same computer, install `fleet-console.tgz` from the same release instead.

## Usage

Use Node.js 20.19 or later. Agents need at least one CLI on the server: Claude Code, Codex, or Antigravity (`agy`).

```bash
npm i -g https://github.com/sbluemin/fleet-harness/releases/latest/download/fleet-core.tgz
fleet console          # Start the server
fleet console status
fleet console stop
fleet update
```

The server has no screen of its own: `/console/` answers 404, or asks you to open Fleet Desktop when the app runs it. Its data lives in `~/.fleet/console`, the same place the full package uses, so you can switch between the two packages without losing anything. Uninstall one before installing the other, because both provide the `fleet` command.
