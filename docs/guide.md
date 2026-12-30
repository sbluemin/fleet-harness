# Fleet user guide

**English** · [한국어](guide.ko.md)

New to Fleet? Start with the [README](../README.md). This guide covers what you may need after your first objective.

## Talk to Admiral or a Commodore

Admiral’s message box has three modes.

- **Chat** asks for your approval before it passes work to a Commodore.
- **Full command** lets Admiral pass work on without asking each time.
- **Plan operation** lets you shape a plan with Admiral before anything starts.

If you already know who should do the work, select a Commodore in the sidebar and send a message there.

## Follow the work

- **My turn** in the sidebar collects the questions and reviews that need you. Once a review is yours, only you can complete it or return it.
- **Flow** shows every objective by status: not started, active, in review and done. Open it with `Cmd+B` on a Mac.
- Select an objective under its Commodore to read the Commander’s messages, success criteria and shared files.

## Discuss a plan with several Commodores

Select **+ → New TaskForce** and choose the Commodores. Everyone in the TaskForce shares one conversation.

## Search a Commodore’s memory

Open a Commodore and select **Network** on the right. It maps the Commodore’s description, memories and objectives.

## Models and accounts

Open **Models** in the sidebar.

- **Provider connections** is where you sign in or add accounts.
- **Routing pool** holds the models Fleet may choose from. You can set the reasoning effort and speed for each one.
- **CLI runtimes** shows the command-line tools Fleet uses. On macOS and Windows you can install them here.

## Browser and apps

- **Fleet Browser** is built into the desktop app and opens in its own window. Type `@` in a message and choose it.
- **Fleet Chrome** connects agents to your own signed-in Chrome. Set it up in **Settings → Browser** in the desktop app.
- **Computer Use** lets agents work in other apps on macOS and Windows. It’s on by default, and each objective needs your permission. Change it in **Settings → Computer Use**.

## Other computers

In the desktop app, select **+ → Add machine** and enter an SSH address. Fleet installs itself there, and that computer’s Commodores join your sidebar. On Windows you can also add WSL.

To open this Fleet from the desktop app on another computer, turn on **Settings → Remote access**. Fleet creates a single-use link that expires after 15 minutes. A paired device can run commands on this computer, so share the link only with people you trust.

## Admiral on your desktop

Close the app window and Admiral stays on your desktop. Press `Option+Shift+M` on a Mac or `Alt+Shift+M` on Windows to talk to Admiral from any app. You can change the shortcut in **Settings → Shortcuts**. Quitting the app also stops the agents it runs.

## The World

The World shows your Commodores in a 3D village. Turn it on in **Settings → Experiments**.

## Terminal commands

```bash
fleet console          # Start Fleet and print its address
fleet console stop     # Stop it (also: restart, status)
fleet models           # List models and which ones are on
fleet update --check   # Check for an update without installing it
fleet update           # Update Fleet
```

If the desktop app is running Fleet, open it in the app. The browser and `fleet console` will tell you the same.
