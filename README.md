<p align="center">
  <img src=".github/logo.webp" width="96" alt="Fleet logo" />
</p>

<h1 align="center">Fleet</h1>

<p align="center">
  <b>Hand coding work to AI agents. Check the evidence before you call it done.</b>
</p>

<p align="center">
  <a href="https://github.com/sbluemin/fleet-harness/releases/latest"><img src="https://img.shields.io/github/v/release/sbluemin/fleet-harness?style=flat-square&color=c9a455&label=release" alt="Latest release"></a>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/license-MIT-5c9e92?style=flat-square" alt="MIT license"></a>
  <a href="https://sbluemin.github.io/fleet-harness/"><img src="https://img.shields.io/badge/site-sbluemin.github.io-2b2f38?style=flat-square" alt="Project site"></a>
</p>

<p align="center">
  <b>English</b> · <a href="README.ko.md">한국어</a>
</p>

Fleet is an app for running Claude Code, Codex and Antigravity agents on your computer. You ask for a result. Fleet passes it to the agent in charge of that project and brings the work back with screenshots or test results attached.

It’s for people who use coding agents on more than one project and don’t want to watch every session. Questions and finished work that need you wait in one list, **My turn**.

<p align="center">
  <picture>
    <source media="(max-width: 640px)" srcset="docs/assets/hero-en-phone.webp">
    <img src="docs/assets/hero-en.webp" alt="A finished objective in Fleet. Both success criteria have evidence, and the Complete button is waiting for the person." width="100%" />
  </picture>
</p>

## How work moves

**You → Admiral → Commodore → Commander → Commodore’s review → You**

**1. You ask Admiral.** Say what you want and what you need to see before you sign off. Admiral suggests one of your Commodores and waits for your approval.

<p align="center">
  <picture>
    <source media="(max-width: 640px)" srcset="docs/assets/ask-en-phone.webp">
    <img src="docs/assets/ask-en.webp" alt="Admiral suggests giving the CSV download request to Atlas and shows an Approve and send button" width="85%" />
  </picture>
</p>

**2. A Commander does the work.** The Commodore in charge of the project sets the success criteria and starts a Commander. The Commander attaches evidence to each criterion.

<p align="center">
  <picture>
    <source media="(max-width: 640px)" srcset="docs/assets/work-en-phone.webp">
    <img src="docs/assets/work-en.webp" alt="The Commander reports that the button is on the page. One of two success criteria has evidence." width="85%" />
  </picture>
</p>

**3. You check the result.** The Commodore reviews the evidence first and can close the objective itself. If you want the final say, ask for it in your request. The result then waits in My turn, where you complete it or return it.

<p align="center">
  <picture>
    <source media="(max-width: 640px)" srcset="docs/assets/review-en-phone.webp">
    <img src="docs/assets/review-en.webp" alt="The evidence viewer showing the orders page with its new Download CSV button" width="85%" />
  </picture>
</p>

### Who does what

- **Admiral**: Takes any request, suggests who should handle it and reports back.
- **Commodore**: Stays in charge of a project or another area of your work. Each one has its own folders and memory. You can message a Commodore directly.
- **Commander**: Reports to a Commodore and works on one objective at a time. Other agents can join as members to share the work.

## Get started

You need an account with Claude, Codex or Antigravity. One is enough. An Anthropic API key works too.

> [!IMPORTANT]
> Agents edit files and run commands in the folders you give them without asking each time. Start with a project you keep in Git.

### Desktop app

1. Download the [latest release](https://github.com/sbluemin/fleet-harness/releases/latest). Choose the `.dmg` for a Mac with Apple silicon or the `.exe` for Windows x64. There is no app for Intel Macs.
2. Install and open the app, called **Fleet Console**. The first launch sets up everything it needs, including Node.js.
3. Follow Admiral. Pick an AI and sign in, name your first Commodore, then send your first request. If the AI’s command-line tool is missing, Fleet installs it.
4. Choose your project folder when Fleet asks for it. It works in that folder, not in a copy.

<p align="center">
  <img src="docs/assets/start-en.webp" alt="Admiral asking the person to pick Claude, Codex or Antigravity on first launch" width="420" />
</p>

### Terminal and browser

Use this on Linux, or if you prefer a browser. You need Node.js 20.19 or later and the command-line tool for your AI: [Claude Code](https://code.claude.com/docs/en/setup), [Codex](https://developers.openai.com/codex/cli) or [Antigravity](https://antigravity.google/docs).

```bash
npm i -g https://github.com/sbluemin/fleet-harness/releases/latest/download/fleet-console.tgz
fleet console
```

1. Open the address that `fleet console` prints.
2. Go to **Models → Provider connections** and sign in.
3. Select **+ → New Commodore**. To add your project, select the folder button beside the chat, then **Add Theater**. Now send your first request.

### Your first request

Try “Take a look at my project.” When you’re ready to change something, say what proof you want:

> Let customers download their orders as a CSV file. I want to see the button on the page and a passing test before I sign off.

## When you need more

- [Follow several objectives](docs/guide.md#follow-the-work) or [ask several Commodores to discuss a plan](docs/guide.md#discuss-a-plan-with-several-commodores)
- [Let agents use a browser or other apps](docs/guide.md#browser-and-apps)
- [Work on a server over SSH, or in WSL](docs/guide.md#other-computers)
- [Choose models and accounts](docs/guide.md#models-and-accounts)

## Good to know

- **Your data.** Fleet keeps conversations, memory and settings in `~/.fleet` on the computer it runs on. The content your agents work with goes to the AI provider you choose.
- **Network.** Fleet accepts connections only from the same computer until you turn on [Remote access](docs/guide.md#other-computers).
- **Closing and quitting.** Agents keep working after you close the browser tab or app window. Quitting the app stops them, and so does `fleet console stop`.
- **Updates.** Run `fleet update` for a terminal install. The desktop app offers its own updates.

## Documentation

- [User guide](docs/guide.md)
- [Changelog](CHANGELOG.md)
- [Report a problem](https://github.com/sbluemin/fleet-harness/issues)
- For developers: [Console](runtime/fleet-console/README.md) · [Desktop](runtime/fleet-desktop/README.md) · [Development reference](docs/fleet-development-reference.md)

<sub>Screenshots show Fleet with sample data.</sub>

## License

[MIT](LICENSE)
