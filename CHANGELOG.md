# Changelog

All notable changes to this project will be documented in this file.
This format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

## [1.400.0] - 2027-01-02

### fleet-console

#### Added
- Follow what everyone says and call anyone with @ in Chatter inside The World.
- In The World, rabbits hop up to greet each other nose to nose, and deer lie down to rest in the forest.

#### Changed
- The lotus finish gate, buoys and giant lily pads along the dragon boat course in The World now feature carved scales, veined petals and water droplets.
- The dragon boat landing in The World now has a carved gate, a tiled roof and rope-wrapped posts along the wooden deck.
- Dragon boats in The World now have overlapping jade scales, translucent pearls and more detailed drums, oars and frog rowers.
- Red Canyon in The World now has layered sandstone, weathered trail markers, furrowed bark and rope lashings on the glide tower.
- Hay bales and silo planks at Sunflower Farm in The World now show individual stalks and wood grain. The bubble jar has a glazed pattern, and the balloon landing target and windsock have stitched seams.
- In The World, the Ruins Forest's weathered pillars, tablets and bear guardian have finer carvings, and scenic benches feature wood grain and brass-trimmed lanterns.
- The giant mushrooms by the hot springs in The World now have softly folded gills, raised white spots and more detailed stems.
- Remove the redundant fold button from docked Goals, Operations, and Activity side panels so the search bar fills the top row; use the right rail card or Escape to close, while keeping the close button in narrow drawer layouts.
- The World has a new look for its controls, windows and activities that follows day, sunset and night, with work gathered in one Fleet window and collections in one logbook.
- Conversations with the Admiral, Commodores and Task Forces in The World now work the same way as in the Console.
- Sheets on a phone now share one layout, with the title in the middle, close at the top right, and cancel and save at the bottom right.
- Phone screens now use one set of status names and the same card and list shapes throughout.
- The Evidence tab on a phone lists every file, including videos, before you open one.
- Previews of replies no longer show raw table symbols.
- Needs attention on a phone now has its search bar at the bottom like other lists, and every row shows a face or icon.
- Taskforce conversations on a phone now use the same top bar and bottom tabs as other conversations, and their details let you rename or delete the taskforce.
- Objective details on a phone now look and work the same wherever you open them, including Flow, not-started and archived objectives, with review actions always available.

#### Fixed
- Back on a phone now closes only what is on top and returns to where you came from, and sheets keep what you were typing.
- Objective details on a phone no longer repeat the message and stop buttons, and evidence opens with a single back button beside its title.
- On a phone, questions from Admiral open where you can answer them, and Admiral's planning button now works.
- Member removal, objective progress bars and the message hint are no longer cut off on narrow phone screens.
- Items opened from search, Needs attention, the archive or Admiral on a phone now return to that list.
- Archived objectives on a phone are labeled as archived and can no longer be messaged.
- Flow cards, Usage and Models are usable again in the two-pane layout on wide phones and tablets.
- Admiral's planning screen, the memory map filters and the activity screen fit narrow phone screens.
- Refreshing a phone browser after deleting a commodore no longer leaves the screen loading.
- On a phone, going back from a setting after reloading the page returns to the settings list.
- In The World, the dragon boat jetty now meets the curved boardwalk without overlapping planks or a gap over the water.
- Trees no longer block the view of Commodores at the roundtable when you open a Task Force conversation in The World.

### fleet-desktop

#### Added
- Choose in Manage machines whether AI on each SSH or WSL machine may use this computer's Fleet Browser and Chrome. AI there now knows that it browses from another computer.
- Turn on the tunnel for an SSH machine to open its development servers at this computer's localhost.

#### Changed
- Desktop Commodores and TaskForces now share the same chat, list, Flow, and Console side chips as the Admiral, with Flow filtered to the clicked character or TaskForce members and a TaskForce foot chip opening its Activity panel.
- Returning the Admiral or a Commodore while another desktop companion remains out now keeps the desktop sidebar and center view open, folding them only when the last companion returns; the Admiral starts out on the desktop by default and is brought back out once on update.
- Commodores and TaskForces placed on the desktop now dim consistently in the chat header avatar and side waiting avatar just like the Admiral.
- SSH and WSL machines can no longer use this computer's Fleet Browser or Chrome until you turn them on in Manage machines, including machines you already added.
- All machines now share this computer's Fleet Browser sign-ins and history. Sign-ins saved separately for a machine are no longer used.

#### Fixed
- The desktop Admiral now keeps breathing and swaying gently after a completed report instead of freezing until the report is acknowledged.
- Keep desktop quick input and center chat accepting keyboard input on macOS after clicking the desktop or switching back from another app while keeping quick input available over full-screen apps.
- Pressing the Spaces or More button again in Fleet Browser now closes its panel instead of flickering and reopening it.

## [1.399.0] - 2027-01-02

### fleet-console

#### Changed
- Open Fleet Browser from the sidebar, right below Decisions, even when the sidebar is narrowed to faces.
- "My turn" is now called "Decisions" everywhere, including Flow and the mobile screen.
- Watch gulls along the naval pier in The World. Birds, butterflies, koi and other wildlife now have more detailed feathers, wings and markings.
- Sheep in The World lie down, shake out their fleece and greet one another. Rabbits, goats and lizards also have new shapes and markings.
- Deer in The World's forest now have distinct coats with fine fur and different patterns of spots.

#### Fixed
- `/clear` in the Admiral chat now asks for a second Enter before it erases the conversation.
- Pressing Esc while editing a member's role or description now cancels the edit instead of saving it and closing the details.
- Search keeps the result you are looking at when slower results arrive, and Enter opens the result you reached with Tab.
- Pressing Enter on Add Theater or Cancel in the folder picker now uses that button instead of opening a subfolder.
- An unsaved Task Force topic stays when you close the discussion settings, and you can rename a Task Force from its sidebar row again with a double-click or F2.
- Work you stopped now shows as stopped instead of done in the Commander conversation.
- A revoked access link no longer stays on the remote access card or reports a device as connected.
- The approval button keeps its label readable when you point at it.
- Keep existing draft text and references when using quick-instruction preset buttons on Flow cards, prepending the preset prompt instead of replacing the input.
- Close Flow search first when pressing Escape in the search box so an open quick-add objective draft is not discarded.
- Restore the open Decision Packet item and progress when returning to Flow after answering a question in Commodore chat.
- Reduced stutter at night in The World's naval base.

#### Removed
- The button that opened The World from a Commander's chat is gone. You can still enter from the sidebar or Flow.

### fleet-desktop

#### Changed
- On the desktop, operations and objective details now open beside the chat in the center, just as they do in the Console.

#### Fixed
- Opening a card in Flow on the desktop no longer pushes the list on the left off the screen.
- Fixed desktop Quick Input and Center Chat losing keyboard focus or failing to close on desktop clicks when desktop panels are open, and kept desktop avatars in front of desktop panels.

## [1.398.0] - 2027-01-01

### fleet-console

#### Added
- Dive from The World's naval pier and swim through coral gardens, a shipwreck and glowing depths to find prop fragments.
- Fish in four more regions, track the best length of each species in the expanded fishing guide and see your biggest catch swim in the gallery.
- Save up to 24 World photos in your Console, complete photo missions and hang a favorite on the gallery wall.
- See your challenge progress and travel to activities from the Play tab in The World's voyage notebook.
- Launch three challenges with special conditions each day from The World's Play tab and earn a supply box by clearing all three.
- Visit five seasonal festivals in The World, practice their games anytime, and collect a returning outfit piece at each festival.
- Follow the guardian's clues across eight regions to light a constellation above the maple observatory.
- Follow each active objective on a ship in The World. Open the objective from its ship and watch the crew bring a crate home when it is complete.
- Craft furniture for each village in The World, befriend five kinds of animals and ride a deer.
- Gather resting Commodores at the muster bell for a relay, cheer on the beat or run the first leg yourself.

#### Changed
- Apply the 3D Commander avatars toggle to the right objective panel alongside the left sidebar, and update its settings label and description.

#### Fixed
- Removed the non-functioning browser toggle entry from the Shortcuts settings list.
- Disable adding a Theater after a failed folder path lookup until you return to a valid folder, preventing the previous folder from being registered by mistake.
- Distinguish scheduled automatic retries from manual retries in the Commodore sidebar, and show readable text instead of raw table or OpenUI code in conversation search results.
- Keep focus while typing five-digit static Console ports, show validation feedback when the static port field is cleared, and hide Desktop-only settings from web settings search.
- Report actual connected provider counts in Models, separate unreachable MCP servers from sign-in errors, and distinguish marketplace fetch failures from empty catalog filters.
- Polish Console copy, accessibility labels, keyboard shortcut help, and narrow-viewport tab scrolling and search placeholders across Korean and English.
- Hovering a Commodore entity card now shows the Commodore's name instead of an internal ID.
- The Move status button in objective details no longer shows two arrows.
- The welcome bubble in The World no longer covers the Admiral's work status.
- The World now shows Ctrl+Shift+W in its switch shortcut hints on Windows.

### fleet-desktop

#### Fixed
- Clicking the new-tab button in Fleet Browser while typing in the address bar now opens a new tab.
- Unsubmitted address bar text in an empty Fleet Browser space no longer appears in another Commodore's empty space.
- Long message bubbles in desktop quick input now expand on hover when the Console window is open.
- Pressing Ctrl+K in Windows quick input now displays the search modal visibly whether Console is open or closed.
- Windows Commodore quick input no longer clips the CLI login banner at the top, and bottom-right quick input at 100% display scale no longer stays invisible while accepting keyboard input.
- Unplugging a secondary display on macOS now keeps Admiral's operation button attached to Admiral instead of leaving it detached.
- Switching companion size to Large now spaces automatically placed characters and Group Rooms apart without moving characters you dragged manually.
- Empty space to the left of a level-3 Little Comet companion accessory no longer blocks clicks to windows behind it, and the Group Room right-click menu shadow no longer clips or shows rectangular gaps.
- Pressing Cmd+W, Ctrl+W, or Alt+F4 in desktop panes or quick input now closes them normally so they can be reopened without restarting Fleet Console.

## [1.397.0] - 2027-01-01

### fleet-console

#### Fixed
- Fixed the large empty space in the Add machine and Connect to fleet windows.

### fleet-desktop

#### Changed
- The Admiral now stays out on the desktop like Commodores even while Console or The World is open, and can be brought out or returned from the top avatar hover picker, avatar right-click menu, desktop right-click menu, or app menu/tray; existing users start with the Admiral out on the desktop unless previously hidden. Clicking a taken-out Admiral or Commodore on the desktop now opens Quick Input beside that avatar even while Console or a desktop center card is open, without closing or switching the open chat.
- Unify desktop character hover chat controls into icon-only chips without text labels for the Admiral, Commodores, and rooms.
- Allow dragging the left desktop pane down to the same avatar-only compact column as the Console window.
- Dock the left and right desktop panes flush against their outer screen edges with squared outer corners, keeping rounded inner corners and the 10px top/bottom margin.

#### Fixed
- In your connected Chrome, a page script that waits forever in a background tab no longer leaves that tab stuck for later actions. Update Fleet Chrome in **Settings > Browser** to get this fix.
- Commodores brought out to the Desktop now update immediately when their avatar changes, and show the updated look when recalled and brought back out.
- Keep the Help submenu and app menu unclipped and clickable when opened from the left desktop pane, including when dragged to its avatar-only compact width.

## [1.396.1] - 2027-01-01

### fleet-desktop

#### Fixed
- Fixed a memory leak when repeatedly moving Commodores between the sidebar and the desktop.

## [1.396.0] - 2027-01-01

### fleet-console

#### Added
- In The World, put on the pieces you own from a set, try a random outfit, or undo your last change.

#### Changed
- Keep the mobile chat composer translucent over scrolling messages while the keyboard is hidden, turning opaque when the soft keyboard opens.
- Combine Light motion, Lower frame rate when unfocused, and Smooth motion into a single three-level Motion setting (Light, Default, Smooth) synced across Settings, mobile, and desktop menus. Existing preferences migrate automatically.
- Keep avatars in TaskForce rooms, sidebars, and desktop companions running at 60 fps in Smooth mode even while using other apps.

### fleet-desktop

#### Changed
- Close, pin and resize each desktop card from a slim handle just outside it. Click anywhere else to close the cards you have not pinned.
- Keep the center's proportions whichever edge you drag.
- Hide the three buttons beside the Admiral until you hover over it.
- Watch Commodores jump out of the desktop list and back into it.
- Show Stop on battery alongside the unified Motion setting in Settings as well as the character context menu and app menu.

#### Fixed
- Keep walking with the keyboard after clicking inside The World on the desktop.
- Close the center without the list and the goal panel flickering on Mac.

## [1.395.0] - 2027-01-01

### fleet-console

#### Changed
- Manage machines in the center of the Console instead of a small popover, and fold the goal panel with a button that mirrors the sidebar's.

#### Fixed
- Let mobile content flow edge-to-edge through the bottom gesture area with a soft fade while keeping tabs, input bars, and 3-button navigation spacing clear.

### fleet-desktop

#### Changed
- Run Fleet from the desktop: the Console's sidebar opens on the left, every chat, Flow and The World in 3D open in the center, and goals and activity open on the right. Click anywhere else to close the center.
- Open the list, Flow or the Console window from three buttons beside the Admiral.

## [1.394.0] - 2027-01-01

### fleet-console

#### Added
- Switch Claude and Codex accounts from the phone's Usage screen, and set which subscription to use first at the top of Models.

#### Changed
- Commodores now condense related memories into principles while keeping every original instruction, and see principle titles in each turn's memory index.
- Open The World directly from the sidebar without any setup. The switch in Experiments is gone.
- Supply crates in The World now burst open with light and sound as rewards pop into view. Click to skip straight to the results.
- Hovering over the Admiral in a Console chat no longer shows a Flow button; open Flow from the sidebar.
- Trim redundant helper text, duplicate counts, internal diagnostics, and low-value badges across Admiral, context panels, Objectives, Flow, My Turn, search, Models, Usage, Settings, Remote Access, Plugins, Archive, Neural Map, Onboarding, and Mobile screens while keeping safety, permission, and destructive-action warnings intact.
- Objective lists in a Commodore's panel no longer show a blue dot on each row.
- Update notices are shorter: they show what is new and add a line only when you need it, such as when running sessions will end.
- The World shows fewer on-screen shortcuts and status badges. Find the full controls in the guide and expand a supply box to see its contents and odds before opening it.
- Night lighting in The World uses less graphics memory at the same resolution.
- The World prepares fewer shaders for hidden objects when you enter.
- The World prioritizes objects in the opening view when preparing shaders.
- The World prepares grass, dirt and gravel textures faster when you enter.
- Shrubs in The World's forest ruins now have arching leaves, and meadow flowers have curved petals among slender blades of grass.
- In The World, individual leaves now stand out on the signal fort's topiary and shrubs. Meadow stones, Starlight Pond's rim and farm pebbles have rounded edges, and weathered sandstone ledges break up the skyline at the canyon entrance.
- The autumn woods around the outer pavilion in The World now have layered crowns and deeper red foliage.
- Cherry trees in The World now have layered sprays of pale pink flowers, with individual blossoms visible up close.
- At the snowy mountain entrance in The World, snow gathers on separate spruce boughs above layered rocks.
- The hot spring mushrooms in The World have rounded rims and raised ivory spots. Meadow fences have wood grain, beveled edges and diagonal braces.
- Leaves now form distinct sprays along the crowns of meadow trees and the giants in The World's forest ruins.

#### Fixed
- Chrome screenshots taken in a batch are now saved as files, so agents no longer hit the output limit.
- Messages sent just as a Codex agent finishes or is stopped no longer disappear. The agent gets them in its next turn.
- Added a direct Sign in button when Admiral messages fail because your provider is not signed in.
- Kept Flow, Models, and Plugins in the URL and browser history so Back returns to your conversation and reloading preserves the open view, and remembered closed side panels across reloads.
- Cached and compressed Console assets, deferred What's New release notes until opened, moved quick-search conversation lookup to the server with fallback for older Cores, and batched startup Commodore requests.
- Distinguished your-turn items from Commodore review items in Flow triage counts, wrapped Commodore map filter chips cleanly, sized triage status badges to their label, and polished search, shortcut, empty-chat, and remote-access copy.
- Fix slow post-crash quit delays caused by broken stdio pipes when Desktop adopts an existing Console server, and defer heavy unused startup imports to speed up cold starts.
- Fix horizontal overflow in the Add Machine dialog on narrow Console windows.
- Flow keeps showing Commodores and their Objectives when a machine's Commodore list fails to load the first time.
- Messages sent just as a Codex agent starts working no longer disappear, including your own.
- A member whose session opens slowly no longer holds up the other messages in the same objective.
- On phones, the plugin menus open above the sheet, light-theme cards stand out from the background, and items handed to you show the reason and the report.
- On phones, Commodore settings no longer repeat, TaskForce rooms fit the screen, and every screen shows the same number of items waiting for you.
- Use New Commodore, What's new, Remote access and name and appearance editing as proper phone screens, with nothing cut off on a folded phone.
- Make phone screens tidier and easier to read: Flow, Models, search, Admiral chat, the neural map and Advanced settings no longer show cut-off, overlapping or desktop-style controls.
- Show only the checkbox on task lists in conversations, and fade the right edge of wide tables on phones when more columns are hidden.
- Call TaskForces by one name everywhere instead of mixing in "group chat" and "room".
- Fix the mobile Models pool intelligence dots stretching into tall bars, and adjust narrow-screen pool distribution and role recommendation layouts so scores and efforts read cleanly without clipping.
- Double-clicking a Commodore name in the sidebar now stays open for inline renaming instead of closing immediately.
- Commodores known to the sidebar no longer disappear from The World when their machine's Commodore list fails to load.
- In The World, pennants by the snowy rest stop and cliff faces no longer block the view of the Admiral on landing.
- In The World, snow no longer sticks out in shards beside the mountain bridge. Sandstone ledges follow the canyon wall more closely, and cherry blossoms and the wetland pavilion's lotus ornaments have rounder petals.
- Made TaskForce rooms with many Commodores smoother to open and type in on phones while members review a new message, and fixed the message box hint spilling over or hiding behind the add button.

### fleet-desktop

#### Changed
- Files and results you open beside the desktop or in Flow now fill the whole screen, and closing them returns you to where you were.
- Compact Fleet Browser viewport chips and space badges, localize boot failure dialogs, remove duplicate status spinners in Managed Console details, and simplify Companion notifications and quick-input headers.
- Open the Console window at a comfortable default size centered on screen for first-time launches while preserving remembered positions and sizes.
- Reopen the Console window on the monitor where it was last placed when activated from the Dock or tray, while opening from the Admiral still uses the Admiral's monitor.
- Speed up first-run Node extraction on Windows by using the built-in `tar.exe` with safe fallback.
- Soften the outer edge of the desktop side panel with rounded corners, a subtle border, and layered shadow while keeping clicks on adjacent desktop characters and windows behind the shadow responsive.

#### Fixed
- Subagents working in separate Chrome tabs for the same Commander no longer interrupt each other. Update Fleet Chrome in **Settings > Browser** to get this fix.
- Route reload, zoom, find, address bar, new tab, and close tab shortcuts to the active Fleet Browser window on macOS and Windows without interrupting agent-controlled tabs or Console shortcuts.
- Prevent pressing Escape in the Console window from closing the window while keeping Escape working for quick input, the planning deck, and open popups.
- Restore macOS Minimize (`Cmd+M`) and Hide (`Cmd+H`) menu actions and shortcuts.
- Keep desktop Commodores and TaskForces from covering or intercepting clicks on the Console window and Flow popup by stepping overlapping characters aside and restoring them when space clears.
- Return the Admiral to its previous monitor automatically when a disconnected monitor is reconnected on macOS.
- Lower idle CPU usage in Still companion motion mode while preserving breathing, eye blinking, and 60fps smooth motion.
- Prevent maximized normal windows from hiding the Admiral when Windows taskbar auto-hide is enabled, while continuing to hide for true full-screen apps.
- Widen draggable top-bar space in Windows Fleet Browser windows and remember browser window position and size across reopen and restart.
- Prewarm the companion renderer during startup so the Admiral appears promptly on the first Console close after install.
- Localize Console startup wait messages to match the display language and show clear feedback when checking for updates from the tray while the Console window is closed.
- Show each target's context card rail in desktop side-panel chats for the Admiral, Commodores, Commanders, and Taskforces, keeping cards and chat unobstructed even at the narrowest column width.
- When Console fails to start on a Mac, a JavaScript error window no longer sometimes appears in place of the one that explains why.
- Long replies above the desktop quick input widen as well as grow when you point at them, and the replies they pushed aside come back when you move away.

## [1.393.1] - 2026-12-31

### fleet-desktop

#### Fixed
- "How to install", shown when Claude Code is missing, opens the setup guide in your browser again.
- The faces of a taskforce on the desktop no longer freeze when desktop characters are set to stay still.

## [1.393.0] - 2026-12-31

### fleet-desktop

#### Added
- Resize Flow on the desktop by dragging any edge or corner. It opens larger than before, keeps its shape and remembers your size.
- See a dot on a taskforce standing on the desktop when it has replies you have not read.
- Take a taskforce out to the desktop from its sidebar menu, just like a Commodore. Its members' faces stand together wherever you drag them, and pressing them opens the taskforce so you can read and reply without the Console.

#### Changed
- The chat beside the desktop starts wider. Drag the line in the middle to divide the space between the chat and the work panel, or drag the left edge to resize the chat. Both widths are remembered separately from the Console.
- Right-click menus on the desktop no longer repeat Chat and Console, which appear when you point at the Admiral, a Commodore or a taskforce.

## [1.392.0] - 2026-12-31

### fleet-console

#### Added
- Open Flow from the sidebar.

### fleet-desktop

#### Added
- Finish more without opening the Console. Point at the Admiral or any Commodore and choose Chat to open the conversation and that person's work side by side on the desktop. You can answer questions, talk in a taskforce, look at results and complete a review there. Choose Console when you want the full window.
- Open Flow from the small mark beside the Admiral. It appears in the middle of the desktop, and pressing anywhere else puts it away.

#### Changed
- Point at a long reply above quick input to read it in full. It folds back when you move away.

#### Fixed
- The side panel now keeps moving smoothly while the app is busy, such as the first time you open it.

## [1.391.1] - 2026-12-31

### fleet-desktop

#### Fixed
- Fixed uneven Companion motion on displays that are not 60 Hz. Dragging the Admiral or a Commodore on a 75 Hz display drew only about 38 frames a second. It now draws 60 on any display that can show them. Smooth Motion always means 60 frames a second, even when they stand still or save battery.
- Fixed the Console window not moving when dragged by its top row on Windows and macOS.
- Fixed blank file previews in the Companion side panel. Text and images opened from shared files or evidence now appear in full on Windows, and the preview responds to clicks everywhere on macOS. Images attached to a plan on the desktop also open in full.

## [1.391.0] - 2026-12-30

### fleet-console

#### Added
- See what the Admiral asked a Commodore and what it reported back in that Commodore's chat, in two short lines you can expand.
- The Admiral and Commodores can use Fleet for you: ask one to add a plugin marketplace, install a plugin or change a setting, and watch its cursor do it on your screen. Press Stop at any time. Approvals, chat messages, sign-ins, plugin commands to trust and permanent deletions stay with you.
- Commodores on SSH and WSL machines work the same screen as those on your computer.
- On the phone, swipe left or right to move between open images, videos and files, and swipe an image or video down to close it.
- When a machine drops out, its conversation says so and offers to reconnect, while everything already said stays readable.
- Zoom images, videos and expanded shared screens with the mouse wheel, two fingers, a double tap or buttons, then drag to look around. Paging is locked while zoomed so you don't lose your place.
- Enlarge an objective's evidence videos in the same viewer as its images.

#### Changed
- Reloading the page returns to the conversation you had open instead of the Admiral.
- Open Markdown, JSON, logs and code from an objective's file lists in the same full-screen viewer as images, and step through them together. The narrow preview under each row is gone.
- The list of who to talk to in the chat window now shows only the Admiral, Commodores and TaskForces, whoever you are talking to. Open a Commander from its objective.
- Hold Q during Starlight Flight in The World to land gently and walk on. The landing marker now shows where you will touch down on mountain slopes.
- Opening a Commodore on another machine now changes only the conversation. The sidebar, open windows and settings stay where they were, and there is no longer a machine to switch to.
- My Turn, the Admiral, search, the archive and objective shortcuts cover every machine in your fleet at once, and each answer goes to the machine that asked.
- Models and Plugins let you pick a machine from a list on the left, so you can see and change each machine's routing pool, sign-ins and plugins. With one machine there is no list.
- Remote access and Computer use in Settings always belong to your main Console. If remote access is on for another machine, you can turn it off in Manage machines.
- Quick search (Cmd+K, or Ctrl+K on Windows) no longer lists Commanders, their members or objectives that have not started. Open them from the sidebar or Flow. Conversation text and archived objectives can still be searched.
- Clearer water reveals pebbles beneath the alpine pool and stream in The World, and spray rises where the waterfall meets the pool.
- The naval base garden pond now shows pebbles beneath reflections, and the fountain and spring break into smaller streams of water.
- In The World's Red Canyon, ripples reveal the stony shallows and waterfalls break into spray as they meet the river.
- In The World, pebbles shimmer beneath the shallows by the pier, and finer foam breaks along ships and surf waves.
- In The World's hot springs, fine pebbles show through the tinted water and ripples spread from each bamboo spout.
- Village fountains now spill from bowl to bowl, and ripples reveal the beds of wells, roadside channels and Starlight Pond in The World.
- In The World's Firefly Wetland, ripples reveal pebbles near the lake shore and boat wakes break into finer trails of foam.

#### Fixed
- Keep your place when a file changes while you read it.
- Going back on the phone closes the open image or file instead of the screen behind it.
- Right-clicking a Commodore or Taskforce in the sidebar now offers the same menu whichever machine it lives on, and each action applies on that machine. Items that need a machine you are not connected to stay visible but unavailable.
- Ripples are easier to follow when skipping stones beside the boardwalk in The World's Firefly Wetland.
- When one machine loses its connection, only its Commodores wait. The rest of the fleet stays usable.
- The sidebar now has the same sections, order and folded sections on your phone and your computer, and a change made on one appears on the other. If the two were arranged differently, the arrangement on your computer is kept.

#### Removed
- Right-clicking an Objective in the sidebar or a Commodore's Objective panel no longer opens a menu. Ask your Commodore to set due dates or archive Objectives. Opening an Objective and renaming it with F2 or a double-click work as before.

#### Breaking Changes
- Support for older Fleet apps has ended. With this Console, Fleet Mobile before 0.52.5 and Fleet Desktop before 0.95.0 still connect, but some features stop working, such as live updates, answering an agent's question or creating an objective. Update the app to restore them.

### fleet-desktop

#### Added
- The Admiral and Commodores on your desktop can now move as smoothly as they do in the Console. Right-click one and turn on Smooth motion. It is off by default and may use more graphics memory.
- See what is in progress without opening the Console. When the Admiral or a Commodore on your desktop has work underway, a small mark appears at its feet. Press it to slide in the same side panel you use in the Console, where you can read each objective and talk with its Commander. The panel stays open while you use other apps, until you close it.
- With several machines in the fleet, each Fleet Browser window shows the name of the machine it belongs to.

#### Changed
- The Console window now opens where you last left it on each monitor, at the same size, no matter where the Admiral or a Commodore stands.
- Quick input on the desktop now shows replies the way the Console does. The Admiral and each Commodore keep their own objective lines, reports, tables and cards, whether a bubble is folded or expanded.

#### Fixed
- In your connected Chrome, agent clicks, drags and key presses no longer press the "Take over" button and lock the agent out of the tab. They reach the page underneath, and control changes only when you press the button. Your press now also counts while the agent is clicking or taking a screenshot.
- A Commodore on your desktop now shows its objective reports too, both in quick input and beside the character. Quick input shows the objective names above each report, as the Console chat does.

## [1.390.0] - 2026-12-30

### fleet-console

#### Fixed
- Commodores in the sidebar and conversations now wear what you give them in The World, and change right away like the Admiral.

### fleet-desktop

#### Added
- Commodores on SSH servers you added can use the Chrome on your computer, and agents on SSH and WSL machines can upload their files in it.
- Get ready with your Admiral the first time you open Fleet Desktop: connect one AI, name your first Commodore and send your first request in a single scene. Leave with Later and pick up where you stopped.

#### Changed
- Fleet Browser on an SSH or WSL machine now keeps you signed in after its tabs close, whenever the main computer's browser is set to keep sign-ins. Each machine has its own sign-ins and history, so machines that shared the main computer's ask you to sign in once more, and removing a machine deletes what it kept.

#### Fixed
- Commodores on SSH servers and WSL now show their World accessories on the desktop too.
- Finished replies beside the Admiral and Commodores on your desktop, and in quick input, now show bold text, lists, code, tables and links the way chat does. Links open in your browser.
- Quitting Fleet Console no longer stops at an "Object has been destroyed" error.

## [1.389.0] - 2026-12-30

### fleet-console

#### Changed
- The list of who to talk to in Admiral chat now leaves out Commanders while you are talking to Admiral, so Commodores are easier to find.
- Installed plugins and MCP logins now share one folder and stay as they are after the update. Going back to v1.388.0 hides them until you update again, which discards plugins and logins added there in the meantime. Starting v1.387.0 or earlier deletes them.

#### Fixed
- The camera stays steady when you steer, change speed or miss a ring in The World's Angel Rings and Devil Rings.
- Typing @ in a TaskForce now lists members who live on your other machines.

#### Removed
- Retire the current set of new feature cards shown at startup and from the Help menu.

### fleet-desktop

#### Added
- Right-click a Commodore in the sidebar to bring it out to the desktop. It stays there whether the Console is open, closed or minimized, and you can talk to it right where it stands.

#### Fixed
- Restoring a minimized Console no longer leaves the Admiral on the desktop or shows it twice.

## [1.388.0] - 2026-12-29

### fleet-console

#### Added
- Earn Admiral Regalia in Cannon Salute at the naval base in The World. Wear all five pieces to reveal a golden chart and fire a salute.
- Earn all five pieces of the Angel Set in The World's Angel Rings challenge and wear them together.
- In The World's Sky Flight, take on three tiers of Angel Rings, from following glowing rings to playing a melody and dodging storm clouds.
- Discover Devil Rings in The World's Sky Flight and dodge false gates and moving fire chains across three new tiers.
- Follow a riddle in The World's collection and earn five matching Devil Set pieces, including a winged Little Imp.
- Bring Commodores from any machine in your fleet into one TaskForce. They read, reply and call on each other there. If a machine disconnects, its Commodores catch up when it returns.
- Flow now shows the objectives of every Commodore on your fleet's SSH and WSL machines. Open them, send instructions, answer questions and make decisions without switching machines.
- Fire the pier cannon at floating targets and duel a ghost ship in three challenges at The World's naval base.
- Open all waiting supply crates in The World at once and see your total materials, blueprint fragments, and stardust.

#### Changed
- The World's alpine firs now vary in height and shape, with rounded pillows of snow weighing down their branches.
- The World now shows individual cherry blossoms, pale birch bark, layered maple leaves and trailing willow branches.
- Oaks in The World now have rounded clusters of leaves, acorns and hand-painted bark.
- Pines and cypresses in The World have distinct layers of foliage and painted bark, with rounded snow caps on winter trees.
- Cherry trees in The World now have overlapping pale pink petals along the edges of each blossom cluster.
- Broadleaf trees and conifers in the Forest of Ruins now have painted foliage and deeper shade between branches.
- Cherry blossoms in The World now form pale pink clusters, and birch leaves have a fresher green hue.
- The World's river rocks, mossy boulders and alpine cairns have rounder edges and visible grain. Fallen logs show growth rings, moss and shelf fungi.
- Meadow shrubs in The World have rounded shoots, ferns arch out in leafy fronds, and reeds carry warm brown seed heads.
- The World's village gates, garden plots and woodpiles now show painted stone, wood grain, woven fabric and leaf patterns up close.
- In The World, village buildings now show their trade and growth through details like market bunting, carved workshop signs, layered roof tiles and tower banners.
- The World's gable cottages now have scalloped roof tiles, wood grain on the doors and beams, and a striped awning over the flower box.
- The World's snowy mountain has clearer ridges from the meadow and weathered rock faces with thick shelves of snow along the trail.
- The World's snowy peak now has a stepped glacier, jewel-like ice with bubbles caught inside, and waterfalls that split into streams and spray.
- The World's alpine lodge now has rounded logs with visible growth rings, and soft drifts of snow settle over the belfry roof, bridge and railings.
- In The World, the mountain trail now winds between rounded snowdrifts, with soft blue shadows and wind-swept snow in place of the gravelly slopes.
- Open a Console that Fleet Desktop runs in the app. Its browser address and `fleet console` now point you there. Update Fleet Desktop 0.49.2 or earlier and mobile app 0.10.0 or earlier, which can no longer show this Console. Consoles you start with `fleet` still open in a browser.
- TaskForces now live on your fleet's main Console, whichever screen you create them from. TaskForces on machines you moved into the fleet come over automatically with their messages and images once both Consoles are updated.
- Download The World's models the first time you enter it, then only the ones that changed, so installs and updates are much smaller.
- The maple forest seesaw in The World now has a wood-grain court with gold inlays and woven foot pads.
- The World's alpine sleds now have curved wooden runners and woven seats, with mountain emblems on the racks and clearer trail arrows.
- The World's forest swing, canyon glider, surf shack, balloon and dragon boat now have painted wood grain, fabric and woven details.
- The sled gate below The World's alpine lodge now has snow-capped logs, navy bands and gold stars.
- Long work delegated to a Commodore on another machine now uses far less network traffic. Update both machines to benefit.
- Unread reply counts in the sidebar now sit in a small chip.
- Reduced the work Fleet Chrome does when finding tabs, reading pages with many controls, and sending screenshots and recording frames.
- Recent messages in long conversations and Commodore rosters with many objectives load faster. Streaming replies take less processing time to display.
- Reduced the work needed to search Flow, open a card, and explore mission graphs and decision packets.
- Reduced the work needed to update the mobile home screen, objective lists, and long group chats as replies stream in.
- Reduced the work needed to keep your place while scrolling through long conversations.
- Keep Console's saved data in tidier folders. The first start after this update moves it; if you go back to an earlier version, accounts, enabled models and sidebar sections look empty until you update again. Anything you sign in to or arrange on that earlier version is discarded when you do.
- Tori, Bori and Dori now wear the same cap and insignia in chat, the sidebar and on your phone as they do in The World, and a Mongle Commodore carries the same gold star everywhere.
- The mushroom caps above The World's hot springs have richer colors and continuous undersides between the gills. The bathhouse posts now have carved wave patterns.
- In The World, the windmill has pale brushed plaster. Dark green bushes in the forest ruins now reach the ground with rounded leaves and smaller berries.
- The firefly marsh boardwalk in The World now has timber posts and twisted reed ropes leading to a pavilion with carved lotus petals.
- The World's fishing docks and supply chests now show wood grain and woven trim. Campfires have textured river stones, and village trophies have carved plinths. Golden wheat, frost shards, tulip bulbs and moon dew retain their vivid colors.
- The World's red canyon now has sloping rock ledges and sharper bands of sandstone along the trail.
- Seasonal finds in The World have richer colors and more distinct shapes, from curled tulip petals to faceted frost crystals.
- The World's stone waymarkers now feature a brass compass, carved stone and flowering ivy.
- The red barn at The World's sunflower farm now has carved sunflowers on its doors, visible wood grain and cloth pennants under the eaves.
- The tree atop the central tower in The World's Forest of Ruins and the ivy along its walls now share the surrounding trees' painted leaf patterns.
- In The World's forest ruins, rounded berry bushes and arching fern fronds now show painted leaf veins along the trail.
- The sunflower farm windmill in The World has textured plaster, rounded stonework and petal details on the lanterns.

#### Fixed
- Aircraft carriers in The World keep their weathered plating and round portholes when viewed from across the harbor.
- On phones, the TaskForce member picker stays open when the keyboard appears.
- Your fleet's TaskForces stay in the phone list and in desktop search when you switch to another machine.
- On phones, tapping an Objective that has not started in Flow or on the Admiral's cards now opens it, including on other machines, and the Admiral's Commodore cards open too.
- The World's sled challenge now counts passes near either gatepost and explains why a run failed on the results screen.
- Smoothed out movement around the naval base and villages in The World.

#### Removed
- Removed the Models item from Settings, along with its compact timing choice. Conversations now always compact automatically near the end of the model's context window, and any earlier choice is ignored. Provider sign-in and the routing pool stay on the Models page.

### fleet-desktop

#### Changed
- Read the Admiral's full messages in quick input without opening the Console. Each shortened bubble opens in place, cards and all, and folds back when you are done.
- Reduce the app's download size by reading The World's models from the Console on this computer.
- Reduced repeated work while Quick Input shows replies on Windows. On macOS, the Admiral's animation now pauses when you hide the app with Command-H.

#### Fixed
- Fix quick input sometimes staying invisible on Windows after starting the app, which also made it close when clicked.

## [1.387.0] - 2026-12-29

### fleet-console

#### Added
- The World now holds the Commodores of every SSH and WSL machine in your fleet, and stays open when you open one on another machine. Update the other machines too to see their villages at full size.

### fleet-desktop

#### Fixed
- Keep the Admiral above other windows on Windows even when Desktop starts while a full-screen app is in front.

## [1.386.0] - 2026-12-29

### fleet-console

#### Added
- Admiral now works with the Commodores on your SSH and WSL machines as it does with local ones, and tells you which machine each is on. If a machine disconnects, its work continues and the reports arrive when it reconnects. Update Desktop and the Console on each machine first.

#### Fixed
- Commodores with the same name on different machines now always show their machine name on the phone home screen.
- Work you have Admiral call back no longer starts again when the same Commodore gets its next task.
- Sign in to Codex and Antigravity on a remote Console from the browser on your own computer. Codex shows a code to enter on the sign-in page, which may require turning on device code login in ChatGPT security settings; Antigravity asks for the code its sign-in page shows.
- Commodores, TaskForces and Commander progress now look the same in the sidebar on every connected machine, whichever one you select. Machines on an older version show fewer details until you update them.

## [1.385.1] - 2026-12-29

Release v1.385.1

## [1.385.0] - 2026-12-29

### fleet-console

#### Changed
- The World's naval headquarters now has carved stonework, side and rear entrances, balconies and lamplit rooms behind its windows, and the gallery shows nautical exhibits in its display windows.
- The naval base in The World now has blossoming street trees, layered flower beds and stepping-stone paths across its lawns, and the brook rises from a small rock spring inside the walls.
- Cross weathered plank bridges, fish from detailed docks and meet lifelike ducks, birds, koi and butterflies around The World's brook and starlight pond.
- Reel in fish with their own shape and markings for each species.
- Rock outcrops around the edge of The World now have cracked layers and mossy ledges, and distant maples and snowy firs keep the look of the trees up close.
- Ships moored at The World's naval base have weathered hull paint, lit open hangars with aircraft and crew, reshaped jets, and more detailed destroyers and submarines.
- The World's hilltop lighthouse, pavilion and windmills are richer up close: painted masonry and a lamp room behind glazing bars, a tiled roof with lanterns and lattice rails, and cloth sails on a timber-framed mill.
- The forest on the hills around The World now has layered leaves and needled boughs over real trunks, from the trees beside the lighthouse to the woods on the ridge.
- Grass tufts, wildflowers, ferns, bushes, plume grass and fallen logs across The World's meadow now have fuller, more natural shapes that blend into the lawn by day and night.
- See weathered, ivy-covered stone arches, wisteria pergolas, a shingled well, a fuller campfire, straw bales and a laurel-framed achievement statue in The World.
- The World's naval base has worn flagstones with soil and moss in the joints, cobbled dock roads with chipped lane paint, and more varied stone walls and steel plating.
- The World's naval base now has six distinct barracks with tiled roofs, balconies and everyday clutter, arcaded ramparts with banners, open oak gates and portcullis, and a rebuilt windmill.
- The World's north shipyard now has arched stone warehouses, a painted harbor crane, varied cargo and lit quay lamps.
- Five activities in The World have new models: the bubble stand and hide-and-seek signpost on the farm, the bath salt racks and bathing sets at the hot springs, and the marsh rowboat.
- The World's naval base plaza and central quay are richer, with leafy hedges and flower planters, ornate street lamps, a new notice board, mailbox and bell shelter, a fuller cafe terrace, and mooring gear along the waterfront.
- Accessories in The World now show materials such as metal, glass, leather, knit and fur, starting with the Squadron Helmet and Snowball Beanie.
- See the autumn and winter accessories in The World with finer shapes and materials, from veined ginkgo leaves and a paper kite to an iced gingerbread house, a fluffy rabbit and a scarfed penguin.
- Forest & Snow accessories in The World now show carved wood, fluffy fur, stitched cloth and cut gems in finer detail.
- All 17 Sea & Harbor accessories in The World have new, more detailed models, from the woven straw hat and wicker creel to a glossy bottle, pearl and moonlight jelly.
- In The World, the rewards for the sled, canyon glide, balloon and forest swing challenges now look like real ice, metal, glass, cloth, fur and wood.
- Enjoy remodeled Night Sky and Weather and First Embers accessories in The World, with rippling aurora wings, fluffy clouds, knitted scarves and lanterns that glow from within.
- The 15 Hot Springs & Farm accessories in The World have finer shapes and textures, from the fluffy lamb towel and woven straw hat to glossy soap bubbles.
- The Spring Garden and Summer Fruit Stand accessories in The World are remodeled, with juicy fruit, soft petals, painted metal and fluffy fur.
- Fleet Uniforms and Honors in The World have new models with stitched leather, polished brass, gems and finer details. Handheld pieces no longer come with a gloved arm.
- The dragon boat, harbor surf and maple seesaw rewards in The World now have layered scales, glassy water, lit lanterns, fur and gold trim.
- The signal fort in The World has painted walls, shuttered windows, glowing lanterns, a compass courtyard and flower terraces facing the quay.
- The naval base slipway and dry dock in The World look like a working yard. Look for the ship under repair, drying nets, kelp on the wet stones and lamps at night.
- The World's snowman, stone tower, shore finds, skipping stones and sound bottles are remodelled, and campfire snacks now appear over the fire as you roast and share them.
- The World's south supply port has painted fuel tanks with stairs and lamps, colored pipelines, a rebuilt crane and pump house, and varied cargo along the road. The submarine pier is rebuilt too, and the lower rock breakwaters leave the sea horizon in view.
- Street lamps, benches, signposts, milestones and lantern arches along The World's roads and villages now have finer ironwork, weathered timber, mossy stone and climbing ivy.
- Give the pine trail and south garden at The World's naval base fuller needles, natural stepping stones, planted walls and mossy pond stones.
- The World's eight gathered crafting materials, the gallery's display room, the naval base chart table and the alpine summit seat are remodeled in finer detail.

#### Fixed
- The Admiral and The World no longer change when you open an SSH or WSL Commodore. They stay those of this computer's Console, and leaving The World returns you to the Commodore you were with.
- Show the machine chip beside the names of Commodores on SSH and WSL machines again.
- Stop warning that an SSH or WSL machine's update could not be verified when that machine is already running the new version.
- Report recording timeouts separately from cancellations in `fleet-record`, and include the 60-second limit with guidance to split long waits in Fleet Browser command timeout errors.
- Screen recordings made by agents now count as video evidence in a Voyage, with no conversion needed.
- The signal fort's front steps in The World no longer end over the water. The wider quay meets them, and you can walk up to the fort and back.
- Wearing the World Tree ring in The World at night no longer turns the screen black.

### fleet-desktop

#### Changed
- The desktop companion shows its accessories with the same metal, glass and fabric look as The World.

#### Fixed
- The Admiral now stays in the Fleet window while you use other apps, and comes out to the desktop only when you close or minimize it.
- Pointing at the Admiral no longer reopens a minimized Fleet window. Click the Admiral or use the shortcut to open it.
- The desktop Admiral stays the same one after you use a WSL Console.
- Save already-encoded frames as a truncated clip when a recording hits its timeout, start the timeout clock only after startup finishes, and report unsalvageable timeouts as `record_timeout` instead of `record_cancelled`.
- On Windows, Fleet opens straight to this computer's Console instead of waiting for WSL. WSL Consoles left on at the last quit start in the background and join as machines.

## [1.384.0] - 2026-12-28

### fleet-console

#### Added
- Glide off the canyon cliffs in The World through three challenges, from a gentle first flight to a thunderstorm. Winning earns five new accessories.
- When you connect to another fleet with an access link, its SSH servers and WSL Consoles now appear too, and you can talk to the Commodores there. Devices you already paired reach them without pairing again, with the same access they have to that computer, as long as its Desktop app is running. Update Fleet on both sides.
- In The World's ancient forest, swing from vine to vine between giant trees and ring three bells, each harder to reach than the last. Every tier rewards you with its own collectible outfit pieces.
- Surf back to the naval base in The World. Three tiers lead from gentle swell to a collapsing storm tunnel, with five accessories to earn.
- In The World, bring Commodores along with "Walk together" to race a lotus dragon boat across the Firefly Wetland. Beat the drum in time so they row as one through three tiers, from two rival crews to a ghost boat in the night fog, and win epic, legendary and mythic accessories.
- Bring a Commodore on a walk to the maple forest and jump a giant seesaw together, catching sky lanterns through three tiers that unlock five wearable rewards.
- Stroll through a new garden south of The World's naval base, with a pond and bridge, a walk-in glasshouse, a bandstand and flower beds lit up at night.
- The World's naval base plaza now has a star fountain, Admiral and Mongle statues, blossom trees, harbor flags and a waterfront cafe that lights up at night.
- In The World, a pine trail now leads from the naval base windmill around the back of headquarters to a memorial garden and a lookout pavilion facing the carriers.
- Take on three sled challenges from The World's snowy summit, from a flag run to a night avalanche chase, and win five new accessories including a frost wolf companion.
- Bring a Commodore to The World's sunflower farm and fly a hot-air balloon together. Its three challenge stages unlock five new props.
- Take on three challenge tiers in The World's activities and earn epic, legendary and mythic accessories. Higher tiers shine brighter.

#### Changed
- Firs on The World's snowy mountain now have drooping, needled branches under clumped snow, and the foothills break into snowbanks, melted patches and snow-capped boulders. Ice pillars around the glacial lake stay rooted to the cliff.
- The World's red canyon has layered, weathered cliffs and buttes, ribbed cactuses, agaves and dry grass.
- Switch between fleets from the name above the sidebar. A Console connected with an access link is now a fleet of its own, with its own commodores, Admiral and The World, and each fleet comes back the way you left it.
- Add SSH and WSL machines from the + menu, and connect other fleets separately. Machine names appear only when a machine is off or two commodores share a name.
- A disconnected or stopped machine shows its name, what happened and one clear action, and can be turned on right there.
- The World's ancient forest looks properly ancient: gnarled mossy roots, weathered carved ruins and bear guardian, graceful deer, and richer mushrooms and undergrowth, with carvings that glow at night.
- The maple observatory hill in The World has leafier trees, drifts of fallen leaves and silver grass, with a more finely built observatory, steps and lanterns.
- The World's brook is now clear enough to see the pebbles on its bed, and meadow trees, rocks, cattails, bridge stones and wall ivy have a more natural shape.
- The World now has detailed grass, soil and leaf litter underfoot, and paths with raised stones and natural grassy edges in every region.
- The World's horizon now rises into mountains that match each region, from snowy peaks to red mesas and autumn hills, under full clouds that change color with the time of day.
- The World's Hot Spring Woods now has finely gilled giant mushrooms, mossy boulders and ferns, and clear bath water that shows its stone floor and mirrors the lanterns at night.
- Visit a rebuilt sunflower farm in The World, with detailed flowers, a new barn and windmill, and flowers that dip so your Admiral stays in view.
- Give The World villages fitted stone walls, detailed backs and sides on every building, and cozier yards with garden beds, picket fences and firewood.
- The World's firefly wetland now has trailing willows, layered lotus flowers and a clear lake that reflects the pavilion and lanterns.

#### Fixed
- A machine with an older version stays on the phone's home list and says that it needs an update.
- After another fleet ends your connection, Reconnect works from its SSH and WSL machines too, and a new access link opens the fleet right away.
- The World no longer loses smoothness when several place signs are in view, such as at the naval base.
- Commodores on an SSH server no longer tell you to connect Chrome, which only works on your own computer.
- Leaving The World after talking to a Commander now keeps that Commander in the chat, and the Objectives button in a Commodore's World chat opens again.

### fleet-desktop

#### Added
- Add a WSL Console from the same window as SSH servers on Windows. Fleet installs, starts and connects it in one step, and the distribution no longer needs build tools.

#### Changed
- Desktop now installs Fleet Core on this computer and in WSL, keeping existing conversations, objectives and settings. Open these Consoles in the Fleet app because they no longer serve a browser interface.
- SSH servers and WSL distributions now keep a separate folder for each computer that connects to them, so Consoles from different computers no longer get in each other's way. If commodores are already there, Fleet asks once whether to move them over with their conversations and settings or to start fresh. Servers you connected before this update get the same question, and nothing moves until you choose.
- The Console now opens in an ordinary window with system buttons, so you can move, resize, maximize and snap it like any other app. The Admiral hops into the window when it opens and back out when it closes.
- On Windows, Fleet opens on the Console you used last instead of asking where to start. WSL Consoles that were on when you quit start again, and ones you stopped stay off.

#### Fixed
- The close button now lines up with the sidebar icons, whether the sidebar is open or collapsed.
- Clicking a Commodore on another machine now opens that conversation the first time, instead of showing the Admiral until you click again.
- SSH and WSL machines you added no longer disappear from Desktop after their saved list fails to load once.
- Dragging the Fleet window on Mac no longer stutters, tears or falls far behind the pointer.

## [1.383.0] - 2026-12-28

### fleet-console

#### Fixed
- The Admiral now stays in the chat header when you open a Commander or Commodore from the sidebar.

### fleet-desktop

#### Changed
- The Admiral now stays on top even while its chat is open behind another app. It steps out onto the desktop, and pressing it brings the chat back.

## [1.382.0] - 2026-12-28

### fleet-console

#### Changed
- The World's alpine peaks now have sharper ridges, with snow settling in gullies and on layered rock ledges.
- Dress the Admiral, Commodores, and Commanders in one place in The World. Everyone can wear hats, capes, and trails, and selecting a worn item again takes it off.
- Conversations, the sidebar, and goal panels respond faster while replies arrive, most noticeably on slower computers.
- In The World, icons mark places you can interact with. Move closer to see a name and click the sign to use it.

#### Fixed
- Objective and operation names in chat and the Admiral's thought bubble now follow the phone's theme even when Console uses a different theme.
- Resizing the window no longer leaves the sidebar expanded or collapsed at the wrong width, or an open menu out of place.

#### Removed
- The row of server names at the top of the chat no longer appears when a remote machine is connected. Switch machines from the sidebar.

### fleet-desktop

#### Changed
- The chat window no longer stays on top of other apps. Click another app and it comes to the front while the chat stays open behind it. If the chat is behind another app, the shortcut brings it forward instead of closing it.
- Switch back to an open chat with Alt+Tab or Cmd+Tab and you can type right away to the Admiral or Commodore you were talking to.
- Fleet Console quits without the extra wait of several seconds, and opens faster, most noticeably on Windows.
- On Mac, the Admiral's quick input appears sooner after you press the shortcut or click the Admiral.

#### Fixed
- On Windows, the shortcut brings back a minimized chat.
- On Mac, closing the chat returns you to the app you used last, not the one you were in when you opened it.
- The Admiral no longer covers the first message in a short Companion chat window while a question awaits your answer.
- On slower Windows PCs, the Fleet window keeps up better with the pointer while you drag it.

## [1.381.0] - 2026-12-27

### fleet-console

#### Changed
- The World's alpine trail now winds through snow-laden firs past a timber lodge, a bell tower and more detailed trail markers.
- The World's snowy mountain now has deep blue glacial ice, hanging icicles and footprints in packed snow.
- The Admiral greets you from the center of an empty conversation again.

#### Fixed
- In The World, Commodores return to their villages after three minutes without active work, and only working Commanders stay at the harbor.

### fleet-desktop

#### Changed
- The desktop window is the Admiral's chat again. It opens beside the Admiral at the familiar chat size instead of the size of the old main window, and remembers the size you choose.
- Chat stays above other apps again, including full-screen apps on Mac. Double-click the top of the chat to fill the screen when you want other windows to be able to cover it.

#### Fixed
- On Mac, the opposite edge of the Companion chat window now stays in place when you resize it. On Windows, it stays in place while you shrink the window, but can still shift briefly when you enlarge it from the top or left.
- Opening chat from the Admiral's Chat button no longer jumps sideways or briefly shows the previous chat.
- On Mac, chat no longer flickers when it opens from the Admiral or quick input. Quick input grows into the chat in one motion.
- On Windows, Companion chat now reopens at its original size and returns to its previous size and position when you double-click the header again.

## [1.380.1] - 2026-12-27

### fleet-console

#### Fixed
- Fixed a camera angle that showed some Commodores from behind or left them off screen during roundtable meetings in The World.

### fleet-desktop

#### Fixed
- Fixed a flicker, a briefly empty card, and overlapping images of the Admiral when opening chat.
- Save recorded frames so far with a truncation notice if screen capture times out during recording, and speed up Fleet Browser recording of 3D scenes to reduce frame gaps.

## [1.380.0] - 2026-12-27

### fleet-console

#### Added
- The Admiral now leaves a shooting star trail during free flight and on the way to a Commodore in The World.
- Follow one accessory clue at a time on The World's minimap and find invitations to the next region in the mailbox as you complete sets.
- Display up to eight favorite props in The World's gallery and browse your collection by set.
- Gather materials as seasons, weather and daylight change in The World. Craft four seasonal outfits and earn a companion for each set, using stardust for missing materials year-round.
- Upgrade accessories in The World to choose their colors and unlock light and motion. The Admiral keeps your choices in chat and on the planning deck.
- See where to gather and use materials in The World's workshop, fill missing blueprint pieces with stardust, and track progress toward the next workshop rank.
- In The World, Commodores fly to the harbor when an objective starts and return home when the last one ends, leaving a trail of starlight.
- Open supply crates in The World, check each item's chances, and see which duplicate blueprint fragments became stardust.
- Give accessories to Commodores in The World to discover their favorite sets and accessory types, then revisit their favorites in Dress Up.

#### Changed
- The World now opens at the naval base. Find quests, the mailbox and the supply crate in the headquarters plaza, and gather shells on the slipway to the south.

#### Fixed
- In mobile Admiral and Commodore chats, the progress indicator no longer hides a full line of conversation while you scroll back.

#### Removed
- Removed the Add objective button from the mobile Commodore chat composer.

### fleet-desktop

#### Added
- The desktop Admiral wears the colors and effects you unlock in The World.

## [1.379.0] - 2026-12-27

### fleet-console

#### Added
- Talk to a goal's Commander inside the Admiral chat or Flow, then step back to where you were with your place and unsent text intact.
- Earn 14 Fleet Uniforms and Honors in The World through completed objectives, trophies, village growth, focus sessions and voyage stamps. Collect them all to unlock the Halo of Stars.
- Collect 14 Forest & Snow accessories in The World to leave a trail of maple leaves and snowflakes.
- Collect 16 Sea & Harbor accessories in The World through fishing, exploring and crafting, then complete the set for a foamy wake trail.
- The Admiral wears the props you picked in The World in chat, Flow and the planning deck.
- Collect 14 Hot Springs & Farm accessories in The World to unlock a bubble trail.
- Find an ember lantern at the plaza campfire in The World and unlock a halo for completing the set.
- Collect 12 Night Sky and Weather accessories in The World by charting constellations, finding rainbows and crafting gear. Complete the set to unlock the Milky Way Halo.
- Browse accessory sets in The World's Voyage Book, craft pieces with gathered materials and dress up your Admiral, Commodores and Commanders.

#### Changed
- Admiral chat now shows operations and objectives as live lines that open with a click, and each line updates in place when its state changes. Stopping an objective no longer marks the whole delegation as failed while others continue.
- The World's forest ruins, observatory, mountain lodge, lookouts and waterside pavilions now have rounded stonework, layered roofs and richer colors.
- Give meadow and harbor trees in The World distinct crowns, branching trunks and softer shade, with layered evergreens on the horizon and snow-laden Christmas trees.
- Trees across The World's forests, wetlands, mountains and canyon now have more distinct silhouettes, branching roots and layered foliage.
- Console opens in Admiral chat. Use the top picker to switch between the Admiral, Commodores and Commanders, and open Flow, tools and settings in the same window.
- Villages in The World now have curved tiled roofs, warm arched windows, and distinct gates, stone walls and clock towers.
- Grass in The World now grows in varied tufts with sunlit tips, and meadow textures stay visible in flight.
- Buildings in The World's plaza, hills, harbor, and sunflower farm now stand out with curved roofs, warm stonework, and distinct windows.

#### Fixed
- Dialogs opened from Flow inside the Admiral chat window respond to clicks again.
- Keep server names readable at the top of the Admiral chat when messages scroll behind them.

### fleet-desktop

#### Added
- Goal links in the companion's chat and Flow open the Commander in the same window instead of bringing up the Console.
- Your desktop Admiral wears the same props as in chat and leaves footprints while walking.

#### Changed
- Fleet Browser now always opens in a separate window. Closing it keeps agent tabs running in the background.
- Desktop opens the sidebar, chat and The World in the Companion window. Close it to return to the floating Admiral, then reopen it at the size you chose.
- Double-click the top of chat to fill the work area or restore the window. The Companion window does not support native macOS full screen or Windows snapping with Win+Arrow.

#### Fixed
- Restore the Admiral's open and close hop when opening chat or Flow from the Console, and apply Light Motion setting changes immediately to already-open companion windows without restarting the app.

## [1.378.0] - 2026-12-27

### fleet-console

#### Added
- See who is working in each Fleet Browser tab in the @ menu, follow document changes in your draft, and pick a replacement for a closed tab.
- Find a Commodore on mobile by searching the latest message preview, or open a group chat directly from the navigation drawer.
- Show the Admiral's recent replies as floating speech bubbles above the quick input so you can catch up on context immediately without shifting the composer.
- Resume a Commodore chat at the first new reply and see unread counts beside Commodores and TaskForces in the sidebar.
- Agents can identify Fleet Browser tabs in their space by the tab numbers and aliases you see.

#### Changed
- See who the Admiral asked under each reply, then get one combined answer that quotes your questions, points out what the first reply got wrong, and lets you ask again when a Commodore doesn't answer.
- In narrow Flow windows, press Enter to jump to the only column with search results, or Tab after selecting a column to focus its first card.
- See the receiving Commodore's avatar and name beside Send while writing instructions in Flow objective details.
- Keep draft feedback when switching reviews, and see why a review was returned and who takes it next.
- See which objective a question belongs to and whether you can select multiple answers.
- Keep objective searches separate for each Commodore and jump to a matching Commander reply without opening a duplicate.
- Answer questions in succession in Companion quick input. Press Esc to return to your Admiral draft without losing an unfinished answer.
- Update Fleet Chrome to 0.1.13 to hide the live preview while you control a tab. Sharing resumes when you return control.
- Switching Chrome tabs ends capture and preserves the recording so far. Call stop within two minutes to save the file.
- Fleet Chrome remembers each tab's screen size and theme during a turn and hides the cursor in screenshots by default.
- In a Commodore chat, the @ menu lists other Commodores first and groups only the current Commodore's commanders below them.
- Choose whether to insert an Admiral example before your draft or replace the draft.
- Pasting a single matching @name in a TaskForce now selects that recipient. You can undo the selection or choose between members with the same name.

#### Fixed
- Going back from a mobile Flow card returns to the filtered list without an overlapping Home button.
- Hide the option to extend the scope of Swarm and Voyage objectives during review.
- Fleet Browser stops an agent's click if a list refresh puts a different item next to the button.
- Agents can no longer fill read-only or disabled fields in Fleet Browser.
- Fleet Browser keeps the tab you select while a new tab is opening.
- Right-click an objective in the desktop Admiral chat to open, rename, schedule, or archive it, and undo the archive, as in Console.
- Show the same model names as Console for members that have not started yet in the desktop Admiral chat.
- The small Chrome preview now shows the agent's latest action.
- Fleet Chrome blocks clicks on replaced rows and behind the control bar, respects locked fields, and keeps drafts open when Enter adds a line.
- Agents can scroll narrow Chrome pages without specifying coordinates and attach files by the field's name.
- Fit an enlarged Companion window to a smaller monitor when you drag it there, and restore its size on the larger one.
- Drag the empty part of Flow's top row to move its window, including after enlarging it.
- On mobile, the memory map now uses the full width, with statistics you can expand below it.
- On mobile, you can open a personal chat from a TaskForce and return to its member list. Checking the list while editing a topic keeps your changes.
- Claude and Codex Commanders and members can find and run project skills from registered Theaters again.

### fleet-desktop

#### Added
- Show the Admiral's recent replies as smooth, full-bleed speech bubbles above the desktop quick input, passing clicks through empty gaps between bubbles.

#### Changed
- Find a Companion chat by name or its last message, and jump to the latest reply while reading older messages from a Commodore.
- Select a Commodore's question mark to open a single pending review. Reviews you collapse in the Admiral chat stay collapsed when you switch away and back.
- Keep the desktop Admiral active alongside the Console window instead of switching modes when closing Console, and keep the in-Console Admiral for browser-only sessions.
- Remember "Hide Admiral" across app restarts while still letting shortcuts, search, and Flow open the chat window without showing the desktop avatar, and move the desktop Admiral shortcut to Settings > Shortcuts.

#### Fixed
- Fleet Browser now attaches the screen you started annotating, even if the page changes. Undo restores deleted pins and their comments, and you can finish a draft comment before attaching.

## [1.377.0] - 2026-12-26

### fleet-console

#### Added
- Blow soap bubbles at the Sunflower Farm in The World to watch resting monggles chase and pop them.
- Skip stones across the Firefly Wetland shore in The World and keep your personal best skip count.
- Follow a meadow rainbow to its end when rain clears, build and decorate a plaza snowman on snowy days that melts when the weather clears, and connect and name seasonal constellations through the Maple Observatory telescope in The World.

#### Changed
- Flow now opens inside the Admiral chat window, in Console and in Desktop Companion, so you can check objectives without leaving the screen you are on. Point at the Admiral to go to Flow, and press the Admiral at the bottom left to return to the conversation. The Flow row in the sidebar is gone; Cmd+B (Ctrl+B), search and links open the same window.
- Compact the mobile Admiral composer by replacing the extra mode description line with mode-specific input placeholders while preserving screen-reader descriptions.

#### Fixed
- Keep the final composing word when sending messages or registering an objective on mobile keyboards, and insert a newline on Enter instead of sending immediately.
- Show a Commodore's objectives in the desktop Admiral chat after switching to that Commodore, instead of an empty list.
- Keep the mobile Admiral avatar inside its header chip when the keyboard opens, keep the composer layout intact when attaching or removing images, and let conversation messages and approval cards scroll continuously to the bottom edge.

### fleet-desktop

#### Fixed
- Keep the Companion Admiral avatar flight visible and smooth when opening a large chat window or long conversation, including on first open after launch.
- Keep the Companion chat and quick input inside the visible work area when display scaling or screen resolution changes, preserving open drafts and moved window positions.

## [1.376.0] - 2026-12-26

### fleet-console

#### Added
- Switch the Admiral chat to any Commodore or taskforce from the avatar at the top, with those waiting for you listed first and your drafts kept.
- Ride a wooden sled down the snow-covered Alpine mountain in The World, choosing between the full mountain trail and the steep West Timber Chute fork, with personal best times saved per route.
- Play hide-and-seek with resting monggles in Sunflower Farm, with a fresh hiding spot each round.
- Hear unique landmark thoughts and gestures from accompanying monggles across all eight World regions, with different reactions for different companions.
- Forage colorful and night-blooming mushrooms in the Hot Springs grove and track discoveries in the Mushroom Field Guide.
- Add scented bath salts to the hot spring pools and blend two colors to tint the water and rising steam.
- Bottle ambient sounds across every landmark in The World and play them while relaxing at scenic spots or using the Focus Timer.
- Add eight scenic seats across The World landmarks with time-of-day views and three hot spring baths in Mushroom Springs with weather-reactive steam and scenery.
- Gather shells and driftwood on the Lighthouse Harbor beach, roast timed snack combinations at the plaza campfire, and share treats with resting Monggles to discover each one's favorite flavor.
- Explore three new World landmark activities: piece together the Ruined Forest stele chronicle across five monoliths and the sleeping stone guardian, discover six Red Canyon echo spots with distinct acoustics, and stack a persistent stone tower beside the Snowy Alpine cairn.
- Ride the moored rowboat at the Firefly Marsh pier in The World to drift across the lake, row with a low water-level camera, and sway the bow lantern to gather fireflies at night.

#### Changed
- Show the context usage of whoever you are talking to on the name below the avatar, instead of in the right-hand rail of the Admiral chat.
- Shorten the floating Admiral's quick actions inside Console to Chat and Flow.
- Opening or closing the Admiral chat now hops the single Admiral avatar smoothly between its floating spot and the top header avatar (or the center welcome avatar on an empty first screen) across Console and Desktop Companion, returning from the small Admiral icon when closing a Commodore or taskforce chat.
- Admiral's Full command mode is now marked by one thin gold line instead of a thick layered frame, and light still runs along it as you type and send.
- Entering The World now opens into the destination sky before the meadow rises into view, with a quiet single-line loading indicator that stays hidden during brief loads.
- Entering and leaving The World now transitions the Admiral continuously into the single in-world Admiral instead of showing two Admirals at once, while keeping chat and operation planning directly available inside The World.
- Scan Admiral's operations as one-line rows, open one in place for a short summary, and go to the full report in the chat. Questions and their buttons stay visible while folded.
- Stop a reply from the send button's place again. It turns into Stop while a reply is running and the message box is empty.
- Connect the iOS or Android app by QR code to use the new mobile Console. You may need to pair again after updating.

#### Fixed
- Edit a declined message after refreshing the tab without losing your next draft, mentions or linked report.
- See messages that were not received on closed Flow cards after a refresh.
- Read earlier messages in mobile objective chats without the jump to latest button covering the text.
- Keep tool results, replies, and completion reports when a Commodore resumes automatically after a background task finishes, and queue new directives until that turn completes.

### fleet-desktop

#### Added
- Switch the desktop Admiral chat to any Commodore or taskforce from the avatar at the top, then read the conversation and reply without opening Console.

#### Changed
- Show Chat, Flow, and Console actions under the desktop Admiral so you can open Flow directly or bring Console back to the screen you last viewed.

#### Fixed
- Keep the first letters you type after opening the Windows or macOS Admiral quick input with the shortcut, even after sitting idle.

## [1.375.0] - 2026-12-26

### fleet-console

#### Added
- Read full Admiral reports in chat and the operations list. Ask about a specific report without losing your draft.
- Plan an operation where the Admiral stands. The Commodores it calls stand beside it in the order they will leave, talk with each other, and answer when you speak to one of them. Press outside and the plan folds beside the Admiral; press it there to pick up where you left off. On a phone it opens over the Admiral chat.
- Update Fleet Chrome to 0.1.12 to pause the agent while you work in a tab and return control when you're ready.
- Request a notification in chat when another agent releases the shared Chrome group.
- Open unanswered questions from Flow cards and find those cards with the Needs attention filter.
- See how many consultations are unanswered at the top of a decision packet and open the Commander chat from there.
- Chat with the Admiral and commodores and check objectives on a phone. Unfold to keep the list beside your conversation.
- Add a note when returning a review, criteria proposal, or follow-up to the Commodore.
- Answer a Commodore question from the mobile conversation, preview your reply, and request a correction after sending.
- On mobile, jump into a new Commodore's chat and see unanswered questions and completion times in the list.
- Register an objective from a Commodore chat on mobile and open its details without starting work.
- Resume unsent text and your reading position in Commodore and Objective conversations after refreshing the same tab. On mobile, jump to the latest message while reading older replies.
- On mobile, open evidence and mission records directly from a review and see the reason after returning a decision to the Commodore.
- Find past messages and archived objectives in Console search. Open accounts, plugins and working folders from Settings search.
- On mobile, open My turn to answer questions and review work, or search conversations and filter objectives by progress.
- Fleet Browser reports browser-side form errors when an agent fills a field, including a format hint when available.
- Update Fleet Chrome to 0.1.11 to record a background tab without switching tabs, including animations that pause when hidden. Screenshots can omit Fleet controls.

#### Changed
- Admiral chat in Console and Companion now leaves more room for messages. Select the ring at the top right to see context usage details.
- Admiral chat stays open when you click elsewhere. Use the top-left close button in Console or Companion to dismiss it. Quick input still closes on an outside click.
- The World opens planning in place instead of moving to the Console.
- See the latest action on the small Chrome preview and open the full view without hovering.
- Navigate Flow cards with the arrow keys and return to your place after clearing filters.
- Review which completed objectives each Commodore will be asked to archive from either Flow board view.
- Open a member's failure details from Flow and distinguish user stops and sent requests from live activity.
- See who received your first objective request and reopen sent instructions from Flow cards.
- On mobile, review Admiral approvals one at a time on short screens, see when delegation needs approval, and reopen planning questions from chat.
- Work through questions and reviews in arrival order in Your turn. Read submitted files before deciding and see which follow-ups you already accepted.
- See who will receive a Taskforce message while drafting and who received each previous request.
- Find conversations that need a retry and check the outcome where the failure occurred.
- Stop a reply in a Commodore or objective conversation without clearing your draft.
- Name your first Commodore and start a conversation right away.
- Read full Admiral replies next to the character in Console and Desktop Companion. Scroll through longer replies or choose Show all to open chat.

#### Fixed
- Fleet Chrome preserves drafts when resuming the same page and pauses input if you edit a field during an agent's action.
- Agents can respond to Chrome confirmation dialogs without waiting for you to close them.
- The review inbox no longer shows the previous objective's completion button after you move to another item.
- Open an Objective from a mobile decision and return to the same expanded decision.
- Restore your editing position in long drafts and keep the roaming Admiral clear of chat text and review controls.
- Show reviewing Commodores in the active Taskforce filter and close the app menu when opening search.
- Check whether a message arrived after a connection drop and resend only the missing message, keeping your next draft separate.
- Resume an Admiral draft after refreshing the tab, including mentions, a linked report and your planning mode.
- Stop an active reply while writing in a mobile objective conversation.
- Find archived completed objectives in both Completed and All searches on mobile.
- In Admiral chat, choosing an option no longer sends it immediately and drops your typed conditions. Use Answer to send both together.
- Fleet Browser blocks clicks using a screenshot's geometry version after the top-level page scrolls.
- Chat keeps its typing space when you narrow the window with Fleet Browser open. You can open the sidebar over chat without changing your layout.
- Chrome captures now match the selected area at different zoom levels. Moving an entire tab group to another window preserves agent access.
- Update Fleet Chrome to 0.1.9 to keep background tabs at their original size during live previews. Agents can capture content that only renders when visible without switching your tab.

#### Removed
- The full-screen planning harbor, with its sea, ships and sounds.

### fleet-desktop

#### Added
- Drag the desktop Admiral from one monitor to another. It stays on the monitor where you drop it, even after a restart.
- Plan an operation from the desktop Admiral without opening a window. The plan follows the Admiral to another monitor.
- Expand a space card to select any tab, or use the arrow keys in the collapsed vertical tab list to preview titles before pressing Enter.
- Give a browser tab an alias from its context menu and search for it by alias or page title with @ until the tab closes.

#### Changed
- Fleet Browser shows how many other tabs agents are working in and which tab you can jump to next. When you return control, it confirms which tabs you handed back.

#### Fixed
- When you return to a partially loaded page in Fleet Browser, you can see the warning and retry.
- You can type an address as soon as you open a blank tab in Fleet Browser. Tabs opened by agents leave the chat input focused.
- On Windows, the first tap or long press on the desktop Admiral no longer goes to the app behind it.

## [1.374.0] - 2026-12-26

### fleet-console

#### Added
- Click Admiral to send a quick message without opening the full chat. The reply appears beside Admiral, and the message box grows into the chat with your text intact.
- Rest the pointer on Admiral to open the chat or see every Commodore's objectives in Flow.
- Manage installed plugins in their own tab, and turn each one on or off for the Admiral as well as for commanders and members.
- Add Voyage objectives: the Commodore sets up to five short success criteria with the evidence each needs, the Commander seals images, videos, files, PRs or Artifacts to each one, and the Commodore completes the objective or returns only the criteria that fall short. A Swarm becomes a Voyage without interrupting its work.
- Add four corner landmarks to The World (Maple Observatory, Sunflower Farm, Firefly Marsh, and Hot Spring Woods) connected by loop roads and marked on the tactical map, along with wildflower meadows, wayside rest stops, and roaming wildlife.
- Fleet Browser can read and click controls in embedded pages from other sites and attach files through buttons that open a file picker.

#### Changed
- Mention a TaskForce or Commodore with `@` in Admiral's message box, right below your operations.
- Clicking outside now closes Admiral's chat. Your draft stays, and so does a plan in progress.
- Objective members can now use subagents too, as Commanders do.
- New objectives now start as a Swarm or a Voyage. Objectives made earlier with missions keep working as before, including extensions, and no longer show a mark before their title.
- Automatic assignments now use subscriptions marked "Use first" in order, switching only when the current subscription runs out or becomes unavailable.
- Avatars and the Admiral keep moving as before while using far less graphics memory and processing power on a Mac.

#### Fixed
- Pressing Esc while the @ or / list is open in Admiral's chat now closes only the list.
- The Admiral chat window in Console now reopens where you left it and at the size you chose, including after a restart.
- Resizing the Admiral's side panel no longer changes the Commodore's panel, and each keeps its own width.
- While operations are in progress, the floating Admiral now moves exactly like the avatar above its chat, whichever motion setting you chose, and both move more calmly.
- Fleet Browser can click partially covered buttons and buttons with a visible label outside their bounds.
- Messages sent to a commander or member while its subagent works in the background now arrive instead of failing with an unsupported model error.

### fleet-desktop

#### Added
- The desktop companion has the same quick message, reply and hover choices as Admiral in Console. Press the shortcut once for a quick message and again for the chat.
- Add a Console on a Linux server by its SSH address: Fleet installs it with your SSH key, connects through a tunnel, and leaves it running when you quit the app.

#### Changed
- Adding a Console is now one window with one field for an SSH address or an access link. It also lists the servers in your SSH config and, on Windows, your WSL distributions.
- The Admiral on your desktop and over the Console moves as before while using far less graphics memory on a Mac.
- On macOS, Fleet Desktop now gives back the memory used to draw its main window while only the desktop companion is showing or the window is closed.

#### Fixed
- Admiral no longer disappears when you turn off Windows animations while a full-screen app is open.
- On macOS, Korean typed right after opening Admiral with the shortcut no longer breaks apart.
- Starting Fleet in WSL no longer leaves the Console on this computer on an old version. A new version is prepared while you work and used the next time you start Fleet in WSL.

## [1.373.0] - 2026-12-25

### fleet-console

#### Added
- Commodores can take turns in one shared Chrome tab group, continuing in the same tabs and sign-in instead of signing each other out of services that allow a single session.
- Add your own MCP servers from Plugins, by address or command, and use them in every Admiral, Commodore, Commander and member session like any other plugin. Values you enter are stored on the Console computer and never shown again.
- See when installed plugins have updates, including those from marketplaces you added, and update them together from the notice.
- With two or more shared screens in a chat, move to the previous or next one without leaving the expanded view.

#### Changed
- While operations are in progress, Admiral now looks around, gives directions, thinks, paces, takes notes and stretches instead of only breathing.
- Admiral now walks over the Console instead of taking a sidebar row and the center screen: drag it anywhere, and click it to chat in a floating window while the Commodore, objective or World you were viewing stays as it is.
- Opening or reloading Console starts from your most recent objective conversation instead of Admiral.
- When an agent returns to a page in Chrome, it continues in the tab that is already open instead of opening a duplicate, keeping what was typed there.
- Claude usage now appears automatically for every signed-in account, including accounts where usage checks were turned off. The separate permission switch is gone.
- A target icon now marks standard objectives, including promoted Swarms, wherever Swarm objectives show their formation icon.
- The World is now three times as wide, with villages spread along new roads and four regions to explore: a deep forest with ancient ruins, a seaside harbor, a snowy mountain you can climb, and a red canyon. Villages move once to their new spots, then stay put as Commodores come and go.
- The World villages now have gates of jointed warm stone, walls that differ by village theme and grow more ornate with tier, houses in varied plaster colors, and shaded eaves. Wooden gate roofs show the Commodore color, and gate name plaques are no longer covered.
- The World's meadow no longer repeats the same pattern, snowy hills show ridges and woods, and arches cast shadows only under their posts.
- The World's distant mountains, daytime sky and rainy views are clearer and more colorful.
- The World pauses for much less time when a Commodore is added or removed, or when a village's theme or tier changes.

#### Fixed
- A Claude account that has been idle for a while no longer asks you to sign in again just because its usage could not be read.
- Lamp light on the ground at night in The World no longer goes missing in some villages or gets cut off on slopes.
- Distant roads in The World now fade with the ground around them in rain and haze.
- Photos larger than about 3 MB no longer fail when you send them to Admiral or a Commodore after Console has been running for a long time.
- When Admiral can't process a message, it marks that message, skips it and answers the ones after it instead of going silent.
- Group recovered interruptions into collapsible timeline stages, replace raw internal codes with plain error copy, and stop flagging user-stopped objectives as failed turns.
- Ground in The World keeps its color in the rain instead of turning pale.
- Rainy sunsets in The World keep the green meadows and red canyon readable, and paths blend into the ground at sunset.
- Gates, houses, and plaza buildings in The World no longer vanish for a moment when a Commodore is added or removed, or when a village's theme or tier changes.

#### Removed
- Removed Antigravity's Orchestrator-Argon, which Antigravity no longer offers. Saved choices continue with Orchestrator-Carbon.

### fleet-desktop

#### Added
- Get a notice when a new Fleet Chrome extension version is available and update it in one click.

#### Changed
- Admiral looks and behaves the same inside Console and on the desktop: size and motion settings are shared, and each place remembers its own position.

#### Fixed
- The desktop Admiral no longer looks washed out: its yellow and glow now match Admiral in Console.

### fleet-mobile

#### Changed
- Claude usage appears without a permission switch in the iOS and Android apps.
- The Android app is calmer: home is a plain list, destinations live in a side drawer instead of bottom tabs, and less-used actions open from each screen's menu.
- Commander chats on Android now show only the conversation, without tool calls, deliveries between members, or system rows.
- The iPhone and iPad app is calmer: chats show only what you and your agents say, questions you need to answer and failures, and lists show one name with at most one mark.
- Move around the iPhone app from one drawer instead of bottom tabs; actions that left the screen are in each screen's menu.

#### Fixed
- The text size you choose in the Android app now applies to sheets, dialogs, menus, and Commodore details too.
- The Android list of things that need you now stays open when you fold or unfold the phone.
- Questions opened from Flow on iPhone can now be answered in the Commodore's chat.

## [1.372.0] - 2026-12-25

### fleet-console

#### Added
- Cancel an operation you are planning with Admiral from the planning stage, or just ask Admiral to cancel it. Operations already launched keep going.
- Commodores now note their own unfinished work, such as a pull request waiting for checks, under your goals and pick it up again after Console restarts.
- An objective's details now show which subagents its Commander and members called, listed under each of them. Progress appears only when the agent's CLI reports it.

#### Changed
- Mention an operation with `@` in Admiral's message box to ask about it or add instructions, including finished operations you search for. Commodores and commanders no longer appear in that list.
- Model recommendations now start at intelligence 57 for Admiral, 55 for Commodores and 50 for commanders. Automatic commander routing picks from the wider range too.

#### Fixed
- Removing a held ship while planning an operation now takes it off the held list.
- Work you give through Admiral no longer stays in progress when a Commodore finishes it later on its own, such as merging a pull request once checks pass.
- Completing a Swarm no longer turns it into a planned objective; reopening it returns to the same Swarm. Promoting one now carries its report and result files along.

### fleet-mobile

#### Changed
- Mention an operation with `@` in Admiral's message box to ask about it or add instructions, including finished operations you search for. Commodores and commanders no longer appear in that list. On a Console that has not been updated yet, the operation is sent by its title.

## [1.371.0] - 2026-12-24

Release v1.371.0

## [1.370.1] - 2026-12-24

Release v1.370.1

## [1.370.0] - 2026-12-24

### fleet-console

#### Changed
- Resume Commander and Member CLI conversations across idle eviction, post-completion reopen or extension, and Console restart when staying on the same provider and verified account, falling back to a fresh session on mismatch, expiry, or error and removing stored CLI session records when an objective is permanently deleted.
- The Commodore can start a small follow-up on an existing objective without a new planning round when its success criteria stay the same.

#### Removed
- Removed objective retrospectives and applied past lessons from hand-offs, objective details, Decision Packet, and The World Trophy Hall while keeping follow-up candidates, review hand-offs, and legacy objective files readable.

### fleet-mobile

#### Removed
- Removed retrospective and applied past lessons sections from iOS and Android objective boards, details, and review screens while keeping follow-up and review flows intact.

## [1.369.0] - 2026-12-23

### fleet-console

#### Added
- Everything waiting for your decision now appears in Approvals with who is asking: Commodore questions, handed-over criteria, reviews and follow-ups, Admiral delegations and paused waves, and paused Taskforce discussions. Answer there or in the original conversation, and the item clears everywhere.
- A small formation icon identifies Swarm objectives across the Console, including in conversations and archived results.
- Add Swarm mode for Objectives so Commodores can run autonomous exploration and work through the shared folder without missions or evidence, then finish or promote a Swarm to a standard objective while preserving its shared folder, members, and conversation; downgrading to a pre-Swarm Console quarantines saved Swarm objectives as `.broken-*` files without automatic recovery.

#### Changed
- Unify Admiral delegations and operation plans into structured briefs (Goal, Context, Person's words, Constraints) with localized section headings and preserved line breaks in approval cards.
- Admiral is always available. If you had turned it off, unsent delegations, upcoming waves and routines stay paused. Ask Admiral to resend individual requests, send the next wave from Operations or turn routines back on.
- Commodores can add members even after an objective starts. Commanders assign missions and send messages, while you control changes to existing members and their removal.
- When you approve a handoff in chat, Admiral now sends the request and tells you who received it. Admiral also acknowledges when you decline.

#### Fixed
- Keep stopped Objectives from waking their Commander on member failure or idle notices after a stop or Console restart while still preserving the member failure record until the Objective is resumed.
- One-line results in the Operations panel no longer show Markdown symbols when a result is a list, table, link, or card.
- Long questions and Admiral or Commodore replies on the operation planning stage now expand to fit available space instead of clipping or scrolling prematurely, without covering ships, characters, or launch controls.
- Sound, Journal and Skip on Admiral's planning stage no longer sit under the window buttons on Windows, so clicking Journal opens it instead of maximizing the window.
- Messages no longer fail with "Not signed in to Claude" when you are signed in but a slow or busy computer delays the sign-in check.
- When you answer a question in the Admiral's chat, the reply and result now stay with the original operation.
- The window no longer freezes for seconds while the Admiral's operation planning stage opens for the first time on Windows.
- You can keep typing and attach files while a message to the Admiral is being sent. If sending fails, the message returns in front of what you typed since.

### fleet-desktop

#### Fixed
- When you first plan an operation from the Companion chat on Windows, the window no longer freezes for seconds or loses what you type while the stage opens. The existing stutter remains when the ship nameplates first appear.

### fleet-mobile

#### Added
- A formation icon identifies Swarm objectives across iOS and Android screens, and Swarm objective details hide unneeded planning actions and empty sections until promoted.

#### Changed
- Show structured Admiral delegation briefs with localized section headings in mobile approval cards, first-line summaries in delegation cards, and person's words and constraints in operation plan ship details.
- Promote Admiral from Experiments to a permanent feature in iOS and Android apps and remove the Experiments section from Settings.

#### Fixed
- Keep status badges on a single line when objective cards in Android chat have long titles.

## [1.368.0] - 2026-12-23

### fleet-console

#### Added
- Read and edit every ship in a large operation plan on a narrow screen by switching between waves on the quay.

#### Fixed
- Result summaries next to handed-off work in the Admiral chat no longer show raw Markdown links and symbols.
- After you close the image picker in the Admiral or Commodore chat without choosing a file, you can keep typing right away.

### fleet-desktop

#### Added
- The Companion now tells you each time something you handed off finishes. Its name and result appear above the Admiral for a moment, then a small check mark stays until you open the chat. Click either one to see that operation.

#### Changed
- Removed the Desktop Companion entry button and first-time popover from The World sidebar row; enter Desktop Companion by closing the main window or from the app or tray menu.
- On Windows, Desktop Companion now follows the Console you start with. If you start with WSL, the Admiral, badges and chat on your desktop come from WSL.

#### Fixed
- Desktop Companion no longer turns itself back off when you start with WSL and Fleet Console on this computer is an older version.
- If Desktop Companion cannot be turned on, Settings now tells you which Console to update or that the setting was not saved.
- The first letters you type right after opening the Companion chat for the first time no longer go missing. The chat now appears once it is ready for typing.
- After you close the image picker in the Companion chat without choosing a file, you can keep typing right away.

## [1.367.0] - 2026-12-23

### fleet-console

#### Fixed
- Text and images you haven't sent to Admiral stay with their server when you switch servers, and a message on its way is never left behind to be sent twice.
- Planning options no longer show a scrollbar when they all fit.
- Claude sessions now follow the commit and pull request attribution you set in your own Claude Code settings, including when you turned it off.

### fleet-desktop

#### Changed
- Plan an operation with Admiral, reshape it and launch it inside the Desktop Companion chat, without switching to the Console window.
- The chat window grows while you plan and returns to its size and place afterwards. It stays open when you click elsewhere or press Escape, and lets other apps come in front.
- Desktop Companion now shows only Admiral on your desktop. Commodores, desktop roundtables, and the actions that gathered or moved them are gone.
- Commodores, Objectives, and TaskForces you open from the Companion chat now open in Fleet Console. Text you haven't sent is still there when you come back to the Companion.
- Turning on Desktop Companion also turns on Admiral. If you already use Desktop Companion, Admiral turns on once after this update. If you turn Admiral off later, Desktop Companion turns off too.
- Set Admiral's size on your desktop from the right-click menu or the tray. Automatic sizing stays the default.
- Admiral walks around the middle of the screen instead of across it. For new Companion users, Admiral also stays out of full-screen apps by default.
- A small label above Admiral says when a report is ready, until you open the chat.
- Badges above Admiral now show approvals, questions, and reviews waiting for you, including work you gave Commodores directly and work on other connected servers. Hover to see the two most urgent items.
- Select a badge or an item to open it in the Companion chat and approve, answer, or finish the review there.
- When more than one server is connected, switch between their Admirals inside the Companion chat. Each server keeps the text you haven't sent.

#### Fixed
- On macOS, the Dock icon no longer disappears after you open the Companion chat.
- You can type right away when you open the Companion chat from Admiral or with the shortcut.
- On macOS, Hide in full screen now hides Admiral on the display showing a full-screen app and leaves other displays alone.

## [1.366.0] - 2026-12-22

### fleet-console

#### Changed
- Step away while planning an operation with Admiral and you come back to the chat, with the operation waiting just above the message box. Select it to pick up the same fleet, conversation and draft without watching the entrance again. To discard a plan, use Close plan in its Log.
- When you change or take back part of work in progress, Admiral passes it on to the same operation right away instead of preparing a new one and asking for approval again.
- Objective details in side panels, Flow card switches, and The World's Admiral and Commodore drawers now use the same fade as Admiral operations.
- New objectives run with one Commander and no members. Split work that is independent or needs another model into separate objectives. Objectives created earlier keep their members.
- Choosing Plan operation in Admiral now turns Full command off right away, so Admiral asks before delegating again. Turn Full command back on yourself when you want it.
- Full command in Admiral no longer changes the background or adds a top bar; the message box alone shows the mode. Recall work from the Operations panel.
- Admiral's Activity panel is now called Operations, and it lists operations newest-created first so new reports no longer reshuffle them.

#### Fixed
- Speech bubbles and details in Admiral's operation planning no longer cover each other, the ship names or the launch button, even in small windows. Long details scroll in place.
- Launch titles in Admiral now stay on screen long enough to read when reduced motion is on.
- Admiral can still find unfinished operations after you clear its conversation.
- Subagents of an Antigravity Commander can no longer change the objective board.
- When the first message of an operation plan can't be sent, Admiral now says so above the message box and keeps your text.
- Keep ship nameplates and wave labels readable on Admiral's planning stage, without lamps, the railing or each other covering them, even with long goals, larger text or small windows.
- Give each Commodore's launch highlight time to be read, then fade it out into the departure scene. Reduced motion keeps the same reading time.
- Agents using Fleet Chrome no longer treat a hidden element as ready, or keep waiting for text already shown in a long section.
- Agents using Fleet Chrome no longer move on before a result appears because a wait without a target element was reported as successful.

### fleet-mobile

#### Changed
- Objectives without members no longer offer member controls.
- Leave an operation plan for another screen and you come back to the Admiral chat, with the plan waiting just above the message box. Select it to pick up the same fleet, conversation and draft. To discard a plan, use Close plan in its Log.
- Choosing Plan operation in Admiral now turns Full command off right away, and Full command no longer adds a top bar. Recall work from the Operations screen.
- Admiral's Activity screen is now called Operations, and it lists operations newest-created first so new reports no longer reshuffle them.

#### Fixed
- An operation plan started on another device no longer covers the Admiral chat you are reading.
- When the first message of an operation plan can't be sent, Admiral now says so above the message box and keeps your text.

## [1.365.0] - 2026-12-22

### fleet-console

#### Added
- Plan an operation with Admiral (experimental) on a harbor stage: talk freely, see which Commodores are called and why, and hold to launch whenever you are ready. Later waves leave once the earlier ones finish.
- Give Admiral full command to delegate without asking, and recall an operation in one step.

#### Changed
- Admiral now asks for your approval before delegating new work in ordinary chat, and calls its tasks operations.

#### Fixed
- Work that Admiral hands over again after a Commodore crash no longer runs twice.
- A request to Admiral is no longer reported as failed when a Commodore finished it after you asked to drop its objective.
- Admiral's delegation summaries no longer show internal IDs or error names.
- A request to Admiral now finishes when its Commodore had to ask another Commodore before completing it.
- Admiral questions can wait up to 40 minutes for a busy Commodore, who still gets 10 minutes to answer once processing starts.
- Browser automation tools now validate batched step arguments, report rejected form values and navigation or HTTP errors as failures, and reliably click wrapped links and label-wrapped checkboxes.
- Page reading, waiting, element search, tab comparison, and cross-origin iframe inspection now preserve full article and table content, detect post-action requests and SSE idle states, bound large console and batch outputs, and report cross-origin iframe origins and positions.
- Browser screenshots and annotations can now be attached directly to Commodore conversations even when no Theater is linked, while archived read-only conversations remain blocked with a clear notice.
- Fleet Chrome distinguishes a closed tab from a lost connection and explains what to do when another Chrome profile tries to connect.
- Allow changing the Commander model and effort while an objective created from mobile or Companion is running, and restore Commodore transcript access for those objectives.

### fleet-desktop

#### Fixed
- Annotation comment pins now start at 1 independently of drawn strokes, wrap long text without clipping in attached images, and save in-progress annotations when switching tabs so you can resume on the original tab.
- Entering a new URL or opening a new tab while a slow page is loading now takes effect immediately, connection errors show a plain-language reason instead of a blank page, and overflowing vertical tab lists scroll automatically to the active tab.
- Update Fleet Chrome to 0.1.5 so agents can submit forms with Enter, edit text with Backspace and the arrow keys, and read visible text past embedded scripts and styles.
- The macOS main window no longer comes back blank after Console reloads while the window is hidden or minimized.
- Browser pages on Windows no longer stay dark after you return to a tab or restore a minimized window.

### fleet-mobile

#### Added
- Add native Admiral operation planning screens on iOS and Android: start and resume planning, talk-to-edit with wave-grouped fleet formations and Mongle avatars, ship editing (wave, reassign, hold, drop, recall), proposal diff previews, Commodore consult replies, planning log with undo, and rev-checked irreversible launch and close confirmations with keyboard and compact-landscape safeguards.
- Open unified search directly from the Home top bar on iOS and Android, search Admiral, Settings sections, available mobile commands, and server objective history while showing local results immediately, and match multi-word queries with highlighted text.
- Group archived items by Commodore with total counts, owner and expiry filters, two-line archive timestamps, read-only auto-cleanup notice, open-after-restore, and batch restore, while blocking archive mutations on read-only connections.
- Add Commander and member session conversation screens on iOS and Android with live streaming replies, `@` recipient selection, inline question and plan approval responses, and session context compaction.
- Add an Objective detail conversation composer and drawer so users can continue objective-scoped threads and view decisions without auto-opening sheets on entry.
- Add camera capture, file image picking, clipboard image paste, and an in-app image annotation editor before sending attachments on iOS and Android, along with multi-image swipe viewing, save/share actions, and file viewer sharing.
- Allow tapping attached quote chips in the mobile composer to edit the quote kind (comment or question) and note before sending.
- Add full What's New version browsing, product filtering, language switching, and manual refresh, plus Console update confirmation, progress tracking, and help links on iOS and Android.
- Search and filter objectives, process pending reviews in sequence, and create objectives ready to plan or start on iOS and Android.
- Manage schedules, team models, mission history, criterion notes, follow-ups, brief attachments, and shared files directly from Objective detail on iOS and Android.

#### Changed
- Align iOS and Android one-to-one Commodore conversations with Console so drafting, live turn follow-ups, conversation history, and pending decisions work in one continuous flow without leaving the chat.
- Align iOS and Android Admiral screens with Console: support delegation approvals and rejections, confirmed full-command mode and operation recall, queued next waves and hold resumption, `@` references and `/` commands, operation detail drilldown with auto-reports, and live Mongle avatars.
- Keep More hub Usage summaries live on both platforms, reset iOS search query and filter on reopen, show archived-tab loading and error states on iOS, and guard More navigation returns against background or unfocused taps.
- Normalize Commander model labels in the sessions list on iOS and Android, show Mongle avatars in the Android Objective member roster, and show compact session context usage in the 1:1 conversation header.
- Align iOS and Android commodore management with Console, including avatar selection during creation, custom sidebar sections and reordering, long-press row actions, guided Theater and model setup, and live-updating Routines.
- Open the two-pane split layout on unfolded foldables on Android and prioritize commodores needing attention on split overviews across iOS and Android.
- Align iOS and Android Console connection flows with one-tap QR scanning, paste-link actions, consistent reconnect wording, active-console forget warnings, and full-control/read-only access badges.
- Align iOS and Android decision responses with Console so pending items show consistent counts everywhere, surface waiting work first, and move through decisions one after another while keeping your place when you return.
- Align Commander sessions on iOS and Android with Console: add one-line search and filtering, deduplicated needs-you and collapsible section ordering, per-connection unread indicators, and in-stack back navigation to the same session list.
- Align Commodore Memory Network and Info on iOS and Android with Console: keep the 2D orbit map with touch guidance, add inline description editing with draft preservation and conflict handling, add iOS VoiceOver zoom/fit actions, keep the Android map stage pinned above the scrollable panel, and unify two-step source objective navigation.
- Open device appearance settings and Help even during a read-only connection, with a concise reason shown next to locked server settings.
- Align Experiments, language preferences, and Android's Version row across Console, iOS, and Android, and keep your chosen language cached across Android restarts.
- Align Usage with Console on iOS and Android with automatic refresh, one combined refresh action, Claude multi-account and usage-lookup controls, exhaustion forecasts, Anthropic spend budgets, and matching warning thresholds and hidden-window filters.
- Align Models with Console across iOS and Android by leading with the routing pool (single-row effort selection, provider usage badges, and 5-second undo on removal) and opening model catalog search, provider connections, read-only CLI runtime status, and compact timing in focused views.

#### Fixed
- Display the selected commodore avatar accurately on the Android settings header instead of a placeholder look.
- Fix Android Commander chat human bubble origin labels, message timestamps, and pinned plan-revision input above the action bar, along with narrow-width label wrapping and picker back-navigation issues on iOS and Android.
- Show each computer-use approval request once on iOS and Android and open the approval panel directly instead of routing through objective details.
- Find settings reliably on Android with multi-word queries without showing the empty-results message alongside matching items.

## [1.364.1] - 2026-12-21

Release v1.364.1

## [1.364.0] - 2026-12-21

### fleet-console

#### Added
- When a Korean brief cites a completed objective by ID as a source, the Commander can read its retrospective even if another Commodore owns it.

#### Changed
- Open a task in Admiral's activity panel to focus on its details, assigned Commodores, and report history. Automatic reports now appear there instead of in chat.
- Left sidebar Commander rows now stay visible when Admiral is enabled; turn on "Hide Commanders in the left sidebar" under Settings > Appearance (off by default) to hide them independently of Admiral.

## [1.363.0] - 2026-12-20

Release v1.363.0

## [1.362.0] - 2026-12-20

### fleet-console

#### Added
- Admiral now answers questions about how your projects or Fleet behave by asking the right Commodore in the background and relaying a source-cited answer, without creating a task or touching that Commodore's chat; change requests are still delegated.
- The Admiral can pass images you sent it along with a delegation, so the Commodore or TaskForce sees the original screenshot instead of a text summary.
- Persist shared The World progress (aurora, stamps, fishing log, operation flag, pinned destinations, mailbox read state, and daily focus sessions) and Commodore village customization (biomes, landmarks, emblems, district styles, and notes) across sessions with live sync, keeping audio and display preferences per device and automatically migrating existing local progress.
- Share gifted Commodore hats and snow-weather Santa hats across The World, Console avatars, and Desktop Companion with live sync, keeping gifted hats during snow and automatically migrating existing local hat and weather choices.

#### Changed
- Admiral can now archive tasks that need attention or are still running, drop unfinished delegations from a task, and retry blocked or queued work; archived tasks leave the list and stop raising attention badges while their work keeps running.
- Work Admiral delegates to a Commodore now stays out of your 1:1 chat with that Commodore; its answer goes back to Admiral instead.

#### Fixed
- Admiral tasks no longer stay in Needs attention after a later delegation to the same Commodore or TaskForce completes; the earlier blocked or failed attempt is kept as folded history below the latest result, and the task can be archived.
- Archived objectives now show an Archived status chip instead of Done across the Admiral work cards and reports, TaskForce rooms, Commodore conversations, the flow board and objective screens, and Desktop Companion, and return to their original status when restored.

#### Removed
- Removed the Admiral activity panel's "Adjust task" and per-Commodore "Adjust" buttons, along with the task quote they placed in the Admiral composer; ask Admiral about a task directly in the conversation instead.

### fleet-desktop

#### Removed
- Removed the "Adjust" button from delegated Commodore cards in the Desktop Companion's Admiral drawer.

## [1.361.0] - 2026-12-20

### fleet-console

#### Added
- Send images to Admiral and keep your draft, including mentions and images, when switching views.
- Choose how often Admiral reports on delegated work, from decisions and failures only to individual mission updates.
- Let Admiral delegate to TaskForce rooms, read and post in room conversations, and surface room questions directly in Admiral's decision flow.
- Added a welcoming first screen for empty Admiral conversations with a floating Admiral star avatar and rotating capability examples you can click to start, plus a new Admiral feature onboarding card that guides setup or opens Admiral directly.
- A new feature card compares Fleet Chrome with Fleet Browser, explains how Commodores share tabs with their teams, and links to Chrome setup.
- Add an Activity card and right-side Activity panel to TaskForce rooms showing every participating Commodore and the objectives created from that room, with search, filters, completed-item folding, and inline objective details.
- Give TaskForce rooms their own signature accent color across chat highlights, right context rail cards, and the Activity panel.
- Control your character in The World as the single Admiral with a dedicated Admiral Command Room drawer, starlight delegation beams to Commodore villages, synced question badges across both your character and delegated villages, an inline activity slide panel, and shared idle tricks with instant movement priority.

#### Changed
- Share Admiral's hat, color, and cape choices between The World and Console so updates appear live in the sidebar and Admiral chat, migrating existing local customization automatically.
- Scan Admiral activity with larger task emoji and fold acknowledged tasks to their conclusion until expanded.
- Live browser previews now always stay visible over Commodore chat; the collapse button and the right-rail Preview indicator are removed.

#### Fixed
- Show each Commodore's actual avatar in OpenUI cards instead of a generic placeholder motif.

### fleet-desktop

#### Added
- With the Admiral experiment enabled, the Admiral roams Desktop Companion with shared 3D state expressions and random tricks, opens first via `Alt+Shift+M`, mirrors delegated Commodore question badges for one-click answers, and integrates Admiral chat, activity drawer, and Console handoff.

## [1.360.0] - 2026-12-20

### fleet-console

#### Added
- Admiral brings results and decisions from delegated work into your chat, where you can open linked objectives and answer the right Commodore directly.
- Type @ in Admiral chat to select a Commodore, objective, plugin, tool or browser tab by name.
- Admiral can use tools and skills from installed Fleet plugins directly, with or without an @ mention.
- Admiral can now search prior conversations, inspect surrounding original messages, trace grounded delegation outcomes, and start fresh sessions with a compact ongoing-work summary.
- Follow each request Admiral delegates as one task in Activity, with the Commodores involved, progress on their objectives, questions and results. Completed tasks stay visible for 24 hours and remain searchable afterward.
- Commodores can organize memories into categories that fit their work. Existing memories and links stay in place.

#### Changed
- Let Admiral view, interact with, and close your tabs in the Fleet Browser default space while preserving manual control locks and user ownership.
- Show the current tab label and browser tab number in the @ tab picker when multiple tabs share a title so you can distinguish matching tabs without exposing URL paths or query strings.
- You can now message Commodores directly even when Admiral mode is on.
- Surface Fleet Chrome disconnection status, one-click Settings shortcuts, Cmd+K and Settings search entries, a reconnection checklist with return-to-work focus restoration, localized Korean chips, and seamless in-session tool resumption after reconnecting without restarting Commodore or Admiral sessions.

#### Fixed
- Commodore chats now identify messages from the Admiral by name and crown instead of showing them as your own.
- Keep Chrome preview cards and enlarged views open when a response is briefly delayed.

### fleet-desktop

#### Changed
- Update Fleet Chrome to see separate tab groups named for each Commodore and the Admiral, keep Commanders and members inside their Commodore's group, and show a Fleet favicon on Chrome's tab strip while an agent controls a tab before restoring the original icon.

### fleet-mobile

#### Added
- Update the app to see your Commodore's new memory categories alongside the original four.

## [1.359.0] - 2026-12-19

### fleet-console

#### Added
- Add the original Fleet Browser tab to a Commodore draft from a screenshot preview while the same page is still open.
- In Desktop, open a link from a one-on-one or Objective chat in the Commodore's Fleet Browser space and mention the new tab with @ in that chat.
- Add an experimental Admiral mode in Settings (off by default) that routes requests across Commodores through a single personal agent with a 3D crowned star avatar, routines, browser access, and a unified activity panel.
- Open Flow from a Commodore's goal list to see just their goals, then remove the filter to see everyone's goals.
- Open the original group chat request from an objective's brief.
- Add Display Zoom and high-contrast options under Tools in The World so top bar buttons, the minimap, and report surfaces stay easy to read in split windows and over bright terrain.
- Send an open objective from its detail panel to a connected full-control phone on the same Console so you can continue viewing it without searching again.
- Let web Console users open the current conversation directly in the Fleet Desktop app's Fleet Browser from the right-rail Browser panel.
- Add "Continue chat in this village" to each Commodore's menu in Console so you can jump straight into that Commodore's village and open their chat drawer in The World while keeping "Return to The World" at your previous spot.
- Show the matching Commodore's avatar face on the selected or hovered village in The World's expanded tactical map so villages with similar colors stay easy to tell apart.

#### Changed
- Lower background load when watching an agent's Chrome tab in a small preview card while keeping full sharpness when enlarged. Update the Fleet Chrome extension to 0.1.3 or later to get the reduced load.
- Return focus and cursor position to your conversation composer when coming back from Flow, The World, Settings, or a right-rail panel such as the web browser guide.
- Increase report text size in The World's Mailbox, Gazette, Standup, and Recap views to match Fleet Console's text scale.
- Separate In Progress and Not Started objectives on the first screen of The World Quest Board's Active Ops tab so you can jump straight to either list without scrolling.
- Show both commodore headcount and request-item counts with units in The World Morning Standup and Fleet War Room filters so multi-request commodores stay easy to reconcile with Flow and top-bar totals.
- Show live preparation stages inside The World's circular entry effect and open the sharp scene once after nearby buildings are ready, clearing only the outer edges without zooming on immediate return.
- Show the current village or destination, brief landing confirmation, and camera drag/zoom cues in The World flight banner, and soften flight and village-travel camera shifts when Reduce Motion is enabled.
- Return to Flow and any open objective detail when leaving The World after entering from Flow.

#### Fixed
- Restored objectives that were never started now stay in Not started across the Flow board, sidebar, and detail views instead of appearing as active.

### fleet-desktop

#### Added
- Show a one-time guide when Desktop Companion is first enabled explaining how to enter from the "The World" sidebar row and return to Fleet Console from the tray icon.
- Continue a Commodore chat in Desktop Companion from the message you were reading in Console.
- Continue viewing an objective from Console in Desktop Companion and go back to its Commodore's chat.
- Continue a taskforce conversation in Desktop Companion from the message you were reading, even if you haven't placed a roundtable.
- Support opening a conversation directly in Fleet Browser when launched from web Console or a `fleet://browser` link.
- Show the active viewport size and display scale in the Fleet Browser address bar for fixed presets, with a one-click 1:1 zoom toggle, pan controls for overflowed areas, and a quick return to responsive sizing.

#### Changed
- Move Step aside and Gather to edge to the top of the Desktop Companion context menu so you can clear characters out of your workspace without digging through submenus.
- Enlarge body text, header buttons, and icons in Desktop Companion objective details for clearer reading and easier clicking.

#### Fixed
- Fix Desktop Companion objective detail header clicks, completed-objective scrolling, and opening an objective's commander conversation in Fleet Console.
- The Fleet Browser control bar no longer covers the annotation toolbar's attach and close buttons.
- Show immediate progress feedback and ignore duplicate clicks when navigating back or forward in Fleet Browser so slow page loads do not skip an extra page.

### fleet-mobile

#### Added
- Show a continue-from-Console banner with the Commodore name and objective title on iOS and Android when an objective is sent to your phone, keeping your current screen until you tap to open it.

## [1.358.0] - 2026-12-19

### fleet-console

#### Added
- Watch and enlarge the agent's Chrome tab in the Desktop Console while you browse other tabs. Update the Fleet Chrome extension to 0.1.2 or later to use live previews.
- Set `prefers-reduced-motion` per tab or space with Fleet Browser `resize_window` while keeping existing size and color scheme settings.
- Commanders can correct the roster brief of a member they added while keeping the member's assignments and model settings.

#### Changed
- Find archived Objectives by Commodore or expiry and restore them directly from the list. Permanent deletion is now under More actions.
- Flow highlights search matches on cards and shows a short excerpt when the match is hidden.
- The new objective dialog shows what you are asking the Commodore to do before you send the message.
- Show TaskForce member status, new-reply jumps, and an active replacement inside the message box, which stays compact when there is nothing to show.
- Clicking the right-rail Browser icon in the Web Console now opens a clear guide for entering Fleet Desktop, starting with switching to or launching an installed Fleet Console app and linking directly to the latest Desktop release.

### fleet-desktop

#### Changed
- Unify Desktop Companion 1:1 Commodore chat onto the same shared Console conversation screen, removing Companion-only top status text and the recent-update strip.

#### Fixed
- Restore message send-bubble flight animations in Desktop Companion and fix unclickable top buttons in objective details so pressing Back returns directly to that Commodore's Companion chat.
- Keep coordinate clicks accurate on scaled Fleet Browser tabs during screen recording.

#### Removed
- Desktop companions no longer move aside when the cursor passes nearby. The option has been removed from the companion and tray menus.

## [1.357.0] - 2026-12-19

### fleet-console

#### Added
- Support incremental change observation in Fleet Browser so agents can detect updates on large pages without re-reading the entire page.
- See typing activity, cursors and clicks from other devices viewing the same Commodore or taskforce conversation in Console or Companion.
- Review and reuse matching answers from the same objective, then edit your draft in Companion or Console before sending.
- See consultation and adjustment counts and the latest decision on Flow cards, then open the decision history or goal chat in one click.
- See another device's cursor and clicks on Flow cards and in matching sections of an objective opened from Flow, a Commodore or Commander chat, or The World.
- Commodores can share lessons from past objectives with a Commander. Open the Flow card to see which retrospective entries were shared.
- See connected and away devices as circular icons beside the sidebar emblem, and click them or the Fleet menu to view live activity details.
- You can hide 3D Commander avatars in the left sidebar under Settings > Appearance.
- Commodores can save standing instructions and recurring answers for Commanders to use automatically on new objectives in the same workspace.
- Follow TaskForce replies back to the original question and collapse replies to a request you replaced.
- See how many replies arrived while you were away and jump to the first unread reply.
- Check when the topic changed and who is still reviewing a request in the conversation.
- Jump directly from any Console objective title to that objective's quest details in The World via The World glyph, and return to the same objective through Open in Console.
- Show connected devices' activity, shared cursors, and clicks on visible signposts and labels in The World and its mailbox.

#### Changed
- Separate creating a TaskForce room from asking the first question, so creating a room no longer wakes Commodores until you choose to ask selected members or everyone right away.
- Objective flow cards no longer appear in Commodore chat. You can still review each objective's progress in its details panel.

#### Fixed
- Prevent Fleet Browser from clicking the wrong table or list row when page content shifts between observation and action.
- Resuming a TaskForce at its turn limit now wakes the last mentioned Commodore once, without another mention.

#### Removed
- Agents can no longer file Computer Use feedback tickets. Existing tickets are preserved.

### fleet-desktop

#### Added
- See collaborator cursors and click highlights on shared remote Fleet Browser tabs while keeping sensitive inputs, dialogs, and page transitions hidden.
- Turn on **Always show Commodore names** from a Companion's right-click menu to keep every Commodore's name visible without hovering, while hovering still reveals full details and waiting actions.
- Hover over a Companion to see what needs your input, then open the question or review and continue in Console.
- Right-click a Companion character to place a taskforce roundtable on your desktop. Hover to preview the latest message or click to continue the conversation.
- Continue a Companion draft, including mentions, in the same Commodore or objective conversation in Console. Choose whether to append it when a draft already exists.
- Open the objective that needs your input above the chat box. Otherwise, see the most recently updated open objective or the last completed one.
- Switch to a waiting Commodore from the avatar dot or open their Console directly from the desktop character menu.
- Connect Chrome from Settings > Browser on macOS and Windows so agents can work in your signed-in tabs alongside Fleet Browser. Enable developer mode in Chrome and load the extension folder prepared by Fleet.

#### Changed
- Check context from the Commodore's name, see the question count on hover, and switch between requests in a small Companion window.
- Keep the side menu available while reviewing approvals and press Esc to collapse the list first.
- See Mongles use props as they work and Quakers move their wings to match each task in Companion and The World.

#### Fixed
- Keep Fleet Browser captures working while the Console window is hidden in Desktop Companion mode without showing the window or stealing focus.
- Keep the WSL Console update connection open when Windows briefly fails to list distributions.

### fleet-mobile

#### Added
- Open the Console drawer on iOS and Android to see how many devices are connected and view each device's online or away status.

#### Changed
- Align the iOS and Android apps with Fleet Console's light and dark surfaces, semantic status colors, and chat bubbles, while distinguishing review and question items across Home, Attention, Flow, and global search.

## [1.356.0] - 2026-12-19

### fleet-console

#### Added
- Use @ to reference Fleet Browser, Fleet Computer, or an open Fleet Browser tab in a message.
- Manage Claude Code, Codex CLI, and Antigravity CLI versions in a dedicated CLI runtimes tab under Models, with on-demand install and update controls on macOS and Windows.
- Click or activate an already-selected Commander row in the left sidebar again to open its chat screen directly while keeping the first click on the Objective panel.

#### Changed
- Find Commanders under their Commodores in the @ menu, or type a few letters in order to search the full list.
- Flow now shows the four most recently completed goals first. Expand the list to see older goals or search across all of them.
- Computer Use is now on by default for Consoles managed by Fleet Desktop on macOS or Windows, with saved choices preserved. Manage it and remote window previews in Settings > Computer Use.
- Compare recommended models and effort levels for Commodores (53+) and Commanders (57+) in Models. Automatic Commander routing uses recommended combinations up to XHIGH and falls back to the usual pool when none qualify.
- Open a district owner's Console routines or settings directly from The World's district inspector (with owner selection on shared districts and focus restoration on close) and jump from Quest Board questions straight to the matching question card in chat.

#### Fixed
- Keep Quest Board urgent question filter counts matched to the rendered cards and block running paused routines immediately from The World to match Console behavior.

### fleet-desktop

#### Changed
- Windows can open your chosen WSL Console at launch and skip optional updates to this computer's Console. You can update WSL directly from the notice or restart it after a failed installation.

### fleet-mobile

#### Added
- Open workspace file links directly from Commodore and task force replies on iOS and Android, jumping to the referenced line and column while keeping each speaker's workspace scope and showing clear errors when a file cannot be opened.

## [1.355.0] - 2026-12-19

### fleet-console

#### Added
- Fleet Browser now reports active human control scope and write restrictions in tab context and can optionally re-check one public element on the same tab after a non-login handoff returns, keeping public observations separate from your completion response and excluding login, sensitive inputs, changed documents, and ambiguous targets.
- In objective conversations, use @ to reference related objectives and other Commodores, or / to change available settings.
- Open a linked mission from a decision in an objective conversation and return to the same decision.
- Choose Gemini Helium in Antigravity or use Persistent effort on GPT-6.3-Astra for long-running tasks.
- Show a one-click return cue for your previous browser tab (or chat-only layout) after handling another commodore's browser request, without switching tabs automatically and hiding when you navigate away or close the target tab.
- Open images and Fleet recordings directly from thumbnails in Commodore and Objective detail replies.

#### Changed
- Return browser handoff requests from the Approvals panel as completed or incomplete, matching the browser and chat controls.
- Show tab numbers for same-title tabs in browser approval subtitles and hide duplicate sidebar countdowns while the Approvals panel is open.
- Flow puts your questions and decisions first in the review inbox and offers the same register-only and start-now choices wherever you add an objective.
- Collapse overlapping live browser tab previews into a compact status indicator beside the right-rail Browser icon while keeping manual expand and handoff intervention cues intact.
- The World's approval queue, floating card, quest board, and morning standup now include Fleet Browser handoffs using the same Console approval cards, and the HUD approval chip shows remaining time with an urgent warning when a deadline is about to expire.
- Open Console's objective detail panel directly at the matching review, mission, evidence, or follow-up section from The World's Quest Board, Trophy Hall, and completed Mailbox items, restoring The World and focus when closed.
- Continue a TaskForce directly at The World's Roundtable from the Console header, keep Console selection synced with explicitly opened Roundtables without proximity-only switching, and display paused discussions consistently across Roundtable views.
- Codex now defaults to GPT-6.3-Astra. Saved GPT-6.2-Astra selections automatically use GPT-6.3-Astra.

#### Fixed
- Flow keeps move requests visible across chat visits, links back to the original message, and keeps the selected card in view beside its details.
- Keep approval action buttons reachable without clipping on compact windows in The World, and improve text and badge contrast in the day and sunset HUD and sunset roundtable header.
- Chat now shows how many items an OpenUI card omitted and lets you read the original text when the whole card fails to display.
- Chat tables keep cells that extend beyond the last column heading.
- Claude skill commands now keep the same plugin name when a marketplace plugin updates.
- Fixed a delay of up to 90 seconds when Commodores mentioned the same group or alternated between individual recipients in a TaskForce.
- Sync Trophy Hall follow-ups in The World with Console objective details, sharing live creation, failure, and retry status, two-step discard confirmation, accurate target links, and matching tab counts.

#### Removed
- Commander auto memory and subagent settings are gone. Both stay off even if previously enabled.

### fleet-mobile

#### Changed
- Show edge shading and screen-reader hints when OpenUI tables overflow horizontally, and distribute Android table column widths proportionally to fit more columns without unnecessary scrolling.

#### Fixed
- Chat cards keep the full note when its color is set to neutral.

#### Removed
- Removed the Claude Code auto memory switch from Commodore profiles.

## [1.354.0] - 2026-12-18

### fleet-console

#### Added
- Show per-activity working animations and props for promoted Commodore avatars (Tori, Bori, and Dori) across thinking, reading, editing, running, fetching, delegating, speaking, compacting, and background work, including reduced-motion poses.

#### Changed
- Commodores can create other Commodores during routines or after receiving a message from another Commodore, even without a new message from you.

#### Fixed
- You can leave the Commander model unspecified when creating a Commodore even if Opus is off for automatic routing.
- Disconnecting an MCP server now requests token revocation even when the sign-in provider lists its revocation endpoint only in OpenID Connect settings.

#### Removed
- Removed the conversation ledger and its detailed tool call views. Chat messages and team relays remain available.

### fleet-mobile

#### Added
- Open objective results (evidence images, Markdown/text documents, PRs, and Artifacts) and browse, preview, or export shared folder files on iOS and Android, including archived read-only objectives.
- Manage the routing pool directly from Settings > Models on iOS and Android, including adding or removing models, toggling allowed effort levels, choosing speed tiers, and setting provider priority and model order.
- Show per-activity working animations and props for promoted Commodore avatars (Tori, Bori, and Dori) on iOS and Android, matching Console.

#### Removed
- Removed the Commodore Log showing wake reasons, tool calls and turn outcomes on iOS and Android.

## [1.353.1] - 2026-12-18

### fleet-console

#### Fixed
- You can sign in to private MCP servers even when OAuth runs on a different host. Private servers also support HTTP.

### fleet-desktop

#### Fixed
- Automatically switch an open Fleet Browser to the matching commodore space when switching commodores or objectives from Quick Search (Cmd/Ctrl+K).

## [1.353.0] - 2026-12-16

### fleet-console

#### Added
- Sign in once to a supported MCP service in Console and use it across Claude, Codex and agy sessions. Figma still uses Claude sign-in.

#### Changed
- See context usage and an estimated breakdown for Codex and Antigravity across Commodores, Commanders, and members.
- Antigravity Commodores request a conversation summary when context usage reaches 50%.

#### Fixed
- New Codex sessions include the Commodore's additional Theaters as workspace folders. Skills and AGENTS.md from those folders do not load automatically.

## [1.352.0] - 2026-12-16

### fleet-console

#### Fixed
- Codex sessions now run with the same permissions as Claude and agy: Fleet tools are no longer rejected and commands can reach the network.

## [1.351.0] - 2026-12-16

### fleet-cli

#### Breaking Changes
- Use `fleet models` instead of `fleet gateway` to list models. Manage accounts and model choices in Console.

### fleet-console

#### Added
- Sign in to multiple Claude and Codex accounts in Console and switch accounts without changing your terminal login. Sign in again in Console after upgrading.
- Run Codex models directly in Codex CLI with your existing model selections. Install Codex CLI before using these models.

#### Changed
- Switching providers or accounts starts a fresh CLI conversation. The objective board and Fleet conversation history stay available.
- Objective details are easier to scan: each section folds from its title, opens by default according to the objective's status, and remembers your choice per objective, with long briefs and lists shortened until you expand them.
- The objective flow now sits as one line just above the message box in objective details and opens upward when you tap it.
- Claude, agy, and Codex now keep their default instructions, with Fleet instructions added for Commodores. The System instructions switch has been removed.

#### Fixed
- The commodore message box no longer stays disabled with "try again when the goal board is available" after the console restarts or updates; it recovers on its own instead of needing a page reload.

#### Removed
- Removed AI Gateway and the Gemini API provider. Gemini models offered by Antigravity remain available.

### fleet-mobile

#### Added
- View images, Mermaid diagrams, syntax-colored code blocks, and link previews directly in Android and iOS AI replies, and tap images or diagrams to zoom in full screen.
- Open objective links from Commodore, task force, and log messages directly in the app, and expand very large Markdown tables in sections without dropping columns or rows.
- Tap a Commodore's avatar on Android or iOS to explore how memories connect, see their objectives, send a message from the log, or change their name and appearance.
- On Android and iOS, use buttons, checklists and forms in AI replies to send a response or edit it in the message box first.
- Read Markdown tables in AI replies and scroll wide tables sideways to see the last column.
- Review follow-up candidates on an objective and choose which ones to turn into new objectives.
- Attach images in task force chats and in messages to an individual commander or member.
- Choose which Codex account to use for new turns from Settings > Usage on Android and iOS.

#### Changed
- On iOS, primary action buttons in objective details now use the app's neutral contrast styling while keeping red and warning colors for destructive or cautionary actions.
- On mobile, selecting an objective opens its details instead of a Commander chat. Commodore and task force conversations are still available.
- Tap a Commodore's avatar to see their details and open their profile, memory, routines or Theaters. Go back one screen at a time without leaving the conversation.
- Conversations now scroll behind the header and message box. On Android, the archived items row no longer takes up space below the message box.
- On iOS, 3D avatars appear sooner when you first open the Commodore list after installation.
- On Android and iOS, more of each conversation fits on screen. The Clear history button no longer takes up a row above the message box in Commodore chats.

#### Fixed
- On Android, returning from the photo picker keeps your draft in view without showing the Commodore list loading screen. On Android 12 and later, the launch screen also follows your saved appearance.
- The Android app icon and splash screen now show the Fleet flag, as does the first connection screen on Android and iOS.
- On Android, scroll through long settings and model lists, objectives, archives and search results without the screen blocking swipes.
- Android conversations and the message box now follow your in-app light or dark mode instead of the device theme.
- On Android, a message no longer shows as undelivered after successful redelivery.
- On iOS, you can open earlier messages even when a new message arrives while the conversation is loading.

## [1.350.0] - 2026-12-15

### fleet-console

#### Added
- Show each commander's own objective detail as a single-page right panel, open by default, when viewing a commander session chat.

#### Changed
- Commodore 1:1 and Taskforce reply goal links now consistently display the board action taken on each objective in a single line (such as steered, criteria approved, completed, stopped, consultation answered, or archived), while plain objective mentions continue to show only the title.

## [1.349.0] - 2026-12-14

### fleet-console

#### Added
- Commodore replies now link objectives added, planned, or started in that turn right at the top of the message, clearly distinguishing whether each objective was only added or actually started.

#### Changed
- Clicking outside objective details now collapses the open objective conversation drawer without blocking the clicked action or clearing your draft.
- Redesigned the Usage limits panel into a calmer single-surface layout so usage percentages, reset timers, and early-exhaustion warnings read first without repetitive labels or distracting sign-out buttons.
- Unified Computer Use and Browser Use live previews into a frameless top-right stack with a hover summary bar, drag-to-flip switching, and an expanded view that keeps the conversation and composer clear.
- Open composer and chat image attachments in the unified media viewer, keeping annotation editing available only for unsent composer attachments.

#### Removed
- Remove the mission graph dock from Commander chat so conversations fill the full chat area, while keeping mission overview on not-started and archived objectives.

### fleet-desktop

#### Fixed
- Keep the full-screen media viewer header clear of macOS window controls on the left and Windows caption buttons on the right so both remain clickable.

### fleet-mobile

#### Changed
- Unified the mobile two-pane layout across tablets and unfolded foldables based on available screen space, keeping a consistent navigation rail, top console switcher, and fixed bottom tabs across Home, Chat, and More while preserving conversation drafts and scroll position when switching back to single-pane phone view.

## [1.348.0] - 2026-12-14

### fleet-console

#### Changed
- Check the version and update a local or remote Console from its management panel. Restart confirmation, progress and failures identify the affected Console.
- Improved mobile typing, tap feedback, drawer, bottom sheet, and conversation switching responsiveness while keeping the existing design and motion.

#### Fixed
- Fixed sent message bubbles appearing at mismatched positions on mobile across Commodore, Commander, and Taskforce conversations during keyboard open/close, multiline, and consecutive sends.

### fleet-desktop

#### Changed
- You can now close a Companion chat by clicking the desktop or another app.

#### Fixed
- Update a Desktop-managed Console, including WSL, without restarting the app or other Consoles. Older managed WSL installations may need one local update on the managing Windows Desktop first.

### fleet-mobile

#### Changed
- Reduced redundant WebView resize, native bridge, and layout overhead during keyboard transitions and sheet switches on Android.

## [1.347.0] - 2026-12-14

### fleet-console

#### Changed
- Open evidence and shared folder images directly in the media viewer by clicking either the row thumbnail or the expanded preview, matching the briefing zoom-in interaction instead of showing a separate viewer button below images.
- Redesigned the Add Theater modal with a single seamless folder list, on-demand inline path entry, and clearer confirmation hierarchy.
- Select an objective tag in a Commodore or Taskforce reply to open the objective details instead of the Commander chat.
- Objective details now move consultations, replies, decisions, and objective-scoped conversation into a bottom expandable drawer above the composer, with expandable decision rationales and a decisions-only filter.

### fleet-mobile

#### Changed
- Unify mobile Commander and Taskforce chat headers with a centered portrait avatar and floating name chip matching the Commodore header, keeping relay takeover, info/member sheets, and context rail actions accessible.
- Center the Commodore working chip above the message box while scrolling up through earlier messages on mobile, and return it smoothly to the left at the bottom of the conversation.
- Mobile objective detail now uses a frosted glass header, sticky text tabs with a sliding underline, continuous cardless sections across Goal, Members, and Info, smooth briefing expand/collapse, and image thumbnails in evidence and shared folder lists.

## [1.346.0] - 2026-12-13

### fleet-console

#### Added
- Fleet Browser network inspection now reports request duration, bounded diagnostic headers and request summaries with credentials redacted, and opt-in lookup of failed requests from the immediately preceding navigation within the tab and space boundary.

#### Changed
- Render objective links in chat replies with the same inline link style and target icon as file and URL links, opening the referenced objective on click.
- Unified the `@` and `/` composer experience across Commodore, Objective Commander, and TaskForce chats with full-width popovers, sticky section headers, nested `/` settings menus, keyboard auto-scroll, and inline colored references for installed plugins and conversations.
- Flow is now available to everyone. Track every Commodore's objectives from the sidebar, mobile home, shortcut, or command palette without first turning on an experiment.
- Expand selected evidence and shared folder files directly in place inside the objective detail list instead of pinning previews at the top of the section.
- Unified Commander and member model selection in Objective details with the shared model picker used by Commodore settings, removing the legacy cascading submenu while preserving per-member scope and idle/working switch timing.
- Aligned Commander and member row hover highlights in Objective details with the rounded corners of success criteria rows.
- Redesign OpenUI visual blocks in chat to blend seamlessly with conversation text, with cleaner tables, calmer status cues, smoother tab and collapsible transitions, and balanced dark and light readability.
- Selecting an objective from the sidebar or Flow now opens a unified detail panel beside your Commodore conversation or live board instead of separate goal, member, and evidence popups.
- Chat file previews, objective evidence, shared files, and brief attachments now share one full-screen media viewer with next/previous navigation for multi-item sets.
- Antigravity usage meters now show burn-pace warnings, elapsed markers, projected exhaustion, and stale cache notices consistently with Claude and Codex while keeping `agy` CLI usage reads.
- Fleet Browser now protects another agent's active tab from accidental edits, closures, and space-wide resizes, and scopes non-login handoffs to the requested tab so unrelated tabs keep running while manual control and login handoffs retain full-space protection.

#### Fixed
- Antigravity models such as Neon can now launch Commanders and appear in the model list when only `agy` is installed, without requiring the Claude Code CLI, while unavailable runtimes report their own missing CLI.
- Prevent agents from overwriting values you edited after returning browser control by requiring fresh page observation, and stop in-flight waits immediately when you take manual control.

### fleet-desktop

#### Added
- On macOS and Windows, agents can share short animated WebP clips of Fleet Browser tabs and permitted app windows to show how an interaction works.

#### Fixed
- Keep remaining agents' names and progress visible in Fleet Browser when another agent finishes a quick action, and avoid showing the active control border on a tab you are viewing while an agent operates a different tab by distinguishing it in the bottom status chip.
- On Windows, clicking a Commodore in Desktop Companion now opens the chat on the first click, even after closing it.

### fleet-mobile

#### Changed
- Show per-account Codex usage inside the mobile Usage card (identity, plan, active status, quota limits, reset times, and credits) for read-only comparison.
- Mobile Flow now uses a cleaner continuous objective list with avatar-based Commodore filters, an animated tab underline, thin progress bars, and smooth directional transitions across tab, filter, and progress updates.

## [1.345.0] - 2026-12-13

### fleet-console

#### Added
- During morning standup in The World, select a Mongle in the plaza or on the list to have them step forward and face you.
- Check where links lead in Commander, Commodore, and Taskforce chats, preview images and text in Fleet, or copy the file path. On your local Desktop, supported documents open in their default app.
- When Computer Use cannot send a background click, agents can bring the window forward, check the target again and click without moving your pointer.
- Send a shared instruction during The World morning standup to all or selected commodores in their existing conversations after reviewing recipients and message content.

#### Changed
- Taskforce messages now show related objectives at the top with the same sequential entrance animation as 1:1 Commodore chats, and clicking any related objective title in either chat opens its Commander conversation directly.
- Commodore replies after archiving one or more objectives now list those archived objectives at the top of the message with clickable links to their archived details instead of showing a separate tidy card.
- Keep the Commodore working chip visible centered above the message box when scrolling up through earlier messages, returning it to the left at the bottom of the conversation.
- The Objectives board is now called Flow and has a new icon with two connected squares.
- Scan Flow columns on a cleaner open canvas that highlights your pending decisions separately from general review, summarizes active filters and search queries outside the popover, and keeps narrow-width headers and card menus unobstructed.
- Show provider icons with indented rows in the Commodore and Commander model selectors so same-name models across providers stay easy to tell apart without shifting names on selection.
- Search the routing pool and model catalog together, filter by provider or pool status, and drag models into the pool from the adjacent list.
- Keep Plaza Morning Standup active while chatting with a Commodore, with a compact bottom bar to switch Commodores and return to your current standup place.
- Morning standup in The World now shows progress even when no decisions are pending. You can defer individual items and see what you handled or left for later.
- Size the docked right-hand objectives panel smoothly to its visible content while keeping its top edge and width fixed, switching to internal scrolling at the viewport limit and keeping live updates steady while reading or typing.
- Find plugins by component type and marketplace in one filter, then browse a marketplace's plugins directly from its listing.
- Redesigned the Settings popup into a cleaner single-surface layout with item-level global search that jumps directly to matching controls and an in-place light/dark switcher that preserves your current section and scroll position.
- Unify floating multi-avatar headers across Commodore, Commander, and TaskForce conversations with a scrollable participant roster, consolidate multi-participant context windows into a single right-rail entry, and remove resting card borders on the right rail so it blends into the canvas.
- Unified Claude and Antigravity signed-in account rows in Models > Providers with the Codex account row layout, including Antigravity account email display.
- What's new keeps the version and product tabs in view as you scroll through release notes.

### fleet-desktop

#### Added
- Double-click the Fleet Browser divider or press Enter while it has focus to widen the browser temporarily. Repeat to restore the previous width.

#### Changed
- Smoothly animate the docked Fleet Browser panel open and closed in sync with the adjacent conversation area, matching the objective panel's spring motion.
- Collapsed Fleet Browser tabs can show letters from their titles in place of repeated globe icons to help you tell them apart.

#### Fixed
- Dropdowns in Fleet Desktop no longer show a misaligned second border.

### fleet-mobile

#### Changed
- Keep the bottom navigation bar fixed while smoothly sliding between primary tabs by tapping or swiping horizontally, and add directional transitions across detail screens, settings, bottom sheets, popups, and a finger-following navigation drawer.

## [1.344.0] - 2026-12-12

### fleet-console

#### Added
- Fleet Browser can target a table row by several cell values and report only the fields that changed after an action.
- Agents can request form errors by field and omit repeated tab lists from browser batches.
- Fleet Browser can bring a requested form field into view and tell the agent whether it changed when you return control, without sending the field value.
- Expand Codex to manage multiple ChatGPT accounts and compare their usage in the sidebar. The account you choose applies across Console starting with the next turn.
- See which objectives a Commodore update covers right inside the reply, even when several updates arrive together.
- Sign in to Claude Code and Antigravity from Usage limits or Models > Providers. Confirming sign-out signs you out of the CLI too, and Claude Code may also remove saved MCP logins and plugin secrets.

#### Changed
- Village buildings in The World now have more distinct silhouettes at each tier, with layered roof tiles, timber framing, and recessed windows.
- In desktop chats, select the Commodore avatar to inspect context usage and token details. Right-side popovers in Commodore, Commander, and Task Force chats now expand from the card you select.
- Give village landmarks and everyday objects in The World more detail up close, from the stonework on the plaza well to the brass trim on the mailbox.
- Compare model recommendations and choose effort and speed inline, with separate controls for the routing pool and each role.
- See how much of each limit you have left and when it resets, separately from the last refresh time.
- Give all 18 Mongles and the Admiral in The World softer shading and finer detail on hats, clothing, and props.
- Forests in The World have more varied tree silhouettes, with more distinct bark, blossoms, and mossy rocks up close.
- Smoothly morph the Commodore network map from its toggle control and node details from their selected nodes in both directions, respecting reduced-motion settings.
- Open and close the Commodore Objectives panel with smooth, coordinated motion alongside the conversation, composer, and sidebar, even when reversed mid-transition.
- Keep the Commodore Objectives panel's open state, width, section collapse, and filter consistent when switching Commodores, returning to the view, or reloading the Console.
- On the Models page, drag a model into the routing pool at the priority you want. Hover over a point in the intelligence chart to see the model, effort, score, and whether that effort is enabled.
- A small animated indicator now shows what a Commodore is doing or how many TaskForce members are considering a reply. It keeps moving even with reduced motion enabled.
- Sending a message now moves it smoothly from the composer into the conversation and brings the latest message into view, even when you were reading earlier messages.
- The Commodore's 3D map now distinguishes the core from its branches and makes connections easier to follow as you rotate the map.
- The World now shows softer shifts in light from day to night, rain that follows the wind, and more distinct snowdrifts and Christmas decorations.
- Objective board cards now show which decision is yours. Open it from the reason, Quick Instructions, or the card details without sending a request to finish the objective.
- Open the Commodore chat from an objective card's send confirmation to jump straight to the instruction you sent.
- Sign in or reconnect under Models > Provider connections. The usage popover now takes you there without starting sign-in.
- During the same session, resume a Quick send draft on its Command Board card or continue writing in the card's empty detail composer.

#### Fixed
- The objective board keeps card details visible while sending instructions and distinguishes a sent move request from an actual change of status.
- Automatic model assignment now considers Antigravity usage limits and lets an Antigravity Commodore make routing decisions with its own model instead of switching to Claude.
- Open the question you selected on the Objectives board directly in the Commodore conversation. Returning takes you back to that question or, if answered, to the next pending item.

#### Removed
- Model Gateway no longer offers xAI models, sign-in, or quota tracking. Grok Build still works with other supported models.
- Muse Code is no longer offered as a Model Gateway provider; its models, sign-in, and quota indicators have been removed without migrating or deleting existing files on disk.

### fleet-desktop

#### Changed
- Desktop Companions now show softer tufts of fluff and more detail on their hats and accessories.

#### Fixed
- The Open sign-in page button now opens your default browser for all supported providers.

### fleet-mobile

#### Added
- On a supported Android foldable, see your Commodores alongside the conversation on the unfolded screen and keep chatting on the cover when you fold it.

#### Changed
- With the objectives board enabled, tap All objectives next to the Commodores heading on Home to see status counts on the board instead of a separate Home card.

## [1.343.0] - 2026-12-12

### fleet-console

#### Added
- Add GPT-6.3-Astra (`gpt-6.3-astra`) to the Codex models with reasoning efforts through Max. GPT-6.2-Astra remains available.

## [1.342.0] - 2026-12-11

### fleet-cli

#### Removed
- OpenCode Go sign-in and status entries have been removed from `fleet gateway`; provider API key sign-in now offers Gemini and Anthropic.

### fleet-console

#### Changed
- Antigravity usage limits now refresh on their own every 15 minutes while Console is running, and the Refresh button still checks right away.
- Antigravity sessions and Antigravity usage now need agy 1.5.28 or later.
- Redesign desktop Commodore and Commander chat headers with larger standalone avatars resting above a clean name pill, showing the Commander and all objective members with hover or focus name labels over the objective title alone, and move the Commodore clear-conversation and chat-width controls into the main desktop composer.
- Apply installed plugins across all Commodores from one global list while keeping per-plugin commander and member toggles. Existing per-Commodore selections migrate automatically on startup without bypassing plugin trust or authentication checks.
- Streamline the Plugins screen by removing per-Commodore scope controls and separate marketplace management buttons in favor of a two-tab Plugins and Marketplaces flow with direct return to filtered browsing.
- Group Commodore goals panel entries into active goals followed by independently collapsible Not started and Completed sections.
- Add a rounded Goals tab and horizontal divider in the top bar above the Commodore goals panel without reducing panel height, and allow widening the panel further on wide desktop windows.
- Improve the Commodore goals panel with expand chevrons, one-click goal opening, an explicit close button, active filter chips, clearer main-chat composer wording, and pre-start or review context summaries.
- Refine goals panel readability across themes and narrower desktop windows by separating light-theme card layers, tightening nested consultation cards, and adjusting default panel width smoothly.
- Unify active right-rail card highlights in Commodore and Commander chats around each conversation avatar's signature color with accessible light and dark theme contrast, and move the Network card directly above Goals without a divider.
- Place the conversation scrollbar on the right side of the card rail across desktop chats and The World drawer while keeping the rail at full height.

#### Fixed
- Antigravity usage no longer fails as a whole when agy leaves out one limit's remaining amount; that limit shows as unknown and the others still appear.
- Fix a duplicate rectangular focus highlight when clicking goal rows, misaligned progress rings across read and unread rows, unread dots appearing on newly created goals, and clipped bottom updates when expanding a goal timeline.

#### Removed
- OpenCode Go is no longer offered as a Model Gateway provider; its models, API key sign-in, and usage quota card have been removed without migrating or deleting existing files on disk.

### fleet-mobile

#### Changed
- Center the Commodore chat header around the avatar and name pill with the network shortcut on the right, add a Network row in Commodore details that returns directly to chat, and show relay conversations in a chip above the message thread.
- Group in-progress, awaiting-reply, and not-started objectives above a completed divider in the mobile Commanders sheet and Commodore sessions list, with finished objectives ordered most recently completed first.

#### Fixed
- Remove the extra blank space above the composer in mobile Commodore conversations and keep the shallow bottom fade steady while scrolling, replying, or reviewing decisions.

## [1.341.1] - 2026-12-11

### fleet-console

#### Changed
- Remove the chat width lock in desktop Commodore conversations so you can keep your saved width and switch between Default (wide) and Narrow even while commander sessions are running.

#### Fixed
- Keep the right card rail at full height and clear of the message composer when expanding decision requests across wide, narrow, Objective panel, and The World drawer conversations.

## [1.341.0] - 2026-12-10

### fleet-console

#### Changed
- Separate the Commodore goals panel beside the chat and context rail with a resizable divider, a unified white light-theme surface, typography matching main Commodore chat, and cleaner response cards without left accent bars.
- Keep Commodore replies and decision requests in main chat while showing per-goal consultations and board activity in the Goals panel, with distinct Commander and Commodore avatars.
- Restore centered sender and recipient chips for Commodore-to-Commodore messages in Commodore chat, opening the relay conversation view on click.

#### Fixed
- Keep Fleet Console tabs and The World responsive when three or more Console tabs are open at once in a browser.
- Fix desktop window drag areas and Windows caption controls blocking or overlapping clicks in the goals panel search field.
- Render OpenUI blocks inside Goals panel consultation entries instead of showing raw code.

## [1.340.0] - 2026-12-10

### fleet-console

#### Added
- Instruct a Command Board card's Commodore right from the card with Quick send: send a ready-made preset in one click or type a short message, and stay on the board.
- Add a dedicated right-hand goals panel in desktop Commodore conversations that separates automated progress updates and goal-scoped replies from the main human conversation while keeping decision-needed alerts in main chat.
- Commodores in The World now wear Santa hats during snowy weather and return to their usual hats or default appearance when the snow clears.
- Decorate The World's central plaza, commodore villages, and streetlamps with snow-only Christmas trees, glowing night string lights, door wreaths, snowmen, and gift boxes.

#### Changed
- Command Board objective cards now open in a centered two-column modal with smooth open and close animations, checklist progress bars, and an always-visible Commodore composer at the top of the activity column.
- Size Commodore and Taskforce AI reply bubbles to their content and allow longer replies to fill more of the chat column, while keeping the scrollbar at the right edge and moving the right edge rail alongside the centered chat column across all chat width modes.
- Refresh the Command Board surface and card front layout with clearer title hierarchy, compact metadata badges, always-readable Commodore labels, non-overlapping hover quick actions, and smooth motion across card hover, drag-and-drop, column counts, menus, archive, decision packets, and toasts.
- Simplify conversation width to Default (wide) and Narrow, automatically holding Narrow while commander sessions are running without overwriting your saved width preference.
- Always show usage percentages beside connected provider quota rings in the right context rail, and let you drag rings to reorder providers.
- Blanket The World's dirt paths, grass tufts, flowerbeds, and distant hills in snow during snowy weather, and freeze the brook with ice-fishing holes while hiding ducks and lily pads until thawed.
- Redesigned the Add Console dialog with a path picker when local managed consoles are available, a multi-line access link input that preserves your draft across accidental closes, and clearer cause-specific error messages.
- Always keep the context rail visible across Console, Mobile, and The World drawers without toggle or collapse buttons.
- Sweep all Commodore memories across every branch during consolidation without branch protection exclusions, deleting obsolete entries and merging duplicates directly without keeping archive snapshots.
- Promoted Commodore avatars (Tori, Bori, Dori) once again shape how a Commodore replies, and switching to or from a promoted avatar applies in a fresh session starting on the next turn.
- A Commodore's description is now loaded directly into its session prompt, and editing the description applies in a fresh session starting on the next turn.

#### Fixed
- Kept the browser preview card's status pill visible while the card is open so it no longer flickers between agent actions.
- Match decision-request and action strips above the composer to the white composer surface in the light theme, and remove redundant header, wait-time, and routing boilerplate from expanded decision cards.
- Fix Commodore memory consolidation failing on Antigravity models and rejecting valid JSON responses, and record redacted failure details in consolidation logs.
- Non-promoted Commodores once again reply in a warm, friendly tone (polite haeyoche in Korean).
- Pressing `Shift+Enter` in The World chat input now inserts a line break instead of sending immediately, and multiline messages stay broken into lines in the chat history.

### fleet-desktop

#### Changed
- Show the active console in the app menu header and emblem badge, and add menu actions to manage the current console, return to this computer, or add a console or WSL console directly.
- Redesigned the managed console details dialog with inline confirmation, live progress with elapsed time, build-tool prechecks with command copy, and unified status across the dialog, sidebar, and restart banner.
- Redesigned the Windows WSL console addition flow with step progress, distribution list refresh, WSL 1 and root user notices, and the option to start a newly registered WSL console from the same dialog.

### fleet-mobile

#### Fixed
- Keep scrolled lists, chat messages, and settings items from showing through behind the bottom tabs, message composer bar, search bar, and Android navigation bar across light and dark themes.

## [1.339.0] - 2026-12-10

### fleet-console

#### Added
- Add Decision Packet continuous review mode in the Command Board review inbox, bundling hand-off reasons, mission/criteria/evidence summaries, retrospective and consultation context, inline approval and follow-up actions, and open Commodore question links with automatic advance to the next waiting item.

#### Changed
- Keep Objectives board filters, search, collapsed lanes, selected card, and scroll position when jumping into a conversation, and return in one click with a top return chip or open the Commodore chat directly from a card detail sheet.
- Give objective titles more horizontal room in the sidebar by shortening due dates to month/day and not reserving empty hover-action space while idle.
- You can now move objectives across columns on the objectives board via swimlane drag, the card "Move status" menu, or keyboard shortcuts, with target confirmation, live pending status, and an in-place decision screen before routing cards waiting on your turn.
- Opening a Command Board card now displays a unified single-layer detail sheet with brief, criteria, missions, members, consultations and decisions, evidence and shared files, retrospective, and follow-ups, letting you approve criteria or adopt follow-ups in place.
- Promoted Commodore avatars (Tori, Bori, Dori) now set only a Commodore's look; how it talks in replies comes from its description instead.
- Jump straight to a referenced mission or its sealed evidence from criteria evidence and decision cards in an objective's details.
- Open the mission graph dock in horizontal layout by default when no direction is saved, laying unplaced missions horizontally and focusing a mission on click while keeping the vertical/horizontal toggle.
- Show the full preflight overview on not-started objectives, including briefing, due date, full criteria, member roster with launch settings, mission flow, and a link back to the Objectives board.
- Desktop conversations move the Commodore model, Commander model, and Theater settings and the per-provider quota rings out of the row above the input into the right-hand rail, with the settings as compact icons and the quota rings listed below the last rail card.
- Pending decisions and Objective review actions now sit on the input as one piece across the conversation width, push the conversation up when opened, and scroll on their own.
- Unified the floating Browser and Computer Use preview cards with a calmer minimal layout, subtler status pills shown only when needed, and a resize handle placed on the inner open-space corner.
- Unify attention badges across the sidebar Objectives row, board dock, and review inbox, and surface open Commodore questions with direct chat links and column labels in the inbox.
- Streamlined The World HUD, tools menu, tactical map, and Starlight Flight overlays while keeping active work indicators, minimap, and the bottom-left chat bar intact.
- Streamlined The World's large modals by removing duplicate summary chrome, unifying Routine Control under the Tools menu, showing the active tab title for Memory Archive, and reducing plaza nametag clutter during Morning Standup.
- Moving to a Taskforce roundtable in The World now reuses the same parabolic jump animation and post-landing drawer timing as Commodore navigation.
- Pending approvals in the sidebar's Approvals entry now show in the same yellow attention color as The World, so requests waiting on you stand out from ongoing work.
- Collapse disconnected providers by default in the quota popover, and move provider disconnect and sign-out controls to Models > Provider Connections.
- Hide repetitive unrated placeholders in the Commodore model picker, and keep recommended effort labels readable in World sunset and night drawers when the Console uses the light theme.
- Focus the message composer automatically when opening or switching to a Commodore, Commander, or Taskforce drawer in The World so you can start typing immediately.

#### Fixed
- Opening "View all in Objectives" from the Commodore right rail no longer overwrites the board with a single-Commodore filter, and opening a not-yet-started objective no longer highlights the Commodore header as selected while restoring the Commodore switcher chip.
- Incomplete objective details now visibly show section labels for Retrospective, Follow-up Objectives, and Previous Rounds, and let you select and adopt follow-up candidates directly while waiting on your turn.
- The evidence window now shows a mission's full completion record timeline instead of only the latest summary, and avoids covering the close button of an open objective detail modal behind it.
- Recording or updating a decision from a mission consultation now automatically links the decision to that mission when it still exists.
- Prevented 3D village signs, tactical map panels, and Starlight Flight landmark pins from clipping under the sidebar or overlapping HUD controls on narrower windows.
- In Cmd+K quick navigation, a Commodore row now says Working while one of its Commanders is working, instead of Waiting; idle Commodore rows no longer show a status.
- The objectives board now fits all four columns without clipping at standard desktop widths, aligns swimlane headers with their columns, and keeps card titles, briefing icons, and quick actions clear on hover and keyboard navigation.
- While a decision is waiting in a Commodore conversation, scrolling up to read earlier replies keeps the decision line in view, and replies no longer slide under the open decision details.
- Shorten the expanded decision bar on desktop to a compact pager and collapse control, and show a bottom fade while more content scrolls below so multi-question options are no longer visually cut off by a repeated title bar.
- The objectives board now scrolls within each column, so objectives beyond the window height no longer get cut off and stay unreachable.
- Usage limits no longer show a burn-pace warning caption when a window is warned only for high usage rather than fast burn pace.
- Objectives the board shows as In progress no longer appear as Idle in the sidebar while their commander rests between turns; their status chip now reads Active, matching the board.
- TaskForce previews in the sidebar and phone conversation list now show plain text instead of raw Markdown symbols such as backticks.
- Unified The World's color signals so pending approvals use one consistent yellow channel across the sidebar, HUD, drawers, and War Room, made daytime HUD hover feedback and chat bubbles easier to read, and aligned drawer popovers and modal tabs with the glass surface hierarchy.

### fleet-mobile

#### Fixed
- Keep the bottom tabs visible after you close the keyboard in Commodore and commander chats.
- Make the + and send buttons work on the first tap while the keyboard is open, instead of only closing the keyboard.
- The Usage screen now fits the phone width, so usage percentages, the last-updated time, and the Refresh arrow are no longer cut off at the right edge.
- Show what the Commodore is doing in the progress pill above the message box again, instead of an empty bubble with only its avatar.

## [1.338.0] - 2026-12-10

### fleet-console

#### Changed
- The web Console keeps its desktop layout when the browser window is narrow.
- A waiting decision in a Commodore conversation now sits in the middle of the row above the input instead of taking a line of its own, and its details open attached to it.

#### Fixed
- Usage rings above a Commodore conversation's input stay visible while a decision is waiting for you.

### fleet-mobile

#### Changed
- Move between a Commodore, its Theaters, and its Objectives from a new mobile home and navigation drawer. Conversations, search, and grouped settings keep their controls within reach.

## [1.337.0] - 2026-12-09

### fleet-console

#### Added
- Commanders continue once after a temporary model error and notify their Commodore if the retry fails.
- Switch a desktop Commodore chat between Default, Adaptive, and 760 widths from the chat header; each device remembers the choice.

#### Changed
- Commodore chat settings moved to the left of the row above the input and show each role's model when you hover them, the reply progress sits in the middle, and the model picker grows to the available height and highlights recommended models in the list instead of a separate box.
- The World's Commodore and commander chat now opens full-height right beside the sidebar on Mac, Windows, and the browser, keeps the menu and status at the top right, and frames both the Admiral and Commodore cleanly to the right of the drawer even in crowded villages.
- Swap The World's plaza chat to the bottom left beside the sidebar and center the emote and appearance quick bar along with the proximity dock at the bottom center.
- Antigravity sessions and Antigravity usage now need agy 1.5.27 or later; Fleet tools appear to the agent directly, like any other MCP tool, instead of through a separate tool finder.

#### Fixed
- TaskForce chats show the quota rings at the right of the row above the input.
- Antigravity sessions on agy 1.5.27 show the Fleet and MCP tools they call by name again, instead of a generic `call_mcp_tool` step.

#### Removed
- Remove the TaskForce Activity card and The World roundtable's Activity tab; board actions still appear in the TaskForce conversation.

## [1.336.1] - 2026-12-09

### fleet-console

#### Fixed
- Restore vivid status chip and provider colors across day, sunset, and night phases in The World and brighten the daytime glass UI.

#### Removed
- Remove unused joint campaigns, playbooks, and starlight arcs from The World.

## [1.336.0] - 2026-12-08

### fleet-console

#### Changed
- Bring back the Commodore model, commander model, and theater chips (with advanced settings) inside the Commodore chat input on desktop, the same in Companion and The World, and remove the Settings card from the Commodore chat's right rail.
- Open Help and Settings from the Fleet emblem next to search at the top of the sidebar, which replaces the bottom app menu card and shows connection status and update notices.
- Move the quota rings back above the commodore and commander chat input, on the right end of the progress line, and take them out of the sidebar.
- Dock The World's translucent glass sidebar flush to the left edge and unify glass styling across menus, popovers, drawers, and the `Cmd+K` search palette.
- The Models page's routing pool now lists only models from providers you are signed in to, matching what you can actually add.

#### Fixed
- Fade scrolled sidebar items smoothly behind the bottom quota row in The World so they no longer overlap it.
- Show who is working on the left above the chat box again, and stop leaving an empty dark strip above it in Console and The World chat.
- Switching quickly between Commodores no longer leaves stale status checks queued behind newer requests, and closed or deleted objectives, Commodores, and canceled image uploads no longer leave memory behind in long sessions.

#### Removed
- Remove the top-left zone indicator badge in The World HUD.

### fleet-desktop

#### Fixed
- Release remote preview streams, browser surfaces, and connection resources when tabs, connections, or windows close.

#### Removed
- Remove the Attention Queue drawer (`Alt+Shift+A`), Taskforce drawer and overlay unread indicators, and the duplicate header stop button from Desktop Companion chat; handle approvals inline, stop runs from the composer, and use the Console window for Taskforce rooms.

## [1.335.0] - 2026-12-08

### fleet-console

#### Changed
- Open the Fleet Browser from a card at the bottom of the chat's right rail instead of the sidebar; the card lights up while the browser is open and says why when it can't open.
- Play a celebratory cheer reaction in The World when a commodore delivers a completed objective report, using the shared command reaction policy.
- Add a Models page to the left sidebar for managing the routing pool and provider sign-in, and show quota above the app menu instead of in the chat input.
- Move Commodore model, commander model, theater, and advanced settings from the chat input chips to a Settings card in the Commodore chat's right rail, the same in Companion and The World.
- On phones, the chat input no longer shows the quota button, and a Models row on the home list opens the routing pool and provider sign-in.
- Present the Console sidebar as a floating translucent glass sheet over the full-bleed 3D scene in The World, adapting across day, dusk, and night skies while restoring the docked sidebar on exit.

#### Fixed
- Keep `Cmd+K` search navigation inside The World when selecting a Commodore or objective while The World is open.
- Stream live Fleet Browser preview cards in chat clearly without clipping across closed, docked, and detached browser states.

#### Removed
- Remove the `G` quick-jump popover in The World now that the floating sidebar and `Cmd+K` palette handle navigation directly.

### fleet-desktop

#### Added
- Show pending consultation badges in Desktop Companion chat and process queued approvals continuously without reopening the dialog.
- Inspect tool call ledger records and restore archived objectives directly from Desktop Companion chat.

#### Changed
- Reduce crowding and stalling during autonomous roaming with large Desktop Companion groups while keeping characters spaced without overlap and improving small-group interaction on ultrawide displays.

#### Fixed
- Prevent routine cards and multi-item approval prompts from overlapping the composer in compact Desktop Companion chat windows, and restore reliable mouse clicks on the header avatar and pager controls.
- Unload any running The World 3D scene immediately when switching into Desktop Companion on window close, keep sidebar state in sync, eliminate listener leaks when opening and closing chat, detect fullscreen browser windows such as Microsoft Edge on Windows, and preserve Taskforce unread badges while hidden and across restarts.
- Allow opening a new Fleet Browser tab while an agent is driving another tab.

## [1.334.0] - 2026-12-08

### fleet-console

#### Changed
- Accent objective orchestration, commander flow, and mission dock graph outlines, lines, progress indicators, and mission numbers with the owning avatar's color while keeping waiting, warning, and error signals intact.
- Balance warm night lantern pools around plaza landmarks and outer villages, improve daytime snow contrast on joint campaign arcs, softly fade close-up firefly and burst particles near the camera, and dim crowded non-focused nametags in The World.

#### Fixed
- Strip internal markup tags from character speech bubbles, connect the drawer approval badge, and fix joint campaign composition, approval matching, glass UI, tactical map, and quest board issues in The World.

### fleet-desktop

#### Fixed
- Show live Fleet Browser screen share previews for managed WSL consoles as soon as Fleet Desktop connects to them.
- Keep the Fleet Browser tab strip and address bar visible after attaching a browser screenshot to chat.

## [1.333.0] - 2026-12-07

### fleet-console

#### Added
- Support 1-day, 3-day, and custom (1 to 365 days) archive auto-delete retention periods with live deletion impact previews and immediate-deletion confirmation.
- Highlight sidebar commander titles with a purple shimmer while a commander or its member uses Fleet Browser or Computer Use.
- Plan and dispatch multi-commodore joint campaigns and reusable playbooks directly inside The World, with 3D starlight arcs connecting participating villages.
- Review pending approvals and decide them inline during The World's morning standup, and jump directly to each commodore's memory archive.
- Keep The World resident in the background when switching to Console surfaces for instant return, with a sidebar Rest World control to unload it on demand.

#### Changed
- Redesign the Archive settings view with a top auto-delete policy bar, wrapping Commodore filters, cleaner session badges, and a pinned bulk selection bar.
- Unify The World's commodore and objective drawers with the Console conversation flow, context rail, neural atlas, and member ledger, styled with translucent glass that adapts across day, dusk, and night skies.
- Refine The World's fast-travel switcher, tactical map district cards, plaza greenery, snow, drifting clouds, and Trophy Hall rendering performance, and show clearer sidebar state glyphs when switching between Console and World.
- Separated Commodores and commanders with a divider in the `@` mention list and matched commander rows in `@` mentions and `Cmd+K` search to the sidebar's status chip and progress ring format.

#### Fixed
- Fix floating chat `Escape` dismissal, speech-bubble safe zones, profile popover styling, approval filter syncing, and Trophy Hall filter counts in The World.

#### Removed
- Remove the Fleet Browser status line from chat timelines while keeping browser handoff cards when your action is needed.
- Remove the Chat section from Settings along with chat width and auto-fold toggle controls; chat now always uses full panel width and folds earlier turns by default, while keeping the top band to expand or collapse earlier turns manually.

### fleet-desktop

#### Added
- Play brief, silent Desktop Companion character reactions for command events such as completed or held objectives, with a context menu option to toggle them.
- Search messages inline with `Cmd/Ctrl+F` in Desktop Companion chat, manage objective titles, archives, hand-offs, criteria notes, and follow-ups, and copy or load large shared files in chunks.

#### Changed
- Unify Desktop Companion chat with the shared Console conversation layout, right-side context rail, and header profile popover across Commodore, Objective, and Taskforce rooms.
- Keep roaming Desktop Companion characters spaced without overlap, guide small groups on ultrawide displays toward nearby companions during long idle periods, and precompile shaders asynchronously when the overlay opens.
- Place Taskforce overlay alerts under the Layout & display submenu and show a clearer battery saver hint while honoring manual motion changes.

#### Fixed
- Restore focus to the previous foreground app when closing Desktop Companion chat on macOS, and auto-hide the overlay behind fullscreen apps on Windows.
- Fix Desktop Companion context submenu alignment, hover/click selection, and `Escape` dismissal, eliminate calm roaming frame spikes, refresh chat state after hide-and-show, load Taskforce rooms in the quick switcher, and save The World before enabling Companion in one-click setup.
- Keep fonts, theme, language, and shortcuts owned by this device when switching to WSL or remote commodores, without asking remote servers for local system fonts.
- Keep the local workspace and unified sidebar active when a WSL or remote connection stops, fails authentication, or is incompatible, with recovery and status controls inside the conversation stage and sidebar.

## [1.332.0] - 2026-12-07

### fleet-console

#### Added
- Fleet Browser agents can now upload files from the active Theater and Objective shared folders, hover elements by reference, submit filled inputs in one step, wait on network requests or network idle, filter network logs to errors only, and answer page prompt dialogs.
- Live Fleet Browser preview cards in Commodore chat now display handoff countdowns, expiration status, and reasons, with a direct button on the status badge to open the waiting tab.
- Filter villages with pending approvals directly from The World's tactical map, and search shared districts with live match counts.
- Open the Fleet Trophy Hall directly from the HUD or quick-travel picker, search completed objectives, pull requests, sealed evidence, and follow-ups by keyword, and see clearer pull request status breakdowns and reasons.

#### Changed
- Prioritize recent and attention-needed targets in The World's `@mention` picker with `Tab` scope cycling, and refine village flowerbeds, winter tree canopy snow, brass plaque trophy monuments with warm night uplighting, and clearer sightlines around appearance and monument areas.
- Speed up entering, navigating, and resizing The World by reducing initial scene rebuilds, idle overhead, and frame-to-frame occlusion work.

#### Fixed
- Agent pointer clicks now align accurately when Fleet Browser scales down an emulated viewport to fit a narrow pane, and maximizing a live browser preview card dismisses open header popovers.
- Fix cold-entry spawn camera framing, WebGL blank flashes during window resize, Gazette and War Room bottom spacing, and Trophy Hall count and icon mismatches in The World.
- Prevent gradual memory and CPU buildup during long Console sessions across The World, Neural Map, Objectives, and deleted Commodore or Taskforce drafts.

### fleet-desktop

#### Added
- Page prompt dialogs in Fleet Browser now appear inside the browser chrome with a text field, and the cross-space handoff banner shows the handoff reason, expiration status, and a count badge to inspect all waiting spaces.
- Follow and message Taskforce group rooms directly from Desktop Companion chat and its quick switcher, with live updates and optional overlay indicators.
- Switch a commodore's model and reasoning effort or inspect, toggle, and run routines right from Desktop Companion chat.
- Request plans, review or edit briefs and success criteria, and preview shared Markdown files inline inside the Desktop Companion objective drawer.
- Automatically pause Desktop Companion animation while locked or asleep, hide the overlay over fullscreen apps, switch to calm mode on battery power, and enable Desktop Companion together with The World in one click.

#### Changed
- Narrow docked browser panes automatically collapse a pinned vertical tab rail without changing your saved preference, keep the address bar usable alongside viewport chips, and scale oversized emulated viewports proportionally with the agent cursor aligned.
- Open the Desktop Companion Attention Queue immediately on first launch with errored commodores, held objectives, and server labels grouped together, and triage items faster using keyboard shortcuts.
- Organize the Desktop Companion context menu into movement and display submenus with direct multi-monitor switching, while keeping roaming characters from overlapping and preserving their working poses and remote or WSL badges.

#### Fixed
- Show managed WSL consoles in Desktop Companion automatically when they start without restarting Fleet Desktop, and label their characters and attention items consistently as WSL.
- Persist consultation replies sent from the objective drawer, deduplicate error banners, relax dialog always-on-top locking on Windows, and preserve pinned placement and smooth animation across resizes and calm mode.
- Release background stream listeners, browser tab sessions, and detached browser window permissions cleanly when closing tabs, windows, or remote previews.

## [1.331.0] - 2026-12-06

### fleet-console

#### Added
- Move, resize, and maximize live Fleet Browser preview cards in Commodore chat, with non-overlapping placement for multiple previews and a dedicated button to open the tab in Fleet Browser.
- Browse completed deliverables, pull request statuses, sealed PNG and Markdown previews, and one-click follow-up adoption in The World's Trophy Hall, with village trophy statues and matching badges in Fleet Gazette and Mailbox.
- Filter The World's Quest Board by urgent approvals or questions and act on permission prompts inline with clearer diff contrast.
- View theater Git branch and dirty-change pulses directly inside The World's quick-travel picker with consistent pending counts across HUD, Mailbox, and Standup views.

#### Changed
- Fleet Browser agents can now read and interact inside same-origin iframes and open Shadow DOM, wait on partial URL or element text matches, distinguish duplicate controls by nearby context, and see immediate post-action side effects such as new tabs, failed requests, and new console errors.
- Remote Fleet Browser tabs and Computer Use windows now stream video when supported and keep updating with images if video playback fails.
- Refine The World's lantern arches, flight beacons, winter roof snow, brook bridges, and shoreline feathering for clearer framing and softer night lighting.

#### Fixed
- Fix routine hub search and 24-hour scheduling, drawer draft loss protection, memory branch labels, and spawn or village-transition camera obstructions in The World.

### fleet-desktop

#### Added
- Spot when another browser space needs your action from a banner beneath the address bar and jump straight to the requested tab, minimize an active handoff prompt into a slim bar, and stop individual agents operating in parallel from the spaces popover or tab menu.
- Close the focused Fleet Desktop window with Cmd+W on macOS and Ctrl+W on Windows (keeping Alt+F4).
- Open the Desktop Companion Attention Queue (`Alt+Shift+A` or from the menu) to work through pending questions, approvals, and handoff reviews across local, remote, and WSL consoles in one place.
- Customize how Desktop Companion characters stroll along screen edges, interact with one another, yield to the cursor, and leave bottom input space from the companion menu, plus jump straight to enabling it from an interactive feature introduction card.
- Click attention badges directly to answer questions or inspect blocked objectives, steer or interrupt objectives and consult inside the companion drawer, search the commodore switcher, and start a new objective or recover an errored commodore from companion chat.

#### Changed
- Narrow docked browser panes compress the background-activity chip before shrinking the URL field, and active tabs show color-coded agent badges so parallel work is easier to tell apart.
- Distinguish question, permission, handoff, and error badges with distinct icons, show subtle remote-server indicators and selection rings, and keep inactive remote and WSL consoles updating in the background with gentler idle animation.

#### Fixed
- Docked browser tabs wait for the address bar and tab strip to paint before presenting the page, preventing the first frame from covering browser controls.
- Sync Console language changes immediately with native Desktop menus, restore the main window when disabling Desktop Companion or turning off The World while hidden, and prevent clipped multi-approval banners, stale nameplates, and macOS hover stalls.

## [1.330.0] - 2026-12-06

### fleet-console

#### Added
- Follow mission dependencies and progress without leaving Commander chat: dock the live graph beside or below the conversation and drag its edge to resize it.
- Fleet Browser agents can stop a batch when a condition fails and compare two work tabs in one request.
- On the managing Desktop, only the Commodore's chat shows live Fleet Browser previews. See who is using each tab across the Commodore's objectives and click a preview to open that tab.
- Search memory text in the Neural Map and jump to a result, or follow a memory's source directly to its objective conversation.
- Filter the map to recently updated memories or those due for review, and draft a review request in chat from a memory's details.
- Browse, compare, and quote commodore memories across shared theaters in The World's Fleet Memory Archive, with quick consolidation controls and draft preservation.
- Jump directly between commodores from the drawer header picker, filter chat `@mention` targets by status or shared theater group, and launch War Room, shared-theater roundtable, and routine workflows together.
- Inspect theater Git branch, dirty change count, and worktree status in The World with War Room dirty filtering, quick Git inspection drafts, and 3D flag pennants.

#### Changed
- Follow simultaneous Computer Use sessions in their Commodore's chat, with a separate preview and operator label for each. Previews appear only in Commodore chats, not in standalone objectives.
- Status labels beside objective names make it easier to spot which objectives need a reply or review in the sidebar and goals list, and progress rings line up across rows.
- Gemini and Anthropic API budgets no longer reset weekly. Saving a budget starts its spending total at zero, even if the amount stays the same.
- TaskForce is now available to everyone. Bring Commodores together without first turning on an experiment.
- Unify instant village and commodore jumps in The World into smooth parabolic arc movement and update objective outposts and village trophies incrementally as objectives change.
- Default The World weather to snow, refine the village gate mailbox beacon into a subtle 3D medallion, and harmonize sunset water, snow roads, plazas, and customizer framing.

#### Fixed
- Fix HUD and flight-banner overlaps during active chat, duplicate `@mention` sends, jump picker working-status filtering, drawer draft guards, standup labels, roundtable modal layout, and controls guide readability in The World.
- Release memory held by completed objectives and idle agent sessions without interrupting ongoing work or losing objective conversations.
- In Commodore chat, the Goals card keeps work in progress above goals that have not started and separates completed goals at the bottom.

#### Removed
- Commander chats no longer offer a side-by-side ledger view. You can still open each participant's ledger from the conversation.
- Removed built-in terminal sessions, the standalone Claude Code CLI launcher, terminal settings, and legacy compatibility relay APIs; chat sessions with Claude Agent SDK and AGY CLI continue to work as before, and chat reading width and history auto-fold remain available in Settings.

### fleet-desktop

#### Added
- Enter Desktop Companion automatically when closing the main window while enabled, toggle or temporarily hide companions from the tray, menu, or a customizable global shortcut (`Alt+Shift+M` by default), and gather or reset their screen positions across multiple monitors.
- Review objectives, sealed evidence, follow-up handoffs, inline criteria approvals, and pending tool permission prompts directly inside Desktop Companion chat, across local, remote, and WSL consoles together.
- Spot commodores needing attention from desktop badges, hover nameplates, and an attention-first switcher with keyboard cycling, and jump directly to their conversation or main window.

#### Changed
- Browser handoffs identify the requested tab and let you return control without marking the task complete.
- Reduce idle rendering and background power usage in Desktop Companion, preserve dragged character positions across restarts and display resizes, and sync chat theme and window focus cleanly on macOS and Windows.

#### Fixed
- Disable Desktop Companion immediately when The World experiment is turned off at runtime, and keep macOS focus, clipboard copy, and Windows shutdown clean while companion overlays are active.

#### Removed
- Removed built-in terminal WebSocket relaying and native PTY installation checks so Desktop relays chat sockets only.

## [1.329.0] - 2026-12-05

### fleet-console

#### Added
- When a browser agent needs your help, open the requested tab from Approvals, extend your time, or return control to the agent.
- Manage a village's routines from its windmill and open a commodore's operations drawer without leaving The World.

#### Changed
- Antigravity sessions now load Fleet role, browser, computer-use, and AI Gateway tools on demand so large tool lists no longer drop objective or browser tools.
- Objective briefs now show headings, lists, quotes, and links even in collapsed previews. Editing still opens the original Markdown.
- Objective group conversations now follow a vertical progression line from instruction and orchestration through member reports to the commander's response, displaying commander replies as inline flow prose with expandable long records instead of chat bubbles.
- Commodores can update their own description immediately; changes they propose to another Commodore's description still need your approval.
- The sidebar and goals popup now show each objective's status in its name color and its mission progress in a ring beside the count.
- Browser agents can read controls inside shadow DOM and distinguish between matching elements instead of acting on the wrong one.
- Select a commodore in the sidebar to jump to their side. At morning standup, the fleet gathers in rows so each character is easier to see.
- Success criteria proposed by the Commander now fit in 100 characters; you can still write up to 300 on the board.
- Commander lists put items waiting for your answer first, then sort by progress. Switching commodores leaves expanded sidebar lists open.

#### Removed
- Commander groups, manual ordering, and the sidebar hover controls are no longer available.

### fleet-desktop

#### Changed
- See when an agent is working in another browser tab and jump to it from the address bar.
- Mobile previews are centered and sized per tab, so previewing one page no longer resizes its neighbors.
- Computer Use runs natively on ARM64 Windows when used with the x64 Desktop app. The Desktop app and installer remain x64-only.

#### Fixed
- Companions use their original Fleet body shapes again and keep their hats and character gifts.

## [1.328.0] - 2026-12-05

### fleet-console

#### Added
- Expand The World meadow with new natural landmarks, a dynamic tactical minimap, and a Shared Theater Atlas view in the Fleet War Room.
- Show a live work ticker and in-world permission approvals directly inside The World.

#### Changed
- Open discussion settings, members, and activity from cards in a TaskForce conversation without narrowing the chat.
- Differentiate all 18 Commodore silhouettes and promoted Quaker caps, refine character ornaments and flight poses, and unify floating HUD surfaces with adaptive glass styling.
- Improve 18-Commodore morning standup spacing, navigation counts, quick-travel scale, weather atmosphere, and focus recovery.
- Claude and Antigravity sessions now use the skills, plugins, and MCP servers configured in their own CLI homes, alongside the plugins selected in Fleet. Antigravity chats saved only in the former isolated home stay there; opening one in Fleet starts a new conversation.

#### Fixed
- Antigravity Commodore and commander chats no longer require the Claude Code CLI to open the message composer.

### fleet-desktop

#### Changed
- Apply the updated 18 Commodore silhouettes, promoted Quaker caps, ornaments, and animation refinements consistently to Desktop Companion characters.

#### Fixed
- Desktop updates now install the latest release even when a newer version is published after an earlier update was announced or downloaded.

## [1.327.0] - 2026-12-05

### fleet-console

#### Added
- Commodores can find memories across all branches and consolidate them while idle or on request. The person's words stay protected, and archived entries can be restored.
- Agents can use different apps at the same time on macOS and Windows. The operator indicator shows who is using each app and lets you stop one agent without stopping the others.
- Add Morning Standup, Living Village status auras, and in-world Roundtable meeting mode for TaskForces in The World.

#### Changed
- Switch between Commodore chat and its network from the desktop conversation's right rail without losing sight of context, objectives, or routines.
- Browse plugins in the main workspace instead of a popup, switch between global and Commodore-specific settings, and return from a plugin's details without losing your place in the list.
- When a Commodore creates another Commodore, the required handoff arrives as the first message in the new conversation.
- The Intel tab is gone. On startup, Fleet moves existing intel into each Commodore's memory.
- Open plugins from the top of the sidebar, alongside approvals and The World.
- Find the archive in Settings or open it from the Objectives row. The sidebar menu keeps only Help and Settings.
- Refresh The World with an adaptive time-of-day glass HUD, plaza landmark fast-travel, subtle character hover outlines, and refined Admiral appearance.
- When creating a Commodore, you can choose supported models for it and its Commanders without enabling them for automatic routing.
- Commodores now use your own Claude or Antigravity settings, including Claude's commit and PR attribution preferences. Fleet keeps the Claude conversation record; Antigravity also keeps its native history. Fleet-managed plugins stay outside your plugin library.

#### Fixed
- The World chat now shows visual cards in agent replies instead of their source code.

### fleet-desktop

#### Added
- On macOS and Windows, enable The World and its Desktop Companion option in experimental settings, then start the companion from The World in the sidebar. Drag a commodore to a spot on your desktop or click to chat; reopening Fleet returns you to the main window.

#### Changed
- Manage a remote or WSL console from the chip beside its commodores. If the list fails to load, the machine bar still opens management for those consoles. This computer shows status only.

### fleet-mobile

#### Changed
- The Android app shows the home screen sooner, even when your Consoles are offline.

## [1.326.2] - 2026-12-04

### fleet-console

#### Fixed
- On desktop, the objective activity warning stays hidden during brief interruptions and appears only if activity is unavailable for 10 seconds.

## [1.326.1] - 2026-12-03

Release v1.326.1

## [1.326.0] - 2026-12-03

### fleet-console

#### Added
- Refresh Antigravity usage limits on demand. Console keeps the last successful reading and shows how long ago it was updated.

#### Changed
- Change an active Commander's model from the Missions popup or through the Commodore. If a turn is running, it finishes on the current model and the next turn uses the new one.
- Pair each Commander consultation question and reply into one compact collapsible ribbon in Commodore chat (collapsed by default, expanding on click or delivery failure) and remove autonomous wake divider pills from the main conversation stream while keeping wake records in the turn log.
- Renamed the context popover sections to **MCP** and **Skills**, and grouped servers and skills by origin (Fleet built-in, Fleet plugins, Home, and per-Theater Projects) with clean display names.
- Render Markdown formatting in The World center chat with a wider default layout, and let users drag-resize and save custom sizes for both the center chat window and the Commodore operations drawer.
- Streamlined the Commodore Goals flyout with a flat layout, header sort control when multiple goals are active, inline completed-goal expansion without a nested scrollbar, and a docked footer link to Objectives.
- The Commodore now uses five smaller board tools for browsing, managing, running, reviewing, and advising on objectives. Existing activity history remains readable.

## [1.325.0] - 2026-12-02

### fleet-console

#### Added
- Show each Commodore's sidebar section as a colored chip before its name in the command palette.

#### Changed
- Show only applied board actions in Commodore conversation flow cards, omitting failed tool retries and recovery banners while keeping raw tool attempts in the turn log and genuine runtime notices visible.

#### Fixed
- Reduce input stutter while typing, erasing, or using `@` mentions and `/` commands in The World chat.

## [1.324.0] - 2026-12-01

### fleet-console

#### Fixed
- Fix Windows startup black-screen freezes, blank sidebar avatars, and failed entry into The World.

### fleet-desktop

#### Fixed
- Remove the opaque background box behind Windows window controls while The World is open, and restore the theme color when it closes.

## [1.323.0] - 2026-12-01

### fleet-console

#### Added
- Choose Antigravity models, such as Gemini 4 Neon, Carbon and Hydrogen or Claude Opus and Sonnet 5.5, with an effort level for the Commodore, commanders and members, from the same model menus and routing pool as other providers. They run on the Antigravity CLI (`agy`) installed on this computer with the account it is already signed in to; Settings > Model Gateway lists Antigravity, and its usage limits are not shown.
- After restarting Console, see tool-call cards in commander and member conversations when Antigravity returns them in its saved history.
- Added The World, an opt-in experimental 3D meadow village on desktop where you can explore and direct your Commodores, Commanders, and Members, jump straight back to any Commodore or Objective in Console, and run `/` world slash commands from chat (enable in Settings under Experiments).
- See completed goals in a compact list beside a Commodore conversation, with archived goals excluded from both the list and the count.

#### Changed
- Move the Approvals entry from the conversation header to the top of the left sidebar above Objectives, with a shield icon, pending and urgent countdown states, a side-anchored list, and a brief arrival notice for timed computer use requests.
- Redesign the Objectives board for cleaner scanning and triage with unified filtering, inline objective creation, a card detail popup, and confirmation-guarded status moves.
- Commodore chat now consolidates actions on the same objective into one card at the latest turn with appended steps, live objective status, clickable step details, and an autonomous wake divider between turns.
- The goals and routines chips beside a Commodore conversation now show their names instead of a count, so each chip is recognizable at a glance; details still appear on hover.
- Stop displaying unreported member stop warnings inside Objective Commander and member conversations, keeping real turn failures visible while completed loops collapse normally.

#### Removed
- Fleet no longer assigns models to Claude Code subagents. Commanders can use them after the Commodore enables the setting and the Claude session restarts or resumes; members remain blocked.

## [1.322.1] - 2026-12-01

Release v1.322.1

## [1.322.0] - 2026-11-29

### fleet-console

#### Added
- See your Codex (ChatGPT) credit balance, or that credits are unlimited, alongside Codex usage limits on desktop and phone.

#### Changed
- Commodore conversations now group objective board actions into interactive inline dispatch flows that collapse completed runs into single-line ribbons while keeping failures, retries, consultations, and questions readable without truncation on desktop and mobile.
- When the Fleet Desktop that manages this Console is closed or disconnected, Computer Use shows that it is not connected and resumes when Fleet Desktop reconnects.
- Merge Reduce motion and Calm avatars into a single Light motion setting that keeps working and attention-calling avatars moving smoothly while other looping motion rests to save GPU.
- Lower Console's idle GPU and CPU use from animated avatars and looping effects without changing how they look.
- The objective dialog now shows the full brief as soon as it opens, without pressing "Show more"; you can still collapse it.
- An objective can now hold up to 50 missions instead of 40, so a large plan is no longer cut off at 40 missions.

#### Fixed
- Failed or unrelated Commodore board tool calls no longer display a nearby board action's decision reason.
- Opening a commodore with many past consultations is faster: consultation lines now follow the loaded conversation history instead of piling up above its first line, and older ones appear as you load earlier history.
- On Windows, Computer Use can now open Store apps such as Notepad by the app ID it lists, instead of failing to open them.

### fleet-desktop

#### Changed
- Computer Use now runs through the Fleet Desktop that manages a Console, so a WSL Console managed by Fleet Desktop on Windows can turn on Computer Use and control this Windows computer.

#### Fixed
- Fleet Browser tabs on a Console that Fleet Desktop manages, including a WSL Console, no longer close and reopen in the middle of an agent's work when Desktop briefly can't check that Console, for example when `wsl.exe` fails once. They still close as soon as the Console stops.
- A Console update started from your phone or another device now installs even while the Desktop window is showing a different console.
- A WSL Console now installs and starts in a WSL 1 distribution whose own `tar` cannot unpack files there, such as Ubuntu 26.04; it used to fail at "Installing".

### fleet-mobile

#### Added
- Rename a saved console from its menu in the console list; adding the same console again keeps the name you chose.

#### Fixed
- On iPhone and iPad, tapping a commodore from a Console that is turned off now says right away that it couldn't switch, instead of showing "Opening..." for about 8 seconds.

## [1.321.0] - 2026-11-28

### fleet-console

#### Changed
- The Objectives board is now an experiment that starts off; turn it on in Settings > Experiments to bring back its sidebar entry, Cmd+B shortcut and mobile home entry.

#### Fixed
- After a long disconnect, Console reconnects on its own within about 10 seconds of the host coming back, instead of waiting up to 30 seconds or needing Reconnect.
- On a phone, a brief remote disconnect no longer flashes connection warnings at the top of the screen while Fleet reconnects on its own; the notice and Reconnect appear only when the connection stays down or you tap something that needs it.
- When you watch a Computer Use preview from another device, it now says the host window is minimized on Windows instead of reporting that no new preview has arrived.
- On Windows, a minimized window no longer briefly flips back to looking on-screen in the preview when the Computer Use helper answers slowly.
- On a phone, the browser Back button from a taskforce returns to Home instead of leaving Fleet.

### fleet-desktop

#### Changed
- The Fleet Browser space grid no longer lists commodore spaces with no open tabs, unless you are viewing that space, an agent is working in it, or it needs your action.

### fleet-mobile

#### Added
- See commodores from every paired Console in one list on the home screen, and tap one to jump straight to that Console's conversation without a reconnect screen.

## [1.320.0] - 2026-11-27

### fleet-console

#### Changed
- Redesigned Objective Commander conversations into an interactive node-and-wire Inner Loop flow canvas on desktop (with a compact vertical thread on mobile) that collapses completed loops while immediately surfacing runtime errors, delivery failures, and unreported member stops.

#### Fixed
- On Windows, the Computer Use preview now says the window is minimized instead of staying blank, and resumes when you restore it.

## [1.319.0] - 2026-11-26

### fleet-console

#### Changed
- Refreshing a plugin marketplace now also updates the plugins you installed from it, so you no longer update each one separately. A new version that runs commands you have not trusted yet stays on its current version until you confirm it.

## [1.318.0] - 2026-11-25

### fleet-console

#### Added
- Manage not-started, in-progress, awaiting-review, and completed objectives across all Commodores on a four-column Objectives view with unified, per-Commodore, and matrix layouts, reachable from the top of the sidebar (`Cmd/Ctrl+B`) or Command Palette, and instruct Commodores directly from each card.
- Add interactive feature onboarding cards introducing the Objectives board and previewing the upcoming 3D village experience, The World.
- Add interactive checklists, tabbed sections, collapsible details, copyable path and diff snippets, proportional status breakdowns, and draft-to-input buttons inside Commodore and Commander reply cards.
- Computer Use now works on Windows: agents can read, click, type and scroll in apps in the background without moving your pointer, while an AI cursor shows where they act. Controls in some modern apps (such as Calculator or Notepad menus) briefly borrow focus and hand it straight back to your window.
- When background input has no effect, such as on a virtual machine screen, an agent can choose a foreground fallback for clicks, keys and short typing. It briefly brings the app to the front, then returns focus to your app and reports the switch. Your pointer is not moved.

#### Changed
- Replaced per-Commodore not-started and completed objective lists in the sidebar and goal flyout with the unified Objectives view, leaving only active objectives under each Commodore.
- Redesign reply cards with Fleet-native styling, live Commodore and Objective navigation cards instead of raw IDs, higher-contrast charts, and responsive forms with live message previews.

#### Fixed
- Computer Use can now press buttons in save and open sheets, such as Delete when closing an unsaved TextEdit document, without bringing the app to the front.
- When an app brings itself to the front in response to Computer Use background input, such as a virtual machine window, Fleet now returns focus to your app and says so.
- The key name `delete` now sends the Mac Delete (backspace) key; use `forwarddelete` for forward delete.
- Clicking a link in a chat while connected to another Console from Fleet Desktop now opens it in that Console's Fleet Browser, which opens on your screen; before, the click appeared to do nothing.

#### Removed
- Remove Gemini 4 Argon (`gemini-4-argon`) from the Gemini API key provider in the model picker and routing pool.

### fleet-desktop

#### Added
- The Windows app includes the Computer Use helper, so no extra install or system permission is needed.

#### Fixed
- With horizontal tabs, drag the empty space in the Fleet Browser tab strip to move the window, both in the Console window and in the floating browser window.
- When horizontal tabs overflow a narrow Fleet Browser window, the new-tab button stays at the end of the tab strip and the tab you open or switch to scrolls into view.

## [1.317.0] - 2026-11-24

### fleet-console

#### Changed
- Pending decisions in the Commodore chat now open directly as a one-line bar above the composer without an extra chip step, showing single-question prompts inline and hiding duplicate quick actions while the full card is expanded.
- Modal dialogs now use a theme-adaptive frosted blur backdrop instead of a heavy dim overlay, falling back to the dim scrim when reduced transparency is enabled.

## [1.316.0] - 2026-11-22

### fleet-console

#### Added
- Commodores can use your Mac apps without a per-call approval whenever Computer Use is turned on in Settings, and you can follow their work from the sidebar and, in the desktop app, a live preview in the Commodore chat.
- Agents can file feedback tickets about Computer Use problems, saved in `~/.fleet/console/feedback/computer-use`.

#### Changed
- On macOS, agents use apps in the background without moving your pointer or switching the active app. Fleet's own cursor appears only when an agent acts on an on-screen window. On the current Space, agents can read a minimized or hidden window, press supported controls, set field values and scroll without showing it. Typing, shortcuts, pasting, dragging and some clicks require the window to be on screen. On another Space, agents can take a screenshot of a window but can't control it. Computer Use requires the Fleet Console desktop app but no longer needs Codex or Cua Driver.
- With Screen Recording permission, the Computer Use preview can show a still image of the selected window even when it's minimized or hidden. On macOS 26, this also works for a window on another Space. Fleet refreshes the image about once a second, but only while the preview card is visible on the host or a remote device with full access is viewing the preview.
- The first time Computer Use needs Accessibility or Screen Recording, Fleet asks macOS for them, so the app appears in System Settings and you only need to turn it on. When both are missing, the Screen Recording prompt follows as soon as you turn on Accessibility. Permission messages name the app macOS actually checks and say what to do if the app isn't listed or doesn't reopen after Quit & Reopen.
- Show stacked usage percentages beside warning and critical provider rings in the composer quota summary while keeping calm providers compact.
- Use Computer Use from a paired remote device with full access, and keep it running when a remote device connects. During Computer Use, the device with full access can show a still image of the window the agent selects, updated once per second. Monitoring-only devices remain read-only and don't receive previews. Fleet doesn't save preview images. Preview sharing is on by default and can be turned off only in Settings on the host Mac.

#### Removed
- Computer Use is no longer available on Windows or Linux.

## [1.315.0] - 2026-11-21

### fleet-cli

#### Removed
- `fleet gateway` Providers no longer offers TypeSafe sign-in.

### fleet-console

#### Added
- Show plugin and marketplace icons using local plugin icon assets and cached GitHub owner avatars when a plugin manifest omits an icon.
- Sign in to OAuth MCP servers and configure API keys directly for global plugins, with inline connection controls across global, Commodore, and plugin detail views.

#### Changed
- Replace the Commodore fixed right sidebar with floating Goals and Routines chips, a top-pill profile popover, and a collapsible Neural Map inspector so the chat canvas stays full-width.
- Apply the Fleet Pastel palette to 3D plush Commander and member avatars while keeping Plush Vivid for regular Commodores and Fleet Pastel for promoted Quaker Commodores.
- Streamline the mobile navigation flow with a Home command hub featuring inline objective shortcuts, cross-Commodore attention items, unified search across Commodores and objectives, direct segmented objective inspection, context-preserving back navigation, and compact top-bar and quota controls.
- Allow adding the current folder directly and choosing the target Commodore in the mobile folder picker, and separate device-only display settings from Console-wide settings.
- Redesign the plugin manager with contextual search and filtering in the main pane, explicit marketplace toggles and browse links, component badges, and progressive "Show more" catalog expansion.
- Keep only `claude-plugins-official` and `claude-community` as included default marketplaces, while preserving previously installed plugins from retired presets as removable custom marketplaces.
- Replace the numeric percentage list above the composer with compact provider ring indicators that preview per-provider usage on hover and highlight the selected provider when opening the full usage panel.
- Redesigned Remote Access settings into a guided three-step setup that preselects detected networks and opens the QR pairing view right after turning on, then switches to a device-management dashboard with advanced network and identity controls tucked away.
- Remove the Commander and Objective fixed right sidebar and move avatar editing, inline rename, and Goal & Members access into the top title popover so the conversation stays full-width.
- Updated the Remote Access settings icon on desktop and mobile so it is visually distinct from Browser and Language.
- Renamed "AI Gateway" to "Model Gateway" across Console settings, prompts, onboarding, and CLI help.

#### Fixed
- Fix opening not-started objectives on mobile and restore visible section labels for settled objectives in the mobile commander sheet.
- Neural map details in the right sidebar no longer scroll sideways when a memory or its source has a long title.

#### Removed
- GPT-6-Astra and GPT-6.1-Sol are no longer offered in the Codex models. Commodores, Commanders, members, and routing pools that chose them now use GPT-6.2-Astra and GPT-6.2-Sol with the same effort and speed.
- TypeSafe sign-in is gone from the AI Gateway provider list. A TypeSafe key you saved earlier stays on disk but is no longer used.

### fleet-desktop

#### Changed
- Redesign the Desktop launch and quit screens around the new Commodore Pennant F emblem with minimal typography, smooth entrance and handoff animations, and unified progress feedback.
- Fleet Browser's address bar and tab strip share the page's background again in both light and dark themes, so the address bar no longer stands out as a separate band; horizontal tabs float as rounded tabs again.
- In the light theme, the address field is white with a thin outline and the active tab is a soft gray.

## [1.314.0] - 2026-11-20

### fleet-console

#### Added
- In the collapsed sidebar, click a section divider to fold or unfold that section without showing its name; folding stays in sync with the expanded sidebar.
- Commodores can now attach images you shared in a TaskForce directly to objective briefs while they are members of that room.
- Commodores can now check the TaskForces they belong to, including topics, members, and turn limits, from their 1:1 chats before posting or planning follow-up work.

#### Changed
- The Commodore's right sidebar now shows its objectives and routines directly, without Activity and Info tabs; edit the description and intel from the neural network's detail panel instead.
- Redesigned the Commodore neural map across Desktop and Mobile dark and light themes so branches, intel, objectives, and freshness signals stay clear and distinct even in large memory graphs.

#### Fixed
- Show the Commodore's name in TaskForce join and leave notes instead of leaving it blank.
- Removing a Commodore from a TaskForce while it is responding now clears its working indicator right away without delaying other members' replies.

#### Removed
- Removed the Antigravity standalone CLI. Press Ctrl+` to open Claude Code only.
- Quota and mobile settings no longer show Anthropic API key request and token limits. Weekly spending and budget controls remain available.

## [1.313.0] - 2026-11-20

### fleet-console

#### Added
- Sign in to Claude from the usage panel with one Sign in button: it picks up your existing terminal `claude` login, or opens a sign-in card with a code field for the code the sign-in page shows.
- The Commodore and Commander chats now show when the Claude Code CLI is missing or signed out, block sending until it is ready, and keep your draft.
- When a message cannot be processed for that reason, the chat shows the cause with install or sign-in steps and no longer retries on its own.
- Plugins you install globally for Commodores now also load in the Claude Code and Antigravity CLIs opened with Ctrl+`. In Claude Code they replace a plugin of the same name you installed there. Antigravity gets them for that session only, without changing your own Antigravity setup, keeps using a plugin of the same name you installed in Antigravity, and skips parts it cannot run, such as LSP servers. Antigravity cannot sign in to a plugin MCP server loaded this way, so install a plugin that needs sign-in in Antigravity itself.
- Let Ctrl+` open a quick selector for Claude Code and Antigravity CLIs, launching each without interactive permission prompts (Turbo / bypass permissions), mounting the current Commodore's other Theaters as additional directories, keeping both sessions ready in parallel, and connecting each to Fleet Browser in the current Commodore's space.

#### Changed
- Claude's usage connection no longer needs a separate "connect" step or a trip to the terminal to sign in again after it expires.
- Replace 2D Commodore, Commander, and member avatars with animated 3D plush avatars across Console, including promoted Quaker Commodores and a fuzziness control in Settings > Appearance.
- Switch the Fleet Console browser favicon to the light-tile Commodore Pennant F symbol.

### fleet-desktop

#### Changed
- Switch the Fleet Desktop app icon, menu bar tray icon, and launch mark to the light-tile Commodore Pennant F symbol.

#### Fixed
- Match the Desktop launch screen background to the current Console dark and light themes so Windows title-bar controls no longer appear in a contrasting box during startup.

### fleet-mobile

#### Changed
- Switch the Fleet Mobile app icon and Android adaptive icon background to the light-tile Commodore Pennant F symbol.

## [1.312.0] - 2026-11-19

### fleet-console

#### Added
- Use Gemini 4 Neon (`gemini-4-neon`) through the Gemini API key provider in the model picker and routing pool.
- Extend a review the Commodore handed to you with one sentence: write it in the message box and press Extend scope, and the Commander plans the next round; the phone objective screen has the same action.

#### Changed
- Pending decisions in the Commodore chat no longer cover the conversation: they wait as a one-line chip above the composer, open into a single decision with quick answers when pressed, and expand their details in place only when you choose to read them.

## [1.311.1] - 2026-11-19

### fleet-console

#### Added
- GPT-6-Astra and GPT-6.1-Sol are offered again in the Codex models, beside GPT-6.2-Astra and GPT-6.2-Sol.

## [1.311.0] - 2026-11-18

### fleet-console

#### Added
- Use Claude Opus, Sonnet, and Haiku with your own Anthropic API key, including the monthly API credit that comes with a Claude subscription, added under Settings > AI Gateway. They are listed separately from your subscription Claude models and marked Anthropic. Anthropic applies the credit to Console agent sessions, not to the interactive terminal.
- Quota shows this week's Anthropic API spend as Fleet counts it from response usage, with a weekly progress bar once you set a budget, says why Anthropic stopped a request, and shows the API key's request and token limits as their last response reported them.
- Use Gemini 4 Argon, Carbon, and Hydrogen with your own Google AI Studio API key, added under Settings > AI Gateway.
- Quota shows this week's Gemini spend as Fleet counts it from token usage, with a weekly progress bar once you set a budget on the Gemini card, and says when Gemini stops requests because your balance ran out or a limit was hit.
- Reorder usage-limit providers by dragging the icons under the panel, or with the Left and Right arrow keys. The panel, those icons, the summary above the composer, and the phone usage list follow that order and keep it after a refresh.
- Run GPT-6.2-Sol at Ultrafast speed. The Commodore and Commander model settings offer a speed list (Standard, Fast, Ultrafast), and the routing pool lets each model pick Standard, Fast, or Ultrafast separately.

#### Changed
- The commodore's menu in the left sidebar now offers Commodore settings, which opens the same avatar editor as the right panel right under that commodore's avatar. Rename a commodore with F2 or by double-clicking its name.
- Closing the tab you are viewing now brings up the tab that page opened, then a tab opened from the same page, then the page that opened it, and otherwise the neighboring tab instead of jumping to the end of the tab strip.
- A tab opened from a link or `window.open` now appears right next to the page that opened it, and Cmd/middle-click opens stack up after that page instead of landing at the far end of the tab strip.
- The commodore neural map keeps the chat's top bar and puts search and fit-to-view inside the map; pressing a kind chip now shows only that kind instead of hiding it, and left-drag rotates the map freely all the way around.

#### Fixed
- Sign-in popups such as "Continue with Google" in Fleet Browser now open in a new tab and return you to the original page signed in when they close.
- Links that open in a new tab and `window.open` calls in Fleet Browser now open as new tabs next to the page instead of replacing it, so pages that wait for their opener keep working; Cmd/middle-click opens a background tab. `data:` addresses opened from a page no longer open.
- Signing in to Google in Fleet Browser no longer stops with a "This browser or app may not be secure" page after you enter your email.

#### Removed
- Antigravity is no longer offered in Settings > AI Gateway. Models you had chosen through it read as removed, so pick another model there; your other providers and saved sign-ins stay as they are.
- GPT-6-Astra and GPT-6.1-Sol are no longer offered. A saved selection of them keeps working through the existing model fallback.
- Removed the goal, crew, and results shortcut buttons on other Consoles' commander rows. Open that Console to see its details.

### fleet-desktop

#### Fixed
- Tabs opened in the background with Cmd-click or middle-click, and tabs opened by an agent, no longer sometimes stay blank when you first switch to them.
- Fleet Desktop no longer shows "A JavaScript error occurred in the main process" when a page you are viewing in Fleet Browser closes itself.

## [1.310.0] - 2026-11-18

### fleet-console

#### Added
- Add GPT-6.2 Astra and GPT-6.2 Sol to the Codex models, with GPT-6.2 Astra as the new Codex default. GPT-6 Astra and GPT-6.1 Sol remain available.

## [1.309.0] - 2026-11-17

### fleet-console

#### Added
- The Commodore conversation header now has a network button that swaps the whole chat area for a navigable map of the Commodore's description, intel, and memories, with branch filters, search, and a detail panel in the right rail.

### fleet-desktop

#### Fixed
- Opening the Fleet Browser now shows the space of the commodore you selected while it was closed, instead of the previous commodore's space.

## [1.308.0] - 2026-11-16

### fleet-cli

#### Added
- `fleet console start --recover` clears a broken or stuck Console lock after checking that no Console is running and no update is in progress, then starts.

### fleet-console

#### Added
- Antigravity now serves Claude Opus 5.5 and Claude Sonnet 5.5 alongside the Gemini models, with the Claude-specific weekly and five-hour limits shown separately from the Gemini allowance.
- Open and reopen the Fleet Browser from the left sidebar, including when the sidebar is narrow, and from links or agent activity in the conversation.
- Show each commander and member's active model and reasoning effort beside their name at the bottom of the conversation ledger.
- Retry a failed turn in a fresh session, or skip just the message that keeps failing, from the warning line, without clearing the conversation.

#### Changed
- The Commodore composer's settings chips now start collapsed as a compact summary of both roles and the Theater count; expand them whenever you need the full chips, and Fleet remembers that choice across Commodores and Objective group chats.
- Remote commodores show a compact remote marker beside their name instead of a permanent machine-name chip; pointing at the marker or focusing it with the keyboard smoothly expands it to reveal the machine name, and the machine card stays reachable from it.
- All Objective sessions use chat, without a separate terminal mode or conversion step. Saved conversations remain available, and the independent Claude CLI remains available.

#### Fixed
- Hovering a settings chip shows its name as a tooltip instead of widening the chip and shifting the input, and narrow composer widths label the Commodore and Commander glyphs so they stay distinguishable.
- Tab now enters an open settings panel from the chip row, and closing it with Escape no longer leaves the chip's nameplate showing.
- The machine card now closes with Escape and returns focus to the marker that opened it.
- Long Antigravity sessions compact cleanly instead of stalling or failing with an empty summary response.
- After the computer restarts, Fleet Console starts again even when a leftover lock still names a process id that another program is now using.
- Clearing a Commodore conversation now hides consultation request and reply entries created before the clear, while keeping the objective board records intact and showing new consultations that arrive afterward.
- A failed Commodore turn now says why in one line, and a message that can't be processed is marked as not processed instead of blocking every message sent after it.

#### Removed
- Removed the Objective terminal view, Workflow stage-by-stage model assignment, and the Fleet Routing terminal pane.

### fleet-desktop

#### Added
- Automatically switch an open Fleet Browser to the matching commodore space when selecting a commodore or commander in the left sidebar.
- Close the Fleet Browser pane directly from its header.
- The tools menu can change the remote view's streaming quality, from data saver to sharp.
- When Desktop cannot start because a Console lock is in the way, the dialog can clear that lock and start again after checking that no Console is running and no update is in progress.

#### Changed
- Fleet Browser's address bar and tab strip now use Chrome's light and dark surface layers, with the active tab joined to the toolbar and a recessed address field.
- Clicking the Fleet Browser address bar now reveals and selects the full URL while expanding the bar with suggestions into a unified Chrome-style panel.
- Typing, dragging and scrolling in a remote Fleet Browser respond faster.

#### Fixed
- While controlling a remote Fleet Browser, the page now fits your window instead of the other computer's size, and returns when you stop.
- Show page favicons in both local and remote Fleet Browser tab strips and space tiles, updating dynamically when a page changes its icon.
- Scroll remote Fleet Browser pages horizontally when holding Shift with a vertical wheel or swiping horizontally on a trackpad.

## [1.307.0] - 2026-11-15

### fleet-cli

#### Added
- Sign in to OpenCode Go with an API key from `fleet gateway`, then Providers.

### fleet-console

#### Added
- Switch a commander's conversation between the group chat and a resizable grid showing every participant's ledger side by side; your choice applies to all commanders and persists across Console restarts.
- See the models Fleet recommends: the model pickers suggest recommended models and the lowest effort to start from, and the Routing Pool shows which pool models are recommended and which effort would make one recommended. Recommendations are guidance only and never change routing.
- Bring OpenCode Go back as an AI Gateway provider for DeepSeek V4.1 Flash and Muse Spark 1.3 Contributor: sign in with an OpenCode Go API key in Settings > AI Gateway and see its usage in the quota panel. In your OpenCode workspace privacy settings, DeepSeek needs Global regions and Muse Spark Contributor needs paid endpoints that train on request data allowed.

#### Changed
- Antigravity usage is read from the agy CLI (1.1.11 or newer), and the plan name is no longer shown. Antigravity is off until you turn it on in AI Gateway settings, including if you already used it.
- Commodore and Commander chips keep the provider mark with model and effort visible, and show the role name when you point at them or open them. In a narrow conversation the name hides, and in a tighter one those chips collapse to the mark. The Routing Pool chip stays a mark until you point at it or open it.
- System instructions, Commander auto memory, and subagents now sit at the bottom of the Theaters popover instead of their own chip.
- While Console is open, an objective keeps one routing conversation for its commander and member model choices, and both are judged by the commodore's model.

#### Fixed
- Keep large MCP tool sets and tool-result images working reliably in Antigravity Gemini sessions so tools such as `objective` stay callable and screenshots or read images reach the model cleanly.
- Align the setup guide and empty workspace view with whether a commodore exists, and stop closing the setup guide from opening the Fleet at a glance tour automatically.
- Keep sessions isolated when a saved transcript file is missing so Console never attaches another session's history or ID from the same folder.

### fleet-desktop

#### Fixed
- Keep Fleet Browser streaming to remote viewers when the host macOS window is minimized or closed with its close button, and reopen the shell from the Dock.
- Fit the hosted Fleet Browser viewport to the remote viewer window only during active remote control, and restore the host pane size when control ends.

## [1.306.0] - 2026-11-15

### fleet-console

#### Changed
- Gemini models in the AI Gateway now run through the official `agy acp` agent on your Antigravity sign-in, and Gemini 3.8 Flash joins the model list.
- Commodore, commander and member sessions on a Gemini model start without Claude Code's built-in system instructions, even when that setting is on.
- Edit Commodore model and workspace settings directly inside Commodore and Commander group-chat inputs, with quota summaries above the input across conversations.

## [1.305.0] - 2026-11-14

### fleet-console

#### Added
- Add a Browser section in Settings for managing saved Fleet Browser passwords and site save exceptions when running in Fleet Desktop.

#### Changed
- Move the address and search suggestions setting from Advanced into the new Browser section.
- Keep desktop chat composers compact by placing quota usage inside the input capsule across Commodore, objective group, and TaskForce chats, and moving Commodore settings chips to the top-right row with an anchored popover menu and single-line routing option.
- Consultation requests and replies in Commodore and Objective chats now appear as compact single-line chips that open the full thread in the slide-over view, without delivery status labels.
- Outgoing messages sent by a Commodore to another Commodore now show as sent messages labeled with the receiving Commodore instead of the sender.
- Stream live Fleet Browser views and accept remote control and handoff actions from paired Fleet Desktop sessions while keeping web and mobile clients blocked.
- Move AI Gateway model routing selection into a shared **Routing Pool** chip next to Commander in Commodore chat (and Commodore settings on mobile) with stacked provider glyphs, an inline pool editor, and a five-step motion guide, keeping your existing enabled models intact while simplifying Settings > AI Gateway to provider sign-ins and special endpoints.
- The Objective goal popup now hides the consultations section and always shows all recorded decisions expanded in full with a labeled header.

#### Fixed
- Fix the error that prevented loading or saving address and search suggestion settings.
- Stop the Console window from briefly flashing on Windows by no longer running the Antigravity CLI to renew credentials there. When an Antigravity token lapses on Windows, run agy yourself to sign in again.

#### Removed
- Removed the Computer Use toggle from the objective context and caption menus; agents now request permission in the panel when Computer Use is needed.

### fleet-desktop

#### Added
- Encrypt saved Fleet Browser passwords with OS safeStorage, offer save or update prompts on login, autofill credentials in both user and agent tabs, and require OS authentication when viewing or copying passwords.

#### Changed
- Upgrade remote Fleet Browser from view-only to live-streamed remote control with full navigation, tabs, spaces, page pointer/keyboard/IME input, control handoff, select and permission prompts, masked password prompts, and file uploads from the viewing device.

## [1.304.0] - 2026-11-14

### fleet-console

#### Changed
- On desktop, a Commodore's settings now live inside its chat input: the Commodore and Commander models, operation areas, and advanced options sit beside the `+` button and open in place, replacing the Settings tab in the right panel.
- Commodores can now attach retained images from your earlier messages when creating or editing objectives or messaging other Commodores, without asking you to resend them.
- Handed criteria proposals, review completions, follow-up candidates, and Commodore questions now gather in a single overlay inbox on the Commodore screen for one-by-one review or returning to the Commodore, instead of appearing in Commander chat.
- Have Commodores choose which TaskForce members to wake on each post, or post quietly without waking anyone, and display recipients below their TaskForce bubbles.
- Removed Commander decision requests so Commanders use `consult_ask` for advice or out-of-authority decisions while the Commodore records and updates board decisions anytime, keeping existing decisions visible.

#### Fixed
- Keep live sidebar activity, member avatars, context menus, highlights, and editing controls available across connected consoles without switching away. Update both Desktop and the target Console; monitoring connections remain read-only.

#### Removed
- You no longer start a new objective from the sidebar, command palette, shortcut, or phone. Ask the commodore to open the work instead.
- Remove the floating top header chip and close button from the standalone Claude Code CLI overlay; press Ctrl+` or exit the CLI to close it.

### fleet-desktop

#### Changed
- Animate opening and closing the Fleet Browser shell with an asymmetric fade-and-glide transition, finishing immediately when reduced motion is enabled.

#### Fixed
- On Windows, restarting to install a Fleet Desktop update no longer opens the installer wizard. The app closes, installs quietly, and starts again on its own.

### fleet-mobile

#### Fixed
- Mobile screens draw behind the status bar and the home indicator, with only a short fade at the edges, instead of sitting inside a solid band.

#### Removed
- The phone no longer has a button that starts a new objective on its own.

## [1.303.0] - 2026-11-14

### fleet-console

#### Changed
- Opening a commander or a member shows the commodore's activity, info, and settings in the right sidebar again. The sidebar view of that objective's goal, members and missions, and results is gone.
- Antigravity's default model is now Gemini 4 Hydrogen, and saved Gemini 3.8 Flash selections ask you to pick a model again instead of switching automatically.

#### Fixed
- Restore sidebar shortcuts for a commander's goal, crew, and results. Desktop's home Console can also read another Console's goal and crew details and result list without switching; evidence contents remain available in the source Console.

### fleet-desktop

#### Fixed
- Fleet Browser opens Microsoft Teams again instead of a blank page.

### fleet-mobile

#### Changed
- When a remembered model is retired, the mobile new-session sheet keeps the model picker open so you can reselect before starting.

## [1.302.0] - 2026-11-13

### fleet-console

#### Changed
- Opening a commander or a member shows that objective in the right sidebar (goal, members and missions, and results) instead of the commodore's activity, info, and settings.

### fleet-desktop

#### Added
- In Fleet Desktop, commodores from every paired machine share one set of sidebar sections. Another machine's name sits beside that commodore, you can move it into any section, and you can create it on a chosen machine without leaving the window. A browser, the phone, or that machine's own Desktop with nothing paired still shows only that console's sections.

#### Fixed
- Fleet Browser pages, the toolbar menu, and the expanded tab list stay clickable after visiting a site that marks its page as a window drag area, such as the Microsoft Teams sign-in flow.
- Fleet Browser keeps your profile signed in after you quit Desktop and open it again. A temporary session still ends when Desktop quits.

## [1.301.0] - 2026-11-13

### fleet-console

#### Added
- Choose Gemini 4 Hydrogen, with low, medium, high, and xhigh effort, from the Antigravity models.

### fleet-desktop

#### Fixed
- Two remote consoles on the same address, with different ports, can both stay connected.

## [1.300.0] - 2026-11-13

### fleet-console

#### Changed
- Follow-up candidates the Commodore hands to you now appear as a card in the Commodore conversation, where you can adopt, discard, or return them right away, including after the objective is already complete.

### fleet-desktop

#### Fixed
- A remote Console in the sidebar shows that Console's commodore sections, in that Console's order, both while you are on it and while you look at it from another Console.
- When this computer's Console has no commodores, opening a remote Console no longer pins a "no commodores yet / switch to this console" card at the top of the sidebar. A quieter row still takes you back.
- The conversation header no longer adds a console name tag while you are on a remote Console.

## [1.299.0] - 2026-11-12

### fleet-console

#### Removed
- The read-only Fleet Browser viewer inside Console is gone; watching a Console's Fleet Browser from another computer now needs Fleet Desktop, and web and mobile screens no longer show it.

### fleet-desktop

#### Changed
- Watch a remote Console's Fleet Browser in the same Fleet Browser pane or window you use locally, view-only, with its spaces and tabs; the globe button on the remote Console opens it.
- Other Consoles in the sidebar now look like your own: each has its own section showing its commodores with their latest reply and their commanders in progress, and one click on a row opens it there while the sidebar keeps its order and scroll position.

#### Fixed
- Keep Fleet Desktop and its Fleet Browser clickable while a page's passkey or Windows Hello prompt, file picker, or download dialog is open on Windows, so the window no longer locks up on sign-in pages that start a passkey request. Passkey requests are no longer blocked from sites that probe for autofill.
- Start a WSL Console from the installed Fleet Desktop without it failing to launch; a runtime installed earlier is repaired on its next start, with no reinstall.

## [1.298.2] - 2026-11-12

### fleet-desktop

#### Fixed
- Fleet Browser pages no longer raise the Windows security prompt for passkey autofill checks, so the browser window stays responsive on sign-in pages that probe for it. Passkey or Windows Hello sign-ins you start yourself still work.
- Install and run a WSL Console trusting the distribution's system certificate store, as the Windows Console does, so certificate verification errors behind a TLS-inspecting proxy go away when its CA is installed in the distribution. Set `FLEET_CONSOLE_NO_SYSTEM_CA=1` to turn this off.

## [1.298.1] - 2026-11-12

Release v1.298.1

## [1.298.0] - 2026-11-11

### fleet-console

#### Added
- Watch the managing Fleet Desktop's live Fleet Browser tabs from remote and non-managing Console screens in a read-only viewer while agents continue browsing.

### fleet-desktop

#### Changed
- Keep Fleet Browser running exclusively on the Fleet Desktop that manages each native or WSL Console so remote connections, Console switches, and control changes no longer move or close open tabs. Consoles running without a managing Fleet Desktop cannot open Fleet Browser.

## [1.297.0] - 2026-11-11

### fleet-console

#### Changed
- AI Gateway routing chooses each Commander's and each member's model again, using the Commodore's or the Commander's own model and effort to decide; there is no separate routing model to set. A model you set yourself always wins, and a Commodore or Commander can still name one of the models you turned on.

#### Fixed
- A Commodore can start a Commander even when every model you turned on is close to its limit. If routing cannot decide, the model with the most quota headroom is used, and when all are near their limits, the one with the most quota left.

## [1.296.0] - 2026-11-11

### fleet-console

#### Added
- Choose Gemini 4 Carbon, with low, medium, and high effort, from the Antigravity models.

### fleet-desktop

#### Added
- On Windows, Fleet Desktop can manage the Console inside a WSL distribution. Add a distribution from "Add console", then start, stop, or restart its Console from its section in the sidebar; Desktop installs the runtime it needs in that distribution on the first start and finds the Console again after Desktop restarts. Quitting Fleet Desktop stops the WSL Consoles it manages. The first start needs `python3`, `make`, and `g++` in the distribution.
- Update a managed WSL console's runtime from its management window when a newer version is available, with confirmation before stopping it and the previous installation preserved if installation fails.

## [1.295.0] - 2026-11-10

### fleet-console

#### Added
- Agents can answer a page's alert or confirm dialog in the Fleet Browser, and browser tools report an open dialog right away instead of waiting.
- When a commodore itself is using the Fleet Browser, its row in the sidebar and the browser button in its conversation now show it, the same way they do for an objective's commander.
- Stop a Commodore's running turn from the message box. The conversation and its history stay, and the Commodore picks up again with your next message.

#### Changed
- An objective no longer keeps a Commander model before it is planned or started. The model is chosen at that moment, including for an objective that already had one stored. On a not-started objective with no members, the Members mark in the sidebar row is dimmed like the Evidence mark.
- In Fleet Desktop, the sidebar lists the commodores of the console you are on at the top, and each console you have added as a row beneath them with that console's commodores nested under the row, replacing the remote console button. Commodores of the consoles you are not on appear dimmed; press one to switch to that console and open its conversation. Add a console, or manage or rename the console you are on, from the + menu at the top of the sidebar. A console lists its commodores once it runs this version or later, and viewing the list never takes control of that console. If its certificate has changed, Check the certificate opens the same window as adding a console, and that console's row stays at the top of the list while you scroll.
- Choose whether delegation can use high effort for each AI Gateway model, just like xhigh and max. High starts enabled for new models and stays enabled for existing selections after updating.
- Edit objective briefings, success criteria, and member details in the objective and mission popups. Objective conversations keep the Commodore in the right sidebar instead of opening a separate objective board.

#### Fixed
- In the light theme, text in conversations is easier to read: the note beside the recipient in your own messages ("Commencing", "Asking for a plan"), your message bubbles, faint labels such as times and hints, and code highlighting no longer fade into their background. Faint labels elsewhere in the light theme are darker too.
- The vertical-layout switch in the mission popup now responds wherever you click it.

#### Removed
- The Library window is gone. Opening evidence from a commander row, a mission, or objective details now goes straight to the evidence viewer, including shared files.
- The view mode choice is gone from the sidebar menu and from the mobile settings. Console now always picks the mobile or desktop layout from the device and window width, and a previously saved choice no longer applies.

### fleet-desktop

#### Added
- While an agent is working in a Fleet Browser tab, your clicks and keys no longer reach that page, and a pill at the bottom lets you take over, hand control back, or stop the agent. The agent is told when you take over, waits until you return control, and can ask you for a step such as signing in; a space waiting on you is marked in the space grid.
- Right-click the Fleet Browser tab strip to open a new tab, show the tabs horizontally above the address bar, collapse them, or turn off auto-expand. The layout you choose is kept the next time you open the app.
- See when the Console that Fleet Desktop manages has stopped, and start it again from its section in the sidebar. A new management view shows who manages each Console on this computer and lets you restart the one Desktop manages.

#### Changed
- Page alert and confirm dialogs in the Fleet Browser now open inside the browser instead of as a separate system window, so you or an agent can answer them there.
- The page itself now shows that an agent is working in it, with an animation and the agent's moving cursor, instead of tinting the address bar and tab strip. None of it appears in the screenshots the agent takes.
- Fleet Browser now gives each commodore one space shared with its objectives, and a spaces button next to the tools menu opens a grid where you switch between those spaces and your own default space. Update both Fleet Desktop and Console: the browser stays closed while only one of them is updated.
- A commodore's space holds up to 16 tabs, and the browser up to 32 across all spaces.
- The Fleet Browser's vertical tab strip now expands and collapses smoothly when you point at it.

#### Fixed
- On Windows, opening the Fleet Browser pane no longer leaves an empty gap that pushed the top-row close and browser buttons to the left, and the line under the browser's address bar now continues beneath the window buttons.

## [1.294.0] - 2026-11-09

### fleet-console

#### Added
- Show a Commander's consultations with its Commodore in both the Commander and Commodore chats, including whether the answer has reached the Commander yet.

#### Changed
- Consolidated the commander row library action into the existing results window and removed the manual mission list toggle.

### fleet-desktop

#### Changed
- The Fleet Browser now opens as a pane on the right of the main window, drawn entirely by Desktop, and you can drag the divider to resize it. The page follows window and divider resizing immediately, and the address bar, tab rail, menus and annotation editor no longer flicker or show half-painted hover states. The browser can still be detached into its own window.
- The browser toolbar is now just the address bar, a detach button and a Chrome-style more menu (screenshot, annotate, open in your browser, session and viewport), the tab rail has a minimal Chrome-style new-tab button, and the browser follows the Console theme and zoom as soon as you change them.
- Open the Desktop window larger by default, and reopen it where you left it, at the same size and maximized state.

## [1.293.0] - 2026-11-09

### fleet-console

#### Changed
- In the commander list, clicking the commander avatar now opens a goal popup, and hovering reveals goal, crew, and library actions on both sidebars.
- Moved retrospect and follow-up candidates to the bottom of the goal tab, keeping the results tab focused on evidence and the shared folder with quick switching.

#### Fixed
- Fleet Browser's vertical tab strip buttons (tabs, pin, and new tab) can be clicked again while a web page is open.

## [1.292.0] - 2026-11-08

### fleet-console

#### Added
- Commanders can ask their Commodore for asynchronous context or advice without creating a decision request, with questions and replies preserved on the objective board.

#### Changed
- Resume and restore objectives in fresh sessions by default without carrying over past conversational turns.
- In the left and right sidebar commander lists, place the mission progress gauge before the status phrase so the gauge start position stays fixed regardless of text length.

#### Fixed
- TaskForces now appear on the mobile home next to commodores, so you can reopen one after leaving it.

## [1.291.1] - 2026-11-08

Release v1.291.1

## [1.291.0] - 2026-11-08

### fleet-console

#### Added
- Optionally open Fleet Browser in a separate Desktop window, then return it to its panel without reopening your tabs.
- Promoted the Quaker deputies Tori, Bori and Dori to commodores: pick one as a commodore's avatar with its signature color, and its replies take on that character's voice from the next turn.

#### Changed
- Fleet Browser tabs now sit in a slim vertical strip on the left, in both the side panel and the separate window. It opens when you point at it and can be pinned open.
- Every commodore and Objective now shares one Fleet Browser with the same tabs and sign-ins, and it stays open, in the side panel or the separate window, when you switch between them.

#### Removed
- Removed the Quaker deputies (the adjutant flock) from Fleet Console; their characters now live on as promoted commodores.
- Removed ULTRACODE launch effort, composer recognition and notices, mobile toggle, and runtime orchestration flags across Fleet Console.

## [1.290.0] - 2026-11-07

### fleet-console

#### Added
- Show each Commodore's sidebar section as a colored chip before its name in Commodore and TaskForce chats.

#### Changed
- The narrow left sidebar now shows only commodore avatars separated by thin dividers, and you can drag the sidebar edge to snap into it without shrinking the window.
- The context and approval buttons now sit next to the chat name, centered with it in the chat column, so the browser gets more room.

## [1.289.0] - 2026-11-07

### fleet-console

#### Added
- Mark an objective for Today or set its due date from the objective's right-click menu.

#### Changed
- Fleet Browser now opens as part of the conversation screen instead of a separate panel: it unfolds from the globe button at the top, its tabs sit beside that button, and closing folds it back in. The conversation title stays centered over the chat.
- Each Commodore now has one Fleet Browser shared with its Objectives, divided into spaces shown like Chrome tab groups: the Commodore has its own space, and each Objective's Commander and members share one. Opening the browser from any of these conversations shows every space, so you can look at another space's pages, while other Commodores' browsers stay separate.
- Agents keep working in their own space: what you open on screen no longer changes which tab they act on, their actions no longer switch the tab you are looking at, and pages in other spaces are read-only to them.
- Commodore browser tabs now stay open after the Commodore's conversation ends, until Console stops; signing in or choosing a saved profile applies to the whole browser.
- Show what the Commodore, Commander, and members are doing (thinking, reading files, running a command, and so on) in the conversation's working line and the sidebar, instead of only "Working".
- Objective detail sections now share a single divider line instead of icons and titles, and collapsible sections open and close when you press their divider.
- The member list in objective detail now uses the same member rows everywhere.
- The Objective, Members, or Library section you expand on the right sidebar's Tasks rows now follows the active objective, so it stays open as you switch objectives or commanders.

#### Fixed
- Long approval and board-decision titles no longer make the notification popover scroll sideways, and board decision requests now count on the bell badge.
- Removed Files, Repository, and Shell panels no longer linger as empty panels; saved layouts with those panels open cleanly instead.

#### Removed
- Tool panels beside the conversation can no longer be dragged or moved between columns or below the conversation. They stack in one column on the right, and existing arrangements open in that column.
- The objective window no longer shows manual add or schedule controls. Missions, members, criteria, and deadlines are managed through the commander.
- The Objective, Members, and Library buttons and their floating window are gone from the top of commander and member chats; use the buttons on the right sidebar's Tasks rows instead.
- The per-objective accent color is gone, including its sidebar menu picker, palette command, and Console Use action. Previously saved accent colors are ignored.

### fleet-desktop

#### Fixed
- Menus and popovers that open over the Fleet Browser now appear on top of the page while it keeps rendering, instead of freezing it or hiding behind it.

## [1.288.0] - 2026-11-07

### fleet-console

#### Added
- The Commander model picker in Commodore settings offers "Commodore decides" again, so the Commodore picks the Commander model for each objective.
- The Commodore and Commander model pickers list a Fast option separately for models that support it, and that choice applies to those sessions ahead of the AI Gateway Fast toggle.
- Hide not-started and finished objectives in the left sidebar from a commodore's ... menu; they are shown by default.

#### Changed
- In a commander or member chat, the title chip now shows the commodore next to the objective, and its Objective, Members, and Library buttons open one floating window you can move and resize, like the results window.
- Opening an objective no longer changes the right sidebar: it keeps showing that commodore's Tasks, Info, and Settings and stays open or closed as you left it.
- Objective, Members, and Library buttons are back on the right sidebar's Tasks rows and expand that section under the row.

## [1.287.0] - 2026-11-07

### fleet-console

#### Changed
- Each Codex model is one choice with a 500,000-token window, and Fast is a switch on that model instead of a second model or a context-window picker.
- Model lists no longer add 1M, Fast, or "(1M Context)" labels.
- Compact timing follows each model's real window and your compact point in Claude Code settings, instead of an environment variable.

#### Fixed
- A conversation that outgrows a model's real window can compact and continue instead of staying stuck.

## [1.286.0] - 2026-11-06

### fleet-console

#### Added
- Choose Claude Code auto memory for future Commanders in Commodore settings, enabled by default. New members inherit their Commander's creation-time setting; existing sessions and memories are kept, and Commodores continue using Fleet memory instead.

#### Changed
- With the commander list on the right, clicking an objective in the Commodore's Tasks tab now opens a summary popup where you can check status, criteria and recent results and change the due date; clicking its mission gauge shows the missions together with the member roster.
- Commodores now choose each Commander's model, and Commanders each member's model, from AI Gateway candidates: the models you turned on, ordered by remaining quota, without providers that are close to their limit. A member you add without a model waits until its Commander picks one.
- AI Gateway settings show the candidate list Commodores and Commanders receive, including models left out of it, in place of the routing settings and routing test.
- Commodores now pick Commander models only from the models you turned on in AI Gateway. A new objective whose Commander would run on a model you turned off is refused with a short reason instead of starting on it.
- Disable Claude's built-in skills in SDK-powered Commodore, Commander, and member sessions. Other skills remain available, except any user, project, or plugin skill named `plugin-authoring` is also disabled.

#### Fixed
- Tools sent to Codex stay out of strict mode unless the tool explicitly turns strict on, so optional arguments are not all required.
- Clicking the open tab on the commander's right sidebar again keeps that tab and the sidebar open. Switching to another tab still works.

#### Removed
- Removed AI routing through Jev or a routing model. Subagents and Workflow stages now get their model from a fixed quota rule; TypeSafe sign-in remains available.
- Removed the commander list left/right placement switch. The list now appears on both sides, so the placement setting, its sidebar controls, and the move notification are gone.
- Selecting a goal in the Tasks tab now opens its commander conversation directly instead of showing a summary popup. The missions gauge popup stays as it is.
- The per-objective delegate-to-Commodore switch is gone: every objective now runs under the Commodore's operation as if delegated, and board monitoring applies to all objectives.

## [1.285.0] - 2026-11-05

### fleet-console

#### Added
- See which skills are loaded into a session's context in the context window popover, grouped by source like MCP tools, with each skill's token share.
- Commodores can use the MCP servers, skills, and enabled plugins from your own Claude Code setup alongside Fleet's; when a name matches, Fleet's version wins, and your Claude Code instructions, hooks, permissions, and other settings still stay out.
- Ask your Commodore to start a new objective with a specific Commander model and reasoning effort; without one, it keeps your Commander setting.
- Choose the reasoning effort of the AI model that assigns delegated work, with the same effort gauge used elsewhere. Leaving it unset still uses low, or the lowest level that model allows.
- Press Ctrl+` to open a plain Claude Code CLI over the conversation area that works through the AI Gateway in the Theater you are viewing; closing it brings back your conversation, and reopening it returns to the same session while the Console keeps running.

#### Changed
- The Commodore system instructions setting is now a single on/off switch for Claude Code's default system instructions; writing your own instructions is no longer supported, and instructions you saved earlier are kept but no longer applied.
- The approval control in the conversation toolbar now matches the tool buttons beside it: a flat 30px button, square when nothing is waiting. The toolbar stays above the context-rail chip so that chip cannot cover the tools.

#### Fixed
- The Commodore's context window popover now shows the same per-category breakdown as Commanders and members when the Commodore runs on an AI Gateway model.

#### Removed
- The Commodore no longer loads a Theater's project skills. Theater folders stay open as extra directories, and objective Commanders and members still use those skills. Restart the Commodore session to drop skills an already-open session still has.
- Objective sessions now open only as chat. The control that switched a session between chat and the terminal is gone. A session already running in the terminal is left running, and the next time you open that objective it opens as chat; its transcript stays.

## [1.284.1] - 2026-11-05

### fleet-console

#### Fixed
- Codex models in AI Gateway, such as GPT-6.1 Sol and Terra, no longer fail every turn after a conversation compaction with `API Error: 500 ... (reading 'filter')`.

## [1.284.0] - 2026-11-05

### fleet-console

#### Changed
- The approval list opens under the bell and stays with it when the side panel or window moves, and the bell swings once when a new request arrives.

## [1.283.1] - 2026-11-05

Release v1.283.1

## [1.283.0] - 2026-11-04

### fleet-console

#### Added
- Answer computer use, commodore description changes, and intel additions, edits, and removals from one list at the top of the desktop. The same list opens from the mobile banner and Needs attention. Nothing changes until you approve it, and a finished request leaves the list.
- Replay every new feature card from the Help menu, paging through them in order.
- Leave a Commodore's Commander on routing, and the first time that Commander starts, AI Gateway chooses the model from the objective briefing.
- Add a TaskForce bubble color setting under Appearance so you can turn speaker-colored TaskForce message borders on when you want them, with the default off.

#### Changed
- AI Gateway settings list each model on one line: turn it on to make it a delegation candidate, pick one context window and Fast, and keep low-high on while xhigh and max stay optional.
- Console model menus and Claude Code /model now list every model and effort from signed-in providers, whether or not that model is a delegation candidate. Signed-out providers stay hidden. Turning off the Claude usage connection does not hide Claude models. Delegation offers the same set: an enabled model whose provider is not signed in is not assigned.
- Existing AI Gateway selections drop host-only models from the delegation list, keep one variant per model (the largest context window), and fill in low-high. A new install starts its default models at low-high too, with xhigh and max off.
- The context window floats over the chat as avatar rings, and its breakdown uses a color for each category.
- Member model menus share one Routing choice, and a member saved to follow the Commander's model is treated as routing.
- Manage plugins from the sidebar, pick a scope, and choose per plugin whether commander and member sessions load it. Commodore sessions still load every installed plugin.
- Outline each commodore's TaskForce messages in their name color, so speakers are easier to tell apart while reading a long discussion.

#### Removed
- The one-task-only allowance for console use and computer use. You can decline a request or keep allowing it until you turn the switch off.
- Removed the unused Files, Repository, and Shell panels from Console. Agent terminals and all other surfaces keep working as before.

## [1.282.1] - 2026-11-04

Release v1.282.1

## [1.282.0] - 2026-11-04

### fleet-console

#### Added
- Add an experiment to open objective commander and member sessions fresh on restart, restore, or after stop without loading past turns into the model context.

## [1.281.1] - 2026-11-03

Release v1.281.1

## [1.281.0] - 2026-11-03

### fleet-console

#### Added
- Mark up an image before you send it: draw, cover a region, then save. Until you send, you can put the original back.
- Attach up to 15 images in one message, instead of 4.
- See each session's context window in a rail beside the conversation, with the Commodore, Commander and every member on its own card; it folds into chips as the window narrows and can be switched off.

#### Changed
- Tidy the commander lists: in the right task tab, not-started and done objectives now sit in their own collapsible sections below the active ones, and in the left sidebar a hover menu on each commodore replaces the repeated sort, new-objective, and placement buttons.
- Moving to a commodore in the left sidebar now opens its objectives automatically; turn on Keep lists expanded to keep earlier commodores open, and select the active commodore again to fold it.
- Commanders can redirect a member while it is still working: messages between a commander and its members reach a running turn right away, and messages to a sleeping or restarting member are kept and delivered once it is back.

#### Fixed
- Objective conversations no longer show internal session names in place of the commander or member role.
- A pending decision request now stays visible on its sidebar commodore avatar after opening the chat and leaving without answering, until it is answered or withdrawn.
- Wake the Commodore when the group goes fully idle again after new work, even when the board itself did not change.

#### Removed
- The context arc beside the message box is gone; the rail replaces it.

## [1.280.0] - 2026-11-02

### fleet-console

#### Added
- Choose how many turns Commodores may discuss in a row in each TaskForce: 15, 25, or no limit. TaskForces start at 15, replacing the fixed 12.

## [1.279.0] - 2026-11-02

### fleet-console

#### Changed
- Group TaskForce activity by objective, with expandable logs showing who acted and when.
- Match speaker names to their avatar colors in Commodore and Commander chats, as in TaskForce rooms.
- Answer delegated objectives' decisions directly in the Commodore chat when the Commodore hands them to you, without opening each objective.

#### Fixed
- Find TaskForce groups by name with Cmd+K and start typing without another click after switching to a TaskForce or Commodore conversation.

## [1.278.1] - 2026-11-02

### fleet-console

#### Fixed
- Global plugins now show available updates and can be updated from their menu or the plugin manager.

## [1.278.0] - 2026-11-02

### fleet-console

#### Added
- Commodores can search their retained conversations and TaskForce discussions they participated in to continue earlier requests and decisions after a fresh session, while keeping other Commodores' words clearly attributed.
- Objectives can retain the TaskForce conversation that prompted them, giving the Commodore context for later replies without automatically forwarding updates.

## [1.277.1] - 2026-11-02

### fleet-console

#### Changed
- Commodores can archive completed objectives without waiting for your message, including turns woken by routines.

## [1.277.0] - 2026-11-01

### fleet-console

#### Added
- When you ask a Commodore to create a new Commodore, it can set the new Commodore's model and its Commanders' model right away; unnamed ones start at Opus high and Opus medium.

#### Fixed
- TaskForce chats and their Activity tab now show the objective's title for board actions such as Plan requests, instead of an objective ID.

#### Removed
- Remove GPT-6 Sol from the Codex model loadout in favor of GPT-6.1 Sol. Saved selections that chose it stay stored and fall back to the roster fallback instead of launching it.

## [1.276.0] - 2026-11-01

### fleet-console

#### Added
- The Commodore's mongle avatar now acts out what it is doing mid-turn (reading, editing, running, searching and more), just like a commander's.
- Show images sent and received between Commodores as thumbnails in the delegation view; selecting one opens the full preview.
- Forward images between Commodores with a message; the recipient can keep them on an objective without asking the person to resend.
- Files, Repository, and Shell are back in the Commodore conversation, each with its own Theater picker next to the panel title, so panels can look at different Theaters side by side.
- Clicking a file link in a Commander, member, or objective chat now opens a read-only preview above the chat instead of a tool panel.
- Learn how Fleet works from the Help menu: "Fleet at a glance" walks through the structure and AI techniques with short motion scenes.
- Meet TaskForce with a one-time intro card: see how Commodores judge together and turn it into an objective, then jump to Settings to try it.

#### Changed
- Wherever the Console said the Commodore is answering, it now uses the Commodore's alias ("Nova answering"), and board headers and board lines use the alias too.
- Messages the Commodore sends to the board now appear on the right as outlined bubbles in the commander's color, so they no longer look like the commander's own replies.
- In the right sidebar's commander list, each row has Objective, Members, and Library glyphs left of the delegate button: a glyph expands only that section below the row without moving the chat, and clicking the row title moves only the chat.
- An expanded row no longer shows a tab bar; Today and Due sit centered at the top of the Objective section in their current style.
- In the right sidebar's Tasks tab, clicking the selected objective again returns the chat to the Commodore, so you can switch between an objective and its Commodore with one row.
- File, Repository, and Shell tools no longer appear in Commander, member, or ordinary objective conversations.
- Each Shell now belongs to one of the Commodore's Theaters and stays alive when you switch panels; removing a Theater ends its Shell, asking first only while a command is running.
- Browse shared files by type in the Library and move between shared files or mission results without closing the viewer.
- TaskForce is now an experiment: turn it on in Settings > Experiments to see TaskForces and create new ones. Your existing TaskForces are kept and come back when you turn it on.
- TaskForce chats now use the same composer as Commodore chats, so you can mention members with @ and attach images, and the Quota summary appears above it.
- TaskForces sit in the Commodore list like Commodores: drag them into order or into your sections, right-click to delete, and see members as a compact avatar grid.
- The TaskForce side panel is simpler: its Details tab shows the topic, which you edit like a Commodore description, with the members below it; clicking a member opens their 1:1 chat.
- The right sidebar stays open or closed as you move between Commodore chats, TaskForces, and the New Objective screen, which now shows its Commodore's tabs.
- TaskForce member adding now opens a search dropdown under '+ Add members': type to filter Commodores and pick one, instead of listing every Commodore as pills.
- Confirmation dialogs now ask a single question with two equal-sized pill buttons, so destructive choices look the same everywhere.

#### Fixed
- TaskForce members now see what other members said, even when they were answering at the same time, so they can build on each other's replies.

#### Removed
- The retired Codex button is gone from the top toolbar, and the Wiki shortcut is gone from the mobile shortcuts. Your existing documents stay on your computer untouched.
- Removed "Show the screen guide" from the Help menu; the motion guide above replaces it and opens once on a fresh install's first launch.
- TaskForces no longer have a finished state or a finish/reopen action; delete a TaskForce when you are done. Previously finished TaskForces reopen as ordinary ones.
- Stop showing feature tours and rail entry hints. The first-run commissioning guide still appears for new consoles.

### fleet-mobile

#### Added
- Screens now use the status-bar and gesture-bar areas, with content fading out behind controls that stay clear of them.

## [1.275.0] - 2026-10-31

### fleet-console

#### Added
- Commodores and Commanders can search past objectives, archived ones included, to find earlier decisions, retrospectives, mission records and PRs without opening each objective.
- Install plugins globally for every Commodore and their commander and member sessions, with global installations taking precedence over matching Commodore plugins in new sessions.
- Organize the mobile home commodore list with the same sections as desktop, and collapse sections or move commodores between them.
- The commodore panel's Routines tab is now the Tasks tab. With the list on the right, the tab shows the commanders as goal cards above the routines.
- With the list on the right, choosing a commander opens its chat in the center and expands its goal, crew and library under its row in the Tasks tab.
- Fold the not-started and finished group in the commander list; it stays folded the next time you open Console.
- Create a TaskForce to bring multiple Commodores together around a topic, follow their discussion and actions, and finish or reopen the topic without mixing it into their 1:1 conversations.

#### Changed
- Mark completed objectives in the commander list with a check glyph instead of their completion date, so they stand apart from not-started ones at a glance.
- The commander list no longer appears inside chats. Keep it in the left or right sidebar from the list header; the move shows a short undo notice.

#### Fixed
- Routines you ask the Commodore to set up can now archive completed objectives; routines it sets up on its own still cannot. For a routine created before this update, confirm it with the Commodore once in a message.

#### Removed
- Objective commanders and members no longer use the Console. The Console use switch is gone from the commander menu, and rows are no longer wrapped in a pulse when the Console is used. The adjutant keeps Console use.

## [1.274.0] - 2026-10-31

### fleet-console

#### Changed
- Objective board commands such as Commence and Plan again now take the Commander's avatar color, with the next step filled and other choices outlined, and respond when you hover, focus, or press them.
- Show not-started and completed objectives in the commander list as one compact list, ordered by due date with recent completions last, and put each objective's due or completion date where its avatar was. The separate collapsible Not started and Done sections are gone on desktop.
- Choose whether each Commodore's Commanders may use subagents, without changing members' own permissions or redirecting calls to Objectives members.
- Keep Commodore panels focused with collapsible instructions and descriptions, consistent section headings, and deletion kept in the context menu instead of panel settings.
- The Commodore's objective log now sits at the bottom of the Info tab instead of a separate Log tab, one line per recent objective that expands to its actions, with more shown on demand. On phones it replaces the Objectives row in the Commodore profile.
- Menus, popovers, and dialogs share a smaller, lighter look in both themes, and menus opened with the mouse no longer start with an item highlighted.
- Cmd+K and Cmd+P now open one centered search that lists goals, commanders, files, and commands together.
- The light theme now uses clean neutral grays instead of the warm oatmeal tint.
- Markdown in chat, files, and notes now reads as quiet body text, with modest headings and without brass rules or boxed code.
- Add plugins is easier to scan: the list shows each marketplace's plugins as one-line rows, a plugin's details group what it includes into counted sections with its facts in one About card, and Back and Close are icon buttons in the same place on the list and the details.
- Relay conversations now expand the conversation header to show its owner and their peers, without a duplicate participant chip in the chat.

#### Fixed
- The Commodore panel now keeps the tab you chose, such as Routines, when you come back from a Commander instead of switching to Info.

## [1.273.0] - 2026-10-30

### fleet-console

#### Added
- Organize sidebar commodores into named sections, with shared grouping and collapse state across devices connected to the same Console.

## [1.272.3] - 2026-10-30

### fleet-console

#### Changed
- Cmd+K search no longer lists archived items; open the archive to find them.
- The Commodore chat now shows only the conversation, without wake-up, new-session, restart, stop, or context-compaction lines; errors and model-fallback notices still appear.

#### Fixed
- Opening a chat from Cmd+K now puts the cursor in its message box, and a mouse pointer left resting over the results no longer changes the selection.

## [1.272.2] - 2026-10-30

### fleet-console

#### Fixed
- When a commodore or commander draws a card with a mistake in it, the chat shows the rest of the card instead of its raw code, and a card with nothing left to draw stays hidden.
- Marketplace refresh now finds updates for installed plugins without a declared version, while still asking you to trust new executable commands.

## [1.272.1] - 2026-10-30

### fleet-console

#### Fixed
- File links in a conversation now open on the phone instead of getting stuck while loading.
- Commodore plugins whose MCP servers sign in with a header script or connect over WebSocket now connect in the Commodore's own conversation, as they already did in its objectives; the header script also appears among the commands you review before trusting the plugin.
- Restarting Console no longer wakes Commodores that have nothing new to handle; a wake cut off by the shutdown still reaches the Commodore on the next start.

## [1.272.0] - 2026-10-29

### fleet-console

#### Added
- Rename a Commodore right from the head of the conversation's right panel, the same way you rename an Objective.
- Sign in to a Commodore plugin's MCP server, or enter the key it asks for, from the plugin list in the Commodore's settings; the Commodore and its objectives share the sign-in.
- See installed plugin versions and update them from their row menu, reviewing any new commands before trusting them.

#### Changed
- Commodore Directive and Memory tabs are now one Info tab: the Commodore's description, intel, and memory in one place. The directive becomes the Commodore's description, and existing directive text carries over.
- Memory groups start collapsed, and Memory search highlights the matching words.
- '@' mention lists now show each avatar, name and kind on one line in a compact popup, and mentions inside messages and the composer appear as a quiet avatar and name instead of a highlighted chip.
- Text actions in chat, including the working line, now highlight on hover the same way speaker names do instead of being underlined.
- Turn a marketplace on or off by clicking its tile, which lights up while it is on, and plugin screens drop their extra explanatory text.
- Plugin actions, including removal, now open from the plugin row's menu (right-click, or long-press on a phone).
- Click or tap Commodore plugin and routine rows to open their details and actions in one menu.
- Menus and popovers, including context menus and the composer's + menu, now share one quieter, more compact look, and menus that used to open past the window edge stay on screen.
- The gold accent is gone: keyboard focus and inputs such as rename fields show a soft highlight instead of a gold outline.
- The app menu button at the bottom of the sidebar is smaller, and the Fleet emblem beside it is removed.

#### Fixed
- Hovering a plugin card in Add plugins now highlights the whole card instead of only its upper part.
- Start Console much faster when you have many objectives or PR results, and stop restarts from moving finished sessions to the top of recent activity.
- A decision request waiting for your answer is no longer discarded when the Commander asks something else; the Commander is told to withdraw it first.
- Show the update notice above the app menu button without opening the menu, instead of popping up over the open menu.

#### Removed
- Removed the Console Use tools that let agents read a Theater's Repository and File Explorer panels; agents read files and Git state with their own tools.

## [1.271.0] - 2026-10-29

### fleet-console

#### Removed
- Retire the Codex wiki in favor of decisions, results, and retrospectives kept with each objective. Existing documents stay untouched: the Codex button opens their folder on desktop, while the mobile shortcut shows its location.

## [1.270.0] - 2026-10-29

### fleet-console

#### Added
- Long-press a commander in the phone's list to rename or archive it, just like the conversation menu.

#### Changed
- Briefing images open in the movable results window instead of a modal, so they stay open while you chat.
- Add project folders to the commodore you are viewing instead of a shared Theater list. The first run starts by creating a commodore, and each folder lives under the commodore that owns it.

#### Fixed
- On a phone, an objective's brief now shows the images attached on the desktop; tap one to view it full screen.
- Keep the commodore you chose on your device, and open shared conversation links in the same conversation on desktop.
- On smaller windows, opening the details panel or the commander list beside a chat no longer squeezes the conversation and its input box; the other side panel or the sidebar steps aside instead.
- Members and model pickers still set to a removed provider's model now name that provider and mark it as removed, instead of looking like a model turned off in AI Gateway, so you know to choose another model.

#### Removed
- Cards from the Commodore and Commanders no longer offer a row of one-click answer choices. In earlier cards that had one, the rest of the card still appears and only the choices are gone.

#### Breaking Changes
- Retire the Console-wide Theater registration APIs. Integrations must use the owning Commodore's folder APIs; existing Objectives keep their working folders.

### fleet-desktop

#### Fixed
- Clearing your Fleet Browser profile now also removes cached copies of the pages you visited, instead of leaving them on disk.

## [1.269.0] - 2026-10-28

### fleet-console

#### Added
- Revisit pages from Fleet Browser history or imported Chrome history through address-bar suggestions with site icons, even when online search suggestions are off.
- Ask your Commodore to create another Commodore with its own Theaters, a directive, and selected context and memories.
- Ask your Commodore to contact another by name or @mention, and revisit their exchange and records from the conversation.
- Close a decision request without deciding: a quiet "No decision" button next to Answer on desktop and Send on the mobile layout closes the whole request, and the decision history keeps it as "No decision".
- Browse an objective's shared folder, where the Commander and members leave files for each other, from the new Library tab (formerly Results) on desktop, phone and remote access: images and text open in a read-only preview, and other files download.

#### Changed
- Ask the Commodore to schedule recurring or one-time routines, then toggle or remove them in its Routines tab. Patrol intervals and scheduled stopping are removed: previous settings are discarded, and all Commodores now respond to events without a fixed wake interval.

## [1.268.0] - 2026-10-28

### fleet-console

#### Added
- Show Google search suggestions as you type in the Fleet Browser address bar once you turn them on; URLs and local addresses are never sent.

## [1.267.1] - 2026-10-28

### fleet-console

#### Fixed
- The commander list inside chat now stays expanded when you switch commanders, and remembers its state after a reload.

## [1.267.0] - 2026-10-28

### fleet-console

#### Added
- Collapse or expand each commodore's commander list in the sidebar. Your choice is remembered per commodore, even across restarts.

#### Removed
- Removed the Cursor provider. Choose another provider for sessions that used Cursor; xAI remains available separately.

### fleet-mobile

#### Fixed
- Routing tests and other slow requests no longer fail with a "Bad gateway" error when the decision takes longer than a few seconds.

## [1.266.0] - 2026-10-27

### fleet-console

#### Changed
- On a phone, a commander session opens as a profile of sections (info, objective, members, and results) instead of a tab strip. Browser, button, and system back each return to that profile, and one more back leaves the session. Today and the due date stay on the objective section; decision and launch actions sit below the section list.
- Theaters in the new session picker, the command palette, and the mobile sheets now show a Theater mark instead of a commodore face, and each commodore keeps its own face even when several commodores share the same folder. Palette Theater rows are found by the Theater name, not a commodore alias.

## [1.265.2] - 2026-10-27

### fleet-console

#### Fixed
- Muse Code no longer shows a "no usage window" notice in the quota panel or gets passed over when models are assigned; an idle subscription now reads as unused, alongside the last weekly reading.

## [1.265.1] - 2026-10-27

### fleet-console

#### Changed
- The desktop commander list no longer shows a count in its header: Sort and New session sit on the left, and the placement buttons stay on the right. The list opened inside a chat is narrower, so less empty space sits between a row's progress and the hand-off mark.

#### Fixed
- The narrow sidebar shows only each commodore's avatar again, without the name or status drawn on top of it.

## [1.265.0] - 2026-10-27

### fleet-console

#### Added
- See in the commander list when a commander or its member is using Fleet Browser, Console Use, or Computer Use, shown with a quiet wave over that row's status line.
- Console now includes the community plugin marketplace with the official one. A new setup turns on only those two; the other included marketplaces stay listed but start off. A marketplace you already chose a plugin from stays on.
- Selecting a plugin in Add plugins now opens its details in the same window: the full description, included skills, commands, agents, hooks and MCP servers, the commands it runs, links, license and README. You can install or remove it there, and Back or Escape returns to the list where you left off.

#### Changed
- Once an older Console's objectives have moved to a commodore, Console removes their old copies; objectives it could not move are kept.
- Browse and search archived objectives by Commodore, with clearer ownership when restoring or deleting a selection.
- On a phone, the commodore and commander chips open that conversation's details, and the button beside them opens the commander list.
- Browse results across missions in a movable, resizable window that stays open while you chat; on mobile, switch missions within the full-screen viewer.
- The Commodore now picks up a criteria proposal, a lineup ready to commence or a review once the Commander has rested for a minute, even while members are still working, instead of waiting for the whole group to go idle.
- The commodore Log tab is back to the left of Directive. Choosing an entry still jumps to that turn, and selecting a commander no longer unfolds a short activity list under the row.
- When another device connects, the one that was disconnected can take control back without a new access link. On Desktop it can return to this computer's Console instead of opening the host list. A browser has no local Console to return to, so that action stays hidden.

#### Fixed
- Console no longer fails to start when two commodores share a Theater that held objectives from an older Console: those objectives move to one commodore only, and a Console already stuck this way starts again.
- Opening a commander the commodore created now opens the right sidebar even when several commodores share a Theater or one commodore has more than one, without using another commodore's data.
- The commander list in chat collapses with one chevron, shows a name when you hover a collapsed face, keeps the sort menu inside the list, and sits flush with the chat.
- A commodore now shows the same avatar in its chat working line and messages as on its card and in the list.
- Choosing a Log entry scrolls the commodore chat to that turn. Visiting another commander and coming back shows the latest message, and choosing the entry again jumps once more.
- Choosing a goal title in the commodore Log opens that goal, the same way other goal links in the chat do.
- Opening a new session keeps the commodore you were viewing selected, including when starting from an objective that has not launched yet.

## [1.264.0] - 2026-10-27

### fleet-console

#### Changed
- The sidebar commander list sits tighter and scrolls with the sidebar, so every commander stays in reach.
- Opening commanders beside the chat widens that column and narrows the chat, instead of covering the conversation. Hover no longer opens the list.
- Not-started and finished commanders stay in their own sections, in the same order as the list, and each section remembers if you folded it.

## [1.263.1] - 2026-10-27

### fleet-console

#### Fixed
- Right-click a commander in the sidebar or beside the chat to open, rename, group, or archive it again.

## [1.263.0] - 2026-10-27

### fleet-console

#### Changed
- Show a commodore's commanders under that commodore in the sidebar while its conversation is open, and move the same list to either side of the chat from icons in the list. The commodore stays highlighted, and the in-chat list stays open when you switch commanders or after you open it with the arrow.

#### Fixed
- Wide tables and cards in commodore and commander chats use the full bubble width, and anything wider scrolls inside the bubble instead of being cut off.

## [1.262.0] - 2026-10-27

### fleet-console

#### Added
- Settings now has a Marketplaces section with Anthropic's Claude Code plugin marketplaces built in, and you can add your own marketplace from a GitHub repository, a git address (https or ssh) or a marketplace.json URL.
- Each Commodore can install plugins from those marketplaces in its settings; they load from its next turn and in the Commanders and members of its objectives, and a plugin that runs commands asks for your confirmation first.
- Offer GPT-6.1 Terra in the Codex model loadout, with 500K, 524K, and 1M context variants and a Fast twin.

#### Changed
- Switch between a commodore and its commanders from a compact list beside the conversation, with sorting and mission progress in the expanded list, instead of splitting the chat or opening a Commanders sidebar tab. On phones, tap the conversation title to open the same list.
- Sort and group commander sessions on your phone, and expand a session to see the commodore's recent actions before opening it.

#### Fixed
- A Commodore with an alias is named by that alias on chat replies and activity lines; without an alias the label stays Commodore.
- Changing or clearing a Commodore alias reaches the next turn, so an open session is not stuck with the name from when it started.
- Decision requests now wake the Commodore without waiting for the Commander's turn to finish.
- In a narrow window, the commander conversation opened beside the commodore now keeps its name readable in the title bar, folding the conversation tools into the More menu first instead of cutting the name to a letter or two.

#### Removed
- The Commodore no longer loads each Theater's MCP servers; it keeps the Theater's project skills and file access, and work that needs those servers runs in that Theater's objectives.
- Remove GPT-5.6 Terra from Codex in favor of GPT-6.1 Terra. Objective members or settings that chose it need another model selected.

## [1.261.0] - 2026-10-26

### fleet-console

#### Changed
- Keep commander conversations and new sessions beside their commodore, with a return path from full width. The sidebar shows the latest commodore replies, while the commander list brings together recent actions, mission progress, and optional groups.
- Commander sessions now live in a Commanders tab in the commodore's right sidebar, sorted by the order you choose instead of split into not-started and done sections. Picking one opens its group chat beside the commodore conversation in a resizable split that stays as you left it.
- The Commodore now works in its Theaters with shell, file search and skill tools, and can use each Theater's project skills and MCP servers; Theater CLAUDE.md instructions still stay out of its context.
- The Commodore now wakes for an objective once its group chat goes idle, with a summary of that objective's board, instead of on every board change while the Commander is still working. Stalled objectives still wake it as before.
- Objectives that were in progress now pick up on their own after Console restarts, so the Commodore no longer wakes just because Console restarted; it wakes only for an objective that could not resume.
- Commencing an objective starts only the members that have a mission, and the Commander can release a member that has none.
- Extending an objective now starts the new round as soon as its success criteria are settled, without a separate commence.
- Objective missions now show a short name on the board, with their full instructions kept as the mission's detail; missions without a name show the start of their detail, and the mission popup edits the name and the detail separately.

#### Fixed
- Opening a not-started objective no longer waits about a second before its right panel appears.
- Show what the Commodore did on its action lines in a Commander's group chat: approved criteria appear on the line itself, criteria approved together share one line, and lines with nothing to unfold open the Commodore record directly instead of an empty bubble.
- Keep unstarted objectives restorable when archived, and let agents merge pending objectives and open selected follow-ups at completion without supplying a retry key.

#### Removed
- The left sidebar now lists commodores only, so the per-commodore status view and its Alt+S shortcut are gone.

### fleet-desktop

#### Fixed
- Fleet Browser keeps working after a remote Console you are connected to restarts, for example after a self-update, without quitting and reopening Desktop.

## [1.260.1] - 2026-10-26

Release v1.260.1

## [1.260.0] - 2026-10-26

### fleet-console

#### Added
- Permanently delete a Commodore and its objectives, conversations, and settings after reviewing the impact and confirming its name. Theater folders and files, worktrees, branches, and pull requests are kept.

#### Fixed
- Start the Console without a minutes-long stall when a Theater sits on a slow mount, such as a Windows drive under WSL.

## [1.259.0] - 2026-10-26

### fleet-console

#### Changed
- On the phone, creating a commodore now opens a full-screen sheet with a larger preview, a roomy name field, and a single Create button, and the back gesture closes it.
- On the phone, a commodore's details now open as a profile page with its avatar, name, and an Edit button, and list commander sessions, log, objectives, directive, memory, and settings as rows that show their current status at a glance.
- On a phone, the working status and quota line above the message box now step aside while you scroll up to read earlier messages, as they already do on desktop, and return when you reach the bottom or start typing.

#### Fixed
- The Commodore's Log tab in the conversation view shows the Commodore's work on objectives again instead of staying empty.
- On the phone, the + button stays beside the message field and the send button stays inside it, even with long text or attached images.

## [1.258.0] - 2026-10-26

### fleet-console

#### Changed
- On the phone, Home now lists every commodore with its latest message, and each commodore's commander sessions live in a Commander sessions tab on its detail screen.

## [1.257.0] - 2026-10-25

### fleet-console

#### Added
- Create a commodore from the sidebar's top "+" with a live preview of its look, then add or remove its own Theaters by picking folders at the top of its Settings tab; the same folder can be added to more than one commodore. Objectives a commodore runs work in the commodore's own folder with its Theaters attached, while ordinary sessions still run in the Theater you choose.
- The Commodore can now look around its own Theaters by listing folders, finding files by name pattern, and searching file contents, read-only and without leaving those folders.

#### Changed
- The sidebar groups sessions by commodore, and system prompt and subagent settings now belong to each commodore in its Settings tab; existing Theater settings carry over to the commodore that had that Theater.
- New sessions on the desktop screen and the phone's new conversation sheet now start under their commodore: they show the commodore followed by the Theater, and you pick only from that commodore's own Theaters or add a folder to its list.
- File Explorer, Repository, and Shell are temporarily unavailable during the commodore revamp; their dimmed toolbar icons explain why on hover.
- Group conversations always fold member turns, including for people who previously kept them unfolded; the Fold turns switch has been removed.
- The right sidebar keeps one width as you move between a commodore, a commander, and their tabs, and the log, directive, memory, and settings bodies fill that width.
- The commodore directive box keeps the height you last set with its resize handle after you switch tabs, close the panel, or reload.
- Descriptions, hints, and messages across Console now lead with what you get, in shorter and friendlier Korean.

#### Breaking Changes
- After using empty, multiple, or shared Theater assignments, downgrading to an older Console may hide affected Commodores and their boards until you upgrade again; their files remain on disk.

### fleet-desktop

#### Changed
- Desktop startup, console switching, and confirmation messages now use the same shorter, friendlier Korean as Console.

### fleet-mobile

#### Changed
- The phone app's console list, pairing, camera, and connection messages now lead with what happens next, in friendlier Korean.

## [1.256.0] - 2026-10-25

### fleet-console

#### Changed
- Keep Codex, files, repository, Shell, and workbench state shared across a commodore and its objective and member views, using the commodore's Theater as their working location.
- Not-started and done objectives in the sidebar now share one compact row per Theater, so they take far less room and open one list at a time.

## [1.255.4] - 2026-10-25

### fleet-console

#### Fixed
- Opening a Theater's Commodore chat from the Theater header no longer hangs on "Loading conversation" or fails to save with `theater_unavailable` after updating from an older Console.

## [1.255.3] - 2026-10-25

### fleet-console

#### Fixed
- Updating from inside Console no longer leaves it stopped when Console was first started by `fleet update`; the updated Console now comes back on its own.

## [1.255.2] - 2026-10-25

### fleet-console

#### Fixed
- Updating straight from an older Console no longer leaves a commodore's objective board stuck in "recovery required": existing objectives, evidence, and groups move over on the next start, and an unreadable objective or index now sets aside only the affected items instead of blocking the whole board.

## [1.255.1] - 2026-10-24

### fleet-console

#### Fixed
- Console starts and finishes updating again when many objectives are archived, instead of hanging unresponsive after the update to 1.255.0.

## [1.255.0] - 2026-10-24

### fleet-console

#### Changed
- Message the Commodore at any time, and control automatic operation through its patrol interval instead of an on/off switch. The new default, Off, prevents automatic wakes even after Console restarts; existing automatic operation keeps its interval.

#### Fixed
- Show the messages and composer again when you open an objective's Commander or member chat on a phone.

## [1.254.3] - 2026-10-24

### fleet-console

#### Fixed
- Preserve existing objectives, archived objectives, and their sealed evidence during upgrades, including shared evidence with symbolic links.

## [1.254.2] - 2026-10-23

### fleet-console

#### Breaking Changes
- Unify conversations and their boards as Objectives, keeping their sessions, groups, archives, and shared files under their Commodore. Console Use session control is now `console_objective_session`; integrations must use the Objective API and event names.

### fleet-desktop

#### Breaking Changes
- Update Fleet Desktop together with Console to keep embedded browser views recognized on the new Objective event stream.

## [1.254.1] - 2026-10-23

### fleet-console

#### Removed
- Console no longer loads third-party plugins. Objectives, Wiki, File Explorer, Repository, Quota, and Quaker Aides are now built into Console and keep working with your existing data and settings.

## [1.254.0] - 2026-10-23

### fleet-console

#### Changed
- Each commodore now keeps its own Wiki, and the Wiki you already use moves there automatically the next time Console starts; old Wiki links keep opening.

#### Removed
- Wiki copies kept in a project's `.fleet/knowledge` folder are no longer imported, and Files no longer offers to open such copies in Codex; the files stay in the project untouched.

## [1.253.0] - 2026-10-22

### fleet-console

#### Added
- The Commodore and Commanders can now answer with small visual summaries such as metric tiles, status lists, progress bars, detail lists, highlighted notes, bar and trend charts, timelines, before-and-after comparisons, tags and tables drawn right in the conversation; anything that cannot be drawn stays a readable code block.
- When the Commodore or a Commander asks you to pick a next step, tapping one of its answer buttons, decision options or short forms sends that answer right away as your message, once per card.
- Their answers can also include link buttons that open a web page or jump to an objective or mission, showing where each one leads before you tap it.

#### Changed
- Commodores start fresh conversations after Console or autonomy restarts, avoiding first-turn usage spikes from reloading the previous conversation while keeping recent-activity summaries and memory.
- Continue chat conversations with your next message, including after restarting Console, without a sleep or resume step. Terminal sessions keep sleep and resume; stop a chat turn with Esc or Stop instead of pressing Ctrl+C twice.

#### Removed
- Removed the Skills panel for browsing and installing skills. Skills you already installed stay where they are and keep working in agent sessions; Console clears only the skills tool it had downloaded for the panel.

## [1.252.0] - 2026-10-22

### fleet-console

#### Added
- Let the Commodore directly inspect evidence files, screenshots, and logs without a Theater path restriction.

#### Changed
- Wiki changes from agents now go straight into the entry instead of waiting in a review queue. Overwritten and deleted versions are kept so they can be restored, and deleting an entry in Codex offers an immediate undo.

#### Removed
- The Codex review queue and conflict screens are gone, along with the agent tools for approving or editing pending wiki patches. Patches still pending from earlier versions are kept on disk but never applied.

## [1.251.0] - 2026-10-21

### fleet-console

#### Added
- Let active Commodores discover and message one another across Theaters in the same Console.
- The Commodore can now look up its own Theater's Codex wiki while it works, the same way commanders do.

#### Changed
- Tables in Codex wiki entries now share the compact, content-sized look of chat tables, with calmer headers and no striped rows.
- Commodore and group conversations now scroll all the way to the message box, and the working status and quota line step aside while you read earlier messages.
- A passage you attach from a Codex wiki page now goes to the Commodore or commander conversation you have open, without a recipient menu. With no such conversation open, it goes to the Commodore, then the first commander, and the selection bar names where it will land.

#### Fixed
- Agents can archive completed objectives through Console Use; the Commodore can do so only during a turn carrying your message. Completion records are preserved.
- The notice after attaching a Codex passage no longer appears as a white box in the dark theme.

### fleet-mobile

#### Fixed
- On Android, opening the app or reconnecting after the Console restarts no longer fails with "Fleet could not open that Console." on the first try.

## [1.250.0] - 2026-10-21

Release v1.250.0

## [1.249.1] - 2026-10-21

### fleet-console

#### Changed
- You can keep talking with a completed objective's Commander without reopening it; extending the scope is now an optional chip above the message box.

#### Fixed
- The right sidebar stays closed when you close it in a Commodore conversation, even after moving to another Commodore or reloading.

## [1.249.0] - 2026-10-20

### fleet-console

#### Added
- Read the Commodore's memory on your phone, search its entries, and follow linked memories and source objectives.
- The Commodore now keeps its own memory of what it learns running a Theater, and you can read it in the new Memory tab of the Commodore panel, grouped by people, Theater, lessons and crew, with entries due for a recheck marked.

#### Changed
- The Commodore's Intel tab is now part of the Directive tab, below the directive, and you add intel from a single "+ Add intel" line by pressing Enter instead of a separate box and button. The Actions tab is now called Log.
- On the phone home, finished objectives now gather under the collapsed "Done" section instead of mixing with active conversations.
- Tables in chat, group chat, and objective conversations are now compact, sized to their content, and quieter in their headers, and inline code in the dark conversation view reads as soft gray instead of gold.

#### Fixed
- Switching Theaters from the command palette now opens the same destination as the Theater's sidebar header.
- Opening a finished objective's conversation in the sidebar no longer pulls its row out of the "Done" section; it stays there and the section opens to show it.

## [1.248.0] - 2026-10-20

### fleet-console

#### Added
- Open a Theater's Commodore straight from quick search and the command palette, and find Theaters and their Operations by the Commodore alias as well as the original name.

#### Changed
- Finished objectives in the sidebar now tuck into a collapsible "Done" row at the bottom of each group, so active work stays in view.

## [1.247.0] - 2026-10-20

### fleet-console

#### Changed
- Completing an objective, whether you or the Commodore completes it, no longer archives it: it stays in your objectives and conversations marked as done until you archive it yourself.

## [1.246.0] - 2026-10-19

### fleet-console

#### Added
- Update Console from your phone: a dot on the profile avatar and the Settings version row signal a new version, and the update sheet starts it.

### fleet-mobile

#### Fixed
- On Android, attaching an image to a chat no longer closes the app when the phone runs low on memory; Fleet reloads the Console page and tells you to add the image again.

## [1.245.1] - 2026-10-19

### fleet-console

#### Added
- On the phone, the Commodore conversation and its record tab now show the same summary row above the message box as group conversations.

#### Fixed
- On the phone, going back from a member's record opened from a group conversation now returns to that conversation instead of the home list.
- Old links to an objective's Members tab on the phone now open the Members view instead of the Info tab.

## [1.245.0] - 2026-10-19

### fleet-console

#### Added
- Delegate objectives to the Commodore or take them back directly from mobile conversation and attention lists, with a visible ownership indicator.

#### Changed
- Keep working indicators and usage summaries on one line above Commodore and objective group messages, without moving the message box when work starts or stops.

## [1.244.0] - 2026-10-18

### fleet-console

#### Changed
- In the Commodore conversation, each board action now names its objective next to the commander's avatar, and clicking the line opens that objective instead of unfolding an empty panel; only questions and your answers still expand.
- Keep usage summaries beside the Commodore and objective group composers, restore the Fleet emblem in the sidebar, and show Commodore status inside an empty message box.
- Messages that members of a group chat send each other now appear as a compact "From" line; tap it to read the whole exchange between those participants as a conversation, then close it to return to where you were.
- On phones, the top bar and the message box now float over the screen, so conversations and lists scroll behind them under a soft fade instead of being cut off at a hard edge, in both dark and light.
- Show only the Commodore of each theater, the remote console button, and your account in the narrow sidebar, and give the sidebar's round buttons and account chip a softer borderless look.

#### Fixed
- Separate command and mention names from their leading symbols in composer menus.
- Keep the narrow sidebar clear of the macOS window buttons and line up its icons in one centered column.

### fleet-desktop

#### Changed
- Let the startup emblem settle into the sidebar's Fleet mark and return from that position when quitting.

## [1.243.1] - 2026-10-18

Release v1.243.1

## [1.243.0] - 2026-10-18

### fleet-console

#### Added
- View images sent to the Commodore as thumbnails and open them full-size, including after the turn finishes.
- Switch, add, and manage consoles from a dedicated sidebar section in Fleet Desktop, with this computer's list available while you visit another console. In a browser, manage saved consoles in Remote Access settings.

#### Changed
- Usage limits now sit at the bottom of the sidebar and open their details upward, with a shorter list that shows each connected account's limits at a glance.
- The split-panel tools moved to the right end of the top bar, and conversation actions such as collapsing earlier turns, clearing the Commodore conversation, and switching between CLI and chat now sit inside the conversation's title pill.
- Status grouping is now set per Theater from a button beside each Theater's fold control and is remembered after reload; Option+S toggles the Theater you are viewing.
- Open the archive from the account menu, and the new-session screen no longer shows a close button; press Esc to cancel.
- On phones, chat bubbles are wider and easier to read, with a sans-serif body, a clearer bubble surface, and your own messages in a dark bubble on the right.
- On phones, the Commodore opens as a chat with its messages in bubbles; tap the header to reach autonomous operation, the log, goals, directive, intel, and settings.
- Navigate mobile objective details through one row of tabs, with clearly labeled schedule controls inside the objective view.
- In Fleet Desktop, choose and manage consoles from the button beside Search instead of a separate sidebar section.

#### Removed
- The left sidebar can no longer be collapsed: its collapse button, edge reveal, the Cmd+B / Ctrl+B shortcut, and the command palette's sidebar toggle are gone, and a sidebar you had collapsed opens again.

### fleet-desktop

#### Fixed
- On Windows, the conversation title, toolbar, and usage summary no longer crowd or overlap each other in a narrow window or while the right sidebar is closed, and split panels no longer slide under the window controls. Split panels now open below the top bar on every platform, with the usage summary staying at its right end.

## [1.242.0] - 2026-10-18

### fleet-console

#### Changed
- The file viewer header is simpler: the file name no longer repeats across rows, and open-file tabs appear only when more than one file is open.
- Remove model quality grades from AI Gateway settings and delegation routing; fallback routing follows provider preference without grouping models by grade.

#### Fixed
- Fleet Browser's viewport and session menus now respond when you click their items, so viewport presets and session actions work again.

#### Removed
- Cursor's Gateway lineup now offers only Grok 4.7 and Grok 4.7 Fast at 256K or 500K context, using the Auto allowance. Muse Spark, Muse Wonder, and Gemini models and the API allowance display have been removed from the Cursor integration.
- Agents no longer append ASCII tags such as [MUST NOT ...] to the missions, criteria and decisions they write on an objective.

## [1.241.0] - 2026-10-17

### fleet-console

#### Added
- Show Antigravity's separate Gemini 4 Argon weekly allowance in Quota when available.

#### Changed
- Use Gemini 4 Argon with low, medium, or high effort through your Antigravity subscription, replacing Gemini 3.1 Pro.

## [1.240.0] - 2026-10-17

### fleet-console

#### Added
- Send images in chat, group conversations, and new sessions without typing a message; the conversation shows just the images.
- Review a commander's proposed edits right inside the Codex wiki page they change, and apply or discard them with a confirming second press.
- In the Commodore conversation, click the Commodore's name, its avatar or the working line above the composer to open the Commodore's ledger, its full turn record, as in objective group chats.
- The Commodore ledger now looks and scrolls like the commander ledger, with the same header, margins, message bubbles, model line, and turn footer.
- Use Muse Wonder 1.0, Gemini 3.8 Flash, and Gemini 4 Argon through your Cursor subscription, each also available with a 1M context window.

#### Changed
- Select a passage in a Codex wiki page and attach it as a comment or question straight into a commander's or the Commodore's message box, then keep the conversation in that chat. Revisions still arrive as proposals you approve.
- The Commodore's question card now looks and works like the group chat decision card, with single-line answers you send with Enter.
- A message you send the Commodore while it is working now reaches it in the same turn, and the Commodore picks up the same conversation after a Console restart or an autonomy pause instead of starting over from a summary.
- Messages the Commodore could not read before autonomy was turned off are delivered when it is turned back on.
- The Commodore's note to a commander is a steer, shown as the Commodore's and kept on the objective. It no longer sends a separate message, including one spoken directly to a member.
- Files, Repository, Shell, Codex, Skills, and the Fleet Browser now open as split panels beside each commodore or commander conversation instead of borrowing the right sidebar or covering the conversation. Each conversation keeps its own panels and layout, even after a restart, and its tools start from where that conversation works, including its worktree.
- Each conversation now has its own Shell; closing it ends that Shell and asks first while a command is still running.
- The new session screen now replaces Quick Launch: Cmd+J and Ctrl+Space open it, and its composer takes `/` commands and `@` destinations.
- The `@` and `/` menus now look and work the same in the new session, Commodore, commander and member, and chat composers, with section titles followed by a divider line as in the former Quick Launch menu.
- The Commodore composer's `@` menu no longer lists archived objectives, and both it and the new session `@` menu show not-started items in their own section.
- The new session effort bar keeps MAX and ULTRACODE behind a glyph until you open them.
- The new session playground picks up where it left off when you reopen it, with varied entrances, new faces, and a crowd that ebbs and flows.
- Objective result text views now open as wide as their content, so tables and code no longer get squeezed into a narrow box, and you can drag any edge or corner to resize the view.
- Objectives now treats a commander resting 15 minutes while a member works as stalled: the Commodore wakes and the commander gets one neutral notice.
- The new session playground keeps playing while you type in the composer; it still pauses in a hidden window and stays still when motion is reduced.
- Opening a remote Console, including switching to one from Desktop, is now noticeably faster on slow networks.

#### Fixed
- When the window is too narrow to open the browser beside a conversation, the globe button now explains why and offers to collapse the sidebar or cancel, instead of appearing pressed with nothing shown.

#### Removed
- Codex Cowork's separate editing session and its model and effort setting in Settings are gone; commanders and the Commodore use their own models.
- Removed the Quick Launch bar, including its pin-to-bottom and mention-the-open-Operation options and the deputy chat lane; `@` a deputy from the new session to get its reply on the deputy's card. Custom key bindings for Quick Launch or the new session return to the defaults, so set them again in Settings if you had changed them.
- The Codex, Files, and Shell panels no longer show a Theater chip above their content.

### fleet-desktop

#### Fixed
- When a remote Console ends your session, Fleet Desktop now returns to your own Console and shows the error, instead of freezing until you force it to quit.

## [1.239.0] - 2026-10-17

### fleet-console

#### Added
- Codex and Grok use an existing CLI sign-in when Console has none, and ask you to sign in when that sign-in is missing or the Codex one has expired. Signing out stays signed out, and `fleet gateway status` shows that same state.
- Attach images in a new session the same way as in chat, and open any attached thumbnail, before or after sending, to look through the images.
- On a phone, the Commodore screen's message box now works like the Commander conversation box: attach images from the + menu or by pasting, preview and remove them before sending, and reference a Commander from the same menu or by typing @.
- The New Session screen now has a little playground where all the mongle characters take turns wandering in at random, walking around, and playing on swings, a seesaw, a sandbox, and a slide; they pause while you type and stay still when motion is reduced.

#### Changed
- Objectives whose decision the Commodore is answering now stay in place in the sidebar and the objective switcher, with "Commodore answering" shimmering on the row instead of being tucked into a collapsed "Commodore handling" section.
- In the conversation layout, Help in the menu at the bottom of the sidebar now opens beside that item, the same way Hosts does. Settings and the view-mode row in that menu no longer show a submenu arrow: Settings opens settings directly, and view mode switches in place.
- In the conversation layout, Hosts in the menu at the bottom of the sidebar now opens as a submenu beside the item when you point at or click it, and you can enter it with Right Arrow or Enter and leave with Left Arrow or Esc.
- A prompt you send while a turn is still running appears immediately in the Commodore conversation, group chat, and operation chat, marked as waiting. The turn still handles it at the same time as before.
- In an objective, the commander and every member now share one Fleet Browser, one Console Use and Computer Use permission, and one computer, and the screen preview appears in the group conversation with the name of whoever is operating. One participant finishing or stopping no longer cuts off another participant's work, and Use switches live only in the commander's menu.
- With Fold turns on, a long-running turn's folded progress now follows the latest message down the group conversation and previews the line being written, instead of staying at the turn's first note under a "Work notes" count.
- Fold turns now collapses only a member's turn. The commander's messages stay uncapped bubbles, including while they are still being written.
- In a one-to-one conversation (the commodore, or a group that has only the commander), speaker avatars no longer sit beside each bubble, so the bubble uses that space. Names stay, and avatars return when a member joins.
- A follow-up the Commodore opens while completing an objective no longer starts marked as Commodore-operated; you hand it over when you want. Follow-ups opened earlier keep their current operator.

#### Fixed
- An attached image that expires before you send it is removed, with a note to paste it again, instead of failing the whole message. The text you wrote stays.
- When Computer Use screen sharing cannot identify the window because Fleet lacks macOS Accessibility permission, the preview now says so and offers a button to request that permission, instead of a generic message that also pointed at Screen Recording.
- Opening Console, or an old Settings link, no longer briefly flashes the retired top toolbar before the conversation view appears.
- In the conversation layout's side panel, Theater settings and the Commodore's directive, intel and settings pages now stay centered under the panel header at a readable width when the panel is widened, instead of hugging the left edge.
- Usage limits keep the last reading when a provider reports no open window, and show it again after Console restarts until that window resets. Signing out clears the saved reading.
- If a new session cannot start, you stay on that screen with what you wrote and why it was declined, instead of being moved to another composer.
- When Computer Use cannot share a window because macOS Screen Recording permission is off, the preview explains that, can open Screen Recording settings, and notes that Fleet may need to be opened again.

### fleet-desktop

#### Changed
- Switching to another host no longer flashes a blank screen: the current screen stays in place until the other console has finished drawing, then fades across, and a slow connection shows which host it is connecting to.
- If the other host cannot be opened, the window goes back without a second flash and tells you why.

### fleet-mobile

#### Fixed
- On Android, tapping an image attachment button in a conversation no longer closes the app; it opens the photo picker so you can attach images.

## [1.238.0] - 2026-10-17

### fleet-cli

#### Removed
- The shell `fleet` command no longer runs Claude Code. It manages Console and configures the AI Gateway; `gateway serve`, `gateway auth`, `fleet auth`, and `doctor` are gone. Claude Code inside a Console CLI Operation is unchanged.
- `fleet gateway` no longer offers OpenCode Go sign-in or reports its key in `fleet gateway status`; Providers now signs in only TypeSafe.

### fleet-console

#### Added
- Choose a retention period in the desktop archive to automatically and permanently delete archived session groups across this Console's Theaters. Auto-delete is off by default and does not include plugin archive sections.

#### Changed
- Sign in to Codex, xAI, and Cursor from the Usage limits panel in Console, including from your phone. Fleet no longer reads the codex, grok, or Cursor CLI sign-ins, so sign in once there to keep using those models.
- Sign in to Muse Code from the Usage limits panel in Console. Fleet no longer reads the muse CLI sign-in, so sign in once there to keep using Muse Code.
- The + at the top of the sidebar now opens a new session screen: pick the Theater, chat or terminal, and the AI Gateway model and effort, then start with your first message. Nothing is created until you send it, and you can add a Theater from the same screen.
- Open a new session from anywhere with Shift+Cmd+O (Ctrl+Shift+O on Windows).
- Deputies now sit in the sidebar's top row beside search and new session, shrinking to fit instead of taking a row of their own.
- Buttons, rows and chips respond to a press with a short, subtle shrink, and stay still when reduced motion is on.
- Steering an objective lets its commander propose success-criterion changes for your approval without replacing the missions.
- The browser beside a conversation is Fleet Browser. The extra browser, its chooser, and its shortcut are gone; the globe opens this conversation's browser, and links still open there or in your own browser.
- Follow-up candidates now collect quietly while an objective is in progress and are decided all together once it is handed off for review, so the Commodore no longer stops mid-work to judge them.

#### Fixed
- Mermaid diagrams in agent chat, group conversations, and decision cards render instead of staying as empty placeholders.
- A gateway model you are not signed in to now ends the turn with a sign-in message instead of staying busy.
- Mermaid diagrams in objective Markdown results render instead of staying as empty placeholders.
- Objectives action labels in member chat now follow the Console language without changing user-written messages.
- Follow-up candidates of an in-progress objective appear again under Follow-up objectives in the Results tab.

#### Removed
- The model menu on Theater and group headers is gone; start new sessions from the + at the top of the sidebar or Cmd+J.
- OpenCode Go is no longer an AI Gateway provider: its models, API key sign-in, and usage meter are gone from Console. Saved OpenCode Go models drop out of the roster, and a stored key is left in place but no longer used.

## [1.237.0] - 2026-10-16

### fleet-console

#### Added
- Type @ in the Commodore's message box to reference up to three of the Theater's commanders inline, so the Commodore knows which objectives you mean; references stay in the log and open their objective.
- Let agents find archived objectives by archive date and permanently delete them after a 10-second undo grace period; restarting Console cancels pending deletions.
- Let an Objectives Commander change an existing member's model and effort or return it to routing, while preserving launch settings chosen by the person.

#### Changed
- AI Gateway settings now match the conversation view: each enabled model is one row you open to adjust its reasoning levels, host-only setting, or removal, and routing reads as one group that shows which models can take delegated runs and keeps the quota-using routing test folded until you open it.
- On phones, each AI Gateway model opens its own screen, models are added from a bottom sheet, and the routing test opens on its own screen.
- Menus, popovers, and dialogs across Console and its built-in plugins now share the calm, solid look of the conversation view instead of the old frosted-glass panels, and the row you reach with the keyboard is clearly marked.
- In member chat, the working line above the composer is larger and each working participant's avatar now acts out what it is doing, such as thinking, reading, or editing, as in the sidebar.
- Pressing a selected Objectives command above the composer again now runs it instead of deselecting it; use the chip's close button or Backspace to deselect.
- In desktop member chat, see the Commodore's reasons for handing you success criteria, a completion review or follow-up candidates, and return them from the same place as handed decisions.
- In member chat, clicking a working participant's avatar or name above the composer now opens that participant's ledger instead of stopping them.

#### Fixed
- Links in a Commander's decision request now appear like chat links instead of plain text, and links in a group conversation, including its decision requests, open the same way as in one-on-one chat, including file links.
- Open chat file links in Files instead of switching to Theater settings on desktop.
- Deleting Commodore intel no longer shows up as new intel: an item removed before the Commodore saw it no longer wakes it, and removing one it already knew is logged as intel removed.
- Keep the intended Theater when opening Commander from a phone attention item or switching its desktop section to the phone layout.
- On a phone, opening a not-started or finished objective from home or from the Commodore now shows that objective instead of an empty Objectives screen, and reloading keeps it open.

#### Removed
- Removed the Session Analyst, including its model and effort choice in Settings > Experimental features and its Console Use tool for agents.

## [1.236.0] - 2026-10-15

### fleet-console

#### Added
- Edit intel you already gave the Commodore right where it sits in the Intel tab, on desktop and on your phone; the item keeps its place, shows that it was edited, and the Commodore is told about the change.

#### Changed
- Console themes are now just Dark and Light. If you used Instrument, Maritime, or Carbon you move to Dark, and Whites moves to Light, with no action needed.

#### Fixed
- In group chat, a decision you answered now stays where you answered it instead of sticking to the bottom below newer messages, and it is still there after a reload.

## [1.235.1] - 2026-10-15

### fleet-console

#### Changed
- In an objective's mission graph, a mission's details pop up only while the pointer is over its circle (or the diamond of a mission awaiting an answer), not over its name or the space around it; clicking the name still opens and pins them.

#### Fixed
- Quick Launch `@` search finds a Commodore you gave an alias by its project name again, not only by the alias.
- On a phone, a long conversation title is shortened with an ellipsis in the conversation list instead of stretching the screen sideways, and long titles in Archive stay within their row.

## [1.235.0] - 2026-10-15

### fleet-console

#### Added
- Drag the edge between a conversation and the Fleet or Session browser beside it to resize the browser; the width you choose is remembered.

#### Fixed
- Quick Launch now shows each Commodore with its avatar and the alias you gave it, and updates the name as soon as you change or clear the alias.

## [1.234.1] - 2026-10-15

Release v1.234.1

## [1.234.0] - 2026-10-14

### fleet-console

#### Changed
- The mission graph is horizontal again by default, with missions of the same depth lined up in one column and links drawn as straight branches; a switch beside the graph turns on the top-to-bottom layout, and Enlarge is available in the horizontal layout.
- Objective details in the right sidebar now use three tabs, Objective, Members, and Results, with Today and due date on their own row above them; decisions sit at the bottom of the Objective tab and the mission graph at the bottom of the Members tab.
- On phones, a decision request waiting for your answer now stays at the top of the objective whichever tab is open.

#### Fixed
- On a phone, the Commodore and other plugin screens now stay on the Theater you picked when you open them or refresh the page, instead of switching to the first Theater.
- The top-to-bottom mission graph no longer freezes the Console for objectives with many closely linked missions; such graphs now appear right away with their links routed along the side.

## [1.233.0] - 2026-10-13

### fleet-console

#### Added
- The Commodore can preserve images from your messages in an objective's brief for its Commander to open. Images not saved during that turn must be sent again to attach later.
- In Fleet Desktop, the Commodore can browse in its own Session Browser, kept separate from your Fleet Browser tabs.

#### Changed
- Commencing an objective now always shows the AI Gateway routing for members that have not launched yet before it starts them; the option to skip that review is gone.
- Objective rows in the sidebar show larger Commander and member avatars without making the rows taller.
- Agent sessions no longer stop on pop-up questions or plan approvals in their panel; they ask in their reply instead and no longer enter plan mode, and Objectives sessions keep asking through decision requests on the board.
- With Fold turns on, a long reply in group chat now scrolls in place under the mouse wheel, so you can read the rest without expanding it.
- On a phone, you work with an objective from its conversation: the conversation info screen's Objectives tab shows the objective's board, where you can answer decisions, message, commence, complete, hand off for review, or stop. The separate Objectives shortcut and list are gone.
- The phone's home lists objectives that have not started in a "Not started" section below your conversations; tapping one opens its start screen, where you can also rename or archive it. Completed objectives gather in a collapsed "Done" section beneath it, and you can open one to review it without restoring it.
- Avatars now act out what a Chat Mode agent is doing, in the sidebar as well as the conversation panel: reading, editing, running commands, searching the web, delegating, thinking, writing a reply, or compacting. Terminal sessions keep a general working rhythm.
- Avatars that need you now ask with a gesture and a glow at their feet instead of a ring and badge, and a finished member stretches once and settles instead of showing a check mark. With reduced motion or Calm avatars, each activity holds a still pose.
- Objective details are now organized into Objective, Members, Missions, Decisions, and Results tabs under the Commander's name in the right panel, with Today and due date as quick glyphs beside them; Members there replaces the separate member list and opens a member's ledger from its avatar. The mission graph flows top to bottom with each mission's owner under its name, and objective actions such as plan, commence, and complete move from the board's bottom bar into the member chat composer.
- Objective Commanders always run in the chat view, and a dormant Commander that was started in the terminal resumes in chat with the same conversation.
- Theater actions now open by right-clicking a Theater in the sidebar, pressing the context-menu key or Shift+F10, or long-pressing it on touch screens and in the phone's Theater list, instead of from a "..." button.
- Theater system prompt settings are simpler: each prompt choice is listed with what a new session will get, so the effect of an empty instruction is clear before you pick it.
- Every registered Theater works without mounting it first: open its conversations and manage its groups directly, and the right-side tools follow the Theater of the conversation you are viewing.
- Codex, Files, Repository, Shell and Skills now sit in one tool bar above every conversation, including Commodore and Commander chats, and open for that conversation's Theater.
- Shell is a single Console-wide terminal that opens even without a Theater and starts in the root of the Theater you last viewed.
- The globe above Commander and Commodore chats lets you choose Fleet Browser or Session Browser, the new name for Operation Browser; the separate Fleet Browser entry is gone and Shift+Cmd+B still toggles it.
- Commodore chats no longer show the CLI/chat view switch.

#### Fixed
- Operations in the sidebar no longer show a minimize button that did nothing, now that the canvas is gone.

#### Removed
- The Fleet emblem and wordmark no longer appear at the top of the sidebar; in development consoles this also removes the emblem's environment diagnostics shortcut.
- Objectives no longer opens as a separate wide view; it stays in the right sidebar beside the conversation.
- The Glass effect opacity sliders are gone from Appearance settings now that the canvas is gone. If you had changed them, Console returns to its default look.

## [1.232.0] - 2026-10-13

### fleet-console

#### Added
- The Commodore can ask you a question directly, with its reason. Open questions wait at the top of the Commodore's log as an answer card and under Your decisions in the sidebar, and are counted in the rail badge and on the Commodore's face; your answer goes straight back to the Commodore and stays in its log.
- On a phone, you can complete an objective that is awaiting review and pick which follow-up candidates to create, including when the Commodore handed that review or those follow-ups to you.

#### Changed
- When its conversation grows long, the Commodore now summarizes it and keeps working in the same session instead of starting a new one. The context meter shows how far it is from that point, and each summary is noted in the Commodore's log.
- Questions the Commander or Commodore asks you now carry a short heading, and your own written answer can be up to 150 characters; you can still write your own answer alongside or instead of the offered choices.

#### Fixed
- Sending a long written answer to a decision request in the group conversation no longer fails with "Couldn't send the answer".
- A Commodore running on a Codex model can read and manage objectives again instead of having its objective tool calls rejected as invalid.
- In the Conversation view, opening a not-started objective from the Commodore now shows that objective's header and tabs in the details panel instead of the Commodore's.
- In the Conversation view, a tool such as Files stays open in the details panel when you open the Commodore from the Theater name.
- The member count at the top of an objective conversation now matches its Members tab, including members that have not started a session yet.
- Long answers and long choices in a decision request no longer push the group conversation sideways; your answer now appears as your own message bubble, with each question and its heading, and wraps within the chat.
- In the Conversation view, Console no longer freezes while the Commodore is replying, commander and member replies stream smoothly instead of stuttering, and the conversation keeps following new replies instead of stopping partway up.

#### Removed
- The desktop Console stays on the conversation screen. The canvas, Cruise, Align, Snap, and War Room are gone, and a saved classic layout setting no longer changes the layout.

## [1.231.0] - 2026-10-12

### fleet-console

#### Added
- The Commodore can hand a decision it should not make to you, with its reason. Handed items wait under Your decisions in the sidebar, the objective switcher, the phone list and the rail, and decisions the Commodore is answering itself sit in a folded Commodore handling section. Answer a handed decision where it shows its reason, or return it to the Commodore.
- Turn on Fold turns in a group conversation to fold each speaker's short progress messages into one line, cap long messages with Show all, and show a member's report as a tag on its message; on phones, turn it on from the conversation's menu to see the group conversation.
- Click a Commander's or member's avatar or name in an objective's group conversation to open that participant's full ledger, and return with Back to conversation.
- The Members tab beside an objective's conversation now shows the same member details as the objective board: model and effort, brief, commander-proposed badge, and status.
- Let the Commodore set, change, and clear objective due dates, including when adding an objective.
- Give a Theater's commodore an alias from the sidebar; the original Theater name stays visible beneath it.
- Archive an objective that has not started yet from its sidebar row's right-click menu, and restore it later from the archive.

#### Changed
- Links in agent replies now read as a site icon and an underlined name instead of a raw web address; hover a link to see where it goes.
- The dark conversation view has a softer, more even palette: a darker sidebar beside a lifted chat background, quieter message bubbles and input, and a neutral highlight for the open conversation.
- Group conversations show the time in the middle of the conversation when it resumes after a pause, and each speaker's avatar sits beside the last message of their run.
- Follow-up suggestions now carry only a brief. A picked suggestion starts a new objective without success criteria, and its Commander proposes those criteria while planning. Suggestion cards no longer list draft criteria.
- The sidebar's top + now adds a Theater; start a new Operation from a Theater's +, the command palette, or the Quick Launch shortcut.
- The sidebar reads more clearly: each Theater's commodore stands above its Operations, and groups appear as slim labels that take less space.
- An objective that has not started yet now shows the same details panel as a running one, with Objectives and Members tabs.

#### Fixed
- Group conversation messages no longer jump to a new place when they finish while others are still speaking.
- Switches in a phone conversation's menu now show their new state as soon as you press them.
- In the Conversation view, the details panel no longer closes when you move from the Commodore to a commander or member chat, or when you change the theme or language; it switches to the tab that fits the new conversation, and a panel you closed stays closed.
- In the Desktop app's conversation view, clicking the usage capsule at the top right now opens the detailed quota popup instead of starting a window drag.

## [1.230.0] - 2026-10-12

### fleet-console

#### Changed
- Chats on a phone now read like the desktop conversation view, with replies in speech bubbles beside the agent's avatar and the whole thread open instead of folded behind an earlier-conversation band.

#### Fixed
- Double-clicking an Operation's name in the sidebar now renames it in both the conversation and canvas layouts; with "Open Operations with a double-click" on, double-clicking elsewhere on the row still opens it.

## [1.229.0] - 2026-10-12

### fleet-console

#### Changed
- The Commodore's conversation in the conversation layout now reads like other Operation conversations, with message bubbles for you and the Commodore and short lines for its board actions and session notices.

#### Fixed
- Keep unsent text and image attachments in their own conversation when switching away and back, including Commodore conversations.

## [1.228.0] - 2026-10-11

### fleet-console

#### Added
- Send images with messages to the Commodore, from its composer or a group's recipient picker; the log keeps attachment references after delivery.
- Console now opens in a three-column Conversation view (sidebar, conversation, details), and an objective's commander and members appear as one group chat you can address with @mentions, stop, and answer decisions in. A welcome card introduces it once and offers a way back; you can switch any time with Use the previous layout in Settings > Experiments.
- In the Conversation view, rename a conversation from its sidebar row with the context menu or F2, or by clicking its name at the top of the details panel.
- Commodores, commanders, members, and Operations now appear as cute preset avatars across Console, from the sidebar, Quick Launch, the search and command palettes, War Room, the fleet map, and the Theater Inbox to the objective board and the mobile app, in place of the old status circles and Theater initials outside the Operation panel. Their faces and movements show whether they are working, waiting for you, or done; each one draws a character from 15 presets when it first appears, and Settings can calm their movement.
- In the Conversation view, click the avatar in the details panel or on the Members tab to pick another character or color.

#### Changed
- The objective details in the Conversation view's right panel no longer repeat the objective's name and status header above its content.
- Remote access is no longer experimental. It now has its own Remote access page in Settings on desktop and phone, with a calmer, grouped layout.
- On a phone, the home screen is now a conversation list: conversations that need you come first, the Theater's Commodore sits at the top when autonomy is available, shortcuts reach Objectives, Files, Wiki, Shell and the Archive, search spans every Theater, and a conversation's header opens its info and members. The side drawer is replaced by this home and a settings sheet from your profile picture.
- Console no longer opens What's new on its own after an update; open it from the system menu whenever you want to read the release notes.
- Objectives are archived instead of deleted: the Archive button on an objective, including on mobile, and archiving from the sidebar both send it to the archive with its Operation, and restoring brings back its missions and records. The archive lists objectives only as Operations, and previously tidied objectives move there without automatic expiration.
- An objective that was never started has no Operation to archive, so deleting it is permanent and asks for a second press. Newly merged objectives remain only in the receiving objective's record and cannot be restored independently.
- Autonomous operation is now a standard feature, available in every Theater without enabling an experiment.
- The sidebar no longer has a separate Commodore row: each Theater's header shows the Commodore glyph (lit while the Commodore runs it, grey otherwise), and clicking the glyph turns autonomous operation on or off for that Theater.
- Clicking the current Theater's header now opens its Theater Inbox, at the Commodore log while the Commodore runs it and at the system prompt otherwise. The header's actions button is gone: its actions stay in the right-click menu, New group is also at the bottom of the header's + menu, and Forget Theater is also in the Inbox.
- Operations that keep working in the background after a turn now show as Running everywhere, instead of a separate Background state.

#### Fixed
- Clicking a not-yet-started objective in the sidebar now always opens it in the right sidebar instead of the expanded view.
- Theater names can be dragged in the sidebar to reorder multiple Theaters.

#### Removed
- Removed the Ledger panel; token spend summaries are no longer shown in the Console, while Usage limits still shows provider quotas.

### fleet-desktop

#### Added
- In the Conversation view, the window controls sit in the top row of the layout and the top edge of each column drags the window.

## [1.227.0] - 2026-10-11

### fleet-console

#### Changed
- Let objective Commanders optionally choose each member's model and effort, reflected in the roster and used when the member starts.
- On desktop, a Theater's system prompt, subagent setting, and Commodore log, directive, intel, and settings now open in one Theater Inbox, split into Theater settings and Commodore sections you can move between directly.

## [1.226.0] - 2026-10-10

### fleet-console

#### Added
- On a phone, you can approve or reject the Commander's proposed success criteria in the objective detail, so an objective no longer waits for you to reach a desktop before it can start.
- On a phone, you can commence an objective with one tap from its detail; while proposed success criteria await you or the Commander is already working, the button stays dimmed and says why. When an objective asks you to review member routing first, the phone shows the routing results in a sheet and commences once you confirm them.

#### Changed
- On a phone, an objective's Commander and member rows now open their sessions directly, with the model and effort picker on each row's value chip, so the separate Sessions list is gone.

#### Fixed
- On a phone, opening a member's session from an objective now shows that member's conversation instead of the Commander's terminal.
- On a phone, tapping a decision answer field lower on the objective screen now brings it above the keyboard, and the brief's More button is easier to tap.

## [1.225.0] - 2026-10-09

### fleet-console

#### Added
- Open an objective's results on your phone: reports, images, Artifact links, and pull requests now appear in the mobile objective detail, and reports open full screen.

## [1.224.0] - 2026-10-09

### fleet-console

#### Changed
- On phones, the Objectives list now shows objectives that have not started yet in their own Not started section instead of mixing them into In progress.

#### Fixed
- On phones, answering a terminal confirmation takes one line and leaves more of the output visible, reasoning effort tabs, the wiki composer, and the earlier-conversation band are easier to tap, and the folder picker shows the folder you are in.
- On phones, the deputy birds no longer land on the message field and swallow your taps.
- On phones, lists and chats start scrolling right away again while a response is streaming, instead of lagging behind your finger.

## [1.223.0] - 2026-10-09

### fleet-console

#### Added
- Change the Commander's and each member's model and effort from the Objectives board on your phone, including Routing, Same as the Commander, and whether a member may use subagents.
- When a member's turn fails because its provider refused the request, the objective board and the objective's row in your lists say whether a usage limit was reached or requests were rate-limited, so you no longer need to open the models view to find the cause.
- Objective rows in the sidebar, the objective switcher, and the phone Objectives list now say when a member's last turn failed, until the member recovers or you message it.
- Objectives mission rows show when the Commander's message reached the assigned member and when the member picked it up, without keeping the message itself.

#### Changed
- On phones, the Commodore screen keeps its autonomy switch and message field compact so more of its log fits on screen, objective details show missions before crew settings, and small answer actions and text tabs are easier to tap.

#### Fixed
- On phones, tapping a button or tab at the very left edge of the screen now presses it instead of being ignored or caught as a drawer swipe; swiping in from the edge still opens the drawer.
- Objectives now tell the Commander, and show on the member's row, when a member's turn ends normally but no report reached anyone, with that turn's last response kept word for word. A member whose session offers no way to report is marked on the roster.
- A member model switch that the session refuses now stays on the member's row and in the Commodore's failed-switch list with the session's own reason, instead of disappearing without a trace.
- A stopped objective shows as stopped and no longer wakes its Commander about missing reports until it is given an instruction again.
- A member's failed or unreported turn stays on the roster and inbox after a restart, and the Commander is not notified about it again.
- Chat animations in Snap Assist candidate tiles keep running for sessions that are working, without having to hover the tile.

## [1.222.1] - 2026-10-08

### fleet-console

#### Fixed
- The Commodore no longer fails with an "API Error: 400 ... does not support this model" error when it runs on a newer Claude model; it now starts on the Claude Code installed on your machine, like Chat.

## [1.222.0] - 2026-10-08

### fleet-console

#### Added
- Commanders can note a proposed model for each member they plan, and AI Gateway routing takes it into account when it assigns the member's model.

#### Changed
- The Commodore now leaves an objective's plan to its Commander: it creates objectives from a title and brief, edits only those, and steers with short remarks while missions, success criteria and members come from the Commander's plan.
- Console Use agents and the Commodore now share one set of Objectives tools: neither edits missions or success criteria directly, both can tidy objectives and read session transcripts while an objective waits or has no session working, and commencing first reviews the AI Gateway routing it will launch members with.
- Console Use tool descriptions are much shorter, so every session that loads them spends less context.

#### Fixed
- Fix the Copy button on code blocks in Operation chat that did nothing, and show "Copy failed" instead of "Copied" in chat, Skills, Files and Scuttlebutt when the clipboard refuses.
- The Commodore now runs on the same Opus version the Console lists and Commanders use, instead of an older Opus.
- The Commodore can commence an objective as soon as the Commander's current turn ends, instead of being turned away and waiting for later patrols.
- When the Commander asks the same unanswered decision question again, the request stays the same, so an answer you were writing is no longer cleared.

## [1.221.0] - 2026-10-08

### fleet-console

#### Removed
- Remove the Harness section from Settings, including its Agent CLI executable path setting; a Theater's system prompt is still edited from the Theater itself.
- Stop moving idle agent sessions to dormant automatically; the Idle agent sessions setting is gone.
- Removed Zen mode, its sidebar button, and its keyboard shortcut. War Room keeps its own focused layout and now returns to the regular Cruise layout when you leave it.
- Removed the "New in Fleet" welcome card that appeared after updates; What's New, the first-run setup, and feature tours are unchanged.

### fleet-desktop

#### Changed
- The desktop window now goes full screen only while War Room is open, instead of with Zen mode.

## [1.220.0] - 2026-10-08

### fleet-console

#### Added
- Turn off the automatic folding of earlier turns in Chat with one button beside the chat width control; the choice applies to every chat and is remembered.
- Hand an objective to the Commodore or take it back by pressing the Commodore glyph at the end of its sidebar row.
- Schedule when the Commodore's autonomous operation ends: pick a date and time, and at that moment it stops patrolling, tells the Commodore, and hands pending work back to you.
- Clear the Commodore's conversation when you want a fresh start; its directive, intel and settings stay.
- See how much of the Commodore's context window is in use beside its message field, as in Operation chat.
- Objective rows and their group headers in the sidebar now light up while Console Use works on Objectives, as Operations do.

#### Changed
- Every Claude model (Fable, Opus, Sonnet, and Haiku) now appears once in AI Gateway and every model picker, always with its 1M context window. Claude models you already enabled, including 200k ones, move to their 1M version automatically and keep their effort and host-only settings.
- The Commodore log opens as a centered popup over a dimmed backdrop, can be resized from any edge, and folds earlier turns into one line each.
- The Commodore no longer wakes up for changes to objectives you run yourself; it still sees them on the board and keeps waking for the objectives it runs.

#### Fixed
- File links in agent output preserve spaces in absolute paths and explain how to open them or why they cannot be opened, without allowing access outside the Theater.

#### Removed
- Settings no longer offers a default Commodore model; the Commodore runs on Opus with high effort unless you pick another model for a Theater in the Commodore log.

## [1.219.0] - 2026-10-08

### fleet-console

#### Changed
- Make aide conversations in Quick Launch more compact while keeping access controls and conversation actions close at hand.

#### Fixed
- Cursor models searching inside a single file now get the matching lines instead of being told nothing matched.
- Cursor no longer resends the whole conversation when a tool result is followed by a reminder, client instructions, a background-task notice, or a message from another session, so those replies come back sooner and use less of your allowance.
- When Cursor rebuilds an older conversation, a compressed search result is readable again, so the model can use that search without running it a second time.
- Cursor no longer treats a doubled first reading of a conversation as a full window, so the chat is not summarized early and the usage meter does not jump to its ceiling.
- When Cursor sends a conversation again, earlier tool calls are labeled with names Cursor can actually call, so the model is less likely to call a tool that does not exist and have it refused.
- Cursor models reading only part of a file now get the requested lines on the first try instead of a refusal and a retry, so replies arrive sooner and use less of your allowance; very long files still need a second read.
- A short Cursor turn that ends on a finished report, a question, or a request for approval is no longer pushed to continue.
- A Cursor turn that only announces its next step after a tool result followed by a skill body, a loaded-tool notice, nested project instructions, a background-task notice or a message from another session is now asked once more to make that call, as it already was after a reminder.
- Muse turns that start a background job or a scheduled wakeup and stop to wait now actually wait, instead of being pushed to continue and poll or start the same job again.

## [1.218.0] - 2026-10-07

### fleet-console

#### Added
- When an objective member's turn fails, the Commander now receives the original error and consecutive failure count instead of a plain idle notice, and the member roster shows the failure until the member recovers or is re-assigned.

#### Fixed
- Cursor models searching file contents or match counts no longer lose files whose names start with `[` or "No matches", and no longer receive Claude Code's summary line as a hit.
- Cursor models searching files no longer receive Claude Code's summary lines, such as "Found 3 files" or "No files found", as file names, and no longer lose real files whose names start with `[` or "No matches".
- When a Muse turn resumes a step it only announced, the announcement now appears right away instead of after a blank wait of up to two minutes.

## [1.217.0] - 2026-10-06

### fleet-cli

#### Fixed
- `fleet console start` says when it is waiting for another Console to finish starting, and `fleet console stop` uses the same shutdown wait wording as the rest of Fleet.

### fleet-console

#### Added
- Chat now marks where the agent compacted its context, including automatic compaction and in sessions you reopen, so you can see that the conversation above it continues only as a summary.
- Objectives shows when an assigned mission has had no report, and tells the Commander once if that silence continues.

#### Changed
- The Commodore log's objective column shows actions as single lines, newest at the bottom like the log, and its width can be dragged.
- Rename an objective while it is running, from the Objectives panel or through the Commodore, instead of waiting for it to finish.
- Missions, criteria and decisions that agents write on an objective can end with an ASCII tag such as [MUST NOT ...], so a directive whose Korean wording came out reversed no longer reads as its opposite, and members ask the Commander before acting on a directive that contradicts its tag or reads as reversed.

#### Fixed
- Cursor models now get real results from their own file-name search instead of an empty answer and a request to retry, and run shell commands on the first try instead of first looking up a shell tool, so replies arrive sooner and use less of your allowance.
- While Console is still checking an update, it says it is preparing and keeps running, including after a refresh, instead of looking stopped or leaving the update button stuck.
- In War Room, every card's chat now keeps its live progress animations running, not only the card under the pointer.
- On Windows, checking usage limits and other background work no longer flashes a command prompt window.
- Agents that wake up on their own for a message or a finished background job now show as working while the model is compacting or still thinking, and the objectives board shows a member whose turn failed as failed instead of idle.

### fleet-desktop

#### Fixed
- While Desktop waits for a Console to start or shut down, the startup screen says what it is waiting for instead of saying it is checking for updates.
- On Windows, Desktop no longer flashes command prompt windows while it sets up Fleet Console.

## [1.216.0] - 2026-10-06

### fleet-console

#### Added
- See what the Commodore did and decided on each objective, with a short reason for each step, beside its log.

#### Changed
- The Commodore log now reads like Operation chat, with the Commodore's reply streaming in as it writes, and the Commodore row in the sidebar shimmers while it is working.

#### Fixed
- Grok 4.7 turns through Cursor that announce their next step and then stop now carry on with that step instead of waiting for you to say "continue".
- Cursor code search that runs through a shell tool now shows the ripgrep command and the matching lines in the chat, instead of an unreadable encoded blob. A search that is cut off is marked incomplete rather than reported as the whole result.

#### Removed
- The Theater menu no longer has a separate Commodore directive item; open the Commodore from its sidebar row.

## [1.215.0] - 2026-10-06

### fleet-cli

#### Added
- `fleet gateway` supports Cursor again, including Grok 4.7 and Muse Spark 1.3 models and the `cursor-diagnostics` setting.

### fleet-console

#### Added
- AI Gateway supports Cursor again with your Cursor sign-in, offering Grok 4.7 and Grok 4.7 Fast at 256K or 500K context and Muse Spark 1.3 at 300K or 1M context. Usage limits can show your Cursor allowance after you connect it, and Ledger counts Cursor spending again.

#### Changed
- The console switcher now marks other consoles on this computer that are slow to answer or shutting down, and a shutting-down console can no longer be picked; the reason for an unavailable entry is also read out to keyboard and screen reader users.
- When an in-place Console update fails, the update screen now says why and how the previous Console ended, instead of only an error code.
- If no Console answers well after an update should have brought one back, the update screen shows `fleet console start` to recover by hand, rather than waiting ten minutes and then clearing without a word.

#### Fixed
- On Windows, stopping or killing Console also ends the programs it started and their children, instead of leaving them behind or waiting out a stuck stop. On macOS and Linux, stopping Console now also ends background helpers left by an agent that has already exited.
- On macOS and Linux, a Console that crashes or is force-killed no longer leaves its agent CLIs, their MCP servers, or plugin work such as Ledger's usage scan, Skills commands, and Repository fetches running in the background.
- On macOS and Linux, stopping Console while a plugin task is still running, such as a Repository fetch or a Skills install, now finishes cleanly within seconds instead of waiting 10 seconds and reporting that Console did not shut down cleanly.
- Keep Console running when an update cannot finish its preparation, and show the failure without waiting for a restart.
- On Windows, stopping Console now shuts it down cleanly, closing out agent work in progress the same way as on macOS and Linux instead of cutting it off.

### fleet-desktop

#### Changed
- When another Fleet Console blocks Desktop from starting, the dialog now says what is holding it (still starting, shutting down, not responding, or unidentified) with its process ID and lock file, and how to clear it, instead of always saying Fleet Console is already running.

#### Fixed
- On Windows, quitting the app now lets the Console finish shutting down first, so agent work in progress is closed out instead of being cut off.

## [1.214.0] - 2026-10-05

### fleet-cli

#### Changed
- `fleet gateway models` reports Claude models with their context window and host-only state like other models, and `fleet gateway` lets you mark a Claude model host-only.

#### Fixed
- Antigravity models in `fleet` no longer fail as signed out when you signed in with the Antigravity CLI (`agy`) over SSH.
- `fleet console stop` no longer reports "stopped" for a Console that did not shut down cleanly: when it had to end itself after 10 seconds, failed, or was killed, `stop` exits with an error that says what may remain, and `restart` shows the same warning before starting a new Console.
- `fleet console stop` now gives a stuck Console its full shutdown time before force-stopping it, and waits for a Console that is already shutting down instead of failing after a second.
- `fleet console start` no longer force-kills a Console that is still restoring its data when start gives up waiting; that Console now shuts itself down safely.

### fleet-console

#### Changed
- Objectives the Commodore added or commenced now carry the Commodore's own mark at the end of their sidebar row, so the row no longer repeats "Added by Commodore" or a square before the Commodore's latest action.
- Every model picker in Console now offers exactly the models you turn on in Settings > AI Gateway, including Claude, and updates in every open window when that list changes. After the update, Opus, Sonnet and Fable are turned on once for installs whose list had no Claude model; turn them off in AI Gateway if you don't want them.
- Model and effort choices in Settings (Cowork, Session Analyst, the Commodore's default, Scuttlebutt aides and AI Gateway routing) and in the Commodore drawer now use the same picker as the Objectives Commander and members, sit in their rows as a plain value instead of a boxed button, and offer each model's full effort range instead of only Low, Medium and High. Picking an effort confirms the choice in one step and saves it once, in Settings and Objectives alike.
- A saved model that you later turn off stays selected and is marked as off, while runs use Sonnet until you turn it back on; with no models turned on, launches run on Sonnet and say so with a link to AI Gateway.
- Claude models can be marked host-only in Settings > AI Gateway like any other model, so delegated runs are never assigned to them while they stay in every model picker. A host-only setting saved for Claude in an earlier version is cleared once on update; turn it on again if you still want it. Delegation routing also shows when no model can take delegated runs because every enabled model is host-only.

#### Fixed
- Antigravity models and usage limits no longer show you as signed out when you signed in with the Antigravity CLI (`agy`) over SSH.
- Muse turns that announce their next step and then stop now carry on with that step instead of waiting for you to say "continue".
- Stopping Console no longer leaves agent processes running in the background when another stop request, such as a logout or a repeated `kill`, arrives while it is still shutting down. A Console whose shutdown gets stuck now ends itself within about 10 seconds and stops its agent processes first.

## [1.213.0] - 2026-10-05

### fleet-cli

#### Fixed
- `fleet console start` no longer starts a second Console on a data folder whose Console is still running, and starting Console directly after a killed or crashed Console no longer fails until you run `stop` first. Console now clears a leftover lock only when its process has exited.
- When Console cannot tell whether a lock's owner is still running, such as an empty or unreadable lock or a pid now used by another process, `start` and `stop` exit with an error instead of deleting it. The error names the lock file and explains how to confirm that nothing is using that data folder before you remove it.
- `fleet console stop`, `restart`, and `fleet update` now wait for Console to finish shutting down, so a chat that was mid-reply no longer leaves its agent processes and temporary files behind. If Console stays stuck for 10 seconds it is force-stopped, and `stop` exits with an error that says what may remain.

### fleet-console

#### Added
- Answer Objective decision requests and approve or deny computer and Console use requests from your phone.
- Choose a light, dark, or system color mode and a text size for phones only, without changing the desktop Console theme.
- With the autonomy experiment on, open the Commodore from the phone drawer to read its log, message it, change its settings, and turn autonomy on or off.
- Choose fonts installed on the device you are viewing the Console from, such as Windows fonts for a Console running in WSL. In Chrome or Edge, allow it once with Load this device's fonts in the font menu, and the list loads by itself afterward. The list stays on that screen and is never sent or saved.

#### Changed
- Objectives the Commodore creates, including follow-ups it picks, now start their Commander in chat view; you can still switch it to the terminal before the objective starts.
- In Settings, Autonomous operation under Experiments now has only its on/off switch; the Commodore's model and effort are chosen only in the sidebar Commodore sheet, for each Theater. Haiku is not in the sheet's list, so it can no longer be newly chosen, but a Commodore already set to Haiku keeps using it.
- Redesign Console on phones around a single drawer that holds your Theaters, Objectives, files, wiki, Shell, settings, the items that need your attention, and recent work, replacing the bottom tabs.
- New tasks started from a phone always open in chat view, and the phone new-task sheet drops the harness picker; gateway models are listed by provider in the model sheet.

#### Fixed
- The file list no longer stays stuck loading when many live connections are open; it now offers to try again.
- Tapping on a phone no longer leaves a blue rectangle behind; presses show a brief gray highlight shaped like the control.
- Font menus no longer lead with fonts marked Unavailable: fonts this screen cannot draw are folded into one summary line, and the rest are labeled as installed on the Console host instead of on this machine.
- Monospaced fonts such as Consolas now appear in the code font menu for a Console running on Windows, Linux, or WSL.
- Starting a second Console on the same data folder while one is already running no longer deletes the images attached to that running Console's sessions and drafts.
- Agent sessions started while Computer Use is off no longer receive Computer Use tools. Turning Computer Use on applies from the next session start or resume, and turning it off refuses calls from running sessions right away instead of waiting for an answer.
- When an update cannot start the new Console because its lock is held and no up-to-date Console answers, the update now fails within seconds and Console's error log records what holds the lock, instead of waiting a minute without a reason.
- Temporary copies of a Theater's system prompt no longer pile up in the temp folder after Console is force-quit or crashes; the next start removes them. Copies left by versions before this fix are not removed automatically.
- Applying a Console update no longer risks quitting an unrelated program that happened to reuse the previous Console's process ID; if the previous Console cannot be confirmed and does not shut down, the update now fails and tells you to quit it yourself instead of force-quitting it.

#### Removed
- Remove the experimental Quick Launch prompt refinement and Session watch features, including their settings and Operation menu switch.

### fleet-desktop

#### Added
- Font menus in Fleet Desktop list this computer's fonts: right away for a Console on the same computer, including one in WSL, and after you allow it in a dialog for a Console on another computer. Your answer lasts until Fleet Desktop quits, and earlier Desktop versions keep the Console host's list.

#### Fixed
- When Console's lock file is unreadable, or another start holds it, Desktop now explains what is holding it and how to clear it safely instead of showing a generic startup error, and it leaves the lock untouched.
- A Desktop launch that fails while Console is starting no longer leaves that Console running in the background.
- Quitting or restarting Desktop while a chat is replying no longer leaves its agent processes running in the background. Desktop now lets Console finish shutting down and force-stops it only when it is confirmed stuck, and Quit still completes if Console cannot be stopped.

### fleet-mobile

#### Changed
- Redesign the Console list, connection, and QR screens in Korean and English, following the phone's color mode, with status and navigation bars that match the screen.
- The Android back button now steps back through Console screens and drawers before leaving for the Console list.

## [1.212.0] - 2026-10-04

### fleet-cli

#### Fixed
- `fleet console`, `fleet console stop`, and `fleet console restart` no longer risk terminating an unrelated program after a Console crash; when a Console stops responding, they now tell you which process to stop instead of force-killing it.

### fleet-console

#### Added
- The Commodore can review how an objective's members will be routed before starting it and change a member's model and effort, before launch or while it runs; a working member switches after its current turn.
- The sidebar now shows who is behind each objective: a Commodore square marks objectives the Commodore commenced (filled while autonomous operation is on), and each row names who added it and who last acted on it and when, for example that the Commodore commenced it 20 minutes ago. Objectives commenced before this release carry no Commodore mark.
- While autonomous operation is on for the Theater you are viewing, type `@` in Quick Launch to message its Commodore; the message lands in the Commodore log and wakes its next turn.

#### Fixed
- When the Fleet browser closed its tabs because the connection dropped, you can now reopen or dismiss them from the tab strip even after opening a new tab, instead of the offer appearing only on an empty sheet.
- A message to the Commodore no longer disappears silently while autonomous operation is off: the Commodore sheet's message box waits until it is on and keeps your draft, a message sent just as it was turned off comes back as an error, and one the Commodore never got to read is marked "Not delivered" in its log.
- In the mobile app, opening an Analyst artifact from its export menu now shows it full screen inside the app instead of doing nothing.
- Show stalled objectives in the sidebar even when autonomy is off, so an objective with missions left whose sessions have all gone quiet no longer waits unnoticed.
- A Theater system prompt longer than 16,000 characters is no longer lost when you close its sheet; the draft stays in the tab until you shorten, copy or discard it.
- Picking a member setting that is already active in Objectives no longer clears the Commander's pending decision request.
- The update screen no longer says it is installing while it is stopping the Console or reconnecting.
- OpenCode Go and Antigravity model answers that hit the output limit now end as cut off, so Claude Code can continue them, and answers stopped by a safety filter no longer look finished. Antigravity answers that stop for any other reason, such as a malformed tool call, or that break off without saying why, now end with an error instead of looking finished.
- Escape closes Quick Launch or an aide card again right after you clear the aide's conversation, and an aide card opened by clicking its bird is ready for typing and closes with Escape.
- Aides placed in the toolbar are easy to make out in the light theme.
- In dark themes, Settings, the Objectives panel, and a document or wiki page opened beside a tool panel's list no longer let the map behind them show through.

### fleet-desktop

#### Fixed
- Opening or quitting Fleet Console Desktop after a Console crash no longer risks terminating an unrelated program. If a Console left over from an earlier session stops responding, Desktop now reports that Fleet Console is already running instead of force-quitting it.
- Applying a Console update from several tabs at once restarts the app only once; the other tabs are told an update is already in progress.

### fleet-mobile

#### Fixed
- On Android, opening a Console access link while the app is closed now connects to that Console instead of retrying the Console you used last.
- Removed the non-working Download HTML option from the Analyst artifact export menu in the mobile app; Copy source and View full screen remain available.
- Tapping an external web link in the mobile app, such as a link in a Markdown preview, now opens it in your phone's browser instead of doing nothing.
- Invalid access links show an error instead of reopening the last Console or leaving the app stuck checking a connection, with a way back to the Console already open.
- VoiceOver can now reach and activate Try again, Back to, and All consoles separately on the connection and error screens, while the status message is still read as one item.
- Screen readers no longer reach the hidden Console behind the connection screens, the Consoles list, or the QR scanner.

## [1.211.0] - 2026-10-03

### fleet-console

#### Added
- Bring your Google Chrome sign-ins into the Fleet Browser with "Import from browser" in its session menu, just like the Operation Browser. Not yet available on Windows.
- Let a Commodore run a Theater's objectives on its own: it creates, starts, reviews and completes objectives in parallel, answers Commanders' decisions, reads their session transcripts when it needs to know why work stalled, and keeps improving the project from your directive and the intel you add. Turn it on in Settings > Experimental features > Autonomous operation, then use the glyph on the sidebar's Commodore row to hand the Theater over or take it back at any time.
- Open the Commodore from its sidebar row in a sheet over the map to follow what it did and why, edit its directive and add intel; its settings pick the Commodore's model, how often it patrols and the Commander model for objectives it creates. Actions it takes on the board are labeled as the Commodore's.
- Open files, read the wiki and use the Shell from a Tools tab in Console's mobile layout; Files switches between the tree and the document on narrow screens.
- Review wiki conflicts with the base, current version and proposal side by side, then reject, resolve or re-propose; outdated Cowork drafts can be reapplied to the latest version or discarded, and overlapping changes keep the original draft.
- Approve or reject several wiki proposals at once, with outdated proposals left out, and move through the wiki list and tag filters with the keyboard.
- Browse large files safely, jump to the end or a chosen range of a log, and see list and search limits as counts.
- Files opens single-clicked files in a reusable preview tab, keeps double-clicked or pinned tabs, and points legacy wiki copies left in the repository to their wiki entries.

#### Changed
- Links clicked anywhere in Console outside an Operation now ask whether to open in the Fleet Browser or your own browser, just like links inside an Operation.
- Dark themes use accent colors more quietly: the gold accent now marks only where you are, what has focus, and the main action, while switches, slider fills, selections and decorations take a softer tone, and Maritime and Carbon accents are as restrained as Instrument's.
- Raising glass opacity in a dark theme now keeps panels, bars, the sidebar and tool panels in the same tone as the default look instead of turning them into a lighter, bluer slab at 100%.
- Usage limits now live in the toolbar: every supported provider's reading shows there by default, and clicking it opens the full details in a popup right below, where you also pick which providers to show. Hiding them all leaves a single icon that reopens the popup.
- Settings sliders now use a larger handle that stays easy to see in light themes; the minus and plus buttons are gone, so use the arrow keys for one step or Shift+arrow for a larger jump. The AI Gateway compact timing slider uses the same handle and saves once when you let go.
- The Shell marks where a restarted session begins, dims the earlier output and locks input while the connection is down; Ctrl-C stops a flood of output almost immediately.
- Files and the wiki tell you when an open document changes or is deleted on disk instead of replacing it silently, and the wiki says when a restart ended an in-progress Cowork draft.

#### Fixed
- In dark themes, menus, popovers, dialogs, sheets, toasts, and hover cards no longer let text behind them show through, so their contents stay readable; the toolbar, sidebar, and panels keep their adjustable glass.
- In Zen mode, the tool island no longer covers message boxes when snapped or aligned panels reach the bottom of the map; it tucks into a corner handle and glides in and out with the panels.
- Reloading or reconnecting no longer prints Shell output twice, and Escape no longer closes the Shell from outside it.
- Touchscreen terminals start at your configured font size instead of shrinking the text.

#### Removed
- The Usage limits side panel, its card reordering and collapsing, and the Usage limits section in Settings are gone; cards now appear in a fixed order.

## [1.210.1] - 2026-10-03

Release v1.210.1

## [1.210.0] - 2026-10-03

### fleet-console

#### Added
- Choose lighter motion for Console or only while its window is unfocused, and return to smooth motion in Appearance settings.
- Open web pages in the Fleet Browser, a Console-wide browser that floats over your current view from the toolbar, and links across Console now open there instead of leaving the app.
- When connecting another screen closes Fleet Browser tabs, Console offers to reopen them afterwards.
- Cmd-click (Ctrl-click elsewhere) a `path:line:col` in Shell or agent terminal output, or a file link in Markdown, to open that file in Files at the exact line; the palette and the Files filter also accept `path:line:col`, `path(line,col)` and absolute paths, and an exact file match comes first.
- File links in the wiki reader open an inline preview of the code at the linked line, with a one-step move to Files, and wiki links in Files previews open the wiki entry.
- Files, the wiki and the Shell show which Theater they are working in; the Shell also shows its current folder and warns when it is in a different Theater than the one you are viewing, with actions to move it there or start a new Shell.
- Open the Shell at a folder from the Files context menu; it never types into a running program or a half-typed command line.
- Search the terminal with Cmd-F (Ctrl-Shift-F elsewhere), keep up to 50,000 lines of scrollback (10,000 by default), and turn copy-on-select off in Settings.
- Keep usage limits in view from the toolbar: pick the providers to show in Usage limits settings or at the bottom of the Usage limits panel, and click the summary to open the panel.

#### Changed
- Console glass stays translucent without blurring the background; the sidebar blur control is removed, while opacity remains adjustable.
- Settings now uses compact, responsive groups and unified UI, content, and code font controls. Existing font preferences are preserved, and the terminal can use its own font.
- Links in Operation chat and CLI let you choose the Fleet Browser, the Operation Browser, or your own browser, and the browser inside each Operation is now called the Operation Browser.
- Ask Tori, Bori, or Dori and continue the conversation inside Quick Launch without losing your draft when switching aides. Open the last aide or cycle between them with Cmd+Shift+Space on macOS or Ctrl+Shift+Space elsewhere, which replaces Cmd/Ctrl+Shift+Q and can be reassigned in Settings.
- The Shell keeps at least 80 columns when Files, the wiki reader or Settings open beside it; documents, readers and Settings float over it instead of squeezing it, so the running program is not resized.
- Files reopens the document window you had in each Theater when you come back to it.
- The toolbar now reads as plugin tools, system tools with Settings at the end, and a Bridge group for the usage summary and aides that stays visible when the toolbar is collapsed.
- Zen mode is now turned on and off from the button beside Cruise and War Room at the top of the sidebar, instead of from the toolbar.

#### Fixed
- The usage limits panel shows your Antigravity plan, such as Pro, instead of always showing Free.
- Console no longer keeps the GPU busy, or spins up Mac fans, while sessions run or an objective is open; status indicators now move in light steps and pause while the Console window is in the background.
- Muse turns stop less often right after saying what they will do next, without actually doing it.
- Gateway model answers that hit the output limit are no longer treated as finished, so Claude Code can continue them instead of keeping a cut-off reply.
- Interrupting a session or losing the connection now also stops its gateway model request, so it no longer keeps using your subscription in the background.
- File content search works again on Node 22.0 through 22.11, and a folder you cannot read no longer makes the whole search fail; results show how many paths were skipped.
- Approving an outdated wiki proposal now explains which version it was written against instead of failing with a server error, and repeated attempts or failed Cowork applies no longer leave extra conflicts or stray proposals behind.
- Markdown previews no longer cut off the right edge of the text; only wide code blocks and tables scroll sideways.
- The Shell close button responds across its whole area, and gray terminal output in dark themes is readable.
- Relative file links in the wiki reader and in agent chat no longer reload the whole Console.
- The wiki's Cowork settings shortcut opens the Cowork model setting itself.

### fleet-desktop

#### Fixed
- Console keyboard shortcuts keep working while a browser page has focus.

## [1.209.0] - 2026-10-02

### fleet-console

#### Changed
- Commanders now hand over a mission's PRs, files and claude.ai Artifact links when they complete it, and Objectives lists results under the mission that produced them, with a marker on that mission in the graph. An objective holding an Artifact link result cannot be read by an earlier Fleet version.

#### Fixed
- Console now notices when its live connection silently stalls, such as after sleep or a network change, and reconnects within about a minute, catching up on Operation and objective changes without a page reload.

## [1.208.0] - 2026-10-02

### fleet-console

#### Added
- Objective Commanders can add members to an existing roster.
- The chat `@` agent list now shows which model each agent runs on when it has one of its own.
- Extend a completed or review-ready objective in place, plan and approve its added scope, and repeat with the same Commander while keeping each round's retrospective.
- Answer an Objectives decision request in your own words when none of the Commander's options fit; the Commander is told you set its options aside, and Decisions marks the answer as your own.

#### Changed
- Agents in Console no longer start hidden subagents; when they try, they are pointed to Objectives members, which you can see and follow on the board. Each Theater can turn this off from its System prompt sheet, and Workflows still run their agents.
- Keep the Zen toolbar out of the way while watching a full-size Operation, with tools available from a corner handle.
- A collapsed Quota card shows a separate bar for each usage window, such as the session and the week, instead of only the most urgent one.

#### Fixed
- Console now shuts down right away when quit or restarted for an update while a terminal or chat is open, instead of hanging until it is force-stopped.
- Reopening the Quota panel or reloading the page shows the last usage right away instead of a loading message, and refreshes it in the background.
- Keep remote sessions disconnected after control is taken back or another device connects, with an ending notice instead of an error page.
- Success criteria in Objectives stay readable when the tool panel is at its narrowest, instead of breaking one letter per line.
- An open terminal panel now reattaches to its session when the session is put to sleep and woken right away, instead of sticking on "Ended" until the page is refreshed.

#### Removed
- The Built-in subagents list in Settings is gone; subagents are now chosen per Theater, and earlier per-name choices are not carried over.

## [1.207.0] - 2026-10-02

### fleet-console

#### Added
- Objectives can show the routed model for each new member before Commence, so you can review the choices, pick a different model, or judge again, and then launch exactly what you reviewed.
- Turn on "Open Operations with a double-click" in the sidebar's view options menu to switch objectives and other context with a single click while the canvas stays put; double-click or press Enter to open.
- Rename a sidebar Operation with F2 or from its right-click menu.

#### Changed
- Align All keeps panels from overlapping or shrinking until their terminals can't be read: when too many panels are open for the window, choose which to keep and the rest are minimized, not closed.
- Find archived Operations by Theater or name, restore or clear several at once, and undo confirmed deletions for 10 seconds; closing Console during that window keeps the archived items intact.
- The chat `/` and `@` menus have a calmer, consistent look and fit the space available, so they are no longer cut off in a new chat or scroll sideways on long entries.
- Changing the model of a member that has already launched now takes effect right away for chat and terminal members alike, or after its current turn if it is working, with a bubble on the member's model showing the switch; the roster also shows why routing picked or fell back on a model, and a member that could not launch without stopping the rest.
- Zen and War Room now use a floating tool island centered at the bottom of the map instead of a bottom taskbar, with a shared attention queue at the top of the sidebar. Switch Operations and restore minimized or ended work from the sidebar; War Room opens it automatically.

#### Fixed
- Opening its own Console page in the Operation Browser no longer closes the tabs or causes agent navigation to fail. This fix also requires an updated Fleet Desktop.
- After a long Console outage, an open Console page reconnects as soon as you return to its tab or the network comes back, instead of staying disconnected for up to 30 seconds.
- Operation groups no longer disappear after a Console restart when they were saved with an unsupported color; such groups come back with the default color and keep their objectives and Operations.
- Objective members can now read their board when the Commander refers to the objective by a short ID, instead of reporting that the objective does not exist.
- Objective chips and mission bands now come back on their own after a brief sign-in, network, or server error instead of staying hidden until you reload.
- Right after the Console loads, the remote access highlight no longer appears before a feature's sidebar hint. Before your first Theater, screen tours wait until you register one.
- Theater badges for Korean, Chinese, or Japanese names now stay on one line instead of breaking out of their square.
- Theaters whose folder names differ only in non-ASCII characters, such as Korean names, or only in punctuation now keep their objectives separate instead of becoming unreadable or refusing new objectives.

## [1.206.3] - 2026-10-01

Release v1.206.3

## [1.206.2] - 2026-10-01

### fleet-console

#### Fixed
- Dragging panels and moving around the map no longer stutter while objectives are listed in the side bar.

## [1.206.1] - 2026-09-30

### fleet-console

#### Fixed
- Make every new agent Operation, including ones started from a right-click or Quick Launch, an objective from the start that you can plan or commence.
- Pressing an objective in the sidebar takes you to its Operation panel again, just like its chip, instead of opening the Objectives view.

## [1.206.0] - 2026-09-30

### fleet-console

#### Added
- Offer GPT-6.1 Sol in the Codex model loadout, with 272K, 524K, and 1M context variants and a Fast twin. GPT-6 Sol stays available.

#### Changed
- Objectives now live in the sidebar group tree, with decision requests and today's work gathered at the top, and the Objectives surface shows the selected objective side by side with its sessions on wide screens.
- Every Theater in the sidebar shows the same objective tree, not just the active one, and picking an objective in another Theater switches to it and opens that objective.
- Objectives that have not started yet fold into one line at the bottom of each group, and new objectives now start from New Operation instead of a separate Add Objective button.
- Session and objective status now use one set of round status marks across Console.
- War Room and Zen now share the sidebar, which starts collapsed and opens with Cmd+B or the taskbar button; while it is collapsed, the Objectives surface offers Open objective list instead.

## [1.205.0] - 2026-09-29

### fleet-console

#### Changed
- Hovering a War Room fleet-map peek or deck card lets you scroll its body and use its caption buttons and Objectives chips.
- Objectives chips now appear for Theaters that are not the active one.

## [1.204.0] - 2026-09-29

### fleet-cli

#### Changed
- Fleet is now installed and updated from GitHub Releases: install with `npm i -g https://github.com/sbluemin/fleet-harness/releases/latest/download/fleet-console.tgz`, and `fleet update` checks each download against its published checksum before stopping a running Console. Existing npm installs move over with their next update; use `fleet update` rather than `npm update -g`, which would bring back the older npm version.

### fleet-console

#### Changed
- Console updates now come from GitHub Releases: the update is downloaded and verified while Console keeps running, and a download or checksum failure leaves the current version untouched.
- In an older Fleet Desktop, Console asks you to update Fleet Desktop first instead of updating itself in place.
- AI Gateway delegation routing now puts remaining quota first and no longer weighs third-party benchmark scores; a provider whose allowance is nearly exhausted is skipped even when it heads your spend order, unless every provider is.
- AI Gateway delegation routing now sets each run's reasoning effort from how open-ended the task is, up to xhigh, instead of weighing effort against quota.
- Liquid glass is now the standard Console look, and the on/off switch is replaced by opacity sliders you can raise to 100% for a fully opaque surface. If you had turned liquid glass off, those sliders start at 100% so your Console looks the same.
- Messages that Objectives sends to a chat session now appear as a quiet "Objectives" line instead of your own speech bubble, showing only the words you added, and keep that look after the session is reopened.

#### Fixed
- With current Claude Code releases, AI Gateway again shows and routes Claude Opus and Sonnet as their latest versions instead of labeling Opus "Default", and Sonnet can now be picked in its standard or 1M context variant.

### fleet-desktop

#### Changed
- Fleet Desktop now installs and updates Console from GitHub Releases, checking each download against its published checksum before replacing the current version.

## [1.203.0] - 2026-09-29

### fleet-console

#### Changed
- Typing is lighter across the Console: the chat and Quick Launch composers, objective titles and briefings, and inline edits no longer restyle the whole map on every keystroke.
- The Objectives panel opens faster, especially for objectives with many missions or wide branching.

#### Fixed
- Arranging many panels in a narrow map area no longer makes them overlap; each panel now fits its slot.
- Missions a Commander adds after you steer an objective now wait on the work they follow, and the Commander no longer completes or rearranges the wrong mission when the lineup reorders.

#### Removed
- Objectives no longer collect past roles: the past roles list below the member list and member ratings at hand-off are gone, and Commanders now propose members from each objective's own brief.

## [1.202.3] - 2026-09-29

### fleet-console

#### Fixed
- Dragging the right rail or the side bar to resize it stays smooth even with many panels on the map and a mission graph open.

## [1.202.2] - 2026-09-29

### fleet-console

#### Fixed
- Reopening a minimized or hidden chat panel now shows the latest exchange right away, with earlier turns folded, instead of scrolling down through the whole history.

## [1.202.1] - 2026-09-29

### fleet-console

#### Fixed
- Operation panels on the map no longer stutter when a long chat is open and you arrange all panels, snap them, or drag the side bar or right rail; zooming and mode switches are lighter too.

## [1.202.0] - 2026-09-29

### fleet-console

#### Changed
- Bring back the mission list above the mission graph. It starts collapsed; expand it from the Missions header to check off, rename, assign, or remove missions row by row.
- The enlarged mission graph now sizes itself to the whole graph, widening up to the window and scaling down when needed, so long or tall graphs fit without scrollbars.
- In the three-column Objectives layout, collapse the objective list to give the detail more room, and expand it again from the detail header.
- Drag an empty area of the mission graph to move around a wide graph, in place of the scrollbar.

#### Fixed
- Resizing the side bar or the right rail no longer stutters or piles up memory while an objective's mission graph is on screen.

## [1.201.1] - 2026-09-29

### fleet-desktop

#### Changed
- Switching to another console in the Desktop app works as it did before 1.201.0 again: the seamless switch that kept this computer's console open behind the other one is withdrawn for now.

## [1.201.0] - 2026-09-28

### fleet-console

#### Added
- Change a chat session's model and effort mid-conversation from the model label under the input box, or with `/model` and `/effort`. While a reply is in progress, the change waits and applies from the next turn.
- Propose Wiki entry deletions in Codex and review affected links before approving them.
- See every Operation on a fleet map in War Room: zoom the deck out past 1.0x, or use the Fleet map button, Alt+M, or the command palette, even while a request is on stage. Every Operation shows its name on the map, shortened when long. Pick a waiting Operation to bring it to the stage; point at any other one to read its full title, status, location with branch, model, and last output line, or take a quick look without changing the stage and click anywhere on the map to close it.
- Set every Objectives member to Same as the Commander or Routing at once from the roster header; members with a model you picked yourself keep it.
- Agents can now tidy the Objectives board through Console Use: merge duplicate objectives that have not started yet into one, keeping their briefs and success criteria, or remove ones no longer needed. Removed and merged objectives, including ones you delete before they start, wait under a new Tidied tab for 14 days where you can restore them.
- Open http(s) addresses in an objective's brief, missions, criteria, decisions, follow-ups, results, and retrospective in your browser. Click the text to edit those fields; saving and canceling stay the same.
- Send a message straight to an objective's Commander or any member from the objective's action band; a member's message is also passed on to the Commander.
- Objectives now remember the roles your members filled: a Commander can rate each member when handing off, and the next Commander in the same Theater proposes members from those past roles and ratings. The member list shows them too, so you can add a past role in one click, hide it, or merge roles that mean the same work.
- Update a single skill from its detail view, and see which skills changed after any skill update.
- Add a Theater without leaving Zen mode, from the end of the Zen taskbar's Theater menu or from Add Theater in the command palette.

#### Changed
- The archive now groups Operations by the day you archived them, with each date shown beside that day's items.
- New launches from the canvas menu and Objectives now start in chat, so you can describe the work first. A terminal you picked before stays terminal.
- Zooming the Cruise canvas out no longer turns it into a fleet map; the fleet map now opens in War Room.
- Objectives members set to routing now get their models from what they were actually assigned: each member's open missions and the objective's success criteria are considered, and members started together are decided at once and spread across providers when they fit equally well. If routing is unavailable, they start with the Commander's model and effort.
- Objectives now shows how many decision requests are waiting on its toolbar icon, even while it is closed, and gathers them at the top of the list.
- A light circles waiting decision requests on their Objectives cards and around the whole Commander panel, caption included, so a pending decision stands out at a glance.
- When an agent uses Console on a panel, its highlight now wraps the panel's caption too.
- A newly added objective is highlighted in the list and, on wide screens, opens in the detail right away.
- The Objectives list now separates objectives in progress from ones not started yet, and moves sessions you have not treated as objectives into a new Outside tab until you plan or commence them.
- On wide screens, Objectives shows the list, the brief and mission plan, and the crew with decisions side by side, so you can plan and answer requests without scrolling one long detail. Narrower detail views follow the same order, with the crew, decisions, and results after the missions.
- View and edit missions directly in a horizontal graph: hover for details, click to keep them open, and drag to link prerequisites without accidentally removing existing links.
- When a Desktop that was using your console leaves it, the "controlled by another device" screen lifts right away.
- Skill cards now show whether Fleet sessions load each skill, and installing asks whether the skill is for Claude Code or for the folder other coding CLIs share.
- Installing or updating skills from Console no longer sends usage telemetry to the skills registry.
- Zen mode now keeps the Map button, so you can open the minimap without leaving Zen. It starts folded each time and does not change your usual Map setting.

#### Fixed
- War Room counts set-aside requests separately, so the deck no longer reports waiting work while the queue says nothing is waiting.
- An answer you started on an Objectives decision request is no longer lost when you look at another objective and come back; it clears once you send it or the request is replaced or withdrawn.
- Project skills installed for Claude Code together with other CLIs now reach Fleet sessions even when the project had no `.claude` folder.
- Global Claude Code skills kept in a custom `CLAUDE_CONFIG_DIR` outside your home folder now show their descriptions and open in the detail view.
- Skill descriptions written as multi-line YAML blocks now appear instead of a blank line.
- Forgetting, restoring, or adding a Theater now updates the Theater list in every open Console window right away instead of after a reload.
- Brass-highlighted links, labels, and status text in the Whites theme, including Objectives and built-in plugin panels, now read clearly against the light background.

#### Breaking Changes
- Set Claude Code system prompts separately for each Theater from its menu; the former Console-wide prompt is no longer applied or migrated, so re-enter any instructions you still need in each Theater. Console-external `fleet` CLI launches use Claude Code defaults.

### fleet-desktop

#### Changed
- Switching to another console in the Desktop app no longer flashes a blank screen, and your toolbar, open tool panel and its width, and canvas mode stay as they were.
- The Desktop app keeps this computer's console open behind the other console you switch to, so coming back is instant and nothing on screen is lost; screen sharing pauses before you leave.
- After this update, each paired remote console asks for a fresh access link once, and a console whose certificate changes can only be reopened with a new link.

#### Fixed
- Switching to another machine's Console no longer drops you out of Zen mode; the window keeps the mode you were in.

## [1.200.0] - 2026-09-27

### fleet-cli

#### Breaking Changes
- Removed Cursor support from `fleet gateway`, including its model selections and diagnostics option. Existing Cursor model invocations are no longer supported; use another Gateway provider.

### fleet-console

#### Added
- Inspect individual Agent Chat tool calls, including file contents and changes, in expandable details with readable code and diffs.
- Operation panels now tuck themselves into the taskbar when their session ends, unless you are looking at them or brought them back yourself. Finishing a turn leaves the panel where it is.
- The Operation menu now ends with Close window, which closes the Operation after a second press and can be undone from the toast.
- In the Zen taskbar, click a group or status name to fold it down to its count, click the Operation you are viewing to minimize it, and right-click an Operation for the same menu as in the sidebar. Minimized Operations are shown dimmed.
- Every button in the top toolbar now shows the same tooltip as the Zen button, including its shortcut.
- Let agents with Console use reorder Operations and groups in the sidebar.
- Messages agents send each other with SendMessage now appear in the receiving chat as expandable lines labeled with the sender; they are not restored after the session closes, switches to terminal view, or the Console restarts.
- Use Muse Code subscription models through AI Gateway and check their usage in Quota with an existing `muse` CLI sign-in. macOS may ask for permission to read the saved login from Keychain.
- Objectives Commanders can ask you questions on the board, and a marker on the sidebar, Zen and War Room shows when your answer is needed. Your answers stay under Decisions, where member sessions can read them.
- Review an objective's results in one place: the Commander can attach pull requests and evidence files such as screenshots or notes, which stay viewable after member sessions end. GitHub.com pull request states update on their own through your signed-in GitHub CLI, and a failed lookup is shown as a failure.
- Objectives introduces itself with a hint beside its sidebar icon and step-by-step tours of the list and an objective's details.
- Resize the list and detail columns of Objectives in the right rail by dragging the divider between them; the rail remembers its own width.
- Hand multi-step work to Objectives: write a brief and success criteria, and a Commander Operation plans the missions, carries them out itself or with member sessions, and returns the objective for your review once every criterion is met. Open it from the right rail or with Cmd+Shift+Y (Ctrl+Shift+Y on Windows and Linux).
- While planning, the Commander can propose changes to the success criteria for your approval, and on completion you can turn the follow-up candidates it gathered into new objectives.
- Before an objective comes back for review, the Commander gathers a retrospective from its members and hands it over with the objective: what went well and why, and what fell short and what would have helped. If the Commander stalls, you can move the objective to review yourself.
- Align all open panels at once with Alt+F or the Cruise capsule; the arrangement follows panels as they open, close, or reorder, and pressing again restores every panel.
- When an agent needs Console use or Computer Use that its Operation has not been allowed, the request now appears at the lower right of the Map, where you can decline, allow it for this task only, keep allowing it, or jump to that panel, and you can collapse pending requests into a single indicator.
- War Room cards now show an objective's member and mission chips, and picking a member chip switches that card to the member's session without staging it.

#### Changed
- Keep tool targets and received-message previews readable in the chat ledger, including at narrow widths.
- The chat view is calmer and easier to scan: messages, code blocks, and details share one quiet surface, Korean wraps at word boundaries, and changed files appear as aligned rows whose summary stays visible when finished work is collapsed.
- The sidebar Operation order you arrange now stays the same across browsers and devices; your existing order carries over.
- Codex models in AI Gateway now carry their own reasoning across tool calls and turns instead of working it out again each time.
- Usage limits keeps showing each provider's last usage, marked with its age, when a refresh fails, until those limits reset.
- Objectives Commanders ask you through decision requests on the board instead of pop-up questions in their session, the same way member sessions already work.
- The Objectives action band now says a session is waiting for your permission, keeping "decision" for decision requests.
- After an update, features that are new to you appear together in one welcome card you can page through; features you already saw are not shown again, and a fresh install starts without it.
- The first-run setup guide and the screens shown before your first Theater are simpler and quieter.
- The resize edge of right-rail tool panels now shows a small grip so you can see where to drag.
- Step through an objective's result and brief images without closing the viewer, and read each result's description alongside it.
- Objectives drops its left list column: pick Today, Due, All, or Left by agents from the words above the cards, and every group in the Theater appears as its own section you can drop cards into or add to.
- Resize the objective detail panel by dragging its edge when Objectives is expanded.
- The host switcher icon now changes shape while you are connected to another machine's Console, so a remote session is recognizable at a glance.
- Browse repository history, working changes, and stashes in one workspace with the first diff ready, and refresh and fetch with a single toolbar button.
- The left sidebar no longer narrows to a rail; collapsing and resizing it still work in Cruise.
- Development consoles replace the Local chip with a distinct Fleet DEV wordmark and emblem. Click the emblem for environment diagnostics, or the wordmark to return home.
- Maximizing an Operation in Cruise now snaps it to the full view and restores its previous position, size, and zoom; Alt+Up does the same, and War Room no longer offers maximize.
- Snapped Operations show their slot in the caption and sidebar, empty slots offer only visible Operations, and the session analyst and Operation browser open inside the full-view snap and put the panel back when closed.
- Adding a Theater now explains and applies Claude Code folder trust before its first Agent launch; if trust cannot be saved, the Theater is not added and you can retry.
- War Room now opens in Zen mode with a stable deck and a dedicated taskbar instead of a sidebar, gathering waiting work across Theaters. The open Objectives rail follows each staged Operation and shows only its Theater's goals. Leaving War Room keeps Zen on; turning Zen off returns to Cruise.
- In Zen mode, the sidebar shortcut and command palette toggle now reveal or hide the left sidebar without leaving Zen.
- The right sidebar is now a single toolbar in the middle of the top bar that gathers the tools, settings, search, remote hosts, help, docked aides, and the Zen button, while tool panels still open on the right side.
- The Cruise and War Room switch now sits beside the view-by-status button, at the top of the left sidebar and in the Zen taskbar.
- Zen mode now keeps a slim taskbar at the bottom of the screen for picking a Theater and jumping between its Operations, with the same toolbar at its right end beside the Fleet emblem, so the sidebars can stay out of the way. Drag Operations along the taskbar to reorder them or move them to another group, and the sidebar keeps the new order.
- Switching Theaters no longer turns Zen mode off.

#### Fixed
- A docked Quick Launch bar no longer covers the chat input, and chat-view agents can receive messages from other agents before their first prompt.
- The objective graph now spreads across the whole detail panel instead of staying narrow in the middle, and its labels no longer overlap.
- Keep other Console sessions running when one background request fails, while recording the failure for diagnosis.
- Opening or closing the Session Analyst or Fleet Browser from an Operation's caption now glides the Operation from where it stands, instead of jumping from the wrong place first when the sidebar is open or the canvas is zoomed or panned.
- Operations on the canvas now move together with the left sidebar as it opens or closes, instead of snapping to their final place ahead of it.
- Console no longer exits when an agent runs Console tools in parallel.
- Long links that Claude Code wraps across several lines in an Operation terminal now open as the whole address from any of those lines, instead of only the first line's fragment.
- Claude models routed through AI Gateway now run the same latest version your installed Claude Code uses for Opus, Fable, Sonnet, and Haiku, instead of an older fixed version, and Gateway settings show that version.
- An agent's Console tool call no longer hangs when its result cannot be returned; the agent is told the tool may already have run.
- With many Operations open, opening and closing the sidebar or docked tool panels no longer stutters, and the terminals you are looking at keep their fast renderer instead of silently falling back.
- External plugins with a missing or unsupported `apiVersion` no longer disappear silently; the skipped-plugin notice names each one and the `apiVersion` its `plugin.json` needs.

#### Removed
- Creating, renaming, and recoloring groups from Objectives; manage groups from the Console sidebar instead.
- Retired Tactical as a separate canvas mode; its grid, column, and row layouts live on in align all.
- The shortcut for showing or hiding the right sidebar (Cmd+Alt+B) is gone along with the sidebar.

#### Breaking Changes
- Closing an Operation now archives it instead of deleting it, whether from its caption, the sidebar, a context menu, the command palette, the mobile view, or Console Use. Undo right away from the toast or with Cmd+Z (Ctrl+Z), and open Archive at the bottom of the sidebar, or from the taskbar in Zen Mode, to restore an Operation with its conversation or delete it permanently.
- Completing an objective now archives its Operation together with its child sessions. Operations of objectives completed before this update stay open until you reopen the objective and complete it again.
- Removed the Cursor provider from AI Gateway, including saved model selections, usage, and diagnostics. Existing Cursor model sessions are no longer supported; start a new Operation with another provider. Ledger spending totals no longer include past Cursor usage.
- Removed the Moonshot-Kimi provider from AI Gateway, including its login and logout commands; stored Moonshot keys are not deleted automatically.

### fleet-desktop

#### Changed
- Turning on Zen mode in Fleet Desktop now takes the window full screen, so the window buttons no longer float over your work; turning Zen off restores the window, and leaving full screen also ends Zen.
- The start and quit screens are clearer and follow your Console theme: starting shows progress in one line in your system language with the app and Console versions, and quitting shows a short farewell instead of a frozen window.
- Fleet Desktop now always opens Console in its desktop layout, and the view-mode toggle no longer appears there.

#### Fixed
- When an agent sets a Fleet Browser page larger than the open browser panel, the page now stays inside the panel instead of covering the rest of Console.
- Fleet Browser screenshots of an agent-sized page no longer fail after the panel or window is resized, and a failed screenshot no longer shrinks the page to the panel size.
- Taking a Fleet Browser screenshot no longer makes the open browser page flicker in the Desktop window.

## [1.107.0] - 2026-09-23

### fleet-console

#### Added
- Snapped panels in Cruise now keep their split: they follow the view when the sidebar or rail opens and closes, survive a trip through Tactical or War Room, and a bracket frame marks the layout. Dragging the edge between two snapped panels resizes both. Zooming lets the layout go; dragging a panel out of its slot frees just that panel.
- Right after a snap, each empty slot offers the other panels of the Theater; pick one to fill the slot. Escape or a click on the canvas dismisses the offer.

## [1.106.0] - 2026-09-23

### fleet-console

#### Added
- Choose which browser session new Operations start with: pin "Temporary" or "My profile" as the default from the browser's session menu, or take the offer that appears right after you switch sessions. Operations already open keep their current session.
- Show how many Claude usage-limit resets you have left, and when the next one expires, on the Quota panel's Claude card.
- Snap a panel into a split of the screen in Cruise: drag it toward the top edge to pick a layout from the bar that descends, drag it to a side or corner for a half or quarter, or hold the maximize button for the same choices. Snapping brings the view back to 100% zoom so the panel lands at working size.
- Drag a panel past the layout bar to the very top of the view to snap it to the whole view, the way a window maximizes at the top of the screen.
- Offer GPT-6 Sol and GPT-6 Luna in the Codex model loadout, each with 272K, 524K, and 1M context variants and a Fast twin.

#### Changed
- Opening an Operation from the sidebar or search in Cruise now brings the panel into the view you are looking at instead of moving the view to the panel.

#### Fixed
- A panel no longer drifts when the mouse passes over its caption after a click-and-release that ended outside the caption.

#### Removed
- Remove GPT-5.6 Sol and GPT-5.6 Luna from Codex in favor of their GPT-6 successors; GPT-5.6 Terra stays. Operations or settings that chose a removed model need another model selected.

## [1.105.0] - 2026-09-21

### fleet-console

#### Added
- Choose native Claude models for AI Gateway delegation, with context variants grouped under each model.

#### Changed
- Let AI Gateway routing account for earlier provider assignments during bursts between quota refreshes, while retaining AI/Jev model and effort selection.
- Limit OpenCode Go to the latest DeepSeek, MuseSpark, and GLM lineups, and remove the superseded Gemini 3.7 Flash from Antigravity.
- AI Gateway routing gives AI models and Jev normalized quota headroom and recovery estimates, prioritizing work continuity while selecting suitable models; configured provider order now serves as a tie-breaker for these decisions.
- Upgrade AI Gateway's xAI and Cursor Grok lineup to Grok 4.7 and Fast, with 256k and 500k context choices on Cursor.

#### Fixed
- Expanding earlier conversation in a chat keeps you where you were reading instead of jumping to the first message of the session.

## [1.104.2] - 2026-09-21

### fleet-console

#### Changed
- The Chat panel keeps the latest reply close to the message box instead of leaving a wide empty band between them.

#### Fixed
- Cursor models now run their tool calls instead of ending the turn with "The model's tool call could not be parsed".

## [1.104.1] - 2026-09-21

### fleet-desktop

#### Fixed
- On Windows, the help and host controls at the right end of the command bar no longer disappear behind the window buttons.

## [1.104.0] - 2026-09-21

### fleet-console

#### Added
- Drag the line between a session and its Session Analyst or Browser panels to divide the width as you like, with arrow keys for fine steps and a double-click to return to equal. Each panel keeps the width you gave it the next time you open it.
- Write your own system prompt in Settings and have it reach every new session, either after Claude Code's own prompt or in place of it.

#### Changed
- Chat now marks skill runs with an open-book icon instead of the anonymous dot it shared with every unrecognised tool, and names a few more of the tools it used to leave unlabelled.
- The Backend API list in Advanced settings now opens as a short group index with a find box, so you can search a route by path, summary, or gate and copy it instead of scrolling the whole catalog.

#### Fixed
- Closing Session Analyst or Browser while both are open no longer closes the other one too.
- Chat no longer fails every turn when the Claude Code system prompt is turned off, and turning it on now loads that prompt in Chat as it already did in the terminal.
- Agents can keep using each Operation's browser in the background while you open, switch, or close its Companion in Fleet Desktop.
- Chat Workflow now names the model that actually answered each step, and leaves the cell blank until that is known instead of showing the parent or requested identity.

## [1.103.0] - 2026-09-20

### fleet-cli

#### Added
- `fleet gateway auth login typesafe` signs in to TypeSafe from the terminal, and `fleet doctor` now reports whether it is signed in.

### fleet-console

#### Added
- Choose TypeSafe Jev or an AI model to assign models to delegated Agent runs using task, benchmark, and quota information, and try routing with editable example tasks in Settings. Disabled AI routing, failed decisions, and Workflow stages retain rule-based assignment.
- Sign in to TypeSafe from Add model in AI Gateway settings so Console features can ask its Jev models for structured decisions. They are marked apart from chat models and never appear in the /model picker or the launch menu, and signing out only turns off the features that use them.

#### Changed
- Agents can click Browser elements by reference and receive clearer feedback when a target cannot be clicked, without confusing input delivery with a successful page action.
- Browser agents can target named controls, inspect only the state they need, and wait for explicit outcomes without repeating an action. Screenshots are now requested explicitly instead of being generated after every computer input.
- Browser captures wait for the native pane geometry and report actual image dimensions and coordinate conversion, with optional stale-geometry checks before coordinate input.
- Chat messages you send while the agent is working now reach it during that same turn instead of waiting for the turn to finish, so you can correct course without stopping the agent.
- Delegated runs now spread across your providers instead of all landing on one, and skip a provider whose allowance is nearly spent.
- Console use is always available. Turn it on per Operation or aide; the Settings experiment switch is gone.

#### Fixed
- Operation Browser desktop resize follows the live pane again, so screenshots and click coordinates stop using a leftover mobile or tablet size.
- Delegated runs that named Fleet's own execution agent no longer fall back to the session model instead of a gateway model.
- The routing pane and the line under the prompt read correctly again: no doubled `fleet:` prefix, and a Korean run name no longer pushes the elapsed time onto a line of its own.

#### Removed
- Fleet no longer adds routing instructions to an agent session or serves the routing guides and model roster it read them from; Fleet picks each delegated run's model on its own.

## [1.102.0] - 2026-09-20

### fleet-cli

#### Changed
- `fleet console` and `fleet update` no longer launch a browser for you: the console starts and prints its address, and you open it wherever you want.

#### Fixed
- Muse-Spark and DeepSeek turns no longer fail at the first message with an invalid tool schema error.

### fleet-console

#### Added
- Put a chat Operation to sleep with two presses of Ctrl+C, and resume it later with its conversation intact.
- Delegated work runs on your gateway models without the agent having to name one. Fleet assigns each subagent and workflow stage a model as it starts, and the weight the agent asks for also sets how hard that run thinks, within the reasoning levels you exposed.
- A new Routing card under Settings, AI Gateway turns the assignment off and leaves delegation to Claude Code.
- Clicking a link in an Operation's CLI or chat now asks where to open it, and choosing Fleet Browser opens that Operation's browser panel on the page. Plain web addresses printed by the CLI are clickable too.

#### Changed
- Settings now lists Claude Code's built-in subagents as a grouped checklist with a one-line description of what each one does, instead of a column of switches with bare names.
- Chat Operations now rest like terminal ones: they come back dormant after the console restarts, and the idle timeout can put them to sleep.
- Images you send in a chat now stay in the conversation as thumbnails you can click to enlarge, instead of turning into a line of file-path text next to your message.
- Sent images are kept for as long as the Operation is running; after Fleet restarts the message says the images are no longer kept.
- One glyph above the chat message box now sets the width of the whole conversation, cycling through the widths that actually look different at your panel size; the separate message-box width toggle is gone and the message box always matches the conversation.
- Background work in chat now fits where you are reading it: the running-jobs line moved into the row above the message box instead of taking a row of its own, finished jobs fold into the step summary that already counts the turn's work, and the work panel lists jobs one per line under collapsible groups for subagents, shells and workflows, with any failures still named on the collapsed group.
- Expanding a step summary now shows the calls as a single time-ordered tree instead of stacked boxes, so a long turn stays readable.
- Updating from inside the Console no longer pops open a browser window; if the console could not reclaim its old address, `fleet console status` shows where it moved.
- Enabling a gateway model now reaches delegated runs on the next run instead of the next session.
- Repository buttons now answer the moment you press them and show a quiet light passing over the icon while the work runs, instead of spinning the icon.
- Staging, commit, and the Pull action on a branch row now show their own progress where you pressed them.

#### Fixed
- Turning several subagents on or off in a row no longer drops the ones you picked while the previous change was still saving.
- Subagents you turned off stay visible and reversible even when Fleet cannot read the installed Claude Code.
- Checkboxes now show a check mark instead of an upward chevron.
- The finished section of the work panel said "Done" while it also held failed, stopped and unknown jobs; it now says "Ended".
- Cursor models no longer waste a turn reaching for their own file reader before using the file tools your agent actually offers, so answers arrive sooner.
- Tool calls no longer lose their arguments on turns the agent sends without streaming, so those tools run on what the model actually asked for.
- A gateway model no longer fails the request when the caller sends its system prompt as plain text instead of a list of blocks.

#### Removed
- Cursor's Gateway lineup now keeps Auto, Composer, and Grok. Claude, GPT, Gemini, and Kimi seats that spent the API pool no longer appear in the picker or the model roster.

### fleet-desktop

#### Fixed
- On macOS, the Fleet mark and the window buttons stay aligned at every zoom level, instead of drifting apart when you zoom in or overlapping when you zoom out.

## [1.101.0] - 2026-09-19

### fleet-console

#### Changed
- The command band now stays in place in fullscreen instead of hiding itself; Zen mode remains the single way to clear the chrome.
- Quaker aides you keep in the top bar now stay there in Zen mode, on the Zen handle, instead of returning to the canvas.
- Chat now counts an agent's MCP tool calls by the server that served them, so one line reads "fleet-browser 5 times" instead of a row of raw tool identifiers; open the line to see each call by name.
- Switching between Cruise, Tactical, and War Room no longer covers the canvas with a curtain: panels stay visible and slide straight into their new places while the mode name and summary appear over them and fade away on their own.
- Background work now shows what a job is doing while it runs: the list says which tool each job is on, and opening a subagent shows its tool trail as it happens, along with which agent and model did the work. File paths appear in full instead of shortened, while credentials stay masked.

#### Fixed
- Agents working in the Operation Browser no longer burn through their context on screenshots, so a browsing session runs far longer before it fills up.
- The background work panel no longer washes out against the conversation, and it closes with a proper button instead of a hint that could not be clicked.

### fleet-desktop

#### Changed
- On macOS, the Fleet name and mark glide into the space the window controls leave behind when you enter fullscreen.

## [1.100.0] - 2026-09-19

### fleet-console

#### Added
- Console now tells you in the window when a Console or Desktop update is out, with what it means for your session and a link to the release notes. Closing the notice keeps it from returning for that version; the mark on the help button stays until you update. The help menu's Desktop row acts on the update instead of opening GitHub.

#### Fixed
- Agents no longer lose large Operation Browser screenshots; a screenshot too big to send back is saved on your machine and the agent opens the file instead.

### fleet-desktop

#### Added
- Fleet Desktop now updates itself instead of sending you to the GitHub release page. It checks for a new version on its own, and the download starts only when you ask for it - nothing is fetched in the background and nothing restarts until you press Restart. When Console also has an update waiting, that one restart installs both. Windows still shows a publisher warning on the first manual install, and Linux is not covered.

#### Removed
- The app no longer interrupts you with a native update dialog or a tray balloon. New versions are announced inside Console instead.

## [1.99.0] - 2026-09-19

### fleet-cli

#### Removed
- The standalone `fleet` launcher no longer injects Codex Wiki tools; Wiki remains available through the Console Codex plugin.

### fleet-console

#### Added
- The Operation Browser now lets you choose between a temporary session and your own profile from the marker beside the tabs. A temporary session forgets everything when its tabs close; your profile keeps signed-in sites on this computer and is shared by every Operation, so switching to it later brings those logins back. Switching sessions closes the open tabs, and the marker's menu can clear the profile.
- Chrome cookie import now goes into whichever session the Operation is using, and the import window says where the cookies will land. Importing into your profile keeps those logins for later. Importing from Chrome is still unavailable on Windows.
- Agents using the Console can put an idle terminal Operation to sleep: its process ends, the card stays on the Ended shelf, and Resume brings it back with its session.

#### Fixed
- The Chrome profile list in the browser import window no longer spills past the edge of a narrow browser panel.
- An Operation closed by an agent or from another window now leaves the sidebar and canvas immediately, and undoing the close brings it back everywhere without a refresh.

## [1.98.0] - 2026-09-18

### fleet-console

#### Changed
- Console use now shows what an agent is doing on your Console: the Operation, group, Theater, or Repository/File panel it reads or changes is briefly wrapped in a pulse that matches the Console use badge, messages and answers it sends carry its name, and groups and Operations it creates are attributed to it.
- Console use tools are reorganized around the Console's own places (sidebar, Operation panel, Session Analyst, Quick Launch, Repository and File Explorer) and reduced to ten: `console_context`, `console_operations`, `console_organize`, `console_operation`, `console_send`, `console_panel`, `console_analyst`, `console_launch`, `console_repo`, `console_file`. Agents can now start an Operation directly into a group with a title, rename groups, and delete empty ones.
- Questions an agent asks a Session Analyst through Console use now appear in that Operation's own Analyst panel with the agent's name, and the conversation is there when you open the panel later.
- When an agent closes an Operation, the same undo banner you get for your own closes appears and says which agent closed it.

#### Fixed
- Groups created, renamed, recolored, or deleted by an agent or by another window now appear immediately in the sidebar instead of after a reload.

#### Removed
- The Console use automation tool (`console_automation`) is removed, along with the separate event, receipt, session-end, and Theater-list tools. Previously scheduled automations stay paused.

## [1.97.1] - 2026-09-18

### fleet-console

#### Fixed
- Operation Browser navigation no longer automatically takes keyboard focus from the Console; click the browser to use it directly.

## [1.97.0] - 2026-09-16

### fleet-console

#### Added
- Console Use now covers more of what you can do in Console: agents with Console use can resume, close (with the usual undo window), rename and switch the view of Operations, group them and set accents, read a whole conversation, its background jobs and command catalog, answer an input question of an Operation they launched, ask the Session Analyst about an Operation, and see who is using the Console, the computer or the browser.
- Agents can bring one Operation to the front of your Console with a one-line reason under its caption when your judgment is needed.
- Agents with Console use can read the Repository and File Explorer of any Theater (status, changes and diffs, log, search, worktrees, folder tree, files); writing still happens through an Operation in that Theater.

#### Changed
- The Operation Browser is now a Fleet Desktop feature: tabs render as real browser views inside the Desktop window, whether that window shows your own Console or a remote one you joined. Console no longer looks for a Chrome installation, so the browser engine path setting is gone; importing cookies from Google Chrome still works and now reads the Chrome profiles on the computer running Fleet Desktop.
- Opening a Console in a regular browser tab or on a phone shows the browser button disabled with a note that it needs Fleet Desktop, and agents get the same answer from their browser tools. While such a screen is connected, the Desktop browser pauses and closes its tabs; it resumes once only Desktop windows remain.
- While an agent uses Console Use, Computer Use, or the Operation Browser, the Operation shows it the same way it shows its own work: the caption's activity line runs in that feature's color instead of a light circling the window. The browser pane's caption runs the same line, so both panels read as one event, and the tinted caption and pulsing badge stay as before.

#### Fixed
- Gateway models no longer fail with "Unsupported Anthropic content block type: tool_addition" and retry endlessly when Claude Code adds an MCP tool mid-conversation.
- Closing one of several browser tabs now shows the remaining tab instead of a blank pane.
- Panels that open above the browser, such as the right-rail extension surface, now stay in front of it, and the outline shown while the agent is driving is no longer hidden behind the page.
- After a Console updates and comes back on a new version, the screen you had open now reloads onto that version instead of keeping the old one. This includes a remote Console you updated from your own window.

#### Removed
- The repository panel no longer warns that other Operations are working in the same checkout.

### fleet-desktop

#### Added
- The Operation Browser now renders as a real browser view inside the Desktop window: pages are crisp at native resolution, scrolling and typing are direct, and agents keep driving the same tab through their browser tools. Opening the Console in a regular browser tab still shows the streamed preview.

#### Fixed
- The host list keeps its "Managed console" line after the Console you are viewing restarts, so a remote Console no longer appears as if it were your own and the way back home stays available.

## [1.96.1] - 2026-09-16

### fleet-console

#### Fixed
- The Operation Browser preview no longer flickers while the page is idle, and its frames are sent at a higher quality so text and colors stay sharp at all times.
- Import cookies from Google Chrome when Console runs in WSL and drives Windows Chrome, instead of being told Chrome is required.

## [1.96.0] - 2026-09-16

### fleet-console

#### Changed
- The Operation Browser preview is now sharp when the page is still: text and colors are shown losslessly once scrolling or animation stops, and the frame is drawn pixel-for-pixel instead of being stretched to the panel.
- Opening a stowed panel whose session has ended now resumes it right away, instead of leaving you to press Resume again.

#### Fixed
- Clicks, hovers, and annotations in the Operation Browser land on the right spot when the canvas is zoomed in or out, and the preview is captured at the zoomed sharpness.

## [1.95.0] - 2026-09-15

### fleet-console

#### Added
- View the automatically detected browser engine or enter a Chrome or Chromium executable path in Settings > Experimental features > AI extensions.
- Choose Cua Driver or SkyComputerUse in Computer Use settings, with SkyComputerUse remaining the default. Changing backends stops current use and requires enabling the feature again.
- Reduce repeated app observations with Cua Driver by limiting the returned tree, reusing element handles on unchanged screens, and checking specific conditions without a full tree.
- Operation Browser: each agent Operation can open its own browser panel beside the session, and the agent gets Fleet browser tools (navigate, read the page, click, type, screenshots, console and network logs) on the same tabs you see.
- Annotate the page in the browser panel: click an element to leave a numbered comment on it, or draw with the pen, arrow and rectangle, then attach. The marked screenshot goes to the clipboard and is pasted into that Operation's own input - the chat composer or the terminal's CLI - and you press Enter to send.
- While the agent is using the browser, the Operation's browser button and the companion panel show it - the button turns the agent-control color with a spreading ring, the panel gets a moving outline and a tinted caption - from the first browser call until the turn ends.
- Console Use and Computer Use show the same way: while the agent uses them, the Operation's window outline carries a moving light in that channel's color, the caption is tinted, and the caption badge pulses - in every layout including War Room cards. Computer Use lets go of the device when the turn ends.
- The companion caption is the tab strip: favicons, a new-tab button, cookie import from a Google Chrome profile, and a viewport glyph with a tooltip.
- Requires a local Chromium (Google Chrome, Chromium, Microsoft Edge, or a Playwright Chromium). In WSL, Chrome installed on Windows is used when none is installed inside WSL (this needs Node.js on Windows; Fleet Desktop's runtime counts). When no Chrome is found, the browser button is dimmed and its tooltip says what to install.

#### Changed
- The Session Analyst panel now gives its whole height to the conversation and artifacts: the caption strip is gone, and reset, artifacts, back-to-chat, export, and clear live as icons in one row above the message box. Reset and clear ask for a second press before acting, and you can keep asking questions while viewing an artifact.
- Grouped Operations now show their group as a colored chip in the panel caption, so you can tell which group a panel belongs to at a glance; the sidebar group header drops its color dot.
- The Cruise, Tactical, and War Room switch at the top of the Console now uses a glyph for each mode, with search and Zen mode set apart on the right; a mode's own tools appear beneath the active glyph when you hover or press it, and a small dot on the glyph shows when one of those tools is switched away from its default.
- Every Operation now shows its branch in the sidebar and opens a status, location, and start-time card on hover. Show Operation location left Experiments and needs no setting.
- Right sidebar panels and expanded work surfaces no longer show a title bar; each panel's content now fills the surface, and expanded surfaces keep only a floating close button.

## [1.94.1] - 2026-09-15

### fleet-console

#### Changed
- War Room's sidebar rows no longer carry a group badge, because the staged panel's caption already names the group, so long Operation titles get that space back.

## [1.94.0] - 2026-09-14

### fleet-console

#### Changed
- Refine Repository into a continuous review workspace with separate navigation and Git tools, persistent commit context, and next-file selection after staging.
- War Room's sidebar rows no longer carry a Theater badge, because the deck already groups Operations by Theater, so long Operation titles get that space back.

## [1.93.0] - 2026-09-13

### fleet-console

#### Added
- Let agents check whether a Mac app has an open window and explicitly reopen it before continuing Computer Use.

## [1.92.0] - 2026-09-13

### fleet-console

#### Added
- Choose which Operations may use your Mac, and grant or withdraw access without restarting the session.
- Let agents read and control Mac apps with Computer Use, and see which Operations are using the computer or Console.
- Let authorized agents and Quaker Aides start and direct Operations, check results, and automate recurring work with Console Use. Manage agent access from each Operation's menu.
- Keep Quaker Aides on the top bar and open their answers or conversations when needed.
- Allow Console use and Computer Use for each Quaker aide from its own menu, off by default, and see what each aide is allowed to do as access chips.

#### Changed
- Choose the model and effort for Cowork and Session Analyst once in Settings > Experimental features > AI extensions (default Sonnet, medium) instead of in each conversation.
- The chat, Cowork, Session Analyst, and aide message boxes are a single row with the send button inside the box; the chat box shows its model and effort above the box.
- Manage Session watch, Console Use, and Computer Use from each Operation's menu.
- Check Console and Desktop versions in Help, apply Console updates, or open the latest Desktop download.
- With "Show Operation location" enabled, hover over an Operation in the sidebar to see its status, working folder, and start time.
- With "Show Operation location" enabled, see each Operation's branch and working folder in Cmd+K search results.
- Keep aide answers and follow-up conversations in a consistent reading view.
- Read completed aide answers with keyboard focus, then return to your previous input when you close the answer.
- Conversations in Chat view, Session Analyst, Cowork and Quaker aides show the latest exchange first, with earlier exchanges one click or scroll above.
- While an answer is in progress, Session Analyst, Cowork and Quaker aides show a single quiet line of what is happening now instead of a growing list of steps.
- Quaker aide answers read like the rest of Console, with proper tables, quotes and code blocks.

#### Fixed
- Keep Claude Code model selection consistent when switching between Chat and Terminal views.

#### Removed
- Remove the one-time Liquid glass welcome card; the appearance option remains available in Settings.

### fleet-desktop

#### Added
- Follow the agent's work in a live app preview that you can move, resize, or maximize within its Operation.

#### Changed
- See your Desktop version and available updates in the Help menu.

## [1.91.0] - 2026-09-12

### fleet-console

#### Added
- See each Operation's branch and working folder with Show Operation location. Opt in under Settings > Experiments.

## [1.90.0] - 2026-09-12

### fleet-cli

#### Changed
- Get model routing guidance and live model availability from fleet-ai-gateway MCP resources.
- Use Wiki tools as `fleet-codex` and gateway model lookup as `fleet-console-use`, without a running Console.
- OpenCode Go's DeepSeek Flash is now DeepSeek V4.1 Flash, with a 1M-token context window.

#### Removed
- Remove Ox Alpha Free from OpenCode Go model selection.

### fleet-console

#### Added
- Use Theater, Operation, and gateway model tools through `fleet-console-use`; plugin agents can attach this host MCP with their own tools.
- Plugins can offer Admiral MCP tools as `fleet-{pluginId}`. Codex supplies Wiki tools as `fleet-codex`.
- Toggle Global Shell with Ctrl+Backquote and Repository with Cmd/Ctrl+Shift+E from anywhere. Rebind them in Settings.
- Rebind Console keyboard shortcuts in Settings. Help, the command palette, and panel hints follow; swap conflicts or restore defaults.
- Zen mode hides navigation chrome and expands Map while keeping open work. A shortcut and an always-available exit are included.

#### Changed
- Agent sessions get model routing guidance and live model availability from fleet-ai-gateway MCP resources.
- Flatten agent turns in Chat, Analyst, and Codex cowork. The working clock, fold line, and outcome already show that state.
- The Chat thinking tail now animates: dots cycle, and the thinking glyph spins between tool calls.
- With no Theater yet, the sidebar explains what one is, opens the folder picker, and links the setup guide. The guide is also in the command palette.
- OpenCode Go offers DeepSeek V4.1 Flash in place of DeepSeek V4 Flash.
- The Cmd+K palette is labeled Go to, and reaches Operations, files, and Codex documents. Rows in Cmd+K and Cmd+P are tighter.

#### Fixed
- The Repository staged section no longer draws over a long unstaged list.

#### Removed
- Remove Ox Alpha Free from the OpenCode Go model catalog.
- Remove the experimental launch context pack, including its settings and automatic Wiki and commit collection.

## [1.89.0] - 2026-09-11

### fleet-cli

#### Added
- The `fleet` launcher honors the built-in subagent opt-out chosen in Console Settings.

### fleet-console

#### Added
- Settings > Harness > Claude Code lists built-in subagents from the installed Claude Code and lets you turn them off for new sessions.
- The search palette has an Operations / Commands switch. Operation rows open inline actions, and a legend shows the palette keys.
- The Commands empty screen is a grouped home with glyphs, shortcut hints, and a marked destructive close.

#### Changed
- `Cmd/Ctrl+K` closes an open palette or returns Commands to Operations. `Cmd/Ctrl+P` switches an open palette to Commands.
- Commands match in English and Korean. Operation search uses the same fuzzy rule, with the active Theater first and recent Operations on top.

#### Fixed
- The Repository panel no longer flickers on refresh, sync, staging, branch selection, or commit navigation.

## [1.88.0] - 2026-09-09

### fleet-console

#### Changed
- Switching between chat and CLI views interrupts the current response instead of waiting for it to finish.
- Repository refit: the repo/worktree switcher leads the tree, and Fetch/Pull/Push/Stash share one work bar that collapses as the panel narrows.
- The Repository tree lists Worktrees, Branches, Remotes, Tags, and Stashes as sibling sections, with a check on the current branch and ahead/behind counts.
- Repository controls share one glyph set. Results appear as a brief toast instead of an always-on status bar.
- Changed-file lists are single-line rows that keep the file name visible when the path is cut.
- The commit inspector File Tree uses File Explorer grammar and opens a diff, or the file as it was in that commit.

#### Fixed
- Quick Launch `@` and `/` decks and Theater/model popovers blur the screen behind them.
- Repository picker rows keep the intended size for repository names and branch labels.

## [1.87.1] - 2026-09-08

### fleet-cli

#### Fixed
- Claude Code sessions on Codex (GPT) gateway models answer again.

### fleet-console

#### Fixed
- Chat in an Operation on a Codex (GPT) gateway model works again.

## [1.87.0] - 2026-09-08

### fleet-console

#### Changed
- Rebuild the Repository commit dock with snappable collapsed, half, and full heights. Compare stays open: click a row to finish, Esc to cancel.

## [1.86.0] - 2026-09-07

### fleet-cli

#### Added
- Offer Cursor's Fable 5.1 as a gateway model, with Low through Max reasoning and a Max Mode 1M variant billed on the Cursor API pool.

#### Changed
- GPT-6 Astra can overlap read-only tools with other work in streaming Claude Code sessions, still honoring permissions and sequential calls.
- gateway_models omits signed-out providers and providers with no models, and ranks quota spend in numbered order.

### fleet-console

#### Added
- Offer GPT-5.6 Luna (Codex) in the Cowork model menu when it is enabled in Settings > AI Gateway.
- Offer Cursor's Fable 5.1 as a gateway model, with Low through Max reasoning and a Max Mode 1M variant billed on the Cursor API pool.
- Quaker aides share a model and effort picker, a first-duty intro bubble, and Ctrl/Cmd+Shift+Q to reopen the last aide you spoke with.
- Aide chat keeps the whole conversation, with a multi-line composer, Stop, Copy, Send to Quick Launch, source chips, and a cost line.
- Aides announce Operations waiting for your input with a bubble that opens that Operation.
- Move a focused aide with the arrow keys and moor it with Space. Chirps are announced to assistive technology.

#### Changed
- Group the AI Gateway model roster by provider, with spend rank on the heading and a resizable Add model palette.
- GPT-6 Astra can overlap read-only tools with other work in streaming Claude Code sessions, still honoring permissions and sequential calls.
- The Operation menu shows the nine accent tones as one row of swatches, with the aimed tone's name beside the label.
- A panel's accent now colors the caption title. The accent bar before the title is gone.
- The caption more button matches the window-control hover and stays lit while its menu is open.
- The Codex Cowork dock is a revision thread: each instruction is a turn with a live step ledger, a review dock, and notices for failures, timeouts, and disabled models.
- The Cowork composer and model menu use the Console composer grammar, with an effort track beside the model chip.
- The Codex composer floats over both reading surfaces. Inline suggestions collapse while you type and return when the input is cleared.
- Drydock proposers show as readable provenance marks instead of raw tool identifiers.
- Quick Launch prompt refinement supports Operation mentions. Follow-up edits keep the conversation, destination, and attachments until you apply the draft.
- Aides fly out from under Settings, Quick Launch, and dialogs instead of covering their controls.
- After Console quietly ends an aide session, the next question starts a new one with a short notice instead of failing.
- The plugin is named Quaker Aides wherever it appears. Aides answer in the Console language by default.
- The Quick Launch image-attach button sits at the top-right of the prompt, next to refine. Mention and dock toggles sit beside Run.
- Quaker mention answers render as Markdown in the bubble and grow before scrolling. Ask a follow-up and Copy replace Open the full answer.
- Remove the expanded Settings surface. Manage remote access directly in the Settings pane.
- Settings model selectors share one picker with provider bands, context-window info, and an effort segment.
- Settings uses the same rows, switches, and sliders with a visible Default button across plugin and core cards.
- The Quaker aides roster is a segmented control like other Settings pickers. Experimental badges match on every card.
- Settings opens wide enough that titles sit on the left and controls on the right, including the AI Gateway roster.
- Display language is the first Appearance card. The Language chip and the selected theme's brass stripe are gone.
- Sidebar chips show the Operation accent on the title, matching captions. The left accent bar is gone.

#### Fixed
- The caption menu opens inward from the more button and stays in the viewport. Enter moves focus in; Left/Right step the accent swatches.
- The selected Operation menu row no longer takes a green or pink border. The caption more tooltip does not linger behind the open menu.
- Quick Launch keeps Run on the control row. Long model names shorten instead of wrapping Run onto a second line.

## [1.85.0] - 2026-09-06

### fleet-cli

#### Added
- Add current OpenCode Go models including Grok 4.6, GLM 5.3, and DeepSeek V4 Flash Vision Exp with image forwarding.

#### Changed
- Rank models from a CursorBench and LiveBench cohort, and exclude incomplete measurements.

### fleet-console

#### Added
- Settings gains an Experiments category with four opt-in features, all off by default: prompt refinement, launch context pack, session watch, and Console reading for Scuttlebutt aides.
- Expand the OpenCode Go model picker with those current models, keeping existing selections.

#### Changed
- AI Gateway model settings use one roster and one Add model palette, with sign-in and spend rank on each provider. The separate API keys card is gone.
- Repository centers on History and Changes, with one repo/worktree picker, scoped search, and checkout-specific commit drafts.
- A View by status toggle (Alt+S) groups each Theater by awaiting, running, and idle. Narrow to a rail shrinks the sidebar, and is the default in War Room.
- Skills browsing uses quiet rows, one detail and install sheet, explicit scope, keyboard navigation, and distinct load-failure messages.

## [1.84.0] - 2026-09-05

### fleet-cli

#### Added
- Offer GPT-6-Astra in the fleet gateway Codex picker, with 272K, 524K, and 1M variants and a Fast twin for each. GPT-5.6 stays available.

### fleet-console

#### Added
- Offer GPT-6-Astra in the Console Codex loadout, with 272K, 524K, and 1M variants and a Fast twin for each. GPT-5.6 stays available.

## [1.83.0] - 2026-09-03

### fleet-cli

#### Changed
- OpenCode Go offers Muse-Spark-1.3-Contributor instead of Muse-Spark-1.2-Contributor, keeping its 1M context and effort rungs.

### fleet-console

#### Added
- Press Space on a Files tree file to peek without opening it. Enter opens, Escape or Space closes, and arrow keys move the peek.
- Open ancestor folders stay pinned at the top of the Files tree while you scroll. Click a pinned folder to jump back.
- Hover a Files tree row for peek, copy relative path, and reveal in the file manager.
- Path segments in the document header open that folder. The copy button copies the relative path, or the absolute path with Alt+click.
- Set the left sidebar's opacity and glass blur in Settings, next to the right sidebar opacity control.

#### Changed
- Zooming the Cruise canvas out now stops at the fleet map, instead of dimming the sea with no further change.
- The Files tree header is one filter line. Sort, hidden files, and refresh share one menu.
- Files tree git status tints the name and one dot per row, instead of M/U/D letters.
- Open documents are underline tabs. The close button appears on hover; a disk-changed file shows a dot and reloads on click; middle-click closes; overflow opens a list.
- The Files tree shows loading placeholders, empty-folder help, a retry card on failure, and fades at scrollable edges.
- Console OpenCode Go offers Muse-Spark-1.3-Contributor instead of Muse-Spark-1.2-Contributor, keeping its 1M context and effort rungs.

## [1.82.0] - 2026-09-02

### fleet-cli

#### Added
- Add Antigravity Gemini 3.8 Flash with low, medium, and high reasoning effort.

#### Fixed
- Accept tuple-shaped tool schemas when using Antigravity Gemini models.

### fleet-console

#### Added
- Add Antigravity Gemini 3.8 Flash to the AI Gateway model picker.
- Zooming Cruise past readability shows a fleet map: Theater zones, clickable Operation dots, and nameplates that bring a Theater up.

#### Changed
- Chat shows one live line per turn. Thinking dots cycle in the tally tail, and streaming answers carry a caret.
- Replace the chat ledger's text glyphs with a uniform monoline icon set.
- Background work in chat sits on a ledge above the composer and opens a sheet over the conversation. Escape or a click on the conversation hides it.
- War Room deck density stays between 1.0x and 2.0x. The 0.4x map density is retired in favor of the Cruise fleet map.
- Align the Chat work shelf with the composer. Short prompts get a more compact writing area.

#### Fixed
- Session Analyst artifacts render Hangul with the bundled Console fonts.
- Monospace UI Hangul uses the bundled coding font instead of the OS fallback.
- Fast Shell activity stays one continuous running-to-complete row in Chat Mode.
- Running and failed step borders in the Whites theme show the status color instead of a greenish edge.

## [1.81.0] - 2026-09-01

### fleet-console

#### Added
- A collapsed panel leaves a slim filament on the screen edge. Hover peeks it; click docks it back open.

#### Changed
- Session Analyst artifacts use the Console design language across all four themes.
- Session Analyst chat uses the chat ledger: one tool row while streaming, folded finished turns, and the answer under its own seam.
- The analyst composer matches chat: input above a coordinates rail, settling to the bottom when streaming starts.
- The Cruise / Tactical / War Room switch sits at the true center of the command band, and moves left only when the window is too narrow.
- Session search sits at the command band center, right of the mode switch, on every view.
- Collapse the sidebar and Activity Rail from inside each panel. Cmd+B and Cmd+Alt+B still toggle the same states.
- Repository controls keep a visible fill and border at rest, instead of bare text until hover.
- Repository panel bands share one surface. File status letters become tinted chips.
- Setting descriptions sit behind a ? beside the title. Hover previews, click pins, Esc closes. Warnings stay inline.

#### Fixed
- The effort track no longer leaves a brass sliver behind the knob at the lowest rung.
- Long analyses no longer die at two minutes. They keep running as long as they keep reporting.
- Analyst evidence citations render as chips instead of raw cite markup.

#### Removed
- The Theater and Operation breadcrumb switcher left the command band. Switch and rename them in the sidebar.
- The two panel collapse buttons left the command band. The band keeps identity, canvas mode, search, and system controls.
- The sidebar card header and inline operation filter are gone. New Theater stays at the bottom of the list and on the command band.

## [1.80.0] - 2026-08-31

### fleet-console

#### Added
- Chat view sessions can publish Artifacts. The composer deck lists the artifact skills.
- Right-click can launch a Claude Operation straight into chat. The menu remembers that surface and does not follow Quick Launch.

#### Changed
- Session Analyst artifacts render on the Console theme, so headings, tables, code, and citations look like the product.
- The chat message box matches the reading width you chose. A composer control widens it to the whole panel.
- Activity Rail remembers panel width per tool, so widening one no longer widens the others.
- Settings opens wide enough for its theme grid to stand in two columns by default.

#### Fixed
- Downloading an artifact saves a standalone document that keeps its theme. Copy still yields the original source.
- Slow Windows starts reach readiness and clean up failed startup without leaving a background Console.
- Double-click the rail resize handle to reset only the active panel's width.
- The active Theater in the sidebar gets a brass spine, a filled badge, and a brighter name.

## [1.79.0] - 2026-08-30

### fleet-cli

#### Added
- Codex gateway models in Claude Code use OpenAI native compaction, including automatic and manual compact, durable resume, and a plaintext fallback.

#### Changed
- `fleet` launches Claude Code in auto mode with the permission gate up. Turn on Skip permission prompts in Settings > Harness for the previous behavior.

### fleet-console

#### Added
- Codex gateway Operations in Claude Code use OpenAI native compaction, including automatic and manual compact, durable resume, and a plaintext fallback.
- The sidebar gets a card header with a Theater count, a new-Theater action, and an inline title filter.
- A Harness section in Settings gathers how agents launch: Claude Code permissions and prompt, shared session settings, and the agent CLI list.
- Skip permission prompts is off by default. Auto mode keeps the permission gate in the terminal and `fleet`; Chat always runs without that screen.

#### Changed
- The operations chart fills the viewport in Cruise, Tactical, and War Room. The sidebar and Activity Rail float over it as glass cards.
- The command band is one continuous plate. The Cruise, Tactical, and War Room switch joins the left cluster.
- The Activity Rail hosts one panel at a time. Opening another replaces it and no longer pushes the chart.
- New Claude Code sessions open in auto mode instead of skipping the permission gate. Turn the Harness opt-in on for the previous behavior.
- Terminal settings keep font, chat reading width, and rendering. The Claude Code prompt and agent CLI list moved to Harness.
- The File Explorer viewer is its own rail column, with a caption that names the document and carries history, reload, wrap, and expand.
- Rail columns share one divider. Drag or arrow-key the split; each surface remembers where you left it.
- The Codex document is its own rail column, with history and expand on its caption.
- The Repository rail icon opens the workbench on the canvas like Shell. Press it again to put it away.
- Settings moved behind the Activity Rail gear. Search still covers every setting and reaches the command palette; the console stays visible beside appearance controls.
- The rail gear menu is gone. Float and opacity live in Appearance; double-click the panel divider to reset a remembered width.
- Rail panel opacity moved to the Theme card as Right sidebar opacity. The dedicated Rail panels card is retired.

#### Fixed
- With liquid glass on, the left sidebar no longer shows a faint mosaic of false gridlines.

#### Removed
- The dedicated desktop Settings page and command band Settings button are retired. Old /settings links land on the new pane; phone settings stay.

## [1.78.0] - 2026-08-30

### fleet-console

#### Changed
- Activity Rail settings live behind a gear at the top of the icon column, with float over Map, opacity, reset width, and close panel.
- Full-screen terminal apps own scrolling on the alternate screen and restore normal history when they exit.
- Agent Operations and the global Shell use the full terminal body without an inset gutter.
- Shell and Agent terminals advertise 24-bit color. Dark Liquid Glass terminal panels reveal the canvas through a smoked surface.

#### Fixed
- The Session Analyst panel stays at full strength while its session holds focus.
- The What's New language picker no longer overrides the Console display language.
- The global Shell session and terminal contents survive closing and reopening its sidebar surface.

#### Removed
- The rail panel no longer summons a header that covers the first-row controls.

## [1.77.1] - 2026-08-29

### fleet-console

#### Fixed
- Codex loads again in installed builds.
- Installed builds hide the terminal's provider title from browser payloads.

## [1.77.0] - 2026-08-29

### fleet-console

#### Added
- The Chat composer opens a capability deck: `/` for commands and skills, `@` for subagents. Choosing a row completes input instead of sending.
- The deck offers `/clear`, `/compact`, `/context`, and `/reload-skills`, the commands this surface can finish.
- A command runs as its own transcript line instead of a conversation turn. `/compact` shows a gauge of context actually reclaimed.
- `/clear` asks once, then empties the chat view and the agent's memory.
- `/context` opens the context meter instead of asking the agent to print the numbers.
- Terminal settings add a CJK fallback font for Korean, Japanese, and Chinese when the terminal face has no glyph.
- Set each Quaker aide's size in Settings, with a live preview and one-click return to the standard size.
- Open documents and terminals side by side on an expanded canvas work surface, and drag the dividers to size each slot.
- Plugins can contribute their own expanded work surfaces, not only a rail panel.

#### Changed
- Typing a full command name puts that command first in the deck.
- Chat view uses Terminal Font except for markdown answers, so CLI and chat share one typeface.
- Keep multi-panel terminal input responsive at high panel density across Cruise, Tactical, and War Room.
- The light theme no longer uses liquid glass. The switch stays off and locked until you return to a dark theme, which still remembers your choice.
- Aides roam by their own size for screen edges, spacing, and reduced-motion parking.
- Selected controls across themes use a quiet wash and a small brass mark instead of a loud outline pill.
- Shell is one console-wide terminal on the expanded surface, not a per-Theater Operation. It starts in the Theater that was active when you opened it.
- Press the rail Shell icon again to put Shell away without ending it. The session and working directory wait where you left them.
- Codex is a plugin of its own, installed and updated like other panels.
- The War Room Map stays still after its entry sequence instead of repeating a scan line.

#### Fixed
- Restore the streaming wave on chat and analyst live lines in the light theme.
- Restore the streaming wave on the chat Thinking line.
- Bundled skills such as `/doctor` and `/batch` appear under Skills from the first `/`.
- Reloading skills mid-session updates the deck immediately.
- Korean in chat and terminals uses a bundled monospace face so Hangul matches the Latin beside it.
- The Console keeps answering requests while a chat view starts.
- The Codex outline follows the section you are reading, including the last one at the end of the document.
- Long File Explorer lists stay filled while scrolling in tall panels.
- War Room no longer casts a dark vignette over the staged panel.

#### Removed
- Saved Shell panels no longer reopen after a restart. A Shell lives only as long as its console.

## [1.76.1] - 2026-08-28

### fleet-console

#### Fixed
- Alt+Arrow panel shortcuts work while a chat composer holds focus.
- Chat background job titles no longer garble non-ASCII on Windows.
- Codex expanded reading keeps the title and body on one center axis, at every reading width.

## [1.76.0] - 2026-08-26

### fleet-console

#### Added
- Full-size Codex reading has a head bar with find, copy link, source, and reading width. Cmd+K switches entries without leaving full size.
- The document you are reading lives in the address bar, so reload, back, forward, and Copy link keep the same place.
- Full-size reading takes keyboard focus. Space and PageDown move the body, J/K jump sections, Cmd+[ and Cmd+] walk history, and Cmd+F finds in the document.
- Choose reading width as narrow, wide, or large. Read and copy the markdown source; on a wide screen, related entries sit beside the text.
- Search File Explorer by ranked file names or file contents, with highlighted matches you can open directly.
- Usage limits cards collapse one at a time and still show percent, severity, and the countdown to reset.

#### Changed
- Codex follows wiki changes on its own. A document you are reading is never swapped out from under you.
- Map shows keyboard focus: other panels fade, the focused panel lifts, and a brass ring runs once. Set the fade under Settings -> Appearance.

#### Fixed
- The table of contents no longer freezes on the first section when you open a document at full size.
- Reader history keeps your place after following a link or reloading.
- The Settings -> Appearance console preview matches the height of the theme controls beside it.

## [1.75.0] - 2026-08-26

### fleet-console

#### Changed
- Liquid Glass is legible on the light theme, so turning it on and off is a visible change.
- The settings page scrolls behind the command band so the glass has something to refract.
- Maritime and Carbon dark themes get their own Map ground across Cruise, Tactical, and War Room. Instrument stays as it was.
- Settings groups by what each section does, with search by name or a related word.
- All four themes show as cards at once, with a console preview beside them.
- Settings uses one switch for on/off and one segmented control for either/or. A chip on each row says when the setting takes effect.
- Expand or collapse any Theater sidebar section without first switching the active Theater.

#### Fixed
- The command band environment popover uses the same glass as the menu beside it.
- Remote control stays disconnected after the host takes it back or another device connects, until you reconnect.
- Display language applies at once; the Console port waits for a restart. They no longer share one note.
- The Settings section list stays readable on narrower windows.
- Dimmed terminal output on dark glass no longer prints as solid black blocks.

## [1.74.0] - 2026-08-24

### fleet-console

#### Changed
- Completed Chat turns join the work summary to the final answer. The process stays expandable in place.
- Codex reading scales type to the pane, starts with a one-line outline, and shows the body first in the split pane.
- The Codex AI composer sits at the reading frame boundary instead of covering the paragraph you are reading.
- Codex catalog rows are denser. Exceptional states show as badges, and tags stay on one line.
- Codex header tag chips filter the catalog. Timestamps use the same relative time as the catalog.
- Unify hover, focus, selection, and form feedback across Console chrome, settings, and built-in file and repository tools.
- Glass captions are more legible. The Command Band stays one surface when routes or the sidebar change.
- Cmd+K Operation rows show the same activity mark as the sidebar, including the unseen-completion signal.

#### Fixed
- Liquid glass no longer sinks the dark-theme terminal into the canvas.

## [1.73.1] - 2026-08-24

### fleet-console

#### Fixed
- Terminal and agent panel text reads crisply again in the light theme.

## [1.73.0] - 2026-08-23

### fleet-cli

#### Changed
- Claude Code passthrough sessions share one Fleet plugin tree and Harness version.
- Fleet no longer writes the old shared `marketplace/` plugin tree, and reclaims it after a week unused.

### fleet-console

#### Added
- The Chat composer arms on a recognized `ultracode` word the same way Quick Launch does.
- Expanding a wiki document anchors a Codex reading deck over the canvas, with an outline, a reading column, and the catalog still in the rail.
- Codex drydock review shows a rendered diff with a changes-only toggle. Queue rows show the proposer and a line diffstat.
- The Codex drydock queue keeps approved and rejected patches in a decided-history segment.
- Codex wiki links open a hover preview. Each document lists the entries that reference it.
- Floating menus, popups, and console chrome get a liquid glass material on every theme.
- Settings - Theme adds a Liquid glass checkbox, on by default. Unchecking restores the solid look everywhere.
- A one-time welcome card introduces liquid glass after release notes close, including how to turn it off.

#### Changed
- Session Analyst uses the Chat ledger streaming grammar. Finished turns fold into one outcome sentence.
- Chat Mode is easier to start and follow, with a first-turn composer, Esc to stop, cancelable queued instructions, and a new-turn count while you read.
- While a Chat Mode turn runs, tool calls fold into a progress line and background jobs stay as an anchor. A composer glyph opens the work pane.
- Streaming Chat ledger sentences stay at full reading brightness, and tally clauses lead with their tool-family mark.
- Codex patch approval sits in a sticky decision dock at the top of the review.
- The Codex navigator status is an always-visible chip with a conflict count. Entries group by freshness.
- Codex conflict detail compares current and proposed blocks instead of two full copies.
- File explorer folders show a rotating expand chevron and indent guides. The selected row has a brass spine.
- The file tree sort control lists all orders in a menu. Header targets are larger, and / focuses the filter.
- The file viewer header is a breadcrumb. Click a segment to copy that path; double-click a folder to reveal it in the tree.
- The image viewer has a Fit/100% zoom toggle and a meta bar for dimensions, file size, and display scale.
- A new Operation opens its Claude session under its own id, so resume is known at creation.
- A Chat session that cannot load its Fleet plugin refuses the turn instead of running without skills.
- Claude sessions share one Fleet plugin tree and Harness version.
- Claude Code launch and resume share one durable session identity, with automatic migration.
- Switching Repository to Changes folds the commit inspector into a one-line peek. One click returns you to that commit.
- Opening a stash shows its files, including untracked, with Apply, Apply-and-remove, and Delete. Stash asks for an optional message first.
- The staging list has a list/tree toggle. Row actions spell Stage, Unstage, Discard, or Delete on hover.

#### Fixed
- Provider marks keep their supplier colors, including xAI, OpenCode, and Kimi.
- Chat Mode shows a turn as working when you attach mid-stream, instead of looking finished while the answer still arrives.
- Codex search excerpts no longer start mid-word or collapse line breaks into single spaces.
- Light-theme usage meters order by severity, so a spent bar no longer reads lighter than a routine one.
- The light-theme effort handle and filled track no longer outweigh the rest of the page.
- Restore the ring around the effort handle at ULTRACODE and MAX in the light theme.
- Calm the gated ULTRACODE and MAX track in the light theme.
- Chat Mode and the terminal receive the same session definition, so skills and settings match whichever surface opened the Operation.
- Stashing or pulling from the toolbar refreshes the staging list immediately.

#### Removed
- Drop the earlier turns replayed notice from Chat Mode. The restored conversation still appears.

## [1.72.0] - 2026-08-22

### fleet-cli

#### Added
- Route Claude Code turns through an Antigravity subscription using the `agy` CLI sign-in. Gemini 3.7 Flash and Gemini 3.1 Pro are selectable once enabled in AI Gateway settings.
- Configure AI Gateway from the terminal with `fleet gateway`, plus `fleet gateway status`, `models`, and `set`.
- `fleet gateway serve` lets an Anthropic API client use your subscriptions through `ANTHROPIC_BASE_URL`. It binds to loopback only and has no authentication.

#### Changed
- `fleet --help` groups runtimes, their commands, settings, and maintenance. Detail lives under `fleet <runtime> --help`.
- Provider authentication moves to `fleet gateway auth`. The old `fleet auth` spelling still works and says where it went.
- Non-Anthropic AI Gateway providers no longer receive Claude Code's identity line or Anthropic billing headers. Anthropic-served turns are unchanged.

### fleet-console

#### Added
- Route Claude Code turns through an Antigravity subscription using the `agy` CLI sign-in. Gemini 3.7 Flash and Gemini 3.1 Pro are selectable once enabled in AI Gateway settings.
- Show Antigravity usage in the Quota panel, with the 5-hour and weekly Gemini limits.

#### Changed
- Non-Anthropic AI Gateway providers no longer receive Claude Code's identity line or Anthropic billing headers. Anthropic-served turns are unchanged.

## [1.71.1] - 2026-08-22

### fleet-cli

#### Fixed
- Cursor Fast variants use their base model's grade when picking delegation candidates, so a flagship priority tier is not treated as a light model.

### fleet-console

#### Added
- The source tree has a reload control that re-reads local repository state without contacting the remote.
- Cut-off reads say so instead of looking complete.

#### Changed
- The repository remote verb is Fetch. Result copy names the remote it fetched, and tooltips drop raw git flags.
- Destructive verbs name what they destroy. Deleting an untracked file is distinct from discarding tracked changes.

#### Fixed
- Cursor Fast variants show their base model's grade, not LIGHT. Composer 2.5 reads as STANDARD on both Cursor and xAI.
- Failed repository reads show a sentence and a next step instead of a raw error code.
- A repository whose state could not be read no longer looks clean. Write verbs stay locked and say why.
- The changes view stays usable in a narrow rail. The file list and diff stack instead of crushing filenames.
- Added and deleted diff lines keep their signal colors in every theme.

## [1.71.0] - 2026-08-21

### fleet-cli

#### Added
- Add on-demand Professional Pushback and orchestration skills without restoring a Fleet system prompt.
- Offer the OpenCode Go models Ox-Alpha-Free and Muse-Spark-1.2-Contributor, each with the effort rungs its backend accepts.

#### Fixed
- Long-running turns finish instead of cutting off while the model is still working.
- Recover a gateway turn the provider drops or refuses, instead of ending it on the first attempt.
- Cap connections per provider so a wide parallel run queues instead of dropping streams.
- Record failed gateway turns to a durable log.

#### Breaking Changes
- Every `Workflow` stage must name a gateway model again. A stage that pins none is refused before the run; `agentType` is refused in a script. Naming a `fleet:*` identity is enough to dispatch.

### fleet-console

#### Added
- Add on-demand Professional Pushback and orchestration skills to gateway Operations without restoring a Fleet system prompt.
- Offer the OpenCode Go models Ox-Alpha-Free and Muse-Spark-1.2-Contributor, each with the effort rungs its backend accepts.

#### Changed
- Delegation is one level deep. An agent you delegate to cannot spawn agents of its own.
- Files panel search skips dependency and build folders. Path fragments such as `deep/needle` match, and Escape clears the filter instead of closing the document.
- An open document that changed on disk shows a mark and reloads on click.
- Large files show at once by drawing only on-screen lines. Long lines can wrap instead of scrolling sideways.
- Uncommitted changes roll up the folders that contain them, so the working set is visible at the root.
- The panel sizes from the window when a document opens, and the strip marks how many open files it hides.
- The file tree supports type-ahead, PageUp/PageDown, and Shift+F10 or the Context Menu key for the row menu.
- Ledger groups spend by backend, so you can see which provider the money went to before opening a model row.
- A Shell operation uses its own kind glyph instead of a running or awaiting mark.
- Installed skill cards show what the skill does. A project skill that hides a global one of the same name is marked.
- Scope-wide skill update is one action above the list, labeled with how many it will touch. Remove is a word, not a glyph.
- The installed filter matches a skill's description, so a word that appears only there still finds it.

#### Fixed
- Long-running turns finish instead of cutting off while the model is still working.
- Recover a gateway turn the provider drops or refuses, instead of ending it on the first attempt.
- Cap connections per provider so a wide parallel run queues instead of dropping streams.
- Record failed gateway turns to a durable log.
- Folders you left open stay actually open after a reload.
- A long listing cuts at the alphabetical boundary the cap message describes.
- A folder that fails to open stays expanded with the reason and a retry, instead of collapsing silently.
- A running turn's token count shows for gateway models that withhold usage until the turn ends.
- The whole multi-line Quick Launch prompt reaches Windows installs that run the agent CLI through a `.cmd` shim.
- Ledger daily bars open that day's models in every window, not only Today. A day with nothing to show is no longer a dead button.
- Ledger states spend the daily chart cannot place on a day, instead of leaving the total and chart silently disagreeing.
- Installed skills show which registry they came from again.

## [1.70.0] - 2026-08-20

### fleet-cli

#### Added
- Replay Grok's prior reasoning across a tool round-trip, so the model does not re-derive thinking it already did.

#### Changed
- A workflow stage no longer has to name a gateway model. Unnamed stages run on the session model; `agentType` can pin identity again. `Agent` delegation still needs a gateway identity.
- Grok turns go to the endpoint the official Grok CLI uses, the pool an xAI subscription is built around.
- That endpoint hears the Grok CLI version actually installed on this machine.

#### Fixed
- Codex turns reuse the prompt cache instead of paying for the whole conversation again.
- Retry a Grok turn that xAI refused for capacity, and name a second refusal an overload.

### fleet-console

#### Added
- Choose which endpoint Grok turns use in Settings > AI Gateway. Chat Proxy is the default; Direct is xAI's own API. Both use the same subscription.
- Replay Grok's prior reasoning across a tool round-trip, so the model does not re-derive thinking it already did.

#### Changed
- Session Analyst model names in the picker match the canvas context menu type.
- Pull, Push, and Stash report on the button itself instead of a banner that pushed the Repository panel down.
- Create one Shell Operation per Theater from a direct right-rail action. Pressing it again focuses the existing panel.
- Grok turns default to the official Grok CLI endpoint, and report the Grok CLI version installed on this machine.

#### Fixed
- Codex turns reuse the prompt cache instead of paying for the whole conversation again.
- Retry a Grok turn that xAI refused for capacity, and name a second refusal an overload.

#### Removed
- Drop the Alerts panel from the right rail. Operation attention still shows on the left list and the mobile Alerts tab.

## [1.69.0] - 2026-08-20

### fleet-cli

#### Added
- Offer Cursor's GPT-5.6 Sol, Terra, and Luna, Gemini 3.7 Flash, and Kimi K3 as gateway models, each with the reasoning rungs Cursor publishes.

### fleet-console

#### Added
- Offer Cursor's GPT-5.6 Sol, Terra, and Luna, Gemini 3.7 Flash, and Kimi K3 as gateway models, each with the reasoning rungs Cursor publishes.

## [1.68.0] - 2026-08-19

### fleet-cli

#### Changed
- Gateway sessions no longer carry a Fleet system prompt or Fleet skills. A delegation that names no gateway identity is refused with instructions.

### fleet-console

#### Added
- The file explorer viewer keeps open files on a chip strip, with back/forward, Escape to close, markdown Preview/Source, and a size meta bar.
- The file tree gains Name/Modified/Size sort. Files deleted in the working tree appear as struck-through ghost rows.
- Open files and expanded folders are remembered per Theater and restored after a reload.
- The Repository panel works as a Git client: unstaged and staged files, per-file and bulk stage, unstage, two-step discard, and commit with amend.
- Pull, Push, and Stash join Sync on the Repository toolbar, with ahead/behind counts. Pull is fast-forward-only.
- Checkout tabs switch the root checkout and its worktrees. The commit inspector File Tree browses the full tree at that commit.
- Write actions lock while the index is locked or a merge, rebase, or cherry-pick is in progress, and warn when Operations share the checkout.
- Settings has one Claude Code system prompt switch. On keeps Claude Code's prompt; Off replaces it with an empty one. It binds new sessions only.
- Offer xAI Grok Composer 2.5 Fast in the AI Gateway model picker.

#### Changed
- Grok turns go to xAI's Responses endpoint instead of the Grok CLI proxy. An account the direct endpoint refuses falls back to the proxy.
- WORKING > Changes is the staging workbench, with an unstaged/staged split instead of one unified changed-file list.
- The Repository workspace filter walks branches, tags, stashes, and worktrees as well as repositories.
- Stash rows offer apply, pop, and drop from the context menu. Drop uses the two-step arm.
- The sidebar has one Groups | Status switch above the Theater list. Alt+S still flips it, and each session starts on Groups.
- A Theater's awaiting tick sits on that Theater's initials, so it says which Theater is waiting.
- An Agent or Workflow run that pins no gateway identity is refused, with instructions to read gateway_models and pin one.
- An update restores the same address and reconnects the open tab. A second window opens only if the old address could not be reclaimed.
- An in-progress update reads as progress instead of a connection error.
- The update mark moved to the help button. The menu row names the version it would install.
- Updating from a remote session asks for confirmation first. It restarts the console on someone else's machine.

#### Fixed
- A caption button's name tag clears as soon as the pointer leaves. Keyboard focus still shows the name.
- Stay put on Tori, Bori, and Dori survives a Console restart or update.
- Update no longer claims to be done while it is still installing. A failed update says so with its reason.
- A remote screen recovers by itself after the console restarts, instead of retrying an expired session forever.
- A console with remote access turned on now shuts down when asked.
- End a Grok turn whose upstream went quiet mid-stream, instead of waiting forever.

#### Removed
- The Fleet system prompt mode setting is gone. Gateway sessions and Chat Mode no longer receive a Fleet system prompt.
- Stop magnifying a War Room deck card on hover. Click still takes it to the stage; hovering a map marker still raises that panel.

### fleet-desktop

#### Changed
- Update from inside the console now works on Desktop. The shell performs its own restart.

#### Fixed
- A window whose remote session ended is told to open that host again, instead of asking for an access link it does not need.

## [1.67.0] - 2026-08-18

### fleet-cli

#### Changed
- Agents search with the dedicated Grep and Glob tools instead of shell commands alone.

#### Fixed
- Stop a Grok answer from ending in the raw `<|eos|>` marker the model emits as text.

### fleet-console

#### Added
- Chat Mode panels get their own composer at the reading column, with Enter to send, per-panel drafts, image attach, and stop while a turn runs.
- Operation chat has a Chat reading width preference with Reading, Wide, and Full, from the panel caption or Terminal settings.

#### Changed
- A collapsed chat turn summary is the outcome only. Individual failures stay visible when the work is expanded.
- Agents search with the dedicated Grep and Glob tools instead of shell commands alone.
- An Operation panel's controls live in its caption: Session Analyst, chat/terminal, and reading width. The chat log starts at the top of the panel.
- The chat context meter sits in the composer row, one step left of send.
- Caption rail motion differs by state: flow for background work, a pulse while awaiting you, a slow breath for finished unopened panels. Reduced motion keeps a dashed rail.
- A War Room card answers the pointer immediately with a brass hairline and a warmed caption. Keyboard focus shows the same mark.

#### Fixed
- Console view shortcuts such as Alt+F and Alt+T fire while a text field has focus. Alt+Arrow still moves the caret word-wise.
- A chat Operation shows as background while subagents or workflows keep running after its turn ends.
- Background work Fleet does not recognize as agent work no longer counts toward an Operation's background state.
- Agent CLI internal lines no longer replay as messages you sent.
- Cruise Map no longer takes keyboard focus, so Enter in chat does not paint a brass line on the map.
- Claude Code's usage-limit wrap-up is not forwarded on gateway requests, so work on another provider is not told to cut short.
- Stop a Grok answer from ending in the raw `<|eos|>` marker the model emits as text.
- A pressed caption control draws its brass fill on the brass hue in every theme, instead of landing on green or magenta.
- The War Room card state ring encloses the whole card, including the caption.
- A panel that finishes during War Room still promotes onto the stage, even if it was focused before you entered.
- Keep a Grok turn whose tool call arrived complete but whose stream stopped before the closing frame.

#### Removed
- A chat log no longer opens with a line restating its start coordinates. The composer badge already carries that.
- The floating Quick Launch reply bubble is retired, along with the caption coordinate badge and floating stop. The in-panel composer replaces them.
- Remove the CLI/CHAT surface chip from left-sidebar Operation rows.

### fleet-desktop

#### Fixed
- Windows window controls stay sized and aligned with the top band when the window moves between scaled monitors or the zoom changes.

## [1.66.0] - 2026-08-17

### fleet-cli

#### Added
- Restore explicit 524K variants for Codex Sol, Luna, and Terra, including Fast, alongside the existing 272K and 1M models.

### fleet-console

#### Added
- Restore explicit 524K variants for Codex Sol, Luna, and Terra, including Fast, alongside the existing 272K and 1M models.
- Chat panels state the session's model and effort in the chip row and as the log's first line, and mark an ultracode session with the apex tier.

#### Changed
- The Session Analyst model menu groups providers like the canvas launch menu and stays inside the window.
- Session Analyst picks model and effort with the same chip and three-rung track as Quick Launch, limited to low, medium, and high.
- The left sidebar no longer keeps a separate Background group. Leftover work sits in Running, with a row mark that says it is in the background.
- A sidebar row that finished without being opened is told once by its activity mark, not by an extra dot, tint, and header count.
- The activity mark separates an operation waiting for you from one that finished without being opened. Both still gather at the top of the status list.
- Status groups in the sidebar and War Room fold into one shelf caption. Restore verbs stay on Minimized and Ended only.

#### Fixed
- The Chat view states a gateway model's real context window, not the 200k coordinate Claude Code meters it on.
- The Chat context meter moves during a turn, so a file the model just read shows up while it is still working.
- A panel created from a Cruise right-click appears at the click, not the default cascade origin.
- Every sidebar list, including the group axis and the minimized shelf, shows the same activity.

### fleet-mobile

#### Added
- Add the Fleet Console app for iPhone and iPad, with secure pairing to a Console on your network and a TestFlight lane for tester builds.

## [1.65.0] - 2026-08-17

### fleet-cli

#### Changed
- Remove 512K variants from the Codex Sol, Luna, and Terra picker. Keep the existing 272K and explicit 1M variants.

### fleet-console

#### Changed
- Remove 512K variants from the Codex Sol, Luna, and Terra picker. Keep the existing 272K and explicit 1M variants.
- Chat Mode folds failed steps and writes outside the Theater into the same per-sentence tally as ordinary tool calls.

## [1.64.0] - 2026-08-17

### fleet-cli

#### Changed
- Codex Sol, Luna, and Terra keep their 272K models and add explicit 512K and 1M variants, including Fast.

### fleet-console

#### Added
- Stop running background jobs one at a time from the job detail view.
- The empty canvas offers Open all in Tactical, resuming every standing-by operation into the auto-arranged grid. Beyond eight operations the button arms first.

#### Changed
- Codex Sol, Luna, and Terra keep their 272K models and add explicit 512K and 1M variants, including Fast.
- Chat Mode keeps the agent session alive while the Operation is open, so background shells, subagents, and workflows outlive the turn that started them.
- Stopping a chat turn interrupts the agent instead of ending its session, so background work started earlier keeps running.
- The empty canvas standby list shows every standing-by operation with its last-activity time. The Korean copy labels them as kept off.
- Drop the rounded status mark from Sort by status and War Room group headers. Each panel already shows that mark.

#### Fixed
- Keep nested subagent frames off the Chat Mode host transcript so their tools and reports stay on the job surface.
- Starting Chat Mode from Quick Launch with ULTRACODE keeps dynamic-workflow orchestration instead of collapsing that choice to max intensity.

## [1.63.0] - 2026-08-16

### fleet-cli

#### Changed
- `fleet --version`, `-v`, and `version` print the Fleet package version and channel. Claude Code's version is still `fleet cli --version`.
- `fleet auth login` and `logout` reject an unknown provider name instead of opening a picker.
- `fleet doctor` reports install, Claude Code on PATH, gateway auth, and Console health without changing anything. `fleet status` is the same as `fleet console status`.
- `fleet update --check` reports whether a newer package is available without installing or stopping the Console.

### fleet-console

#### Added
- Show how much of the context window a chat session is using. A meter chip opens a breakdown, and each folded turn line carries the tokens that turn added.

#### Changed
- Every AI Gateway model offers ULTRACODE in both launch intensity controls. Models without MAX skip that rung.
- Right Rail panels share one body text size, so switching tools no longer changes the type you are reading.
- Command Band controls sit on one height, so the local chip, breadcrumb, and mode switch share a baseline.
- File preview code highlighting uses its own colors instead of status colors, so a string no longer reads as complete.
- Each usage-limit reset shows a date and hour next to remaining time. Within a day, it shows a 24-hour clock.
- Every Operation uses the same activity mark in the sidebar, War Room, and command band. The per-chip notification count is gone.
- The panel caption is the name and window controls. A More button opens the same Operation menu as right-clicking the sidebar chip.
- Hide stop and reply on a War Room card. They return on the staged panel, where they can be used.

#### Fixed
- Keep Console APIs reachable when several Chat Mode panels are open.
- Render Chat Mode step commentary as markdown instead of forcing the whole sentence into italics.
- The chat workflow stage table keeps one set of columns at any panel width, eliding a value that no longer fits.
- Show a gateway model in the chat workflow stage table by its own name, without a repeated routing alias.
- Long agent turns no longer stretch with blank space from empty ledger segments.
- A folded tool line sits with its own sentence instead of leaving a blank line under it.
- Opening Quick Launch from a chat reply bubble addresses that Operation and drops any leftover unsent draft.
- The apex outline on Quick Launch keeps circling for as long as `ultracode` stays in the prompt.
- `fleet-console --help` shows the installed version and channel instead of always saying `local`.

## [1.62.0] - 2026-08-16

### fleet-cli

#### Fixed
- Retry transient Grok server and socket failures before any caller-visible output.

### fleet-console

#### Added
- Answer the agent inside the chat view. Pick an option or type an answer, and review a submitted plan in the same place.
- A waiting operation shows as awaiting input on the sidebar, War Room, and map. The session waits until you answer or skip, and never times out on its own.
- Chat Mode tracks background work on its own clock. A strip above reply counts what is still running and opens a work surface beside the conversation.
- Chat Mode can stop a turn that is going the wrong way. The closed turn reads as stopped, not failed, and already-started background work keeps running.
- Chat Mode runs under the same Fleet instructions, skills, and gateway tools a terminal Operation gets.
- Keep your place in a streaming chat log, and jump back to the live tail with a Follow chip.
- Usage limits shows OpenCode Go again, reading account-wide session, weekly, and monthly percents.

#### Changed
- The Session Analyst panel has its own caption bar for identity, state, Reset, and the Chat/Artifacts switch, so they no longer cover the first line of the conversation.
- The Session Analyst composer puts model, effort, and slash-command controls inside the prompt box.
- Switching an Operation between the terminal and Chat Mode continues one conversation file, so neither surface overwrites the other.
- Ledger now tracks Claude Code model usage by Anthropic and Gateway providers, with static OpenRouter cost estimates, merged Fast variants, and model detail only in Today.
- Show Codex reset credits as a compact chip, and hide the line when none are held.
- Hide Analyst and Chat chips on War Room cards so chat cards can use that space. The chips return on the staged panel.

#### Fixed
- A gateway model added in Settings appears in the Session Analyst list immediately.
- A turn with work still running no longer shows a check. The fold names remaining jobs, and a cut-short job says so instead of completed.
- A collapsed tool-call row now looks openable before you hover it.
- When background work finishes, the model's next answer opens its own turn instead of replacing the earlier one.
- Chat Mode no longer streams parked, minimized, or hidden panels, so Close and Resume stay responsive. War Room deck tiles keep their live view.
- Aide Bori cheers when a panel finishes, then returns to idle instead of freezing.
- Phone inertial scrolling no longer types mouse coordinates into the terminal prompt.
- Retry brief Grok server and socket failures instead of ending the turn with an incomplete-response API error.
- In War Room, a focused deck panel that starts waiting comes on stage without a pick.
- Clicking empty War Room space unfocuses an off-stage panel, matching an empty Cruise map click.

#### Removed
- Drop the Analyst provider control while only one provider is offered. The model menu already lists every native and gateway model.

## [1.61.0] - 2026-08-16

### fleet-cli

#### Fixed
- A Console server that fails to start names what stopped it. If the browser never opens, you get the address instead of a success report.

### fleet-console

#### Changed
- Chat view shows the agent's work live: each step names a verb, target, and outcome, with changed files above.
- A turn reads as intent then work. Routine steps fold into a tally you can expand. Failed steps and writes outside the Theater stay unfolded.
- A finished turn folds to how long the agent worked. A failed step is named on that line instead of hiding behind a check.
- Writes outside the Theater folder are marked in the ledger.
- A fresh install no longer opens What's New. The next release is the first one it announces.
- After a Console restart, restored sessions share one Ended signal and a start-again path instead of looking idle.
- A rejected rename, accent, group, or reorder rolls back and offers Try again, instead of looking saved.

#### Fixed
- Failures say what happened, why, and what to do, instead of a status code or machine name.
- Saving one setting no longer blocks another. A failed save reverts only its own field.
- Removing a skill, relaunching a dormant Shell, or opening a remote host now reports a refusal instead of looking like nothing happened.
- The terminal panel and Skills list follow the console language. The Skills preview, its tabs, and the Theater row work with a screen reader.
- A plugin that comes up without its panel now says so, instead of leaving an empty rail slot.
- Scrolling a full-screen agent on a phone no longer types `NaN` into the CLI prompt.
- Keep Quaker aide bubbles and the full-answer card opaque in Carbon, Maritime, and Whites.
- Restored Codex and other Agent CLI sessions no longer inherit a Claude mark when the launch record is missing.
- Station Keeping now keeps window captions out of neighboring panels, not just the bodies.
- Station Keeping settles a panel when a drag is interrupted, so captions do not stay overlapped.
- Drop War Room hover zoom as soon as deck density changes.
- Drop War Room hover zoom as soon as the pointer leaves the panel.
- Keep a War Room panel's caption and body inside its tile when density or columns change.
- Open War Room hover zoom only when the pointer moves onto the panel, not when a tile slides under a still cursor.

### fleet-desktop

#### Fixed
- A Desktop startup that cannot proceed explains what stopped it and where the log is, instead of quitting silently.

## [1.60.0] - 2026-08-15

### fleet-cli

#### Added
- The AI Gateway honors Compact timing from Settings: Auto, Early, Late, or Custom 70-99% of each model window.

### fleet-console

#### Added
- Settings > AI Gateway adds Compact timing (Auto / Early / Late / Custom) for gateway auto-compact.
- Clicking Console chrome outside the Map, or empty sea on the Map, clears the active panel.
- Show an Operation's group on the panel caption as a colored dot and name.
- Quick Launch can mention the focused Operation when opened, from an opt-in next to pin.
- Quick Launch `@` lists Quaker aides on duty. They answer in a speech bubble; Open the full answer continues on the chat card.
- Quick Launch `/effort` names gated tiers the chosen model actually offers, and omits that row when there are none.
- Quick Launch can start an Operation in chat view via `/view`. The choice is remembered; switch back with `/view` or Use terminal view.
- War Room cards show the same Operation mark as the sidebar, left of the title.

#### Changed
- Session Analyst now uses chat-view grammar: conversation layout, a foldable work receipt per answer, inline evidence chips, and larger answer text.
- Session Analyst is one panel with a Chat/Artifacts switch. Published briefs open inline, and an Analyst chip sits with the other view chips.
- Clicking a Session Analyst [eN] chip prefills a question asking to show that evidence in context.
- A chat Operation replies from a bubble that opens Quick Launch addressed to that session. The bottom status strip is gone.
- Right-click no longer opens the launcher when no Theater is registered.
- File Explorer now marks listing, filter, palette, and git limits it used to hide, including a 500-entry folder cap.
- .git, .svn, and .hg no longer appear in File Explorer. With hidden files shown, a muted row records what was withheld.
- Ledger names local suppliers and models instead of collapsing spend into CLI client rows.
- Quick Launch no longer puts an ULTRACODE chip in the bar when the prompt contains `ultracode`. The notice above the field stays.
- Quaker mascots are aides, not admirals. Admiral now names only the host agent that plans and delegates.
- Quick Launch `/model` pins each provider band while you scroll and lists models under it once.
- Quick Launch `/effort` uses the same tone ladder as the effort track, including MAX and ULTRACODE.
- The reasoning-effort ladder uses its full range so neighbouring rungs read apart.
- Quota cards now show Claude Max 5x/20x, Codex Pro 5x/20x, and xAI SuperGrok plan names.
- A repository sync that finds nothing new answers on the Sync button instead of a panel-shifting notice.
- War Room deck tiles now hold the real panel, so a shell rewraps to the tile instead of showing a shrunken picture.
- Bori still shows the alert mark, but no longer hops or flaps through a warning.

#### Fixed
- A chat Operation caption now shows whether it is working. A restored Operation reads as dormant there, not idle.
- Focusing a chat no longer retints the whole log. Focus wash stays on the caption only.
- A chat-view Operation no longer reads as dormant. The sidebar matches terminal running/waiting/idle, and chips mark CLI or CHAT.
- When the Console cannot reach an activity signal, it says so in a banner instead of showing every Operation as idle.
- A chat log keeps its place when the panel resizes, including promotion to the War Room stage.
- The docked Quick Launch bar now shows Ctrl+Space next to Mod+J.
- A chat Operation with a missing transcript says so instead of waiting forever. Use the terminal button beside it.
- Tactical Grid empty slots now match the occupied window, including the caption.
- The War Room deck reaches the bottom of the canvas.

#### Removed
- Drop the accent stripe on a panel's left edge. Identity now speaks only through the caption mark.

## [1.59.0] - 2026-08-15

### fleet-cli

#### Added
- Offer Cursor Opus 5 and Fable 5 through the AI Gateway, including Max Mode 1M variants billed to the Cursor API pool.

#### Fixed
- Cursor models page files through the caller Read tool instead of replaying whole files after failed native reads.

### fleet-console

#### Added
- Offer Cursor Opus 5 and Fable 5 in AI Gateway model selection, including Max Mode 1M variants billed to the Cursor API pool.
- Claude Gateway operations can switch to a chat view that continues the same session through the Claude Agent SDK. Replies go through Quick Launch; the terminal reopens with history intact.
- Quick Launch slash commands change Theater, model, reasoning effort, or the bottom dock from the keyboard.
- Toggle Quick Launch with Ctrl+Space on every platform, including macOS. Mod+J remains.
- Attach images in Quick Launch by paste, drop, or the attach button. They ride new launches and `@` mentions; the agent reads them with the message.
- Quick Launch recognizes `ultracode` in a prompt and shows a dashed `ULTRACODE` chip. Hiding the mark still sends the prompt as typed.

#### Changed
- Chat view now shares the terminal panel surface. Return to terminal is a top-right chip, matching the chat switch.
- Reduce repeated command and result payloads when Cursor search runs through caller-approved shell tools. Permission checks stay.
- An Operation panel is now one surface and one color per theme, instead of stacked sheets.
- Operation state now reads on the window caption, including background work. The outline stays a neutral rim.
- Operation panels gain a window caption above the body. Drag from the caption; rename stays on double-click.

#### Fixed
- Cursor models in gateway Operations page files through Read instead of replaying whole files after failed native reads.
- Maximizing a panel in Tactical no longer draws the mode boundary over it.
- The rail Shell panel sits on the same surface as the terminal inside it.
- A staged War Room panel now fills the canvas to the same inset Tactical already uses.
- Stop the terminal from flashing blank when its panel is resized.
- The terminal catches up as soon as the sidebar finishes moving, instead of staying clipped.
- Do not ask the shell to redraw the whole screen when a resize leaves the character grid unchanged.

#### Removed
- Usage limits no longer shows an OpenCode Go card. OpenCode has no supported quota API; OpenCode models remain launchable.

## [1.58.1] - 2026-08-14

### fleet-cli

#### Changed
- Reduce repeated Grok 4.6 tool-schema uploads during tool-search loops. Selected and continuation-referenced tools stay.

### fleet-console

#### Changed
- Reduce repeated Grok 4.6 tool-schema uploads in gateway Operations that use tool search. Selected and continuation-referenced tools stay.

## [1.58.0] - 2026-08-13

### fleet-cli

#### Added
- Add Grok 4.6 through the official Grok CLI subscription, reusing local sign-in without API keys or Fleet-managed OAuth. Incomplete tool calls are rejected before they look like running work.

#### Changed
- Gateway models other than Claude and Kimi no longer receive Claude Code's Web Search tool.

### fleet-console

#### Added
- Add Grok 4.6 gateway routing, weekly subscription quota, and the official Grok mark on launch, settings, and quota surfaces.
- Ledger now splits the window's cost into Console-attributed operations and other local sessions, with the device-wide total in the same block.
- Operations with no matched usage in the window stay visible in Ledger as dimmed rows, with recent-activity / highest-cost sort.
- Ledger's daily trend keeps small days readable with a square-root scale, and marks Console-attributed cost inside each bar.
- Close an Operation from the mobile session title with the same two-tap arm and undo as desktop.
- Pin Quick Launch to the bottom so you can write while work stays visible. It recedes to a draft line when you look away and returns on focus or the shortcut.
- Reorder usage-limit provider cards by dragging, including with the arrow keys. The order persists.

#### Changed
- Move the provider glyph onto the Command Band Operation name and drop the trailing model chip. The running model stays in the switcher list.
- The Codex workspace agent menu opens the effort track to the right of the model rows first.
- Gateway models other than Claude and Kimi no longer receive Claude Code's Web Search tool.
- Quick Launch pickers follow standard menu keys: arrows, Home/End, type-to-jump, Enter to pick, Escape back to the chip.
- Usage limits shows a loading state that says provider usage is being read, instead of a bare ellipsis.
- On Windows, if the prompt has cmd.exe metacharacters (" & < > ( ) @ ^ | %) or would overflow (8,191 / 32,767 characters), Quick Launch writes it to a temp file and tells the session to read that file. Trust folder and update dialogs still complete first; the Operation title still comes from the original prompt.

#### Fixed
- Theater and model chip focus rings draw as a complete ring.
- Closing Quick Launch with Escape keeps the typed draft; reopening restores it.

#### Removed
- Drop the War Room bottom rail. The sidebar already keeps waiting order. Setting aside and pushing back are unchanged.

## [1.57.2] - 2026-08-13

### fleet-cli

#### Added
- Add Cursor Grok 4.6 and Grok 4.6 Fast with Low, Medium, High, and Extra High reasoning, keeping Grok 4.5.

### fleet-console

#### Added
- Offer Cursor Grok 4.6 and Grok 4.6 Fast in AI Gateway model selection, with CursorBench 3.2 quality evidence.

## [1.57.1] - 2026-08-13

### fleet-console

#### Fixed
- Keep Quick Launch on-screen on phones: long Theater names truncate, and Theater, model, and effort wrap onto their own rows.

## [1.57.0] - 2026-08-12

### fleet-console

#### Added
- A touch-screen terminal gets a bar for keys the soft keyboard leaves out: Escape, Tab, arrows, latching Ctrl and Alt, with more keys one tap away.
- Mention a running Operation with @ in Quick Launch to send the prompt to that terminal. A dormant Operation resumes first.

#### Changed
- The command band and Operation menu name the model actually running, such as GPT-5.6-Sol-Fast or Opus.
- Cowork agent settings are a single model menu with an effort handle per row. Cowork offers low/medium/high for document co-editing.
- Cowork models are opus[1m], sonnet, and haiku. Fable is no longer offered for document co-editing. The instruction box no longer triggers browser autofill.
- The right-rail panel header is an overlay on hover or focus, returning its height to content. Escape in the header closes the panel.
- A console keeps one remote connection and gives the seat to the device that joined last. The previous device is told another device connected, keeps its pairing, and can rejoin to take the seat back.

#### Fixed
- An Agent Operation returns to running as soon as you answer in the terminal, instead of staying waiting until the turn ends.
- After a turn ends, leftover subagent and workflow work reads as background, not a running turn.
- Show the terminal at full height on a phone.

## [1.56.0] - 2026-08-12

### fleet-console

#### Added
- Switch Theater on a phone from a Theater tab that lists Operation counts and how many are waiting.
- Show a new access link as a QR code, with remaining time and pairing status in the same window.

#### Changed
- Phone Settings opens as a section list. Tap a row for the full screen; each row shows the current value.
- Phone Settings controls are fingertip-sized, and theme choices stand in one column.
- Name the active Theater above the mobile Operation list.

#### Fixed
- Stack desktop Settings rows on windows narrow enough for the mobile layout.

## [1.55.0] - 2026-08-11

### fleet-console

#### Added
- Open Remote access on the local network by default. A public hostname and NAT route must be enabled and acknowledged explicitly.
- Edit the remote endpoint as a draft. Only Start listening, Save for later, Apply changes, and Stop listening save; choosing an interface no longer touches a running listener.
- Warn before apply: a listener restart keeps paired devices, but changing the trusted address disconnects sessions, revokes unused links, and unpairs every device.
- Show the connection route only when every required value is valid.
- Spell router fields as external port, internal IP address, and internal port, and warn when those ports differ.
- A remote listener without a session answers only pairing, in Fleet Console apps that check the certificate fingerprint. The browser explanation page is gone.
- Pairing on a public endpoint has a failure budget. Rejected attempts show in Settings. A successful pairing clears that source's budget.
- Remote access settings stay on the owner's machine. They do not appear when you are connected from another device. Unreachable public hostnames are refused.

#### Changed
- Show the Claude launch group as Claude instead of Claude built-in.
- MAX and ULTRACODE each have their own motion. Reduced-motion environments stay static.
- The launch menu uses directional edge strips instead of a native scrollbar. Wheel and arrow keys still work; reduced motion gets click-step jumps.

#### Fixed
- Backend API settings group Console Operations and loaded plugin HTTP, SSE, WebSocket, and proxy routes into Core and per-plugin sections.
- Opening the apex effort gate no longer shifts the track's existing stops.
- Dormant Agent panels keep their Claude Code model and effort on resume. Legacy panels without saved settings default to Opus 1M.

## [1.54.1] - 2026-08-11

### fleet-cli

#### Changed
- Show `[1m]` only for gateway models with a real 1M-or-larger window. Mixed-model sessions compact with 16K of each model's real window remaining.

### fleet-console

#### Changed
- Show `[1m]` only for gateway models with a real 1M-or-larger window. Mixed-model sessions compact with 16K of each model's real window remaining.

## [1.54.0] - 2026-08-10

### fleet-cli

#### Removed
- Drop unsupported Cursor AI Gateway models from discovery. Cursor keeps Auto, Composer 2.5, and Grok 4.5 (including fast variants). Claude, GPT, and Kimi no longer appear under Cursor.
- Stop publishing the version-matched `@dotobokuri/fleet-cli` migration bridge on stable Console releases. Install `@dotobokuri/fleet-console` instead.

### fleet-console

#### Added
- The effort track closes at XHIGH. MAX and ULTRACODE sit behind an apex expander only when the model actually offers them.
- ULTRACODE launches with Claude Code `--effort ultracode` (xhigh effort plus standing multi-agent orchestration).
- Offer Cursor Max Mode 1M variants of Opus 5 and Fable 5 beside Kimi K3 1M.

#### Changed
- Streamline the Operation launch menu with compact model rows and a final Etc group for Shell.
- Launch Fable on Claude Code's 1M context coordinate while keeping existing Fable labels.
- Mark each Agent Operation with the provider that launched it, so sidebar, command band, and palette show that glyph instead of one Claude mark.
- Usage meters use the same at-risk verdict as the AI Gateway roster, instead of waiting for the bar to look full. Help explains fill, tick, and hatching.
- Repository graph badges put branches before tags, fold remote tracking into the branch mark, and stay whole as the panel resizes.

#### Removed
- Drop unsupported Cursor AI Gateway models from settings and launch pickers. Cursor keeps Auto, Composer 2.5, and Grok 4.5 (including fast variants).
- Remove the AI Gateway model star that set a session default. New gateway sessions keep Claude Code's own model choice.

## [1.53.0] - 2026-08-09

### fleet-cli

#### Fixed
- Give AI Gateway API key login enough time to validate, so a slow OpenCode Go response no longer times out before the key is stored.

### fleet-console

#### Added
- Picking a canvas launch effort other than AUTO shows a tip to press the knob again. Help > Show the screen guide restores it.
- Settings > Remote access points to the latest Fleet Desktop release, with a GitHub releases link.

#### Changed
- Right-clicking the canvas or an empty sidebar row opens the model list directly. Shell is first; provider bands follow in the same menu.

#### Fixed
- Give AI Gateway API key sign-in enough time to validate, so a slow OpenCode Go response no longer times out before the key is stored.
- Moving to another console on this computer, including WSL, no longer strips the way back. The host box names the console you are on.

### fleet-desktop

#### Fixed
- Access-link copy works in the Windows Desktop app, with clipboard permission limited to the active Console origin.

## [1.52.0] - 2026-08-09

### fleet-cli

#### Added
- Record CursorBench scores in the gateway catalog and `gateway_models` roster. Judgment work ranks by measured scores first.
- Add opt-in `providerPriority`: spend named providers first until real failures are observed.

#### Changed
- Claude Code sessions on Codex and OpenCode Go no longer resend the full tool catalog for the short suggestion after a visible turn. Ordinary tools are unchanged.
- Cursor sessions through the AI Gateway send tool instructions as an always-applied Cursor rule, so they reach the model when it chooses a tool.
- Gateway model identities use the Fleet plugin scope `fleet:<name>`, matching `gateway_models`.
- Ship `fleet` from `@dotobokuri/fleet-console` with `fleet cli`, `fleet console`, and bare Claude Code passthrough.
- Update only `@dotobokuri/fleet-console`, stopping the local Console first when present.
- Publish a version-matched `@dotobokuri/fleet-cli` migration package so existing installs keep matching `@dotobokuri/fleet-console`.

#### Fixed
- Cursor sessions through the AI Gateway no longer hang for three minutes after a tool call or resend the whole conversation on the next turn. Cursor Auto, Composer, and Grok use the same path.
- Cursor sessions through the AI Gateway no longer stall when the model uses Cursor's built-in read, search, or shell. Those calls go to the session's matching tools with permission checks. Unrepresentable built-ins stay refused.
- Report why a Cursor turn failed instead of an empty reply. Sign-in expiry, usage limits, and Cursor's own error message pass through.
- OpenCode Go sessions through the AI Gateway no longer fail when the model invents undeclared tool arguments. Extra keys are dropped; the backend accepts `strict: true` and then ignores it.
- A large enabled model roster no longer breaks launch on Windows. Identity definitions moved off the command line into plugin files.
- Turning a model off in AI Gateway selection now also stops it being served and billed.
- Refuse a Windows launch whose arguments do not fit the Claude Code command line, naming the size and the limit.

#### Removed
- Remove superseded OpenCode Go generations (MiniMax M2.x, Qwen 3.5 to 3.7, GLM 5 and 5.1, Kimi K2.5 to K2.7). Keep each lineup's current generation.

#### Breaking Changes
- Resolve `FLEET_AGENT_CLI=claude` to the gateway launch instead of retired Classic, so old environments keep starting.
- `@dotobokuri/fleet-cli` no longer provides the `fleet` command. Run `fleet update` from an existing install, or install `@dotobokuri/fleet-console`. Direct npm install of that package leaves no `fleet` on PATH.

### fleet-console

#### Added
- Record CursorBench scores in the gateway catalog. Console-launched sessions rank judgment work by measured scores first.
- Set opt-in provider spend order in AI Gateway settings. It affects quota use only, never model quality.
- Repository history shows each commit's author, marks commits with a body, and lets you choose topological or date order. Default is topological.
- Read a roster model's class beside its name in AI Gateway settings: `flagship`, `standard`, or `light`.
- Routing aliases show `unclassed` instead of a blank, because the serving model changes per call.
- Mark an AI Gateway model host-only: it stays in Claude Code `/model` and the launch dropdown, but is left out of `gateway_models` and has no delegation identity.
- Start a Claude (Gateway) Operation on a chosen Claude alias or enabled Gateway model from the canvas menu, with reasoning effort set before launch.
- Reasoning effort is a track, not a list. Missing rungs keep their place. The first stop leaves effort unset so the model's default never looks like the lowest rung.
- In the canvas launch menu the track only sets effort; the model row still launches. The track opens from a handle on the row's right.
- Choosing Opus launches Claude Code `opus[1m]`. The dropdown still shows `Opus`; a leftover `opus` selection is rewritten to `opus[1m]`.
- Terminal settings can append or replace Fleet doctrine for new Claude AI Gateway sessions, or use Claude Code's own prompt while keeping Fleet harness tools.
- Start work from anywhere with Mod+J: type the task, pick Theater and model, press Enter. The shortcut works even while a terminal has focus.
- Choose model and effort inside the Quick Launch composer. A model that lacks the remembered effort clears it. First-time Quick Launch starts on Opus.
- Aim a launch at any Theater, not only the one on screen. Last Theater, model, and effort are reused even after closing without launching.
- On Windows, a prompt that does not fit the agent command line is refused before launch, with how many characters to cut. The composer stays open.
- Remote access serves the console over TLS and hands out `fleet://join?code=...` links. A link encodes address, one-time credential, fingerprint, and name - encoding, not encryption, so treat it as a secret. Full links warn they can run commands; monitoring-only links do not. Turning remote access off closes the listener and ends remote sessions.
- A device that opens this console with an access link stays paired after the link is spent. Disconnect leaves pairing; remove revokes it. A new certificate or about a year away needs a fresh link.
- Settings keeps reachable consoles; the command-band host chip switches among them. Paste an access link to confirm the certificate first. Local consoles, including WSL on Windows, need no link. A remote console never receives your other machines' addresses.
- Only one device drives at a time. When another takes control, a notice names it and offers to take control back. The terminal stays readable. A second full access link is refused while a device is connected, and stays usable later.
- Remote access is marked experimental wherever it is reached, and introduces itself on first use. Link and pairing behavior can still change between releases.
- Cruise adds opt-in Station Keeping: spread overlapping panels, then keep launches, drags, resizes, and restores from overlapping.
- Choose how often unfocused terminal panels redraw under Settings > Terminal > General: Balanced, Instant, or Saving. The selected panel always redraws at full speed.
- War Room Watch Deck cards always show minimize and close. Minimizing takes the Operation off the deck. Close still arms on the first press.
- Minimized Operations get a War Room shelf above Dormant. Alt+S Status views separate minimized from dormant the same way.

#### Changed
- A Claude (Gateway) Operation on Codex or OpenCode Go no longer resends the full tool catalog for the short suggestion after a visible turn.
- A Claude (Gateway) Operation on a Cursor model sends tool instructions as an always-applied Cursor rule.
- Session Analyst runs on the Console AI Gateway, not a detected Claude Code CLI. Default is `Sonnet` at `low` instead of `Opus [1M]` at `xhigh`. It has no file or shell tools.
- Scuttlebutt aides Tori, Bori, and Dori answer over the same AI Gateway, so chatting no longer needs an installed Claude Code CLI.
- Wiki Cowork no longer asks which Agent CLI to use. It runs on the Console AI Gateway; default is `Sonnet` at `low`. A turn that stops unfinished reports an error.
- The canvas context menu is about half as tall. Claude kinds show a short contrast beside the name; the full line opens on hover or focus.
- What's new groups notes by runtime: Fleet CLI, Fleet Console, Fleet Desktop. Releases through v1.51.0 no longer list `fleet-plugin` and `fleet-core` internals.
- Draw the Repository commit graph one row at a time so commit text sits beside the lanes it actually uses. Branch, tag, and remote badges are clearer.
- Keeping the command band visible in fullscreen gives it a place below the top instead of floating over work.
- The fullscreen command band also comes down when the pointer moves upward near the top edge, not only in the topmost pixels.
- Keeping the fullscreen command band visible is remembered. The command palette can toggle it while the band is hidden.
- Gateway model identities use the Fleet plugin scope. An Agent Operation selects one as `fleet:<name>`, matching `gateway_models`.
- Read and edit a model's reasoning levels from its `effort` badge in AI Gateway settings.
- Own both `fleet` and transitional `fleet-console` bins from one package.
- Prefer `fleet console` in help while keeping transitional `fleet-console`.
- Fleet Console restores canvas mode, expanded panels, and related layout when you move between local and remote or reload. A new tab still starts in Cruise.
- Show the screen guide now replays every onboarding guide from the beginning.
- Switching light and dark themes shows one dismissible notice instead of one hint per terminal. It still suggests relaunching CLIs or `/theme`.

#### Fixed
- A Claude (Gateway) Operation on a Cursor model no longer hangs for three minutes after a tool call or resends the whole conversation on the next turn. Cursor Auto, Composer, and Grok join the same path.
- A Claude (Gateway) Cursor Operation no longer stalls when the model uses Cursor's built-in read, search, or shell. Unrepresentable built-ins stay refused.
- Report why a Cursor turn failed instead of an empty reply.
- A Claude (Gateway) OpenCode Go Operation no longer fails when the model invents undeclared tool arguments. Extra keys are dropped; the backend accepts `strict: true` and then ignores it.
- A Claude Operation with a background workflow stays marked background until that workflow actually finishes, then returns to `AWAITING` when nothing is running.
- Arrow keys move through the canvas context menu again. The menu announces itself to screen readers.
- Opening the canvas control menu near the bottom no longer shoves the whole board upward.
- Right-clicking the canvas in Tactical offers every launch kind instead of greying them all out.
- Show release-note entries a repeated section heading used to hide, including v1.3.0 `Fixed` duplicates. Unrecognized headings are kept.
- Load external TypeScript plugins on an installed Console instead of skipping them.
- Reach the rest of Repository history when commit messages are large enough to fill the log buffer.
- Command band toggles now look pressed while they are on.
- A Claude (Gateway) Operation no longer fails to start on Windows when many gateway models are enabled.
- Turning a model off in the AI Gateway roster now also stops it being served and billed.
- Segmented controls in Settings no longer stretch across the whole column.
- Keep the feature-tour card opaque in Carbon, Maritime, and Whites.
- Opening a changed file keeps the Repository file list where it sat. The diff opens to the right of the list.
- Drag-to-copy in a terminal works while a full-screen agent CLI is running. Clipboard writes the program asks for are applied; clipboard reads stay refused.
- Watch Deck previews fill the card and grow with it. Quick-look opens at reading size instead of magnifying a tiny thumbnail.

#### Removed
- Remove superseded OpenCode Go generations from the AI Gateway roster. Keep each lineup's current generation.

#### Breaking Changes
- Retire Claude (Classic) and Claude (Native). New Operations launch as Claude (Gateway); existing Classic or Native Operations migrate on first start. A one-time `state.json.classic-backup` is kept first.
- Remove Carrier surfaces that Classic carried: Carrier Streams, Carrier settings, and the Carrier deep-link. Agent session status, attention, and title behavior are unchanged.
- Remove the Metaphor prompt setting. It only shaped Classic persona and is dropped from stored settings on the next write.

### fleet-desktop

#### Added
- Fleet Desktop opens `fleet://` access links by handing them to the running console. It shows no dialog of its own.
- Choosing a remote console in Fleet Desktop checks the saved fingerprint before connecting. A mismatched certificate does not open. Saved consoles reopen without a fresh link unless the device was removed, the certificate changed, or about a year passed.

#### Removed
- Remove remote runtimes over SSH. Add that console in Settings with its access link instead. Local consoles, including the managed one, are unchanged.
- Remove the Connect to Runtime menu and tray entries. Which console to open is chosen in the console itself.

## [1.51.0] - 2026-08-06

### fleet-cli

#### Added
- [fleet-cli] The thin launcher reads the same AI Gateway selection as Fleet Console (`~/.fleet/ai-gateway.json`) and serves `gateway_models` with live provider allowances.

#### Breaking Changes
- [fleet-cli] `fleet` now launches Claude Code as a native child with AI Gateway injection (`--mcp-config`), replacing the embedded two-pane terminal. The carrier surface and `--disable-cursor-sync` are removed. `fleet auth` and `fleet update` remain; unrecognized arguments pass through to Claude Code.

### fleet-console

#### Added
- [fleet-console] Show a one-time notice that Claude (Classic) is being phased out. Existing Classic Operations keep working; new ones should use AI Gateway.

#### Changed
- [fleet-console] Crop War Room live preview above the agent CLI input chrome so Watch Deck cards show more streaming output.
- [fleet-console] Promote Claude Gateway to official. Menus now label it `Claude (Gateway)` and the tour no longer calls it experimental.

#### Fixed
- [fleet-console] Reuse a plugin's compiled route bundle across Console server restarts in the same process.
- [fleet-console] Restore sidebar resize in War Room. The shared edge handle now works in every mode.
- [fleet-console] Right-click empty War Room space (sidebar, deck, between Theater bands, queue rail) opens the same launch menu the map already offered.
- [fleet-console] Keep sidebar and Activity Rail toggles in the command band outside Operations; pressing one returns to Operations and opens that panel.
- [fleet-console] Sidebar and Activity Rail shortcuts no longer change stored panel state on screens that show neither panel.
- [fleet-console] Launch the Console daemon and update worker with the OS certificate store trusted by default (`NODE_USE_SYSTEM_CA=1`). Opt out with `FLEET_CONSOLE_NO_SYSTEM_CA=1`.
- [fleet-console] The OpenCode Go Usage limits card shows session, weekly, and monthly meters in Fleet Desktop instead of reporting no local log.

#### Removed
- [fleet-console] Remove Reduce panel motion from Settings > General. Panel motion follows the OS Reduce Motion setting only.

### fleet-desktop

#### Fixed
- [fleet-console] Trust the OS certificate store by default in Desktop-managed Node processes so Codex usage and gateway calls work behind TLS-inspecting proxies. Opt out with `FLEET_CONSOLE_NO_SYSTEM_CA=1`.

### fleet-plugin

#### Added
- [fleet-console] Add an off-by-default Wire log toggle in AI Gateway settings. It records the gateway wire under the Console data directory (16 MiB rotation, one backup) and overrides `FLEET_GATEWAY_WIRE_LOG`.
- [fleet-console] Drag the divider between file list and diff in repository commit and compare inspectors. Compare can switch list/tree; a narrow inspector still stacks.

#### Changed
- [fleet-console] Store AI Gateway model selection in one Fleet-wide file at `~/.fleet/ai-gateway.json`. Existing selection is carried over; an explicit data-root override keeps its own.
- [fleet-console] A Claude (Gateway) launch now refuses to start when the model-discovery cache cannot be written, instead of starting with a stale roster.

#### Fixed
- [fleet-console] Hide the tool status line in a carrier activity card when the running tool reports no status, instead of showing `{status}`.
- [fleet-console] Show TLS certificate failures in the quota panel as Certificate verification failed, and include the transport cause in AI gateway 502 messages.
- [fleet-console] Keep a long commit subject on one line in repository history and the inspector header, with the full text as a tooltip.
- [fleet-console] Stop the inspector file list from overflowing onto the diff. Long paths scroll inside the list.

### fleet-core

#### Added
- [core-ai-gateway] Offer Cursor GPT-5.6 Sol through the AI Gateway, billed against the Cursor API pool, with Cursor's low-through-max reasoning ladder.
- [core-ai-gateway] Add an in-process wire-log target that overrides `FLEET_GATEWAY_WIRE_LOG` so a host can turn diagnostic logging on or off without a restart.
- [core-ai-gateway] Record each gateway model's capability class (`flagship`/`standard`/`light`) in the catalog and `gateway_models` roster. Routing aliases stay unclassed.

#### Changed
- [fleet-admiral] Assign gateway workflow stages by judgment vs mechanical roles. Judgment seats keep the highest reachable class; mechanical fans keep allowance distribution.
- [fleet-admiral] Rename gateway stage skills to `workflow-architecting`, `workflow-research`, `workflow-implementing`, and `workflow-review`.
- [fleet-admiral] Trim always-on gateway doctrine that restated the Claude Code harness. Directory doctrine defers to automatic CLAUDE.md surfacing.
- [core-ai-gateway][fleet-admiral] Move the Anthropic-compatible AI Gateway router, quota probes, and launch environment into host-neutral packages shared by Fleet Console and Fleet CLI.

#### Fixed
- [core-ai-gateway] Drop image parts only for OpenCode Go DeepSeek V4 requests to its text-only Chat Completions endpoint, preventing `image_url` schema errors.

#### Removed
- [fleet-admiral] Drop the measured roleFit table from `gateway_models`. Catalog capability class is the roster's quality signal; allowance decides only among class peers.

## [1.50.1] - 2026-08-05

### fleet-core

#### Fixed
- [core-ai-gateway] Codex-backed sessions no longer die with `400 Unknown parameter: 'input[N].reasoning_content'`. Assistant reasoning stays off the Responses request body.

## [1.50.0] - 2026-08-05

### fleet-core

#### Added
- [core-ai-gateway] Show OpenCode Chat Completions and Cursor reasoning as Claude Code thinking. DeepSeek V4 reasoning history is kept across tool turns.

## [1.49.0] - 2026-08-05

### fleet-plugin

#### Fixed
- [fleet-console] Keep AI Gateway response streams active during silent provider reasoning intervals.

### fleet-core

#### Added
- [core-ai-gateway] Stream OpenAI Responses reasoning as Anthropic thinking blocks for Claude Code.

#### Changed
- [fleet-admiral] Gateway sessions no longer load the bundled Claude API reference skill. Ordinary Claude sessions keep it.
- [fleet-admiral] Gateway hosts budget bulk parallel work against provider allowances. A healthy provider is used regardless of raw percentage; an unreadable allowance is left out, not treated as exhausted.

#### Fixed
- [core-ai-gateway] A Cursor conversation no longer keeps running blind after it fills the model window. The gateway refuses the next turn with 413 so Claude Code can compact and continue.
- [core-ai-gateway] Emit Anthropic-compatible SSE keepalive comments on gateway-facing response streams.

## [1.48.0] - 2026-08-05

### fleet-console

#### Added
- [fleet-console] Shelve dormant Operations below the War Room queue. Selecting a shelved Operation resumes it in place without leaving War Room.

#### Changed
- [fleet-console] Right-click works on every War Room surface. Empty space inside a Theater band launches into that Theater; space outside every Theater opens nothing.

#### Fixed
- [fleet-console] One Operation uses one activity color everywhere in War Room. Idle, awaiting, and background no longer disagree across card, map, and sidebar.

### fleet-plugin

#### Added
- [fleet-console] Expand an AI Gateway model in Settings to choose which reasoning levels it is offered at. Each chosen level becomes one delegation identity.
- [fleet-console] Compare two commits inside repository History: pin a base, Shift-click a pair, or use the inspector action.
- [fleet-console] Stash rows now open the stash commit in the inspector.

#### Changed
- [fleet-console] Narrowing a model's reasoning levels changes only delegation identities. The `/model` picker and in-session `/effort` still see the full ladder.
- [fleet-console] Retire the separate Compare view. Branch and tag compare actions land in the in-History result dock.
- [fleet-console] History is the repository's checkout-independent record. Only off-checkout dimming and the uncommitted row follow the active checkout.
- [fleet-console] Manual repository Sync reports success or failure. Automatic sync and throttle skips stay silent.

#### Fixed
- [fleet-console] AI Gateway settings no longer offer reasoning levels the Anthropic wire cannot carry.
- [fleet-console] The commit detail dock stacks vertically instead of collapsing to zero width when the history pane is narrow.

### fleet-core

#### Added
- [core-ai-gateway] Withhold a skill body a gateway model's context window cannot afford, replace it with a size stub, and drop that skill from the listing so the model stops trying to load it. A 1M-or-larger window keeps a payload it can afford.
- [core-ai-gateway] `FLEET_GATEWAY_WIRE_LOG` now records what a Cursor turn actually puts on the wire, including replay size. Cursor re-uploads its whole replay each turn.

#### Changed
- [fleet-admiral] Gateway doctrine pins an explicit model for every run that leaves the host, and spends the session's own allowance last. The `workflow` skill owns surface choice and model assignment.
- [fleet-admiral] Leaving a run unpinned is a recorded decision. Only labelled exceptions `E1`, `E2`, and `E3` may spend the session's own model. An unreadable allowance is not exhaustion.
- [fleet-admiral] `gateway_models` guidance separates lineage (`homolineage`) from whose subscription is billed.
- [fleet-admiral] The gateway_models roster reports the effort levels this session actually registered.

#### Fixed
- [fleet-wiki] Wiki retrieval tokenizes non-Latin topics, so a multi-word Korean query reaches `wiki_briefing`, `wiki_query`, and `wiki_resolve`.
- [core-ai-gateway] A gateway turn over the model's real context window is refused as HTTP 413, the shape Claude Code needs to compact and continue.
- [core-ai-gateway] A Cursor conversation is no longer refused at roughly half its context window. The model's window is the only ceiling, and it answers with 413 so compaction can start.

## [1.47.0] - 2026-08-04

### fleet-console

#### Added
- [fleet-console] Watch Deck cards magnify into a readable quick-look after hover. Keyboard focus opens it immediately; click still stages the Operation.
- [fleet-console] Offer the canvas control menu on right-click in triage, with launch actions disabled.
- [fleet-console] Triage gains a persisted SPOTLIGHT toggle (default on). Off stops finished runs from auto-staging and keeps an arrival pulse until reviewed.
- [fleet-console] Zoom the triage Watch Deck with wheel, pinch, or Ctrl/Cmd+wheel. Zooming out past legibility turns the deck into a fleet map.
- [fleet-console] The triage fleet map lives inside Theater zones: wheel zoom, names on every marker, waiting markers pulse, running markers drift and pause on hover.
- [fleet-console] War Room reads the same way at every density. Queue sections always stand with their own counts; the fleet map keeps each Theater zone in place; markers can be dragged to move panels.
- [fleet-console] Turning War Room spotlight off stops every automatic staging. Only an explicit pick stages a panel.
- [fleet-console] Help > Show the screen guide replays the guide for the screen in front of you, not a wider introduction.

#### Changed
- [fleet-console] Toggle Settings with the command-band Settings button. Pressing it again returns to the previous page, or to Operations.
- [fleet-console] Triage is one global mode across every Theater. Staging an Operation from another Theater does not switch Theaters.
- [fleet-console] Replace six map controls with one Cruise / Tactical / War Room switch plus a tray of that mode's tools. The three mode names stay English in every locale.
- [fleet-console] Move triage Spotlight and deck density into the War Room tray, so every mode keeps its tools in the same place on the band.
- [fleet-console] Replace the single War Room walkthrough with one guide per reworked screen. Only one guide plays per visit.

#### Fixed
- [fleet-console] Watch Deck cards use the same status names and order as the sidebar, so idle no longer reads as awaiting.
- [fleet-console] Close the canvas control menu when left-clicking the map, wherever it was opened.
- [fleet-console] Layout buttons exist only in Tactical, so pressing one can no longer silently leave War Room.
- [fleet-console] Stop offering Reset canvas view in War Room, where it did nothing.
- [fleet-console] Show the War Room guide even when nothing is waiting. It opens on the queue rail and skips the stage step until something is staged.

### fleet-core

#### Changed
- [fleet-admiral] The gateway roster names the agent that runs each model, one name per reasoning level, so a stage can be assigned by name instead of a rejected model id.

#### Fixed
- [core-ai-gateway] Gateway responses from Kimi and OpenCode Anthropic-wire models carry the model id the session requested, so resume restores the model.

## [1.46.0] - 2026-08-03

### fleet-cli

#### Added
- [fleet-cli] `fleet auth login` and `fleet auth logout` accept `kimi|opencode`, and both providers appear in the authentication panel.

### fleet-console

#### Added
- [fleet-console] When the triage queue is empty, a live Watch Deck shows every non-dormant Operation as a card. Clicking a card stages it.
- [fleet-console] Add a Background activity state for Operations whose subagents or workflows outlive the finished turn.
- [fleet-console] Codex search matches entry body text and shows highlighted snippets.
- [fleet-console] Codex reader gains back/forward history, and restores last entry and scroll per Theater after reload.
- [fleet-console] The Codex split view shows a collapsible outline that tracks the current section.
- [fleet-console] Codex entry cards show relative update times, with newest/name sorting and tag-chip filtering.
- [fleet-console] The command palette lists Codex wiki entries so a document can be opened from anywhere.
- [fleet-console] The Codex navigator shows a wiki health strip for the last drydock run, conflicts, and pending reviews.

#### Changed
- [fleet-console] Move system controls into the command band: gear opens Settings, and the ? menu carries What's New, shortcuts, update, and GitHub links. The sidebar System Menu is removed.

#### Fixed
- [fleet-console] When the sidebar is collapsed, command-band map controls dock to the left cluster instead of floating at the old sidebar width.
- [fleet-console] Codex conflict list rows open their detail view, and code copy works in drydock and schema documents.
- [fleet-console] The Codex reader ignores stale responses during rapid navigation and escapes patch metadata before rendering.

### fleet-plugin

#### Added
- [fleet-console] Repository Compare prefills base with the default branch and head with the current branch, then runs on entry. A swap button exchanges them.
- [fleet-console] Branch rows gain compare actions that open Compare already filled and run.
- [fleet-console] Quota windows state their reset period and provenance, mark Cursor total as a pool aggregate, and include Kimi absolute usage counts.
- [fleet-console] Terminal sessions report a latest sanitized transcript line for Watch Deck cards that have no live preview.
- [fleet-console] Track background subagent work until the pending count drains, a 30-minute limit expires, or the session leaves the live lifecycle.
- [fleet-console] Generalize Terminal model-auth into API keys for AI Gateway, with OpenCode Go sign-in next to Kimi.
- [fleet-console] Show an OpenCode Go card in Usage limits from local OpenCode CLI logs against published Go caps, noted as local-observed spend only.

#### Changed
- [fleet-console] Rename the Settings Carriers section to AI Classic in both locales.

#### Fixed
- [fleet-console] Stop terminal device-query replies from being typed into the shell prompt when a Shell panel is reopened and scrollback is replayed.
- [fleet-console] The Compare run button no longer clips off-screen at the default rail width.
- [fleet-console] Repository hunk endpoints pass `--no-ext-diff` and `--no-textconv`, so repository-local diff drivers cannot run from browser-triggered diffs.

#### Removed
- [fleet-console] Remove Cursor Agent from Terminal plugin analyst and agent-launch catalogs and from CLI detection. Cursor remains available through the AI Gateway.

### fleet-core

#### Added
- [fleet-admiral] `gateway_models` now derives per-window pressure verdicts on the server. Workflow ranks allowances by that verdict instead of raw percentages across clocks that reset differently.
- [core-ai-gateway] Add OpenCode Go as an AI Gateway provider serving 22 subscription models over their native wires, including `/zen/go/v1/messages` and `/zen/go/v1/responses`.
- [fleet-admiral] Validate OpenCode Go API keys with a live Anthropic-compatible probe before storing them, alongside existing Kimi validation.

#### Fixed
- [core-ai-gateway] Strip JSON Schema `format` hints from OpenAI strict tool schemas so an unsupported format no longer fails the whole Codex request with 400.

#### Removed
- [core-unified-agent] Remove the Cursor ACP provider from the unified Agent CLI SDK. Cursor remains available through the standalone AI Gateway adapter.

## [1.45.0] - 2026-08-03

### fleet-cli

#### Removed
- [fleet-cli] Remove Codex CLI from the Fleet launch catalog.

### fleet-console

#### Removed
- [fleet-console] Drop the `@fleet-console/sdk/launch` subpath. `LaunchContext` now ships from `@fleet-console/sdk/plugin`.
- [fleet-console] Remove Codex Agent Operations while preserving legacy session data and Fleet Wiki Codex.

### fleet-plugin

#### Fixed
- [fleet-console] File Explorer git badges run git with the same environment denial as the Repository panel, so inherited askpass or unknown helpers cannot run from a badge refresh.
- [fleet-console] Session Analyst routes accept JSON whose `Content-Type` carries a charset or uppercase media type.
- [fleet-console] The AI Gateway finds the Cursor subscription token on Linux and Windows, not only macOS (`%APPDATA%/Cursor/auth.json`, or `cursor/auth.json` under `$XDG_CONFIG_HOME` or `~/.config`).
- [fleet-console] The AI Gateway honors `CODEX_HOME` when looking for the ChatGPT subscription token, so a relocated Codex home no longer 401s while Usage limits still finds the login.

#### Removed
- [fleet-console] Remove Codex Agent Operation launch, resume, capture, and activity integration from the Terminal plugin.

### fleet-core

#### Added
- [core-ai-gateway] Add shared Cursor and Codex credential lookup so every caller resolves a subscription token through one platform-aware implementation.

#### Fixed
- [fleet-wiki] A queued patch keeps tags that contain a newline, quote, or backslash intact.

#### Removed
- [fleet-admiral] Remove Codex CLI profiles, injection, and plugin registration from Admiral.

## [1.44.1] - 2026-08-02

Release v1.44.1

## [1.44.0] - 2026-08-02

Release v1.44.0

## [1.43.0] - 2026-08-02

### fleet-core

#### Changed
- [fleet-admiral] Stop disabling Claude Code's built-in agents in a gateway session. Gateway model agents sit alongside them, so delegation to the session's own model is available again.
- [core-unified-agent] Drop live Claude/Codex e2e suites from the default test run. The same contracts stay under mocked unit coverage.

## [1.42.0] - 2026-08-02

### fleet-console

#### Added
- [fleet-console] Let a plugin mark a companion panel unavailable for an Operation, so the panel, shortcut, and shortcut-help entry disappear together.
- [fleet-console] Describe each Claude launch kind with a one-line summary in Canvas Controls.

#### Changed
- [fleet-console] Walk the three Claude launch kinds in menu order on the first Canvas Controls open, so Native and Classic are introduced alongside Gateway.

#### Fixed
- [fleet-console] Keep the feature-tour progress count within its total when Next is pressed repeatedly before the card advances.

### fleet-plugin

#### Added
- [fleet-console] Add a Claude (Native) launch that reuses Claude Code with wiki skills, Console hooks, and wiki MCP only. There is no Carrier Streams surface.

#### Changed
- [fleet-console] Drop Carrier Streams, its STREAMS handle, the live sortie ribbon, and Alt+C from Claude (Gateway) Operations, which never receive carrier tools.

#### Fixed
- [fleet-console] Drop the (Classic) suffix from the Codex launch entry. It has no Native or Gateway variant to contrast with.

### fleet-core

#### Added
- [fleet-admiral] Introduce a console-only `claude-native` Agent CLI with `native` doctrine that skips the Admiral system prompt and carrier/gateway tools.
- [core-ai-gateway] Add opt-in gateway wire logging behind `FLEET_GATEWAY_WIRE_LOG`. It stays off unless the variable names a path.

#### Changed
- [fleet-admiral] Under gateway doctrine, hand work to an Agent by default and reserve staged workflows for when you ask for one.
- [fleet-admiral] Read the live gateway roster before every delegated run and pick the model by fit and allowance instead of reusing the session model.
- [fleet-admiral] Describe gateway execution as a run that returns its result, and drop the `<system-reminder>` preamble about background job completion.
- [fleet-admiral] Treat an empty or missing return as the normal shape of a failed gateway run. Do not absorb a twice-failed run into the host session without reporting it.

#### Fixed
- [fleet-admiral] Deny built-in Claude Code agents with legacy and current selectors while simplifying gateway custom agent names.
- [core-ai-gateway] Gateway-backed models no longer fill in optional tool arguments they were never asked to send, so a pinned subagent is not rerouted to Claude and a file read does not fail on a fabricated argument.

## [1.41.0] - 2026-08-02

### fleet-cli

#### Removed
- [fleet-cli] Remove `fleet console` and local-only `fleet desktop`. Use the standalone `fleet-console` binary. `fleet update` still stops a running Console by resolving `fleet-console` on PATH.

### fleet-console

#### Added
- [fleet-console] Guide the first Claude Gateway launch from Canvas Controls. Triage guidance stays tied to entering Triage.

#### Changed
- [fleet-console] Keep agent CLI session capture data only in the Console state file instead of a separate captures directory.
- [fleet-console] Migrate existing capture files into the Console state file on startup, then remove the leftover captures directory.

#### Fixed
- [fleet-console] Resolve npm/pnpm global bin symlinks and macOS `/var` vs `/private/var` aliases so installed `fleet-console` actually starts instead of exiting silently.

### fleet-plugin

#### Added
- [fleet-console] Ledger charts device-wide daily cost above per-CLI totals for windows of two days or more, including days with zero usage.
- [fleet-console] The Ledger daily chart states that each session's cost counts on the day it was last active.
- [fleet-console] Ledger skips usage records whose timestamps cannot form a four-digit local date, so malformed data does not break the panel.
- [fleet-console] Show git status badges (M/U/D) on File Explorer rows.
- [fleet-console] Session Analyst Escape dismisses the slash-command list, then clears the draft, then closes the Analyst companion.
- [fleet-console] Inject a theme-token base stylesheet into served Session Analyst artifacts so they follow the active console theme (`--fleet-canvas` and related tokens).
- [fleet-console] Add a File Explorer context menu: Copy Path, Copy Relative Path, Reveal in File Manager, and Open with Default App.
- [fleet-console] Make the File Explorer pane divider keyboard-operable, with arrow-key resizing.
- [fleet-console] Add a Repository Sync action that runs `git fetch --prune --no-tags` then refreshes branches, history, worktrees, and changes.
- [fleet-console] Opening the Repository panel auto-syncs when the last fetch is older than 5 minutes. Failures still show local data.
- [fleet-console] Add a Claude (Gateway) launch that drives Claude Code through a local AI Gateway to Codex, Cursor, or Kimi backends. Native Claude models pass through untouched.
- [fleet-console] Rework Terminal settings Agent CLI into AI Gateway with a per-provider model loadout. Only enabled models reach `/model` (opt-in). A starred model becomes the session default.
- [fleet-console] Add an opt-in Diagnostics control to AI Gateway settings (default Off) that records payload-free Cursor transport events for newly started traces.
- [fleet-console] The AI Gateway answers a context-exhausted turn with `Prompt is too long: N tokens > M maximum` so Claude Code can compact and continue.
- [fleet-console] A gateway failure after response headers were sent ends with a terminal SSE `error` frame carrying the reason, instead of silently truncating.
- [fleet-console] Report Kimi usage in Usage limits as a fourth provider, using the Kimi API key already registered in Fleet.
- [fleet-console] Track Cursor Auto and API allowances as separate windows.
- [fleet-console] Give a Claude (Gateway) session a gateway_models tool that reports assignable models, windows, effort ladders, quota pools, and current provider allowances. Only models enabled in Settings are listed.
- [fleet-console] Claude Gateway Operations inject AI Gateway model and effort Agents at spawn, and disable the built-in Claude Code Agent roster for that path.

#### Changed
- [fleet-console] Open the finished or started Operation directly from a scuttlebutt bubble. A separate dismiss action closes the announcement.
- [fleet-console] Expand simultaneous scuttlebutt announcements into one focusable row per Operation.
- [fleet-console] Dismiss the Session Analyst slash-command list when a catalog selector gains focus, so the two suggestion layers no longer stack.
- [fleet-console] Distinguish classic Claude and Codex canvas Operations from AI Gateway Operations.

#### Removed
- [fleet-console] Remove the direct Kimi (Claude Code) launch. Kimi sessions now run through the AI Gateway; effort is controlled inside Claude Code via `/effort` and `/model`.

### fleet-core

#### Added
- [core-ai-gateway] Add a core AI gateway package that translates Anthropic Messages requests into Codex, Cursor, and Kimi upstream calls from one model catalog.
- [core-ai-gateway] Add a per-trace diagnostics policy that stays stable across Cursor tool continuations while new traces adopt the current setting.
- [core-ai-gateway] The gateway refuses an over-window turn before calling upstream, and sizes only the tools an adapter actually sends.
- [core-ai-gateway] Derive per-model routing constraints from the catalog: upstream identity, advertised reasoning levels, Anthropic lineage, and Cursor quota pool.
- [fleet-admiral] Direct a Claude (Gateway) host to keep stage model and effort as its own decision. Inheriting the session model is the default; pinning one requires a stated reason.
- [fleet-admiral] Add four on-demand operation skills for Claude (Gateway) sessions: architecture-review, implementation-run, quality-review, and codebase-research.
- [core-ai-gateway] Preserve Codex cache and reasoning usage details while keeping Anthropic token accounting consistent across streaming and non-streaming responses.
- [core-ai-gateway] Support Claude Code `Web Search` through Codex Responses, with domain filters, source results, and explicit provider search errors.

#### Changed
- [fleet-admiral] Split Admiral prompt doctrine so Claude Gateway sessions run on standing orders without protocol skills, carrier roster, or carrier_dispatch tools. Classic Agent CLI sessions keep those.
- [fleet-admiral] Gateway Orchestration Policy requires the `gateway_models` MCP tool before choosing a staged Agent whose model or effort differs from the session default.

## [1.40.0] - 2026-07-30

### fleet-cli

#### Removed
- [fleet-cli] Remove Fleet Plans tools and workspace binding from the terminal host.
- [fleet-cli] Remove the opencode-go carrier color palette entries.

### fleet-console

#### Added
- [fleet-console] Open the command palette directly with Mod+P, pre-seeded with the command-mode prefix.

#### Changed
- [fleet-console] Replace the rail header Float over Map text toggle with a picture-in-picture icon, and swap opacity presets for a continuous 40-100 slider.
- [fleet-console] Retune the Whites light theme from blue-tinted white to a warm oatmeal neutral. Brass, signal, carrier, and identity colors are unchanged.
- [fleet-console] Rebuild the Settings theme picker as a Light|Dark switch. Dark slides open Instrument, Maritime, and Carbon and restores the last dark theme per browser.

#### Removed
- [fleet-console] Remove the Plans Activity Rail panel, search integration, and HTTP APIs.
- [fleet-console] Retire the Daywatch and Drydock light themes. Stored selections fall back to Whites so first paint stays light.
- [fleet-console] Remove OpenCode Go from Agent CLI detection, launch-path configuration, and Session Analyst provider selection, and drop the opencode carrier theme tokens.

### fleet-plugin

#### Added
- [fleet-console] Scuttlebutt announces operation starts with a Started bubble, mirroring finished-work arrivals. Starts on the Operation you are watching stay silent. A new departure-bell setting (on by default) controls the signal.
- [fleet-console] Add a Usage limits rail panel for Claude Code and Codex subscription rate limits, with session, weekly, and model-scoped bars plus remaining Codex reset credits.
- [fleet-console] Read Claude usage with the local CLI sign-in only after an explicit connect step. Credentials stay read-only; requests go only to each provider.
- [fleet-console] Add Cursor to Usage limits, showing included, Auto, and API spend for the billing cycle, time until reset, and the current plan.

#### Changed
- [fleet-console] Warm the Whites terminal paper, ink, and neutral ANSI rungs to match the oatmeal atmosphere. Chromatic ANSI colors stay semantic.
- [fleet-console] Connect and disconnect each usage provider independently, so acting on one no longer refreshes the others.

#### Fixed
- [fleet-console] Sharpen Korean labels on in-panel companion handle chips.
- [fleet-console] Repository history no longer draws merge-commit lane lines above the branch point or dead-end stubs toward parents outside the loaded page.
- [fleet-console] Commit rows keep a uniform graph gutter so subjects no longer shift sideways across merge spans.

#### Removed
- [fleet-console] Remove Plan tools from Terminal Agent sessions.
- [fleet-console] Show historical opencode Ledger rows with the default glyph and raw client id.

### fleet-core

#### Breaking Changes
- [core-agent][fleet-admiral][fleet-carriers] Remove the Fleet Plans package and Plan-specific orchestration contracts.
- [core-unified-agent][fleet-analyst] Remove the opencode-go provider. opencode is no longer detected or launchable as a Fleet backend.

## [1.39.0] - 2026-07-29

### fleet-console

#### Changed
- [fleet-console] Light themes now make the terminal the brightest surface so attention lands on the work area. Dark themes are unchanged.
- [fleet-console] Light-theme Operation frames and titlebars now match the command band instead of being the darkest tone on screen. Dark themes are unchanged.

#### Fixed
- [fleet-console] Brass primary-button text stays readable in all three light themes.

### fleet-plugin

#### Changed
- [fleet-console] Light terminal backgrounds become the brightest surface while keeping each theme's tint, and bright-white ANSI blocks stay whiter than the page.

## [1.38.0] - 2026-07-28

### fleet-console

#### Added
- [fleet-console] Delete stale plan files from the Plans rail with a two-step ARM confirm. An open reader closes when its plan is removed.

#### Changed
- [fleet-console] Command palette search now matches typos and abbreviations, ranking exact matches first.
- [fleet-console] Bundle Pretendard Variable as the Korean UI fallback, and slightly raise light-theme body weight so Hangul stays legible.

#### Fixed
- [fleet-console] Restore readable contrast for signal-colored badges and labels on Daywatch, Whites, and Drydock. Dark themes are unchanged.
- [fleet-console] Darken light-theme secondary text so small labels stay readable on bright surfaces.
- [fleet-console] Keep Codex search, open document, and reading position when switching or reopening the rail; reset them only when the Theater changes.

### fleet-plugin

#### Added
- [fleet-console] Agent CLI settings let you point a CLI at its executable when PATH does not reach it, verify it, and see which PATH entries were searched.
- [fleet-console] Pass a COLORFGBG hint to new shell and agent sessions, and show a one-time chip on live terminals when the console theme switches between dark and light.

#### Changed
- [fleet-console] Repository history keeps loaded pages, scroll, selected commit, and filter when you leave and return.
- [fleet-console] History toolbar gains a refresh control, so reloading commits no longer requires switching rail panels.
- [fleet-console] Agent CLI detection and launch share one order: environment override, then a path you set, then PATH. A configured source that fails is reported instead of quietly falling back.

#### Fixed
- [fleet-console] Keep light-theme terminals readable when agent CLIs emit dark-tuned or white ANSI text.
- [fleet-console] Ledger rail scrolls when the operation list overflows, so the per-CLI device-wide section stays reachable.
- [fleet-console] Reset Ledger scroll to the top when opening an operation detail and restore the list position on back.
- [fleet-console] Repository changes and compare lists restore their scroll position when you return.
- [fleet-console] The workspace source tree no longer loses scroll restore when branches, worktrees, or change counts finish loading.
- [fleet-console] The Scuttlebutt completion bubble keeps its Finished label visible even when the Operation title is long.

## [1.37.1] - 2026-07-28

### fleet-plugin

#### Fixed
- [fleet-console] Keep all three Scuttlebutt admiral mascot colors unchanged across Console themes.

## [1.37.0] - 2026-07-27

### fleet-console

#### Added
- [fleet-console] Add three light themes (Daywatch, Whites, Drydock) and group the Settings theme picker into Dark and Light.
- [fleet-console] Apply the stored theme in the initial HTML so light-theme users no longer see a dark first-paint flash.
- [fleet-console] Markdown syntax highlighting follows the active theme, with a dark fallback for older engines.

#### Fixed
- [fleet-console] Keep idle operations streams connected across local networking environments.

### fleet-plugin

#### Added
- [fleet-console] Add light terminal palettes for all three light themes. Global Shell and Session Analyst artifacts follow the active theme.

## [1.36.0] - 2026-07-26

### fleet-console

#### Added
- [fleet-console] Command palette command mode now covers session lifecycle: undo last close while the eight-second window is live, Add Theater, and Forget Theater, using the same undo window as the sidebar.
- [fleet-console] Command mode also shows rail panel search results, so a query after > reaches Files, Repository, and other panels without leaving command mode.
- [fleet-console] Report a lost server link on the command band, a banner, and frozen rail panels, each offering to reconnect.
- [fleet-console] While a reconnect overlay covers a rail panel, keyboard focus moves to reconnect and returns when the link is live.
- [fleet-console] Fit all panels frames every visible Operation (Shift+1, a command-band button, or the palette). Terminals keep !, and the command is hidden in Formation view and Triage mode.
- [fleet-console] Alt+Up and Alt+Down maximize or minimize the active panel on the map and in Formation view.
- [fleet-console] In Triage mode, Alt+Down sets the current item aside after a second press within 1.5 seconds; Escape cancels.
- [fleet-console] Holding Alt shows each panel's position number and the keys available in the current mode.
- [fleet-console] Plugins can give a companion panel a keyboard shortcut; Console dispatches it and lists it in shortcut help.
- [fleet-console] The command band breadcrumb folds away before it can collide with map controls on a narrow window.
- [fleet-console] Plugins can render a floating widget across the console without taking a panel, reading the fleet as aggregate signals only.

#### Changed
- [fleet-console] Shortcut help no longer lists two Esc entries that had no effect.

#### Fixed
- [fleet-console] The Triage button no longer overlaps Formation layout icons in the command band.
- [fleet-console] Triage mode opens empty and unfocused when no Operation is waiting.
- [fleet-console] The command band breadcrumb centers on the panel area, so the sidebar no longer pushes it off center.

### fleet-plugin

#### Added
- [fleet-console] Session Analyst artifacts gain an Export menu: download HTML, copy source, or open the themed render in a new tab. Work stays on this machine.
- [fleet-console] Alt+C toggles Carrier Streams and Alt+A toggles Session Analyst on the active agent Operation.
- [fleet-console] A Ledger panel reports local agent CLI token usage and dollar cost per Operation and per CLI on this device. tokscale collects usage locally; nothing is uploaded and prompt text is not read.
- [fleet-console] Add Scuttlebutt, three quaker admirals who roam the console and answer quick questions without a Theater or an Operation.
- [fleet-console] Give Tori, Bori, and Dori a chat session and a voice of their own, each reachable by clicking that admiral.
- [fleet-console] Let the admirals search the web and read public sources, while file and shell work stays with an Operation in a Theater.
- [fleet-console] Report the fleet through posture: thinking while operations run, an alarm while something waits on approval or the stream is down, and a cheer when an operation finishes.
- [fleet-console] Announce a finished operation in a bubble that follows the admiral carrying it and then clears itself.
- [fleet-console] Retire any admiral individually from settings, and pin one where it stands from the head of its chat without stopping its animations.
- [fleet-console] Ship the admirals off by default and mark the settings section experimental, so nobody gets a floating mascot they did not ask for.
- [fleet-console] Freeze the flock into a still formation when the console or the system asks for reduced motion.

#### Changed
- [fleet-console] Repository history continues past the first 200 commits with a load-more control, and says so when the first commit is reached.
- [fleet-console] Repository history renders only the rows in view, so a longer list no longer makes the panel heavier.
- [fleet-console] Repository history graph lanes follow real ancestry even when a filter is applied.
- [fleet-console] Show idle agent session settings and agent alerts in the console display language instead of English only.
- [fleet-console] Show each carrier's role and mission in the console display language, switching with the language setting without refetching.

### fleet-core

#### Added
- [core-unified-agent] Allow a system prompt to replace the CLI preset instead of prefixing it, so a caller can define an agent's whole identity.
- [fleet-carriers] Keep carrier translations display-only so the host agent's routing roster stays language independent.

## [1.35.0] - 2026-07-26

### fleet-console

#### Added
- [fleet-console] A view mode control in the command band switches Auto, Mobile, and Desktop. Auto follows window width so a narrow window opens the mobile layout on its own.
- [fleet-console] Narrow screens get a dedicated shell that lists Operations by status, opens one session full screen, and returns with back. The desktop canvas layout is unchanged.
- [fleet-console] Add Triage mode: stow every panel and bring up one waiting Operation at a time (queue rail, Alt+T, Alt+Right defer). Waiting means input needed or just went idle unseen.
- [fleet-console] Add guided feature tours that introduce a new capability at its entry point once, remembering what has been seen.

#### Changed
- [fleet-console] An unseen idle Operation now signals in the sidebar and with a green Map rim. Focusing it clears the signal, except in Triage mode.
- [fleet-console] Rebuild Formation view as a situation board with a brighter survey grid, slot numbers, open-slot guides, and an entry sequence.
- [fleet-console] Remember first-run onboarding in console settings instead of browser storage, so it no longer reappears on another browser or device.

#### Fixed
- [fleet-console] Alt+Arrow panel cycling follows canvas layout order while the sidebar is sorted by status, instead of jumping through status sections.
- [fleet-console] Join the expanded Theater sidebar to the command band above it, so the shared column no longer shows a double line at the seam.
- [fleet-console] Stop modals, menus, toasts, the command palette, and the Float over Map Solid preset from showing the canvas through in the maritime and carbon themes.

### fleet-plugin

#### Added
- [fleet-console] While carriers stream, Agent Operations show a sortie ribbon of how many are out and what each is doing. Clicking it opens Carrier Streams without shrinking the terminal.

#### Changed
- [fleet-console] Carrier stream rows share the panel height instead of a fixed cap: one stream fills what it needs, and more streams shrink evenly down to a readable floor.

#### Fixed
- [fleet-console] Draw repository history graph lanes from real git ancestry instead of branching at commits the log had dropped.
- [fleet-console] Leave a lane unconnected where a filter or row cap hides commits in between, rather than asserting ancestry the visible rows do not prove.
- [fleet-console] EXIT on the Session Analyst handle now closes the artifacts panel together with the chat panel.
- [fleet-console] Make the Skills reading overlay and toast and the Session Analyst artifact menu and slash-command list fully opaque in the maritime and carbon themes.

## [1.34.0] - 2026-07-25

### fleet-cli

#### Changed
- [fleet-cli] Let the Admiral host author and mutate Fleet Plans directly, while keeping task completion marking exclusive to Ohio.
- [fleet-cli] Unify local and remote codebase intelligence under Vanguard's read-only reconnaissance contract.
- [fleet-cli] Show five default Carriers after retiring Kirov and moving optional Plan assurance to Nimitz.
- [fleet-cli] Show four default Carriers after retiring Ohio and moving direct and Plan-driven implementation to Genesis.

### fleet-console

#### Added
- [fleet-console] Add Solid/90/75/60 opacity presets to Float over Map so the floating panel can let the Map show through while content stays opaque. The choice persists.
- [fleet-console] Add Operation actions to the command palette: Resume (dormant only), Close, Minimize all, Toggle Formation view, and Toggle status axis, plus activity badges on search rows.
- [fleet-console] The Activity Rail resize handle is keyboard operable: Arrow resizes, Shift+Arrow resizes in larger steps, Home/End jump to min and max width.
- [fleet-console] Open Operation chip and Theater row context menus with Shift+F10 or the ContextMenu key, so group and accent assignment no longer require a right click.
- [fleet-console] Add Rename, Assign group, Set accent, and Minimize for the active Operation to the command palette.
- [fleet-console] Hold a closed Operation or a forgotten Theater for eight seconds before deleting it, with an undo toast and Mod+Z. Restored Operations come back dormant and start only when relaunched.
- [fleet-console] Search Repository commits, Files paths, Plans, and Skills from the command palette, and open the owning panel at that result.
- [fleet-console] Plugins can localize panel, operation, settings, and notification titles, and rail panels now receive the resolved locale.

#### Changed
- [fleet-console] Pin all four Sort by Status sections with per-section collapse (empty sections stay dimmed and collapsed), show group names instead of color dots, and switch the Theater actions icon to an ellipsis.
- [fleet-console] Turn the empty Operations map into an actionable surface with standing-by operation chips, a New Operation button, and shortcut hints.
- [fleet-console] Unify control labels and buttons onto one grammar, and return control and CTA labels to sentence case while keeping uppercase for structural section labels.
- [fleet-console] De-emphasize text by stepping it down a tier instead of fading it, so a dimmed label keeps its contrast.
- [fleet-console] Remember Activity Rail width per panel instead of sharing one width, so widening Repository no longer leaves Alerts occupying the same space.
- [fleet-console] Open each Activity Rail panel at its own default width, with Repository and Codex wider than Plans, Files, and Skills.
- [fleet-console] Answer a delete request for an Operation that no longer exists with success, so repeating a close is harmless.
- [fleet-console] Describe Vanguard as the unified local and remote reconnaissance specialist in the Carrier roster.
- [fleet-console] Order each sidebar status section by the most recent transition, keeping untouched operations in their manual order.
- [fleet-console] Mark operations that land in IDLE with a session-only unseen dot and section header count until you open them once.
- [fleet-console] Shorten the first status section header from AWAITING INPUT to AWAITING.
- [fleet-console] Rename the Settings > General language card to Display language and describe it as the language used across Console surfaces.
- [fleet-console] Present a five-Carrier roster with Nimitz carrying optional Plan assurance and no Kirov entry.
- [fleet-console] Display language now drives the console itself: command band, sidebar, canvas, command palette, shortcuts, Settings, What's New chrome, and Codex, with dates formatted per locale.
- [fleet-console] Switching the language applies immediately without a reload.
- [fleet-console] Present a four-Carrier roster with Genesis carrying direct and Plan-driven implementation and no Ohio entry.

#### Fixed
- [fleet-console] Raise dimmed interface text in all three themes so panel titles, section labels, metadata, and control captions stay readable.
- [fleet-console] Distinguish the four Operation status beacons by shape as well as color.
- [fleet-console] Apply the intended font family and label sizes in the Codex reading sheet and navigator.
- [fleet-console] Classify restored Operations as DORMANT instead of IDLE in the sidebar status axis and Alt cycling, matching the canvas frame.
- [fleet-console] Open the canvas and sidebar right-click menu at the cursor, flipping it above the pointer when there is no room below.

### fleet-plugin

#### Added
- [fleet-console] Collapse and expand Repository workspace tree sections, with Tags and Stashes folded by default. Fold state is in-memory only.
- [fleet-console] Answer every dormant Resume click with a pending Resuming... state, a Try again / Start fresh failure card, and a Resume failed Alerts entry. Start fresh relaunches without the saved provider session.
- [fleet-console] Idle agent terminals move to DORMANT after a configurable idle period (default 1 hour). Working sessions and sessions without a saved provider session are never transitioned.
- [fleet-console] Add an Idle agent sessions option to Settings > Terminal > General (Off / 30 minutes / 1 hour / 2 hours / 4 hours), saved on the Console server.

#### Changed
- [fleet-console] Wrap Repository History commit subjects to two lines in narrow panels and show the full subject on hover.
- [fleet-console] Expose host-owned Fleet Plan authoring in Console Agent sessions while keeping Carrier Plan mutation fail-closed.
- [fleet-console] Remove Tempest from Terminal Carrier settings and job identity styling, with a neutral fallback for old identities.
- [fleet-console] Replace the agent operation's bottom stream dock with a Carrier Streams companion. STREAMS above ANALYZE opens stacked carrier rows; finished carriers collapse to one-line strips that persist for the session.
- [fleet-console] Open Carrier Streams and Session Analyst from their own edge handles, with a live pulse on STREAMS while carriers stream and on ANALYZE while analysis runs.
- [fleet-console] Keep stale Kirov settings and stream ownership inert while omitting Kirov from settings and identity styling.
- [fleet-console] Built-in Terminal, Repository, Files, and Skills panels follow the Display language setting.
- [fleet-console] Keep stale Ohio settings and stream ownership inert while omitting Ohio from settings and identity styling.

#### Fixed
- [fleet-console] Raise dimmed text in the Repository, Skills, Files, and Session Analyst panels so it stays readable, including commit rows outside the checked-out branch.
- [fleet-console] Apply the intended font family to Files panel tree labels.
- [fleet-console] Walk the Files tree with Arrow, Home, and End, with a single tab stop for the whole tree.
- [fleet-console] An agent panel returns to running once the agent resumes after an input prompt, and drops to idle when a turn is interrupted.

#### Removed
- [fleet-console] Remove the Codex ACP/App Server launch-mode selector; Console-launched Codex sessions now always use App Server.

### fleet-core

#### Added
- [core-unified-agent] Add Fast Codex model assets for GPT-5.6 and GPT-5.5, mapped to the App Server `priority` service tier.
- [fleet-admiral] A Codex session reports input waiting to the Console.

#### Changed
- [fleet-carriers] Merge Tempest's GitHub-focused intelligence into Vanguard's read-only local and remote codebase contract.
- [fleet-admiral] Route reconnaissance dispatches through Vanguard with generalized `objective`, `search_space`, `hints`, `constraints`, and `depth` request blocks.
- [core-unified-agent] Keep Codex sessions out of the Codex CLI resume picker by archiving each thread on disconnect and unarchiving it on resume.

#### Fixed
- [core-unified-agent] Stop Codex session teardown from hanging when the app-server exits before answering the archive request.

#### Removed
- [core-unified-agent] Remove the `ait` CLI, Codex ACP bridge support, and the GPT-5.4 model family.

#### Breaking Changes
- [fleet-admiral] Keep Fleet Plan authoring and mutation host-owned, expose optional Plan assurance through Nimitz, and keep task completion marking exclusive to Ohio.
- [fleet-carriers] Remove Kirov from the default Carrier contract and exports without an alias, and add optional exact-PlanRef assurance to Nimitz.
- [fleet-admiral] Remove Kirov dispatch routing and expose optional `plan_ref` assurance through Nimitz while preserving host and Ohio ownership.
- [fleet-carriers] Remove Ohio from the default Carrier contract and exports without an alias, and extend Genesis to execute optional same-Lane TaskRefs without mutating Plan state.
- [fleet-admiral] Give the host sole ownership of Plan mutation and completion, exposing `plan_mark_tasks` to the host after artifact inspection and Lane QA.
- [fleet-plans] Require the Carrier-neutral host-completion policy for new Plans. The exact legacy Ohio policy stays lint-compatible only for existing Plans.

## [1.33.0] - 2026-07-23

### fleet-cli

#### Removed
- [fleet-cli] Remove Chronicle from the built-in roster and report seven default Carriers.

### fleet-console

#### Added
- [fleet-console] Add a theater-row status-axis toggle (Alt+S) that regroups the sidebar into AWAITING INPUT / RUNNING / IDLE / DORMANT. The mode is session-only and always reopens on the group axis.
- [fleet-console] The console Language setting (Settings > General) now also drives Session Analyst.

#### Changed
- [fleet-console] Replace the sidebar Add Theater chrome row with a quiet New Theater row at the end of the Theater list.
- [fleet-console] Move Reset view and Formation layout toggles from the sidebar to a command-band cluster just right of the sidebar, so they stay reachable in Formation view and no longer appear on Settings.
- [fleet-console] Replace the theater-row operation count with the status toggle, fold collapse into the row click, and merge the actions and new-operation buttons into one split control.

#### Fixed
- [fleet-console] Stop the right rail from animating open or closed when Float over Map is toggled; the panel stays in place and only the Map reflows.
- [fleet-console] Render the sidebar Operation status dot in green for idle panels, matching the panel header beacon.
- [fleet-console] Prevent Plan files from remaining stuck on Loading during live list refreshes.

#### Removed
- [fleet-console] Remove Chronicle identity styling and use a neutral brass fallback for removed or unknown Carrier identities.

### fleet-plugin

#### Added
- [fleet-console] Rebuild the Repository rail around a Full Workspace layout: a persistent source tree beside an always-visible commit graph, with commit details and diff docked below.
- [fleet-console] Session Analyst follows the console Language setting: panel copy and analysis answers render in English or Korean, with auto resolving from the browser language.
- [fleet-console] Session Analyst CLI/Model/Effort selections persist across reloads. Reset restores the saved default, and the selectors stay locked while a reset is in flight.

#### Fixed
- [fleet-console] Keep Session Analyst responsive across multiple Operations by sharing one browser event stream.

#### Removed
- [fleet-console] Align Terminal Carrier settings and status surfaces with the seven-Carrier roster.

### fleet-core

#### Added
- [fleet-analyst] Analyst sessions accept a response-language option and append a Korean response-language directive when Korean is selected.

#### Breaking Changes
- [fleet-admiral] [fleet-carriers] [fleet-wiki] Remove the Chronicle persona from the built-in Carrier catalog. Documentation synthesis and Fleet Wiki mutation are now host-owned.

## [1.32.0] - 2026-07-22

### fleet-console

#### Added
- [fleet-console] Add a Float over Map toggle to the right rail so panels can overlay the Map without resizing it. The choice persists.
- [fleet-console] Add a Reduce panel motion toggle to Settings > General. Off follows the OS; on suppresses panel animations. Stored with Console settings.
- [fleet-console] Add shared themed dropdowns to the SDK browser surface so plugin settings can use the same readable popups as Console.

#### Changed
- [fleet-console] Replace native dropdowns across Console settings, What's New, and Cowork with the shared themed Select for readable dark-theme popups.
- [fleet-console] Replace native dropdowns in Terminal carrier, model, effort, and Task Force settings, the Session Analyst composer, and Repository compare controls with the shared themed Select.

#### Fixed
- [fleet-console] Keep Alt+Left and Alt+Right from selecting or restoring minimized Operation panels while Session Analyst, maximized, or Formation views are active.
- [fleet-console] Carrier completion System Reminder messages now submit reliably when multiple jobs finish close together.

### fleet-plugin

#### Added
- [fleet-console] The Session Analyst composer grows with the question up to six rows, and the draft survives closing and reopening the panel.
- [fleet-console] Questions can be queued while the analyst is working. Enter stacks a cancellable QUEUED chip; queued questions fire in order when each run completes; Stop or Reset clears the queue.
- [fleet-console] Follow-up suggestion chips appear after every completed answer so analyst capabilities stay discoverable past the first question.
- [fleet-console] Typing / in the composer opens an analysis command palette (/now /drift /brief /risks /timeline); choosing a command fills the composer with its template question.
- [fleet-console] Show a live authoring card in Session Analyst chat while an artifact is being generated, then a published card with Open in Artifacts.
- [fleet-console] The Repository panel's Repositories source gains a discovery bar: search with highlighted matches, Enter to open the first hit, and a scan-depth stepper with the result count.

#### Changed
- [fleet-console] Carrier settings now save on change instead of per-carrier Save/Discard. Removing a Task Force backend still requires a two-step confirm that warns if the Task Force would deactivate.
- [fleet-console] Switching carrier chips no longer discards unsaved edits, because carrier settings hold no draft state.
- [fleet-console] Repository panel selections use a neutral wash, reserving brass for location cues such as the current branch and HEAD badge.
- [fleet-console] Repository panel bands and inputs follow each theme's surface so the panel interior matches the rest of Console.
- [fleet-console] Added and deleted diff rows now read in a single state color; syntax coloring stays on context rows only.
- [fleet-console] Repository History keeps the all-branches graph while sizing each commit row only for lanes active at that point, so older branches no longer widen newer HEAD rows.
- [fleet-console] Selecting a repository or worktree now lands in History, matching branch and tag picks. The bottom scan-depth footer is retired.
- [fleet-console] The agent panel's carrier stream strip becomes a compact live capsule: stacked captain marks, live activity, and the latest output line with elapsed time and token estimate.
- [fleet-console] The expanded stream deck lists a phase card per carrier: identity, live phase such as Reasoning, Using a tool, and Writing, and a one-line preview instead of log rows.
- [fleet-console] The Details Activity tab renders carrier output as streamed markdown with tool status chips that name their target. Thinking stays behind a collapsible fold.

#### Fixed
- [fleet-console] Keep the Session Analyst chat pane free of horizontal scrolling at narrow widths by scrolling wide markdown inside its own block.
- [fleet-console] Delayed System Reminder input no longer submits after a terminal session closes or a write fails.

### fleet-core

#### Changed
- [fleet-admiral] Hosts can split PTY message text from its submit key with an optional delivery delay. Existing callers keep their current behavior.

## [1.31.0] - 2026-07-21

### fleet-console

#### Added
- [fleet-console] Typing > in the command palette switches it to command mode for Console actions such as switch Theater, launch an Operation, open panels, and open Settings.
- [fleet-console] Switch the active Theater and Operation from the command band breadcrumb. Each segment opens a dropdown of Theaters or that Theater's operations, with keyboard navigation.

#### Changed
- [fleet-console] Paint sidebar group identity through a persistent color mark and a faint group-zone wash, stronger when the group is collapsed.
- [fleet-console] Panel transitions share one motion layer: Formation, maximize, and restore glide; minimize fades toward its sidebar chip. All motion honors reduced-motion preferences.

#### Fixed
- [fleet-console] The command band breadcrumb no longer shows an operation from a different Theater after switching Theaters from the sidebar; it now offers a Select operation trigger instead.

### fleet-plugin

#### Added
- [fleet-console] The Repository panel gains a read-only Compare source: pick any two refs and browse their merge-base diff as a changed-file list with per-file hunks.

#### Changed
- [fleet-console] Show the Repositories list as a collapsible directory tree of nested repositories, sorted alphabetically with single-child folders compressed. The Theater root stays pinned on top.
- [fleet-console] Retune the Repository panel palette: history graph lanes and diff syntax highlighting use theme-tuned identity tones, and decorative signal-color accents are removed.

#### Fixed
- [fleet-console] Unify Repository panel borders so edges keep the same weight in the Maritime and Carbon themes, and restore the history tab transition.

### fleet-core

#### Changed
- [fleet-wiki] The host now stages and approves Fleet Wiki entries directly. Wiki mutation, staging, lint, and schema tools are host-only; only read-only tools stay shared with carriers.
- [fleet-carriers] The Chronicle carrier no longer handles Fleet Wiki entries and focuses solely on codebase documentation.
- [fleet-admiral] Require Carrier dispatches to carry settled decisions as literal values.
- [core-unified-agent] Refresh the OpenCode Go and Cursor Agent model catalogs from the live CLIs. OpenCode Go defaults to `opencode-go/deepseek-v4-flash`; Cursor Agent covers 90 models. Superseded generations are retired.

## [1.30.0] - 2026-07-20

### fleet-console

#### Added
- [fleet-console] Companion panels can declare a hidden-by-default slot, and plugins can toggle per-panel visibility. The canvas animates slot changes and honors reduced motion.

#### Fixed
- [fleet-console] Move keyboard focus to the target Operation terminal after command palette navigation, so it accepts typing right away.
- [fleet-console] Activate the selected Operation on the first command palette navigation after a reload, so its panel surfaces and accepts typing.

### fleet-plugin

#### Added
- [fleet-console] Add a Kimi provider default model and effort selection to Settings for Kimi, applied to newly launched Kimi sessions that carry no explicit carrier model.
- [fleet-console] Point the Repository panel at a repository under the Theater from the Repositories list, or at a worktree of the active repository from Worktrees, and keep the selection per Theater.
- [fleet-console] Show the active repository and its branch above the Repository panel, marked while a sub-context is selected.
- [fleet-console] Choose how deep the Repositories list scans, from one to eight levels, and see when a scan limit was reached.

#### Changed
- [fleet-console] Session Analyst now opens with two panes and reveals Artifacts only when the analyst publishes the first artifact.
- [fleet-console] An ARTIFACTS edge chip on the chat pane opens or hides Artifacts, shows the count, pulses on new arrivals while hidden, and stops auto-opening after a manual close until artifacts are cleared.

#### Fixed
- [fleet-console] Remove the Session Analyst session cap while preserving each Analyst until its Operation closes.
- [fleet-console] Keep File Explorer responsive on Linux by watching only opened directories.
- [fleet-console] Restore the Repository panel source navigation background that a missing theme token left transparent.

### fleet-core

#### Added
- [core-agent] [core-infra] [fleet-admiral] [fleet-carriers] Derive the Kimi launch environment from the selected provider default model when no per-carrier model is set.

#### Changed
- [core-unified-agent] Align the Kimi model registry with the official Kimi Code docs: K3 effort levels low/high/max with a high default, the fable tier mapping, and per-model context windows.

#### Fixed
- [fleet-wiki] Fix wiki workspace migration on Windows, where a read-only file could block every wiki tool.
- [fleet-wiki] Normalize wiki_read source and related entry paths to forward slashes on Windows, matching the store index convention.

## [1.29.0] - 2026-07-19

### fleet-console

#### Added
- [fleet-console] Reorder Theaters by dragging their sidebar headers. The manual order is saved on the server.

#### Changed
- [fleet-console] Render Fleet Wiki Cowork assistant replies as compact Markdown with streamed updates, code blocks, and diagrams.
- [fleet-console] Keep Cowork annotation instructions structurally separate from untrusted selected Wiki text.

#### Fixed
- [fleet-console] Restore legibility of minimized sidebar Operation names so they meet readable contrast across all three themes.
- [fleet-console] Keep Session Analyze active while switching Operations and restore the previous Map, Formation, or maximized view on exit.

#### Removed
- [fleet-console] Remove the Context Chip and Theater sub-path context controls from the Command Band and Activity Rail.

### fleet-plugin

#### Changed
- [fleet-console] Session Analyst artifacts now render as full web pages, so SVG, canvas, and inline JavaScript run like a normal browser page.
- [fleet-console] Render Session Analyst assistant replies as selectable compact Markdown while keeping user prompts plain.
- [fleet-console] Run every Activity Rail plugin at the active Theater root with Theater-specific Shell sessions.

#### Fixed
- [fleet-console] Give the Kimi (Claude Code) launch entry its own Kimi symbol instead of the Claude icon it shared.
- [fleet-console] Keep Session Analyst artifact canvases aligned with the active Console theme.

### fleet-core

#### Changed
- [fleet-admiral] Load Fleet Wiki operating policy on demand while keeping the default Admiral prompt focused.
- [fleet-carriers] Keep Chronicle routing metadata concise while preserving Wiki authority boundaries in the on-demand skill.
- [fleet-analyst] Require Session Analyst intent-drift reviews to cite both settled user intent and conflicting agent behavior, abstain on incomplete evidence, and remain non-binding.
- [fleet-admiral] Install frozen dependencies inside new worktrees and require package typecheck and build preflight before Carrier dispatch.
- [fleet-analyst] Let Session Analyst answer identity and capability questions without reading session history, while retaining evidence-backed analysis for session questions.
- [fleet-wiki] Let Fleet Wiki Cowork answer direct questions without reading the draft, and use only the tools required by the requested draft task.

## [1.28.0] - 2026-07-19

### fleet-cli

#### Changed
- [fleet-cli] Show Task Force configuration only for source-enabled Carriers.

#### Fixed
- [fleet-cli] Keep Fleet Plan storage bound to the invocation workspace while Carriers run in worktrees.

### fleet-console

#### Added
- [fleet-console] Plans panel updates live: the list, progress bars, and the open plan reader refresh when plan files change.
- [fleet-console] Plans wave and lane chips jump to their section in the plan document. The plan list supports ArrowUp/ArrowDown, Enter, and Escape.
- [fleet-console] Plans list gains search, ALL/IN PROGRESS/COMPLETE status filters, a REFRESH action, and per-plan relative-path copy.
- [fleet-console] Edit Codex wiki entries with AI in the reading view: select text to annotate, send a batch from a floating dock, then review a document diff before applying or discarding the draft.
- [fleet-console] Run Cowork editing through terminal-free one-shot agent runs that accumulate in one draft per entry, then apply once through the wiki patch pipeline with version checks.
- [fleet-console] Add Request and Activity tabs to Stream Deck Details with browser-safe Request Block rendering.
- [fleet-console] Add a companion panel layout: an agent operation can open dedicated side panels next to its terminal. Closing the layout fully restores the Map state.
- [fleet-console] Add Wiki schema catalog browsing to the Codex sidebar.

#### Changed
- [fleet-console] Migrate persisted Diff or History panel selections to the unified repository panel.
- [fleet-console] Refresh Cowork revision feedback with a collapsible streaming activity panel, unified composer controls, and clearer progress and stop states.
- [fleet-console] Move operation identity color from the panel border to a left spine and nameplate mark, reserving borders and glows for status. Previously saved accent and group color keys map automatically.
- [fleet-console] Quiet chrome color: environment and info badges use neutral ink, the stream follow button becomes a brass outline, the minimap loses its always-on glow, and buttons converge on one control grammar.

#### Fixed
- [fleet-console] Keep the in-panel Close button focus ring fully visible.
- [fleet-console] Keep Fleet Plans visible in the active Theater when Agents run from Carrier worktrees.
- [fleet-console] Keep in-panel names visible while editing them.
- [fleet-console] Keep Command Band progressive behavior tied to the viewport when resizing the Activity Rail.

### fleet-plugin

#### Added
- [fleet-console] List local and remote branches, tags, stashes, and worktrees with current markers in the Repository panel.
- [fleet-console] Switch the theater path context by selecting a worktree row in the Repository panel.
- [fleet-console] Preserve Carrier request observations through Terminal Agent snapshots and reloads.
- [fleet-console] Add Session Analyst: an ANALYZE handle opens transcript-grounded analysis chat with Claude, Kimi, Codex, OpenCode, or Cursor, plus streaming progress and sandboxed HTML artifacts.

#### Changed
- [fleet-console] Unify the Diff and History rail panels into one read-only Repository panel with WORKING and REFS source navigation.
- [fleet-console] Pin an uncommitted-changes row atop History and filter history by validated branch or tag refs with a clearable chip.
- [fleet-console] Limit Console Task Force settings to Nimitz, Vanguard, and Tempest, and reject unsupported updates.
- [fleet-console] Conform repository, skills, and terminal carrier surfaces to the neutral badge and unified control grammar.
- [fleet-console] Group Terminal plugin settings into a new General section holding Metaphor, Terminal Font, and Terminal Renderer, and rename the Kimi sign-in card to Settings for Kimi below Agent CLI Available.

#### Fixed
- [fleet-console] Bind Terminal Agent Plan storage to its server-resolved Theater without exposing filesystem paths to the browser.
- [fleet-console] Keep Session Analyst chat pinned to the latest streamed message and activity update.

### fleet-core

#### Added
- [fleet-wiki] Add a cowork engine for terminal-free AI draft editing, consumed by Fleet Console.
- [fleet-carriers] Emit structured request observations without changing executor input or model usage.
- [fleet-analyst] Add the fleet-analyst package: a session analysis runtime with transcript indexing, credential redaction, bounded MCP analysis tools, and a multi-turn analyst session.
- [fleet-wiki] Add schema list, read, and create-only template MCP tools.
- [fleet-admiral] Assign schema lookup to Chronicle and template creation to Admiral.

#### Changed
- [fleet-carriers] Enforce an explicit Carrier capability for Task Force configuration, status, and launch.
- [fleet-admiral] Adjudicate Codex review feedback against frozen product context and roll back review-driven scope drift before merge.

#### Fixed
- [core-agent] Carry immutable server-only bindings through dedicated and one-shot MCP sessions.
- [fleet-plans] Require hosts to bind Plan storage explicitly instead of deriving it from the execution directory.
- [fleet-admiral] Auto-name Claude Console panels from the first prompt before provider summaries refresh them.
- [fleet-analyst] Reject missing or unexpected publish_artifact parameters, require non-empty html, and clarify the HTML and contrast contract.

## [1.27.0] - 2026-07-18

### fleet-cli

#### Added
- [fleet-cli] Add Kimi via Claude Code sessions, shared sign-in commands, System Menu authentication, and Carrier backend selection.
- [fleet-cli] Expose workspace-scoped Fleet Plan read and verification tools to the host and authority-scoped Plan tools to Carrier executors.

#### Changed
- [fleet-cli] Resolve Wiki tools and knowledge counts from each project's durable workspace.

### fleet-console

#### Added
- [fleet-console] Add Kimi API key registration and sign-in-aware launch availability to Agent CLI settings.
- [fleet-console] Hold Alt to raise a glance HUD that shows every visible panel's session title at once.
- [fleet-console] Auto-hide the command band in fullscreen, with edge, keyboard, pin, and reduced-motion controls.
- [fleet-console] Show a Local channel chip in the Command Band on development-channel consoles, with an Environment popover for version, port, data root, and runtime lock paths. Production channels render no indicator.
- [fleet-console] Desktop shells add a derived Desktop data path row to the Environment popover. macOS Desktop abbreviates the chip label to Local to fit beside the window controls.

#### Changed
- [fleet-console] Move Carrier Settings from the System Menu standalone page into Settings > Plugins > Terminal > Carriers. Keep `/carrier-settings` as a one-release redirect, and support `?section=` deep links in Settings.
- [fleet-console] Show complete Operations and Groups for inactive Theaters while preserving Group collapse state.
- [fleet-console] Move the operations panel session identity onto a hull nameplate that rides the panel border, keeps the name visible on active panels, and tucks window controls behind hover or keyboard focus.
- [fleet-console] Name Operations from provider session identity metadata while preserving Console user rename precedence.
- [fleet-console] Read Console Plans from the Theater root workspace in the shared Fleet data directory instead of repository-local `.fleet/plans` directories.
- [fleet-console] Provide theater-wide Codex knowledge per project, with copy-only on-demand migration from legacy `.fleet/knowledge`.

#### Fixed
- [fleet-console] Keep Alt+Left and Alt+Right navigation within non-minimized panels.
- [fleet-console] Preserve the underlying Map or Formation state when focusing, restoring, or minimizing a panel.

### fleet-desktop

#### Added
- [fleet-console] Connect to a remote runtime over SSH: Desktop installs and runs Fleet Console on the remote machine and connects through an SSH tunnel, supporting Linux and macOS hosts.
- [fleet-console] Show remote connection progress on the bootstrap screen, return to the local runtime from a menu action, and report connection failures in a dialog.
- [fleet-console] Relay native window fullscreen state so Console chrome follows Desktop fullscreen.
- [fleet-console] Keep a signature tray icon in the macOS menu bar, and show the Desktop window when it is clicked.

#### Fixed
- [fleet-console] Stop parenting the update dialog to a destroyed window after the Desktop window is closed while the app stays alive.

### fleet-plugin

#### Added
- [fleet-console] Host the Carriers settings section in the Terminal plugin as a captain chip strip with a single detail card, including the runtime editor, Task Force editing, and draft save and discard.
- [fleet-console] Keep Kimi credentials server-side while exposing browser-safe sign-in state and guarded Terminal launches.
- [fleet-plans] Equip Terminal-launched host and Carrier agents with workspace-scoped Fleet Plan tools.

#### Changed
- [fleet-console] Keep provider session identity markers server-only and refresh titles safely across turns and session replacement.
- [fleet-console] Route Terminal agent Wiki tools to the same per-project durable workspace.

#### Fixed
- [fleet-console] Make the Terminal agent runtime follow the Console data directory override when reading Carrier state.
- [fleet-console] Keep History commit details and changed-file scrolling within the full inspector height.

### fleet-core

#### Added
- [core-infra] [core-unified-agent] [fleet-admiral] Add the shared claude-kimi backend, current model metadata, credential validation, and Carrier authentication injection.
- [core-infra] Resolve stable cross-platform workspace directories under the Fleet data directory and guard their cwd identities against collisions and unsafe paths.
- [fleet-plans] Add deterministic PlanRef and TaskRef storage, linting, compact execution reads, task completion marking, and Plan-state verification tools.
- [fleet-carriers] Make Kirov author validated Plans through Plan tools and make Ohio execute explicit same-Lane TaskRefs with one compact Plan read per dispatch.
- [fleet-wiki] Add a host-injected Wiki workspace resolver with one-time copy migration.

#### Changed
- [fleet-admiral] [fleet-carriers] Slim the always-injected Admiral system prompt further. Dispatch composition rules move into the on-demand carrier-operations skill, renamed from carrier-contracts.
- [core-unified-agent] Bind provider-neutral session identity resolvers at Agent CLI launch while preserving Codex prompt auto-naming.

#### Removed
- [fleet-carriers] Remove the process-wide concurrency limit from Carrier dispatches.

## [1.26.2] - 2026-07-15

### fleet-core

#### Fixed
- [fleet-admiral] Use `command_windows` PowerShell overrides for Fleet-managed Codex hooks on Windows.

## [1.26.1] - 2026-07-14

### fleet-desktop

#### Fixed
- [fleet-console] Open terminal HTTP and HTTPS links in the external browser while blocking non-web schemes.

### fleet-plugin

#### Changed
- [fleet-console] Upgrade Console terminal rendering to xterm 6 while preserving manual scrollback and themed viewport fill.

#### Fixed
- [fleet-console] Pass validated OSC 8 destinations in the initial browser request while preserving the navigation warning.
- [fleet-console] Copy local terminal selections to the clipboard after mouse dragging.
- [fleet-console] Copy selected terminal text on Windows with Ctrl+Shift+C without opening browser DevTools or interrupting the active CLI.

### fleet-core

#### Fixed
- [fleet-admiral] Restore multiline input for Codex sessions on Windows.

## [1.26.0] - 2026-07-13

### fleet-cli

#### Fixed
- [fleet-cli] Submit carrier-result reminders to the Codex TUI on Windows instead of leaving them unsent in the prompt.

### fleet-console

#### Added
- [fleet-console] Expose a stable loopback pairing identity for optional Desktop supervision without a separate Console feature mode.
- [fleet-console] Add a Grid / Columns / Rows layout selector to Formation view. Columns splits panels into full-height vertical columns for ultrawide monitors, and the choice is remembered per machine.

#### Changed
- [fleet-console] Restore the minimap collapse controls while hiding Map surfaces during Formation and panel maximization.
- [fleet-console] Show sidebar action controls only on hover or keyboard focus so Operation names have more room.
- [fleet-console] Float the carrier stream dock as an overlay so expanding it no longer resizes the terminal.
- [fleet-console] Enter Formation view from the layout buttons, move Reset view to an inline sidebar button, and unify the canvas right-click menu with the sidebar menu as a single Launch list.

#### Fixed
- [fleet-console] Restore mouse-wheel scrolling for long Codex Wiki entry lists in the right rail.
- [fleet-console] Keep Command Band context progressively centered while resizing the Console and side chrome.

#### Removed
- [fleet-console] Remove the Alt+Shift+F shortcut that opened Formation view including minimized panels.
- [fleet-console] Remove Cursor from interactive Operation launch controls and Console session capture.

### fleet-desktop

#### Added
- [fleet-console] After Desktop completes its normal Console startup, connect to a running local Fleet Console from the macOS app menu or Windows and Linux tray.

### fleet-plugin

#### Changed
- [fleet-console] Improve File Explorer responsiveness when listing large directories.

#### Fixed
- [fleet-console] Restore macOS Terminal PTY startup when the terminal helper is installed without execute permissions.
- [fleet-console] Submit terminal carrier-result reminders to Codex reliably on Windows ConPTY.

### fleet-core

#### Removed
- [fleet-admiral] Remove Cursor launch injection and plugin rendering from Fleet Admiral while retaining the Cursor backend for Carriers.

## [1.25.0] - 2026-07-12

### fleet-console

#### Added
- [fleet-console] Add `Mod+B` and `Mod+Alt+B` shortcuts to toggle the left sidebar and right Activity Rail.
- [fleet-console] Add a minimize button to left sidebar operation chips so a panel can be minimized from the sidebar. It is hidden on already-minimized chips and on inactive-Theater preview chips.
- [fleet-console] Show inactive Operation names beside their panel status beacons with inline rename controls.

#### Changed
- [fleet-console] Split the sidebar Formation view toggle into a two-segment control, giving open-panel and include-minimized formation each their own button.
- [fleet-console] Organize What's New into Overview and product tabs while preserving legacy and mixed release updates.
- [fleet-console] Formation view's open-panel segment now leaves minimized and maximize-docked panels in the dock, arranging only currently open panels. The include-minimized segment still restores every panel first.
- [fleet-console] Start existing Operation panels minimized the first time each Theater opens in a session, and reveal a selected panel on its own.
- [fleet-console] Keep the minimap visible in the default canvas view and remove the Map collapse button.

#### Fixed
- [fleet-console] Keep What's New controls visible when release notes overflow the modal body.

### fleet-desktop

#### Added
- [fleet-console] Synchronize the Fleet Desktop Windows title bar overlay with the saved Fleet Console theme and live theme changes.
- [fleet-console] Add native Console zoom and reload controls with persistent zoom levels.

#### Fixed
- [fleet-console] Restore Agent CLI discovery from the macOS login-shell PATH.
- [fleet-console] Prevent back navigation from reopening the bootstrap page after Console handoff.

### fleet-plugin

#### Changed
- [fleet-console] Rework the Diff History commit view into a Segmented Commit Inspector with a Details tab and a Changes tab of per-file diffs.
- [fleet-console] Keep the commit subject legible at the default History rail width, keep the branch graph as the left master, and add resize dividers between the graph, inspector, and file panes.
- [fleet-console] Default new Codex Agent CLI settings to App Server while preserving explicit ACP selections.

#### Fixed
- [fleet-console] Align Diff History commit graph nodes with their commit rows.
- [fleet-console] Preserve terminal scroll intent when streaming status panels or other layout changes resize the terminal.

### fleet-core

#### Changed
- [fleet-carriers] Retain finalized carrier job information for 6 hours.
- [core-unified-agent] Use App Server for Codex connections when no launch-mode override is configured.
- [core-unified-agent] Deliver Claude and Codex Carrier instructions with the submitted prompt and require Kirov dispatches to name and produce their plan file.
- [fleet-carriers] Run each Carrier dispatch in a fresh CLI process, return a `context_id`, and resume its real provider session when callers pass it back as `resume_context_id`.

## [1.24.0] - 2026-07-11

### fleet-cli

#### Added
- [fleet-cli] Apply the saved Codex launch choice when opening new carrier sessions.

#### Removed
- [fleet-cli] Remove the deprecated `--native` terminal-only launch mode so Fleet CLI always opens the embedded two-pane app.

### fleet-console

#### Added
- [fleet-console] Add a Typography Font Browser with atomic UI font and size preferences.
- [fleet-console] Add a server-saved global UI font preference with curated Manrope, JetBrains Mono, and Source Code Pro choices.
- [fleet-console] Add a Plans activity rail panel that lists the active Theater's execution plans with wave/task progress and parallel-lane dispatch readiness, and opens them in an in-panel markdown reader.
- [fleet-console] Add a temporary Formation view for supervising visible Operations.
- [fleet-console] Add a shared Activity Rail path context for selecting a Theater root, worktree, or directory.
- [fleet-console] Unify window chrome into a Command Band: sidebar and Activity Rail toggles, Operation search, and the Formation view toggle now live at fixed window positions that never move when panels collapse.
- [fleet-console] Animate sidebar and Activity Rail collapse and expand with a width transition that is fully disabled under reduced motion.
- [fleet-console] Retire the floating edge expand tabs and the sidebar header button row. Add Theater moves to a full-width row at the top of the sidebar.
- [fleet-console] Move the Fleet brand mark into the Command Band as the Operations home button and widen the macOS traffic light inset.
- [fleet-console] Reinterpret the band center as a breadcrumb of the active Theater, the active panel name with double-click rename, and the panel CLI shown as an icon and text tag.
- [fleet-console] Minimize the panel hover controls to the status mark plus minimize, maximize, and close.
- [fleet-console] Surface the Activity Rail path context chip in the Command Band as a second synchronized surface.
- [fleet-console] Replace the sidebar brand foot with System Menu and Help drop-ups, move Keyboard Shortcuts into a Help modal, and remove it from the canvas context menu.
- [fleet-console] Keep the Command Band on the Settings and Carriers routes with brand and search only, and retire their back-to-Operations links.
- [fleet-console] Add English and Korean What's New release notes with a server-persisted language preference.

#### Changed
- [fleet-console] Redesign Fleet Console with the Instrument visual system and full-height progressive navigation.
- [fleet-console] Split Formation shortcuts for open panels and restoring minimized panels.
- [fleet-console] Operation panels drop the separate title bar. At rest they show a status mark; hover reveals name, CLI badge, and window controls that also drag the panel.
- [fleet-console] Replace the sidebar Canvas controls button with a Formation view toggle and swap the search and collapse buttons.

#### Fixed
- [fleet-console] Restore the Theme section in General settings with Instrument (default), Maritime, and Carbon themes.
- [fleet-console] Command Band background now follows each theme's chrome palette, fixing overly dark center and right segments in Maritime and Carbon.
- [fleet-console] Restore user-selected accent perimeters on Map Operation panels and side ticks on Operations SideBar chips.
- [fleet-console] Activity Rail resize drag now tracks the cursor 1:1 instead of easing behind it.
- [fleet-console] Require confirmation before closing a Map session panel.
- [fleet-console] Clean stale plugin bundles at startup and current-run bundles at shutdown without disturbing active Console processes.

#### Removed
- [fleet-console] Remove the English fallback badge from localized What's New release notes.

### fleet-desktop

#### Added
- [fleet-console] Introduce Fleet Console Desktop 0.1.0, an optional native home for the full Fleet Console experience.
- [fleet-console] Set up and maintain the managed Console runtime automatically, including first-run installation, launch-time updates, offline fallback, and safe recovery from interrupted installs.
- [fleet-console] Provide native desktop lifecycle controls with single-instance window restore, platform title-bar integration, tray and menu actions, update prompts, and clear startup conflict guidance.
- [fleet-console] Keep the desktop shell lightweight by downloading Console code only when needed, while preserving Fleet Console data independently from the removable managed runtime.

### fleet-plugin

#### Added
- [fleet-console] Add an Agent CLI setting to choose ACP or App Server for new Codex carrier sessions, defaulting to ACP.
- [fleet-console] Add a Terminal Font Browser with built-in and installed monospace font choices, preview, and durable server settings.
- [fleet-console] Filter changed files and history commits directly in the Diff rail.
- [fleet-console] Let supported Activity Rail panels follow the selected Theater root, worktree, or directory context.

#### Changed
- [fleet-console] View repository history in its own right-rail panel across all branches and linked worktrees.

#### Fixed
- [fleet-console] Restore per-theme terminal color palettes so Operation terminals follow the selected theme.
- [fleet-console] Fix Diff panels for file selection, non-Git Theaters, and narrow History layouts.
- [fleet-console] Search unopened File Explorer folders recursively and resize History detail panes by dragging.
- [fleet-console] Hook-provided panel names now apply only once per running panel while preserving operator renames.

### fleet-core

#### Added
- [core-infra] [core-unified-agent] [fleet-admiral] Persist the Codex ACP or App Server launch choice and route carrier sessions accordingly, defaulting to ACP.
- [fleet-carriers] Add a machine-readable checkbox task contract to plan authoring and wave-completion progress write-back, so execution progress becomes visible in plan files and the Console Plans surface.

#### Changed
- [fleet-carriers] [fleet-admiral] A single Kirov plan can declare safe parallel Ohio lanes. Ohio accepts an execution_scope for one Parallel lane and keeps full sequential execution for Sequential plans.

#### Fixed
- [fleet-admiral] [fleet-carriers] Make naval role-playing follow the metaphor option while keeping the default prompt and carrier metadata neutral.

## [1.23.0] - 2026-07-10

### Changed
- [fleet-console] Carrier Stream keeps reasoning out of the dock while preserving it in collapsible Details and showing a thinking state.
- [fleet-console] Carrier Stream Details can stay pinned to the latest output with a Follow control.
- [fleet-console] Carrier Stream keeps completed jobs visible in Details and briefly in the dock.
- [fleet-console] Carrier Stream makes error tracks coral and treats connecting tracks as live.
- [fleet-admiral] Cursor Agent sessions now receive Fleet doctrine through a sessionStart hook additional_context injection instead of an alwaysApply rules file.

### Fixed
- [core-unified-agent] Codex system prompts and config overrides are now applied on new ACP sessions across all platforms; previously they were silently dropped.
- [fleet-console] Update Available badge now appears in open tabs without a page refresh when a new console release is detected.

## [1.22.1] - 2026-07-10

### Added
- [core-unified-agent] Switch Codex ACP to the official bridge, add GPT-5.6 Codex model support with updated reasoning effort levels, and preserve deprecated ACP model type aliases for migration.

## [1.22.0] - 2026-07-08

### Changed
- [fleet-console] Codex wiki documents now render flat on reading surfaces: the card around the document body is removed while the document header is preserved.
- [fleet-console] Replace the console's primary navigation with a bottom command status bar, Theater tree, and right-rail route controls.

### Removed
- [fleet-console] Remove the copy-context action buttons (Compact context, Provenance, Context pack, Why this matched) from the bottom of Codex wiki entries.

## [1.21.0] - 2026-07-06

### Changed
- [fleet-admiral] [fleet-carriers] Slim the always-injected Admiral system prompt. Per-carrier request-block contracts move to an on-demand carrier-contracts skill loaded before the first dispatch of a session.
- [fleet-admiral] Unify Downward Guard triggers into the Protocol Gate, compress Context Confidence and Result Integrity Standing Orders without changing their rules, and move the cross-carrier feedback table into the frontline protocol skill.
- [fleet-admiral] The Protocol Gate now declares skill loading idempotent per session, so already-loaded skill content is applied without reloading.
- [fleet-carriers] Dispatch requests rejected for missing required request blocks now echo the target carrier's full request-block contract in the error, allowing recomposition without a prior contract lookup.

## [1.20.0] - 2026-07-06

### Added
- [fleet-admiral] Add the Command Integrity Standing Order: the Admiral pushes back on flawed orders, clarifies ambiguous requirements, refuses assumed permissions, and arbitrates conflicts by safety, correctness, clarity, then efficiency.
- [fleet-admiral] The Admiral system prompt now instructs recursive AGENTS.md doctrine loading for every touched directory across all protocol modes, with the deepest applicable file taking precedence.
- [fleet-console] Add drag-to-reorder for Operation groups by dragging group headers in the Operations sidebar.

## [1.19.0] - 2026-07-05

### Added
- [fleet-admiral][fleet-cli][fleet-console] Cursor Agent can now be launched as a first-class Agent CLI runtime with rules-delivered Fleet doctrine, MCP, and session-capture support.
- [fleet-console] Diff panel shows a collapsible History section under Changes. Selecting a commit renders its full patch, with a Flat/Graph toggle for HEAD-reachable history.
- [fleet-console] Add bundled Nerd Font symbol fallback support for terminal glyph rendering.
- [fleet-console] Add a Theater-independent Global Shell panel in the right rail.

### Changed
- [core-process][core-agent][core-unified-agent] Windows executable path resolution and child-process console-window suppression now come from a shared internal core-process package.
- [core-unified-agent] Rename the Claude and Codex provider display names to Claude Code and Codex.
- [core-infra] Rename the Fleet infrastructure package to reflect its domain-agnostic role. All consumers are updated with no behavior change.
- [fleet-admiral] [fleet-carriers] Data directory resolution is now self-contained, so carrier storage and marketplace assets always resolve to the single Fleet home directory no matter which host launches them.
- [fleet-console] [fleet-cli] Remove host-side data directory injection, fixing duplicate marketplace rendering and carrier settings that previously failed to persist when changed from the console.
- [fleet-console] Remove the raw data directory path from the plugin host contract so plugins no longer receive it.
- [fleet-console] Terminal launch menus and SideBar chips now show distinct official-style brand icons for Claude and Codex agent sessions.
- [fleet-console] Terminal launch menus and SideBar chips now show the official-style Cursor brand icon for Cursor agent sessions.

### Fixed
- [fleet-console] Restore README images and file links in File Explorer markdown previews.
- [fleet-console] Terminal Shell sessions now preserve raw TUI cursor movement so nvim-style fullscreen apps repaint reliably.
- [fleet-console] Diff and File Explorer rail panels now keep the right-hand list or tree column at a fixed width when opening a file or diff, assigning extra width to the left document pane.
- [fleet-console] Narrow or aggressively resized rail panes hide secondary labels and badges instead of clipping content.
- [fleet-console] File Explorer expands the rail panel only while a file preview is open, returning to a single-column tree when the viewer is closed.

### Removed
- [fleet-cli][fleet-console] Remove the System Prompt Injection option (`FLEET_REPLACE_SYSTEM_PROMPT` and the Append/Replace toggle). Fleet doctrine is now always layered on Claude Code (Append) and always delivered to Codex through its profile developer instructions.

## [1.18.0] - 2026-07-04

### Added
- [core-unified-agent] OpenCode Go model selection now includes GLM-5.2 and Kimi K2.7 Code.

### Changed
- [fleet-carriers] Carriers now wrap their final output in a `<report>` block. `carrier_jobs(format:"full")` returns only that block, falling back to the full archive when absent, and `format:"raw"` returns the unprocessed archive.
- [fleet-carriers] Remove redundant echo fields from `carrier_jobs` responses and derived fields from the workspace-changes DTO to reduce response payload size.
- [fleet-console] Carrier streaming in the Agent panel is now a collapsible bottom dock with live output, elapsed time, and a token estimate. Details opens the full stream.
- [fleet-admiral][fleet-cli] Codex launches now use a fixed Fleet-managed profile with hooks enabled instead of session-scoped profiles or hook trust bypassing.
- [core-unified-agent] Cursor Agent model selection now includes Kimi K2.7 Code and GLM 5.2 while removing older Sonnet and Opus 4.7 options.
- [fleet-console] Selecting a file in the Diff panel now extends the panel into a two-pane view with an inline diff document.
- [fleet-console] Diff panel file rows now lead with the file name, and the repository picker opens as an opaque in-panel deck with inline worktree rows.
- [fleet-console] Diff panel repository dropdown now groups linked worktrees under their parent repository with a collapsible disclosure.
- [fleet-admiral] The Artifact Inspection Gate now requires evidence before an Admiral classifies a carrier-diff deviation as harmless.
- [fleet-console] Repeated alerts from the same Operation panel now replace the previous alert instead of accumulating a count. ALERTS badges show the number of panels with an active alert.
- [fleet-console] Skills panel shows update and install progress in a collapsible status dock at the bottom of the panel. The dock auto-dismisses on success and keeps a Retry action on failure.
- [fleet-console] Compact the Agent panel carrier stream dock into a single-row signal strip that expands to one compact row per track, with captain-colored names on multi-carrier tracks.

### Fixed
- [fleet-admiral][fleet-cli] Fleet Codex profile rewrites now preserve persisted hook trust state for unchanged hooks.
- [fleet-console] Restore the drag-to-resize divider between the diff document pane and the changed-files list in the Diff panel.
- [fleet-console] Session rename names now stick: user-set names are never overwritten by auto-name, and renames appear in the browser in real time without a page refresh.

### Removed
- [core-unified-agent][fleet-infra][fleet-admiral][fleet-cli][fleet-console] Remove Claude Kimi, Claude GLM, and Claude ZAI alias providers from catalogs, launch, and sign-in. OpenCode Go remains.
- [fleet-carriers] [fleet-admiral] [fleet-cli] [fleet-console] Remove Native Subagent mode. Carriers always run in CLI dispatch. carrier_dispatch and Task Force are unchanged.

## [1.17.1] - 2026-07-03

### Fixed
- [fleet-console] Terminal text on the Operations canvas stays sharp after pan, zoom, or maximize.

## [1.17.0] - 2026-07-02

### Added
- [fleet-console] Console plugins can now save their settings on the server so they survive browser changes and restarts.
- [fleet-console] Terminal font name and size now persist across browsers and restarts, with existing preferences migrated on first load.
- [fleet-console] File Explorer now refreshes on demand, on folder expand, and when files change on disk.
- [fleet-console] Add a Skills plugin on the Activity Rail to search skills.sh, install with live progress, and update, remove, or read SKILL.md.

### Changed
- [fleet-console] The Diff panel can now target any nested Git repository under the Theater. Pick one from the toolbar, with branch and scan depth.
- [fleet-console] The Diff panel now shows staged and unstaged changes in one Changes list.

### Fixed
- [fleet-console] The Diff panel repository picker now opens when clicked.
- [fleet-console] The Diff panel no longer auto-selects a nested repository when the Theater root is not Git. Pick one from the toolbar.
- [core-unified-agent] [fleet-carriers] Failed carrier jobs now include redacted Codex error output. Successful jobs still omit it.
- [fleet-console] Hide unsupported Claude Kimi and Claude GLM launch aliases from Operation Controls.
- [fleet-console] YAML frontmatter in Markdown (such as SKILL.md) now renders as a labeled metadata card instead of one oversized heading.
- [fleet-console] The Skills SKILL.md reader now opens at a usable height with a scrollable body.

## [1.16.1] - 2026-07-02

### Fixed
- [fleet-console] Restore Codex Drydock patch review: pending patches list, open in the Codex reader, and approve or reject with a reason.
- [fleet-console] Disable unsupported Claude Kimi and Claude GLM launch options in Operation Controls.
- [fleet-console] Korean IME input now keeps composed text together when Shift+Enter inserts a newline in terminal panels.

## [1.16.0] - 2026-06-30

### Added
- [fleet-console] Add a collapsible, resizable Activity Rail on the right for workspace tools beside the Operations map. It remembers the active tool, width, and open state.
- [fleet-console] Add a File Explorer for the active Theater, with a preview beside the tree for code, markdown, images, and binary files.
- [fleet-console] Add a Diff tool for the active Theater's changed files, switchable between working-tree and staged.
- [fleet-console] Fleet Console now loads third-party plugins from `~/.fleet/plugins` into Operation panels and Settings.
- [fleet-console] Plugins declare an `apiVersion`. An incompatible or failing plugin is skipped without breaking the console.
- [fleet-console] External plugins share the console React and SDK runtime and run their server routes in the console process.
- [fleet-console] Rename an Operation from the left Operations SideBar by double-clicking its name.
- [fleet-console] Operations SideBar now supports named groups: create, rename, recolor, dissolve, drag chips between groups, and collapse members. A colored rail marks membership.
- [fleet-console] Add a sidebar map setting to turn Operation panel pulse on or off without hiding the running-state signal.
- [fleet-console] Right-click empty space in the left Operations SideBar to open the New Operation launcher at the cursor.

### Changed
- [fleet-console] Set an Operation's accent color from its status indicator on the panel or sidebar. The dedicated accent button is gone.
- [fleet-console] An Operation's accent color now outlines its canvas panel and sidebar entry in every state, including minimized.
- [fleet-console] Carrier output now streams as a summary banner in the Agent panel. Click it for details instead of a separate child panel.
- [fleet-console] Codex moves into the right rail as a built-in panel. The full /console/codex route, edge handle, and view-mode toggle are removed.
- [fleet-console] Codex no longer changes browser history or reads the URL. Workspace selection follows the active Theater.
- [fleet-console] Codex no longer offers admin workspace registration or bearer-token access. Theater registration and restart restoration remain the mount paths.
- [fleet-console] Remove the standalone fleet-wiki CLI. Codex is entered only from the Theater-scoped right-rail panel.
- [fleet-console] Redesign the Codex panel for the right rail: a single-column navigator, a split reader, and Expand for a wide centered view with a table of contents.
- [fleet-console] Codex now serves search, entry, drydock, and conflicts. Retired endpoints return 404.
- [fleet-console] Replace the bottom Operations taskbar with a collapsible left sidebar of Operation chips. Click to focus, drag or Alt+Shift+Up/Down to reorder, and use "+ New" to create.
- [fleet-console] The Activity Rail and File Explorer and Diff splits now follow the pointer while resizing.
- [fleet-console] Radar sweep and panel pulse now default to off in local unpublished (`pnpm`) builds. Published builds stay on; a per-browser toggle always wins.
- [fleet-console] The Diff panel now shows a clear English message when the folder is not a Git repository or Git is missing.
- [fleet-console] All File Explorer panel text is now in English.
- [fleet-console] Console backend routes now live under `/api/v1`, with settings at `/api/v1/settings/*` and updates at `/api/v1/updates/*`.
- [fleet-console] Carrier settings now accept partial updates at `PATCH /api/v1/settings/carriers/:id`.
- [fleet-console] Console theme and port in Settings General are now stored on the server, shared across browsers, and survive restarts.
- [fleet-console] Settings now separates console controls from plugin controls. Agent CLI holds system prompt, model sign-in, and CLI availability.
- [fleet-console] Merge Appearance into General (Theme and Console Port). Remove Appearance from the Settings rail.
- [fleet-console] Move Terminal Font and Terminal Renderer settings into the Terminal plugin's Agent CLI section. All terminals update immediately.
- [fleet-console] Fleet Console self-update now applies immediately even while a terminal session is open.
- [fleet-console] Diff and File Explorer now use plugin routes (`/plugins/diff/*`, `/plugins/file-explorer/files/*`) instead of core console routes.
- [fleet-console] The Diff panel now shows staged and unstaged changes as two collapsible sections, includes untracked files, and adds a List / Tree toggle.
- [fleet-console] The Diff panel file tree and hunk views are now split by a draggable divider. The ratio persists per browser.
- [fleet-console] Codex reading and plugin markdown previews now share one renderer.
- [fleet-console] File Explorer `.md` previews now use the same markdown engine and styles as Codex, including Mermaid.
- [fleet-console] File Explorer now stays a two-pane split (preview left, tree right), and keeps preview and split position when switching Theaters.
- [fleet-console] File Explorer now uses colorful file-type icons and open/closed folder icons, with accent colors for well-known folders. The palette follows Maritime or Carbon.
- [fleet-console] Remove the unused live Operation state. Carrier streaming now shows as running.
- [fleet-console] Awaiting is now aurora (teal) and idle is green. Idle panels no longer animate their perimeter.
- [fleet-console] After an agent turn ends, an Operation stays running while a carrier job is still streaming, then goes idle.
- [fleet-console] An Operation raises an alert when it becomes idle or awaiting.
- [fleet-console] Terminal session titles no longer append `#N`, so sessions in the same Theater can share a name.
- [fleet-console] Theaters and terminal sessions from an earlier console version are now migrated on upgrade instead of reset.
- [fleet-console] Remove the parent/child Operation tree. Every Operation is top-level, with no command tether.
- [fleet-console] Console state is now a single `operations` collection. Existing `state.json` files reset on first boot, and registered Theaters and Operations are forgotten.
- [fleet-console] The plugin SDK API version is bumped, so plugins built against the previous SDK are rejected as incompatible instead of failing at runtime.
- [fleet-console] Operation groups in the left sidebar now use a continuous colored rail and tinted header so a group reads as one run.
- [fleet-console] Theater folder selection now lives in the console. Terminal plugin sessions for Shell and Agent run on their own.
- [fleet-console] Reset the external plugin API compatibility version to 1. Built-in plugins now declare apiVersion 1.
- [fleet-console] Reset the console durable state schema version to 2.

### Fixed
- [fleet-console] Agent panels now go awaiting for every input-waiting prompt, including AskUserQuestion. Idle prompts no longer block.
- [fleet-console] ALERTS now shows Awaiting and Complete for every Operation except the one you are viewing, even when the Operations canvas is open.
- [fleet-console] Opening an ALERTS item or quick-search result while maximized now switches the maximized panel instead of collapsing it.
- [fleet-console] Creating an Operation while maximized now keeps maximized view on the new panel.
- [fleet-console] Fix globally installed Fleet Console failing to start after npm install due to a missing React module. The published package is self-contained again.
- [fleet-console] Alt+Left/Right now cycles Operations in sidebar order, including drag reordering.
- [fleet-console] The Operations canvas now follows the active theme, so Carbon is a neutral dark canvas. Maritime is unchanged.
- [fleet-console] Radar sweep now animates whenever it is enabled, without requiring Panel pulse.
- [fleet-console] Double-clicking an Operation name in the left sidebar now reliably opens rename.

### Removed
- [fleet-cli] Remove the Mission Control Wiki Server panel and the `fleet wiki` subcommand. The standalone fleet-wiki binary is decommissioned.
- [fleet-cli] Keep the bundled `fleet-wiki` package for wiki tool specs and entry count used by MCP and the Mission Control status line.

## [1.15.0] - 2026-06-26

### Added
- [fleet-console][fleet-infra] Add a Settings -> General control to pin a static console port, with fallback and feedback when it is unavailable.

### Changed
- [fleet-console] An in-progress Operation no longer animates the running-light ring on both panel and dock chip. The ring follows the visible surface; the chip keeps its progress glow.

## [1.14.0] - 2026-06-26

### Added
- [fleet-console] Add per-browser terminal font family and size controls that apply live to all open terminals.

### Fixed
- [fleet-console] Preserve maximized Operation panel state independently across Theaters.

## [1.13.0] - 2026-06-25

### Added
- [fleet-console] Add a favicon so the console has a distinct browser tab and bookmark icon.
- [fleet-console] Reorder dock taskbar panels by dragging a chip or with Alt+Shift+Arrow. The order persists per Theater.
- [fleet-console] Mark a dock panel with a custom accent color from a 16-color palette. System status stays intact, and the choice persists per Theater.

### Changed
- [fleet-console] Dock taskbar close now needs a second click to prevent accidental panel removal.

### Fixed
- [fleet-admiral] Codex CLI launch no longer fails on Codex 0.142.0 and later.

## [1.12.0] - 2026-06-23

### Added
- [fleet-console] The Theater directory browser can now reach other drives and jump to an absolute path, so projects outside the home drive can be registered.

### Fixed
- [fleet-console] Adding an Operation or shell while maximized now keeps maximized view on the new panel.

## [1.11.0] - 2026-06-23

### Changed
- [fleet-console] The Operations dock taskbar now shows every open panel, highlights the focused chip, and clicking a chip brings it forward without leaving maximized mode.
- [fleet-console] Widen the Operations dock taskbar up to the radar minimap so the chip pager appears later.
- [fleet-console] Add a "+" launcher at the bottom-left of the Operations canvas that opens the new-panel menu, including while maximized.
- [fleet-console] Move the Alerts toggle and panel to the right edge, above the Codex side handle.
- [fleet-console] Hide floating canvas controls while a panel is maximized, and highlight the maximized panel's maximize button.
- [fleet-console] Rework Operations canvas panels into an OS-style window system with a persistent taskbar, maximize, Shell parity, and stable cycling.

## [1.10.2] - 2026-06-21

### Changed
- [fleet-console] Clicking the already-active Carriers or Settings nav button now returns to the Operations canvas.
- [fleet-console] What's new now loads all release notes at runtime from the main changelog.
- [fleet-console] The What's new version selector now shows ten releases per page with previous/next pagination.

## [1.10.1] - 2026-06-21

### Fixed
- [fleet-console] All backend API catalog descriptions in Settings are now in English.

## [1.10.0] - 2026-06-21

### Added
- [fleet-console] Settings now lists the console HTTP API in a collapsible card. New routes appear automatically.
- [fleet-console] The collapsed Alerts dock now pulses once when a new alert arrives, in amber for awaiting and emerald for completed, without expanding.
- [fleet-console] Canvas-mode operations now raise Alerts even when their panel is visible.
- [fleet-carriers] carrier_dispatch now accepts an optional absolute `cwd` so a delegated carrier can start in a chosen working directory.

### Changed
- [fleet-console] The root path `/` and unknown paths now redirect to `/operations`.
- [fleet-console] The console version is now shown beneath the top-bar "Research Preview" label.
- [fleet-console] The commissioning guide now auto-appears only on the first visit.
- [fleet-console] The Alerts dock now collapses on outside click, Escape, and when navigating to a different Operation.
- [fleet-console] Settings is now a two-pane layout with Model Sign-in under Agent CLI and the Backend API section expanded by default.
- [fleet-console] Backend API catalog descriptions in Settings are now in English.

### Removed
- [fleet-console] Remove the Welcome dashboard. Operations is now the sole entry surface.
- [fleet-console] Remove Operation and Codex from the global navigation bar. Codex is reached only from the right-edge handle.
- [fleet-console] Remove the Research Preview indicator dot from the top bar.
- [fleet-console] Remove Helm (classic) Operations mode and the Map/Helm toggle. Operations is now the Map canvas only.
- [fleet-console] Remove the Operations left sidebars (classic session list and Map floating session list).
- [fleet-console] Remove the global navigation Shell button, overlay, and local-shell shortcut. The in-canvas shell panel remains.

## [1.9.0] - 2026-06-20

### Added
- [fleet-console] Add Model Sign-in in Settings to register, verify, and remove a provider API key, starting with Moonshot Kimi. Keys are stored locally and never shown back.
- [fleet-console] A global npm install of Fleet Console now opens the browser when it finishes. Set `FLEET_CONSOLE_NO_AUTO_OPEN` to opt out.
- [core-unified-agent][fleet-admiral][fleet-infra][fleet-cli] Add Claude GLM (ZhipuAI GLM) as a selectable Claude-family provider in the CLI and Console, including `fleet auth` login/logout.
- [fleet-console] Settings Model Sign-in now lists ZhipuAI GLM beside Moonshot Kimi.
- [fleet-console] Settings now shows whether each Agent CLI is installed and its detected version.
- [fleet-console] The Codex Side panel can be opened from a right-edge handle on any non-Codex view.
- [fleet-console] The Codex Side panel header can collapse its left (Nav) and right (ToC/Manifest) panes.
- [fleet-console] In Side view, the Codex Cmd+K search palette is scoped to the Side panel instead of the full screen.
- [fleet-console] The Codex Wiki reader now uses a single reading measure, drops the empty rail on browse/index, and folds raw source into the same shell.
- [fleet-console] The Codex Wiki reading rail lists the table of contents first with active-section highlighting, a contents drawer on narrow viewports, and breadcrumbs.
- [fleet-console] Console self-update now applies a global `fleet-cli` + `fleet-console` update from the top-bar button instead of opening an npm registry link.
- [fleet-console] Self-update blocks while a terminal Operation has a live session, rejects local/unpublished builds, then restarts on a new loopback port and opens a new browser window.
- [fleet-cli] CLI updates now use the shared package updater, with the same CLI shutdown and messaging as before.
- [core-agent] Add a shared global package updater for package-manager detection, install location checks, version resolution, install, and a manual fallback.
- [fleet-console] Fleet Console now shows a What's new popup of the installed version's changelog, once after update, and again from the navigation bar.
- [fleet-console] Add a GitHub repository link and live star count beside the Research Preview badge.
- [fleet-console] Operations Map panels can now be minimized to a bottom dock and restored by double-click. Busy entries pulse.
- [fleet-console] Operations are now named from the first meaningful line of the first prompt. A manual rename is never overwritten; clearing the name re-enables auto-naming.

### Changed
- [fleet-console] Fleet Console no longer raises a completion toast while a carrier job is still running.
- [fleet-console] Replace running Operation attention motion with a consistent perimeter signal on open panels and minimized dock controls.
- [fleet-console] Minimized Operation labels now match open panel title type.
- [fleet-console] The minimized-panel dock now expands upward from a centered bottom handle and pages overflow, so existing entries no longer shift when the count changes.
- [fleet-console] A busy minimized-panel entry now uses a running light around its outline instead of a breathing pulse. The dock handle animates only while collapsed.
- [fleet-console] A minimized operation now restores with a single click on its dock chip. The per-chip restore button is removed.
- [fleet-console] Completion and input-waiting alerts now group by Theater in a left-docked panel, showing only Operations that are not currently visible.
- [fleet-console] Alerts distinguish completion and input-waiting per Operation, count repeated waits, and add global mute, do-not-disturb, and per-Theater mute.
- [fleet-console] Cluster alerts clear when an Operation resumes, and disappear when its session or Theater is deleted.
- [fleet-console] Operation launch menus now disable an Agent CLI that is not installed or not signed in, with a reason, and the server rejects those session-creation requests.
- [fleet-console] Theme and terminal renderer controls move from the navigation bar into a new Appearance section at the top of Settings.

### Fixed
- [fleet-console] A Fleet Console run from source (`pnpm fleet-console`) now stores Theaters, Operations, and captures under the project workspace instead of the shared home directory.
- [fleet-console] Operation auto-naming now updates only from the first submitted prompt unless the name is cleared.
- [fleet-console] A carrier-dispatch idle pause no longer raises a false "Awaiting orders" notification while the dispatched job is still running.
- [fleet-console] The Operations sidebar collapse state in Map view now persists when navigating to Codex full mode and back.
- [fleet-console] Operations Map panel positions and sizes now persist across a browser refresh.
- [fleet-console] Map shell panels now survive a browser refresh instead of disappearing.
- [fleet-console] Opening or restoring a terminal no longer corrupts the display of other open Operations terminals.
- [fleet-console] Clicks and drag selections in an Operations Map terminal now land on the correct cell after zooming the map.

### Removed
- [fleet-console] Fleet Console no longer raises a toast when a carrier sorties. The live Operation panel already shows the job.
- [fleet-admiral] Fleet no longer loads user-global (`~/.fleet`) or project-local (`.fleet`) skills, agents, and hooks into Agent CLI sessions. Only the built-in Fleet plugin is activated.
- [fleet-admiral] Deprecated user-global and project plugin registrations and leftover marketplace directories are pruned from Codex and the Fleet marketplace on launch.
- [fleet-infra] [fleet-cli] [fleet-console] Remove automatic migration from `~/.fleet/agent/auth.json`. Fleet now reads only `~/.fleet/auth.json`. Re-add credentials with `fleet auth login`.

## [1.8.0] - 2026-06-18

### Added
- [fleet-console] First-time operators now get a commissioning walkthrough for registering a Theater, opening an Operation, and observing carriers. It can be reopened from Welcome.
- [fleet-console] Add a global Settings screen to choose system prompt Append or Replace and toggle the naval metaphor tone, matching Fleet CLI. Changes apply to new sessions.
- [fleet-console] Raise a persistent top-centre toast when a background Claude Operation pauses for input, with a jump control. The Operation in view is suppressed.
- [fleet-console] Codex (Fleet Wiki) can now open as a resizable side panel beside the current view. A navigation-bar toggle switches Full and Side and is remembered.

### Changed
- [fleet-console] Operations Map fullscreen no longer exits on Esc. Use the maximize/restore control.
- [fleet-console] The global navigation bar now separates Settings from per-carrier configuration, renaming the carrier entry to "Carriers".

### Removed
- [fleet-console] Remove the Operations Map panel focus button and the title-bar double-click that zoomed a panel to fit.

### Fixed
- [fleet-console] A Theater's Codex (Fleet Wiki) view now stays available after a console restart.

## [1.7.1] - 2026-06-17

Release v1.7.1

## [1.7.0] - 2026-06-17

### Added
- [fleet-console] The Operations Map now zooms smoothly with the wheel, while panning stays immediate.
- [fleet-console] The Operations Map can open plain user-shell terminal panels in the active Theater. They are not tracked as Operations and are not kept across reloads.
- [fleet-console] Add a right-click canvas menu to start a new Operation, open a shell, or reset the view at the cursor.
- [fleet-console] Double-click an empty area of a panel title bar to focus it, in addition to the focus button.
- [fleet-console] Double-click a panel name on the Operations Map to rename it, using the same flow as the Operations list.
- [fleet-console] Add a bottom-right minimap of all panels and the viewport, draggable to navigate, and collapsible to a button.
- [fleet-console] Add Alt+Left / Alt+Right to focus the previous / next Operation in the active Theater, in Map and Helm.
- [fleet-console] Add a collapsible bottom-left shortcut reference that collapses to a "?" button.
- [fleet-console] Add a maximize control that hides the navigation bar and collapses the Operations sidebar. Exit with the control or Esc. Remembered per browser.
- [fleet-console] Operation indicators now show grey before the first turn, amber while processing, green when the turn ends, and the live colour while a carrier job runs.
- [fleet-console] Raise a top-centre toast when a background Operation reports a carrier sortie or stands down, with a Go control. It dismisses after ten seconds or on close.

### Changed
- [fleet-console] Theater and workspace folder picking now uses an in-console directory browser, so it also works from remote and headless browser sessions.
- [fleet-console] The Operations radar sweep now uses less CPU and pauses while the browser tab is hidden.
- [fleet-console] The Operations Map now shows each panel's in-progress carrier stream below the panel instead of above it.
- [fleet-console] Collapsing the Operations Map sidebar now hides the whole panel, leaving only an expand control on the left edge.

### Fixed
- [fleet-console] The global navigation bar no longer overlaps the Theater selector at narrow widths. The toolbar collapses labels to icons and wraps as needed.
- [fleet-console] Forgetting a Theater now always succeeds and removes it from the list, even if its directory is already gone.

## [1.6.0] - 2026-06-16

### Added
- [fleet-console] Add a carrier settings page to edit each carrier's CLI, model, SubAgent mode, Task Force backends, and display name, saved per carrier.
- [fleet-console] Fleet Console Operations now opens as a freeform terminal canvas for live operation sessions.
- [fleet-console] The Operations canvas now has a dark deep-sea backdrop with a radar sweep that can be toggled and is remembered per browser.
- [fleet-console] Add a Map/Helm view toggle between the free-placement canvas and the classic single-terminal layout, remembered per browser.
- [fleet-console] The Operations Map now floats each panel's in-progress carrier stream above its terminal, with live previews that open the full stream.
- [core-unified-agent] Add Claude Opus 4.7 [1M] and Opus 4.8 [1M] to the Claude provider model list.
- [fleet-console] Add Cmd/Ctrl+K Operation search across Theaters. It switches Theater, zooms the Map to the panel, and focuses the terminal. On /codex, Codex search keeps the shortcut.
- [fleet-console] The global navigation bar now has a keyboard-shortcuts button listing console, Operations, and Codex shortcuts.
- [fleet-console] Renaming an Operation now sends `/rename <name>` to that session's Agent CLI.
- [fleet-console] Persist Fleet Console theaters and operations across restarts, and resume dormant Agent CLI sessions when opened.

### Changed
- [fleet-admiral] Agent CLI sessions now append the Admiral system prompt by default instead of replacing it. fleet-cli can still switch to replace mode.
- [fleet-console] A source (pnpm/dev) Console now stores runtime data under the project's `.fleet/console` instead of the OS temp directory. `FLEET_CONSOLE_DIR` still overrides; published builds are unchanged.

## [1.5.5] - 2026-06-15

### Added
- [fleet-console] The Operations sidebar now lets you choose Claude, Claude Kimi, or Codex when starting a new terminal session.
- [fleet-console] Terminal sessions now deliver carrier job completion reminders to the originating Agent CLI, matching fleet-cli.
- [fleet-console] Operations can now expand a terminal to full width, hiding the sidebar, and overlay in-progress carrier jobs as one-line rows. Each Operation remembers the expanded state.

### Changed
- [fleet-console] Terminal sessions now launch Agent CLIs through the shared Admiral runtime instead of a fleet-cli wrapper.

### Removed
- [fleet-cli][fleet-console][core-agent] Remove the `fleet --headless` flag and the Console fleet-cli registration channel. Observation is now only through console-owned terminal sessions.
- [core-agent] Remove the shared CLI registration contracts from the public API.

## [1.5.4] - 2026-06-14

### Fixed
- [fleet-console] The local shell overlay now keeps its running shell, scrollback, and working directory when closed and reopened.

## [1.5.3] - 2026-06-14

### Added
- [fleet-console][core-agent] Show an "Update available" badge in the global navigation bar when a newer console release is on npm.

### Changed
- [fleet-console] The local shell overlay now uses most of the console width so it no longer looks narrow on wide displays.

## [1.5.2] - 2026-06-14

### Fixed
- [fleet-console] The job overlay no longer clips on the right. Long tool-call labels now ellipsize inside the card.
- [fleet-console] Fix Fleet Console terminal sessions failing to start on Windows from an npm-installed stable package.
- [fleet-cli][fleet-console] `fleet update` now stops a running Fleet Console before reinstalling, so the update no longer fails on Windows when files are locked.

## [1.5.1] - 2026-06-14

### Removed
- [fleet-admiral] The redline and frontline protocol modes no longer include a working-branch isolation check before they start.

### Fixed
- [fleet-console] Fleet Console now reports its actual installed package version instead of a placeholder development version.
- [fleet-console] Fleet Console no longer ends a terminal session when its browser view disconnects. Sessions persist across operation switches and console-web close.

## [1.5.0] - 2026-06-14

### Added
- [fleet-console] Fleet Console now organizes Admiral sessions and Codex wiki context by Theater, a project root from the top bar. Operations lists only Admirals for the active Theater.
- [fleet-console] Fleet Console ships as its own runtime: workspace and job rails, live carrier streaming with reasoning folds and tool-call activity, job summaries, and a raw event timeline.
- [fleet-console] Fleet Console now opens on a Theater readiness Bridge, with carrier streaming on a dedicated Operations route from top-bar navigation.
- [fleet-console] Fleet Console now shows a Carrier Readiness Matrix.
- [fleet-console] The Fleet Console CLI gains `start`, `stop`, `restart`, and `status`. `fleet console` relays every subcommand to the standalone binary.
- [fleet-console] Add a free local shell overlay with Cmd/Ctrl+` or a top-bar action, running the operator's login shell.
- [fleet-console] Fleet Console now owns the Codex/Fleet Wiki web surface. `fleet wiki` and `fleet-wiki` compatibility go through the console package.
- [fleet-cli] Add `fleet --native` to run the Agent CLI directly in the terminal, passing input to the child CLI and injecting a reminder when carrier work completes.
- [fleet-cli][fleet-console] Add `fleet --headless` so a session can register with a running Fleet Console for live observation.
- [fleet-console] Fleet now runs Fleet Console as the local control surface, removes the global gateway daemon, and returns MCP to per-CLI in-process servers.
- [core-agent] Add shared CLI registration contracts and in-process MCP server primitives for Fleet runtimes.
- [fleet-console] The Operations sidebar now has a close control on each operation card that ends the session and removes it from the rail.

### Changed
- [core-unified-agent] Claude Code with Moonshot Kimi now runs Kimi K2.7 as the default, slot-mapped, and subagent model.
- [fleet-console] The Fleet Console server now binds a random loopback port. `fleet-console start` reopens a healthy running daemon in the browser instead of starting a second server.
- [fleet-console] Fleet Console adopts the maritime visual identity, replacing its previous carbon-and-lime look.
- [fleet-console] Observability events now keep carrier output text in memory so the console can render live streams. Exposure stays loopback-only.
- [fleet-console] Only fleet-cli sessions started with `--headless` register with the console. Standard and `--native` runs no longer appear as console workspaces.
- [fleet-console] The Admirals sidebar now lists console-owned terminal sessions and their carrier job history. Selecting a job opens a streaming overlay over that session's terminal.
- [fleet-console] Fleet Console now ends a terminal session and removes it from the Admirals rail when its process exits, instead of respawning on reconnect.
- [fleet-console] The Admirals rail now lists in-progress carrier jobs above finished ones, with a green mark on completed jobs and carrier name plus status instead of a timestamp.
- [fleet-console] Replace the top-bar connection chip with a red console sigil and a toast only when the console link drops. Both clear on reconnect.
- [core-agent] Generic MCP registry, routing, and tool snapshot primitives move from `@dotobokuri/core-mcp-server` to `@dotobokuri/core-agent`.
- [fleet-admiral] Rename Admiral protocol-mode skills to `protocol-baseline`, `protocol-midline`, `protocol-redline`, and `protocol-frontline`, and the gap-audit skill to `assumption-audit`.
- [fleet-console] The native folder picker now opens the modern Windows Explorer-style folder dialog on Windows and WSL, and under WSL it starts in the Linux filesystem.
- [fleet-console] Browser payloads no longer expose raw working-directory paths. Observer Theater and workspace rows carry display labels only.
- [fleet-console] The Operations launch (+) control now matches the Theater selector styling.

### Removed
- [fleet-console] Remove the standalone `fleet-wiki-ui` runtime package. Fleet Wiki browsing is now served by Fleet Console.
- [fleet-wiki][fleet-console] Remove the Korean/English language toggle from the Codex/Fleet Wiki web surface. The interface is now English-only.
- [fleet-console] Remove the browser token gate from Fleet Console. Local loopback access no longer requires observer or terminal tokens. CLI ingest authentication remains.
- [fleet-cli] Remove the raw-CLI Native launch mode. Dedicated CLIs now always launch with the Fleet persona injected.
- [fleet-cli] Remove Fleet global shortcuts (Ctrl+C, Ctrl+Q, Ctrl+T) and the MIRROR/DEDICATED input mode toggle. Exit is now through the launcher Exit action or child CLI termination.
- [core-agent] Remove the `@dotobokuri/core-mcp-server` package. Import generic MCP APIs from `@dotobokuri/core-agent` instead.

### Breaking Changes
- [core-agent] The `@dotobokuri/core-mcp-server` package is no longer published. Migrate imports to `@dotobokuri/core-agent`.

### Fixed
- [fleet-cli] Claude Code on Windows now shows the cursor and accepts Korean/CJK IME input. Pass `--disable-cursor-sync` or set `FLEET_CURSOR_SYNC=0` to opt out.
- [fleet-console] Fleet Console now preserves active CLI sessions across local server health refreshes until an explicit restart.
- [fleet-wiki][fleet-console] Stop Fleet Wiki web from opening automatically in the browser when agent CLI sessions start.
- [fleet-console] The native folder picker now works under WSL by opening the Windows folder dialog and translating the chosen path to Linux.

## [1.4.0] - 2026-06-10

### Added
- [fleet-admiral] Protocol-mode skills now declare checkpoint boundaries and use a two-report cadence.
- [fleet-admiral] A protocol sync check now guards protocol mode drift, duplicated Downward Guard wording, and report-token grammar.
- [fleet-admiral] Admiral now requires artifact inspection before accepting mutating carrier job results.
- [fleet-carriers] Carrier job results now include best-effort workspace change manifests for inspection.
- [fleet-wiki] Wiki entry writes now strip duplicate leading frontmatter. `wiki_drydock` can detect this and optionally `fix` it.

### Changed
- [fleet-admiral] Admiral prompt policy now treats live carrier tool descriptions as the authority for carrier request mechanics.
- [fleet-carriers] Carrier rosters now show the optional prior-jobs context hint once instead of under every carrier.
- [fleet-admiral] Context Confidence planning thresholds now scale by protocol mode. Standard work requires sufficient confidence.
- [core-agent][core-unified-agent][fleet-infra][fleet-admiral][fleet-carriers][fleet-wiki][fleet-console][fleet-cli] Consolidate duplicated helpers and resolve internal import cycles across workspace packages, with no behavior change.
- [fleet-cli][fleet-console][fleet-wiki] Realign the root structure map, developer references, and bilingual READMEs with the current workspace layout and public APIs.
- [core-unified-agent] Mark the package private to prevent accidental publication to npm.

### Fixed
- [fleet-console] The global `fleet-wiki` command now relaunches the repository-local build inside a monorepo checkout or git worktree.
- [fleet-console] Web client request-failure messages now follow the selected interface language instead of always appearing in Korean.
- [fleet-console] The wiki daemon health endpoint now reports the real package version.
- [core-unified-agent] System prompts containing control characters are now fully escaped when written into the Codex TOML profile.

### Removed
- [fleet-carriers] Remove dead code and unused public APIs across workspace packages. CLI, MCP, carrier, and stored-configuration contracts are unchanged.

## [1.3.1] - 2026-06-07

### Fixed
- [fleet-cli][fleet-console] Fix the globally installed `fleet` command failing to launch with a module-not-found error.

## [1.3.0] - 2026-06-07

### Added
- [fleet-admiral] Fleet sessions now include a Context Confidence path for resolving decision-shaped planning gaps before planning proceeds.
- [core-agent] Dedicated Agent CLI sessions now load a project-local Fleet plugin from `.fleet/`, activating its hooks, skills, agents, and MCP servers beside the built-in plugin.
- [core-agent] Dedicated Agent CLI sessions now load a user-global Fleet plugin from `~/.fleet/` across every project.
- [core-agent] Project-local and user-global Fleet plugins now expose skills, agents, hooks, and `.mcp.json` as symlinks, so changes apply without slowing session launch. Broken links are skipped.
- [fleet-admiral] Dedicated Agent CLI sessions now ship built-in protocol-mode skills. The Admiral prompt selects modes through a protocol gate.
- [fleet-admiral] Each protocol-mode skill now opens with a readiness checklist of that mode's prerequisites before the workflow begins.
- [fleet-admiral] Each protocol-mode skill now reports plan, readiness checks, briefing, then execution start.

### Changed
- [fleet-cli] Project-local Fleet plugins now render as symlinks under `CWD/.fleet/plugin/` instead of a nested `marketplace/` copy.
- [fleet-cli] `fleet update` now prints situation-specific guidance: nothing to update for local dev builds, already latest, or distinct messages before manual fallback.
- [fleet-cli] Extract generic agent execution into core-agent and rename unified-agent and MCP server workspaces to core packages.
- [fleet-wiki] Dedicated Agent CLI sessions now use a single Fleet MCP server named fleet, preserving carrier and wiki tool IDs.
- [fleet-wiki] Dedicated Agent CLI launches now activate Fleet through a generated marketplace directory. Carrier and wiki MCP servers stay injected at session launch.
- [fleet-cli] Fleet system prompt injection for dedicated Agent CLI sessions now happens at CLI launch through temporary prompt files and a Codex profile, not session plugin hooks.
- [fleet-admiral] Claude-family dedicated sessions now inject live native-subagent guidance through a Fleet SessionStart hook, not the static Admiral system prompt.
- [fleet-carriers] Job Bar carrier names and Task Force backend rows now show the actual model and effort used for each dispatch.
- [fleet-cli] The Fleet Codex plugin now activates only in Fleet-launched Codex sessions and stays disabled in global Codex configuration, so ordinary Codex sessions are unaffected.
- [fleet-cli] The per-session Codex profile now stores the Fleet system prompt as a multi-line TOML string, making the profile human-readable.

### Fixed
- [fleet-cli][fleet-console] Fix Windows `fleet update` only printing manual install instructions instead of running the automatic global npm or pnpm update.

### Removed
- [fleet-admiral] Admiral system prompts no longer inline per-tool guide blocks. Tool-specific guidance remains in Fleet MCP tool metadata.
- [fleet-cli] Remove Codex role-file generation and direct prompt and inline agent injection from dedicated Agent CLI sessions.
- [fleet-wiki] Remove the fleet-usage skill from the Fleet plugin bundle, which now ships only wiki-usage.

### Fixed
- [fleet-carriers][core-unified-agent] Codex carrier child processes now exit when Fleet CLI exits on POSIX, including terminal-close and fatal-error exits, so they no longer linger.
- [fleet-cli] Claude-family dedicated sessions on Windows no longer fail to launch with a SessionStart hook module-loading error.
- [fleet-cli] Codex dedicated sessions on Windows now register and activate the Fleet plugin instead of silently skipping activation.

## [1.2.0] - 2026-06-03

### Added
- [fleet-cli] Job Bar backend rows now show per-backend elapsed execution time.

### Changed
- [fleet-cli] Mission Control now uses a flat LAUNCH/OPTION/SYSTEM root with automatic global option persistence.
- [fleet-cli] Mission Control now ignores legacy `presets.json`. Operators may delete stale preset files after the global options rollout.
- [fleet-cli] Mission Control menus and information rows now share one alignment, with key:value rows colon-aligned within each group.
- [fleet-cli] Job Bar token estimates now count up smoothly instead of jumping to the final value.
- [fleet-carriers] Job Bar carrier tiles no longer show a per-backend progress indicator. Activity is the job-level status icon only.
- [fleet-cli] The Job Bar active-job indicator now blinks a filled dot instead of alternating filled and empty dots.

### Breaking Changes
- [fleet-cli] Fleet preset storage and the preset public API were removed in favor of global options.

## [1.1.3] - 2026-06-03

Release v1.1.3

## [1.1.2] - 2026-06-03

### Added
- [core-unified-agent] Cursor Agent now supports the Claude Opus 4.8 (thinking) model.
- [fleet-cli] Job Bar job rows now show elapsed time to the left of the token estimate, as seconds under one minute and minutes plus seconds beyond.

### Changed
- [fleet-carriers] Native(SubAgent) mode carriers can now use carrier_dispatch as well as their native CLI path, still exclusive with Task Force.
- [fleet-carriers] Native(SubAgent) Carrier Roster and Job Bar rows now use their CLI signature color instead of a dedicated SA color, keeping the [SA] badge.
- [fleet-cli] Job Bar token estimates now include tool result output size as well as streamed text and tool labels.

### Removed
- [fleet-carriers] Remove the per-carrier `[N:M]` badge from Job Bar tiles. Live activity is still the breathing icon; `[TF:N]` and `[SA]` remain.

### Fixed
- [fleet-carriers] Carrier Roster and other Mission Control panels now keep the focused item visible when the terminal is shortened.

## [1.1.1] - 2026-06-02

### Changed
- [fleet-cli] Mission Control now uses launcher-root and action-list navigation with no domain hotkeys.
- [fleet-cli] The Fleet gradient banner now shimmers right-to-left on inactive screens.
- [fleet-cli] Inactive Mission Control UI is vertically centered when content is short. Active Agent CLI output stays top-aligned.
- [fleet-cli] Mission Control panels now share a consistent visual treatment with accent markers and selected-row highlighting.
- [fleet-cli] Conditional actions are omitted from menus when unavailable instead of shown as disabled rows.
- [fleet-infra][fleet-carriers][fleet-cli] Preset, auth, and carriers storage now share one durable file store in `fleet-infra` (atomic writes, directory locks, and filesystem guards).
- [fleet-cli] Auth storage is now protected with atomic writes, a directory lock, and 0600 file permissions, matching preset storage.
- [fleet-cli] Auth is now created through `createAuthService({ authPath })`. The module singleton and `setAuthPath` are removed.
- [fleet-cli] Auth commands now receive a shared `AuthService` instead of creating one per call.
- [fleet-cli] `fs-store` now requires a `sensitivity` field so sensitive files are not created as 0644.
- [fleet-carriers] `carriers.json` write mode is explicitly 0644 to match its non-sensitive status.

### Fixed
- [fleet-cli] Fix the host TUI leaving stale characters and rows when the terminal is resized or split.

### Removed
- [fleet-infra] Remove the `@dotobokuri/fleet-infra/log` public path, the runtime log store, and the Mission Control log viewer.

## [1.1.0] - 2026-06-01

### Added
- [fleet-carriers] The job-bar strip now shows an `[SA]` badge for carriers in Native(SubAgent) mode.
- [fleet-cli] Restore the `claude-kimi` dedicated Agent CLI profile for Claude-family native subagent sessions.
- [fleet-carriers] Add per-carrier Native(SubAgent) toggles for Claude-family dedicated CLI sessions.
- [fleet-carriers] Add per-carrier Claude Native(SubAgent) effort defaults to startup agent payloads.
- [fleet-carriers] carrier_dispatch now rejects carriers in native subagent mode and tells the host AI to invoke the carrier via its CLI native subagent path.
- [fleet-carriers] Codex dedicated CLI hosts now support Native(SubAgent) mode, running a toggled carrier as a native Codex subagent with its own model and effort.

### Changed
- [fleet-carriers] TaskForce carrier job-bar labels, tiles, and header now render in TaskForce blue, keeping per-backend row colors.
- [fleet-carriers] Enabling Native(SubAgent) and committing a TaskForce config are now mutually exclusive, with a warning if one would overwrite the other.
- [fleet-carriers] Carrier Status is now reached from Mission Control's `C` shortcut as Carrier Roster.
- [fleet-carriers] Default carrier persona settings now live in each persona module. Registration order is unchanged.
- [fleet-cli] Claude-family Agent CLI native subagents injected at startup now default to `background: true`.

### Fixed
- [fleet-cli] Enable Agent CLI app-mouse drag forwarding while keeping existing Fleet scroll fallback.

### Removed
- [fleet-carriers] Remove the `Alt+O` host shortcut for opening carrier configuration.
- [fleet-carriers] Remove unused default persona registry exports and carrier config renderer hooks.
- [fleet-cli] Remove the `claude-zai` dedicated Agent CLI profile from the upper-pane selection. Auth and provider backend remain supported.
- [fleet-infra] Remove the unused `@dotobokuri/fleet-infra/settings` package path and leftover settings.json persistence.

## [1.0.2] - 2026-05-26

### Added
- [core-unified-agent] Add Cursor Composer 2.5 and Composer 2.5 Fast models.

### Changed
- [fleet-cli][fleet-console] Consolidate the release pipeline onto `main`: version bump, CHANGELOG promotion, npm publish, and GitHub Release in one workflow.
- [fleet-cli][fleet-console] Mission Control welcome now labels published builds `stable` and unpublished working copies `local`.
- [fleet-console] Align `fleet wiki --help` with the Fleet-branded English help style and the `fleet wiki` command spelling.

### Removed
- [fleet-cli][fleet-console] Remove the `canary` npm dist-tag and the auto-publish workflow on every push to `canary`. The `canary` branch remains the PR integration target but no longer publishes.
- [fleet-cli][fleet-console] Remove the manual release workflow that targeted the `canary` branch.
- [fleet-cli][fleet-console] Remove the `canary` runtime channel from Fleet CLI release type, update channel, welcome label, and prerelease detection.

## [1.0.1] - 2026-05-25

### Fixed
- [fleet-cli] Fix global install of `@dotobokuri/fleet-cli` failing at startup with `ERR_MODULE_NOT_FOUND: @xterm/headless`.

### Changed
- [fleet-cli] Document `@dotobokuri/fleet-cli` as a global-only CLI in the README with `npm`, `pnpm`, and `yarn` install commands, and add `preferGlobal` to `package.json`.

## [1.0.0] - 2026-05-25

Release v1.0.0

## [0.22.2] - 2026-05-25

### Added
- [core-agent] Add Mission Control for starting or relaunching the upper Agent CLI after exit.
- [core-agent] Add native Mission Control Fleet Menu panels for authentication, wiki server control, diagnostics, and about.
- [fleet-cli] Add persistent Fleet CLI startup presets with Mission Control option editing and save/reset.
- [fleet-cli] Add double-tap Ctrl+C confirmation before exiting the fleet CLI.
- [fleet-cli][fleet-console] Mission Control now checks npm for the latest version on the user's channel and shows an update-available notice on the welcome screen.
- [fleet-cli][fleet-console] Add `fleet update` to upgrade global `fleet-cli` and `fleet-wiki-ui` together, or print the install command when the install scope cannot be confirmed.

### Changed
- [core-agent] Carrier Status now opens as a Mission Control panel while keeping active Agent CLI input pass-through.
- [fleet-cli] The Mission Control idle screen now shows a Fleet-branded welcome with banner, carrier/wiki/queue readout, and a `local`, `canary`, or `stable` version line.
- [fleet-cli] Rename CLI launch/profile terminology to Agent CLI, including the `agent-cli` path and `FLEET_AGENT_CLI` selector.
- [fleet-admiral] The HUD label is now a compile-time constant tied to the single Fleet Action Protocol. Protocol switching is removed.
- [core-agent] fleet CLI now rejects unknown subcommands and options with an error on stderr and exits with status 1.
- [fleet-admiral] Extract Admiral prompt and Fleet tool policy into `@dotobokuri/fleet-admiral`. The fleet CLI now depends on it.
- [core-agent] Add `createExecutorSessionManager(deps)` and `Executor*` session types. The former `createDedicatedMcpSession` helper moves to the generic MCP server package.
- [fleet-carriers] Reorganize `fleet-carriers` internals into `personas/`, `store/`, `dispatch/`, `stream/`, and `jobs/`.
- [fleet-cli] Unify the Mission Control welcome banner with the `fleet --help` ASCII banner so both share one Fleet wordmark.
- [fleet-wiki][fleet-console] The Wiki Server panel now reuses a healthy background daemon, opens the browser on Enter, stops the daemon with `S`, and matches the `fleet wiki` default port.

### Fixed
- [core-agent] Fix executor pool isolation for busy sessions, stale pooled clients, and MCP tool signature drift.
- [fleet-wiki][fleet-console] Fix the Wiki Server panel failing silently when a previous daemon held the lock, mis-reporting running daemons as stopped, and swallowing permission errors on shutdown.

### Removed
- [fleet-carriers] Remove unused carrier runtime, TUI primitive, and agent model helper APIs.
- [core-agent] Remove carrier session persistence. Session reuse is now in-memory executor pool state only.
- [fleet-cli] Remove the top-level `-rsp` / `--replace-system-prompt` flag. Toggle it from Mission Control options, `FLEET_REPLACE_SYSTEM_PROMPT`, or a saved preset.
- [fleet-cli] Remove the top-level `-n` / `--native` and `-em` / `--enable-metaphor` flags. Toggle them from Mission Control options, `FLEET_NATIVE` / `FLEET_ENABLE_METAPHOR`, or a saved preset.

### Breaking Changes
- [core-agent] Remove `@dotobokuri/fleet-tui/input` and `@dotobokuri/fleet-tui/pty`. Use `@dotobokuri/fleet-tui/components` and `@dotobokuri/fleet-tui/layout` instead.
- [core-agent] Remove the in-tree Grand Fleet policy modules. This code was already unreferenced by the fleet CLI runtime.

## [0.22.1] - 2026-05-24

Release v0.22.1

## [0.22.0] - 2026-05-24

Release v0.22.0

## [0.22.1] - 2026-05-24

Release v0.22.1

## [0.22.0] - 2026-05-24

### Added
- [fleet-infra] Add `@dotobokuri/fleet-infra` as the host-agnostic package for auth, data-dir, job, log, and settings services.
- [fleet-carriers] Add a per-carrier builtin external MCP allowlist. Tempest now exposes the grep.app code search MCP.
- [core-agent] Add auth login, list, and logout commands with migrated auth storage and Claude-family alternate backend support.
- [core-agent] Add `--model` to forward a model name to the selected dedicated CLI, and reorganize `--help` into Fleet Agent and underlying CLI option groups.
- [fleet-console] The command palette can now be toggled with Cmd+K (or Ctrl+K).
- [fleet-console] The command palette now locks page scroll while open and restores it on close.
- [fleet-console] Keyboard focus is now trapped in the command palette while open, and restored on close.
- [fleet-console] Hovering a search result now synchronizes the active selection.
- [fleet-console] Search matches in result titles are now visually highlighted.
- [fleet-console] Search results now display body match excerpts with markers stripped.
- [fleet-console] Command palette results are now grouped under section headers for recent and matched entries.

### Changed
- [fleet-console] Inline mermaid diagrams now scale to fit as a miniature overview. The lightbox still pans and zooms at full size.
- [fleet-console] Remove raw relevance scores from command palette search results.
- [fleet-carriers] Split Fleet internal MCP access into independent `fleet-carriers` and `fleet-wiki` servers with isolated tokens.
- [fleet-carriers] carrier_jobs full responses for auto-promoted Task Force jobs now return per-backend results keyed by CLI type.
- [fleet-carriers] Finish moving carrier runtime, dispatch, jobs, store, and Task Force to `@dotobokuri/fleet-carriers`.

### Fixed
- [core-agent] Anchor CJK IME preedit to the dedicated CLI input cursor, and add `--disable-cursor-sync` for terminals that need to opt out.

### Breaking Changes
- [core-agent][core-unified-agent][fleet-infra][fleet-admiral][fleet-carriers][fleet-wiki][fleet-console][fleet-cli] Remove the standalone Fleet Admiral and Fleet Admiralty workspace packages. Fleet Agent then owned the integrated policy modules.
- [fleet-infra] Remove obsolete root infrastructure re-exports. Import infrastructure APIs from `@dotobokuri/fleet-infra`.
- [fleet-carriers] Remove the carrier_taskforce tool. carrier_dispatch now auto-promotes carriers with configured Task Force to multi-backend execution.
- [fleet-carriers][core-agent] Remove the sortie toggle: individual carriers can no longer be taken offline, including the 'd' key in the carrier status overlay.
- [core-agent] Fleet-world tone overlay is now disabled by default. `--disable-metaphor` is replaced by `--enable-metaphor`.
- [core-unified-agent] Remove Gemini CLI provider support. Users and API consumers must migrate to other supported CLI backends.

## [0.21.0] - 2026-05-20

### Added
- [core-agent] Add `--replace-system-prompt` (`-rsp`) to override instead of append the system prompt when launching the Claude dedicated CLI.
- [fleet-cli] Add Fleet Wiki tools to dedicated CLI MCP sessions.
- [fleet-admiral][fleet-cli] Dedicated CLI launches now inject Fleet Admiral prompts, Fleet MCP access, and native permission bypass flags for Claude and Codex.
- [fleet-wiki] Add `wiki_patch_edit` for approval-gated in-place edits to pending wiki patches.
- [fleet-cli] Absorb Job Bar into fleet-agent, including a dynamic job status section and an active-only frame ticker.
- [fleet-wiki] Wiki approve now guards against stale bases using content hash and version checks.
- [fleet-wiki] Automatically accumulate and deduplicate `rawSourceRefs` so provenance is preserved across entry updates.
- [fleet-wiki] Enforce POSIX target validation and `realpath`-based approval locks to prevent path traversal and symlink alias attacks.
- [fleet-wiki] Improve `wiki_compile_source` update provenance and related entry tracking for batch operations.
- [fleet-wiki] Wiki tool prompts, schemas, and guidelines are now in English.

### Fixed
- [fleet-carriers] Concurrent dispatches from the same carrier no longer collapse into one Job Bar line.
- [fleet-wiki] Patch hash now covers the entire `patch.md`, so `summary` frontmatter changes show in `changed_fields`, `patch_hash`, and `base_patch_hash`.
- [fleet-wiki] Concurrent `wiki_patch_edit`, `approve`, and `reject` on the same patch no longer race.
- [fleet-wiki] Stale-base detection now uses `lastEditHash` as the written patch hash, so interleaved edits are detected consistently.
- [fleet-console] Large Mermaid diagrams are no longer clipped by the document container width.
- [fleet-cli] Opening an agent session that never receives a prompt no longer writes a session file, so the session selector no longer fills with "(no messages)" entries.
- [fleet-cli] Session commits now ignore stale updates from other sessions.
- [core-agent] Agent sessions now handle fatal tool-call errors in order so a failed call cannot stall the rest of the queue.
- [fleet-cli] Grand Fleet now re-registers with Admiralty when the bound session changes or the client reconnects after a dropped socket.
- [fleet-cli] Fix type-checking in status overlay tests.
- [core-agent] `runtime.shutdown()` now disconnects the executor pool so sessions do not leak.

### Changed
- [core-agent] The carrier strip stays visible. Job Bar detail now auto-shows only when at least one carrier job is active.
- [fleet-carriers] Redesign the expanded Job Bar into a carrier header with independent dispatch sub-lines.
- [fleet-carriers] Allow parallel `carrier_dispatch` on the same carrier. Concurrent requests are no longer rejected as "carrier busy".
- [fleet-carriers] Deprecate the `squadronEnabled` key in `fleet-store`. The field is now ignored at runtime.
- [fleet-console] Fleet Wiki Web now runs as a single per-user daemon that can open multiple registered workspaces with workspace-scoped URLs.
- [fleet-console] The `fleet-wiki` CLI is now worktree-aware and runs the worktree-local distribution when inside a git worktree.
- [fleet-console] Move the Table of Contents to a sticky rail card. It hides when empty and hoists above content on mobile.
- [fleet-console] Click a Mermaid diagram to open a lightbox with zoom (25-400%), drag-to-pan, mouse wheel and keyboard shortcuts, and auto-fit on open.
- [fleet-cli] Prompt templates are now invoked with `/prompt:{name}`, matching `/skill:{name}`.
- [fleet-admiral][core-agent] Extract Fleet MCP server internals into `@dotobokuri/core-mcp-server` with 1MiB body caps and 5m timeouts. See `MIGRATION.md`.
- [core-agent] Session and executor engines now validate origin tokens during state changes so updates cannot apply to the wrong session.
- [fleet-cli] Grand Fleet registration now guards in-flight session identifiers instead of using synthetic IDs.
- [fleet-cli] Grand Fleet registration now tracks an explicit status field.

### Removed
- [fleet-cli] Remove unused legacy panel hint constants.
- [fleet-cli] Remove the unused `visibleRunIdByCli` payload from status sources and the `_streams` parameter from status updates.
- [fleet-carriers] Remove squadron UI: the `[SQ]` badge, `->SQ` filtering, `S` toggle special handling, and Sortie-Squadron mutual exclusion.
- [fleet-cli] Remove Gemini and Cursor Agent from dedicated CLI support.
- [fleet-cli] Remove the 'metaphor' domain (worldview, operation naming, directive refinement) and the 'request_directive' tool.
- [fleet-console] Remove the Constellation (backlinks) panel and Outgoing references, along with the backlink indexer.
- [core-agent] Remove service status UI and refresh logic.

## [0.20.0] - 2026-05-16

### Added
- [fleet-carriers] Add `@dotobokuri/fleet-carriers` as the default carrier persona catalog and self-registration package.
- [fleet-carriers] Add carrier metadata-based executor MCP tool scoping, while keeping tool-centric registration.
- [core-unified-agent] Add 1M-context models to the Cursor catalog, with combined effort and reasoning parameters.

### Changed
- [fleet-carriers] Allow parallel `carrier_dispatch` on the same carrier. Concurrent requests are no longer rejected as "carrier busy".
- [fleet-carriers] Deprecate the `squadronEnabled` key in `fleet-store`. The field is now ignored at runtime.
- [fleet-carriers] Carrier prior-job access now requires explicit persona `carrier_jobs` and `<prior_jobs?>` declarations. `CarrierMetadata.commonRequestBlocks` is removed.
- [fleet-carriers] Move `PRIOR_JOBS_REQUEST_BLOCK` from fleet-admiral into fleet-carriers.
- [fleet-wiki] Five read-only wiki tools (`wiki_briefing`, `wiki_orient`, `wiki_query`, `wiki_read`, `wiki_resolve`) are now registered globally, so all carriers get the wiki by default.
- [fleet-cli] Enforce `canary` as the only allowed PR base. Non-canary PRs, including from forks, are auto-closed with guidance.
- [fleet-cli] Auto fast-forward `canary` to match `main` after each push to `main`.
- [fleet-cli] Remove the `fleet-dev` binary. Use `pnpm dev` for CWD-routed development launches.
- [fleet-wiki] Wiki tool rendering now matches carrier tools, with a transparent TUI background.

### Fixed
- [fleet-wiki] Carrier executor MCP tool whitelist no longer depends on wiki module load order, so fleet-admiral no longer throws when fleet-wiki is not imported.
- [fleet-cli] Fix missing frontmatter on the pr-creates skill that prevented it from loading.

### Removed
- [fleet-carriers] Remove squadron UI: the `[SQ]` badge, `->SQ` filtering, `S` toggle special handling, and Sortie-Squadron mutual exclusion.
- [fleet-cli] Remove the `/scoped-models` slash command and related keybindings (`Ctrl+S`, `Ctrl+A`, `Ctrl+X`, `Alt+Up/Down`) for customizing model cycling scope.

## [0.19.0] - 2026-05-13

Release v0.19.0

## [0.18.5] - 2026-05-12

### Fixed
- [fleet-console] Remove the unused `canvas` dependency so `pnpm install` no longer fails on platforms without prebuilt binaries (for example Windows arm64 + Node 25).

## [0.18.4] - 2026-05-12

### Fixed
- [core-unified-agent] Codex legacy app-server exits are now classified as graceful, intentional, or abnormal, so false turn-completion crashes are suppressed.

## [0.18.3] - 2026-05-12

Release v0.18.3

## [0.18.2] - 2026-05-12

### Added
- [core-unified-agent] Add dual-transport support for Codex with `CODEX_USE_ACP`, enabling the npx bridge (`codex-acp`) and legacy app-server connections.

### Changed
- [fleet-carriers] Allow parallel `carrier_dispatch` on the same carrier. Concurrent requests are no longer rejected as "carrier busy".
- [fleet-carriers] Deprecate the `squadronEnabled` key in `fleet-store`. The field is now ignored at runtime.
- [core-unified-agent] Default Codex transport reverts to the legacy app-server path pending a Windows fix for the ACP npx bridge.
