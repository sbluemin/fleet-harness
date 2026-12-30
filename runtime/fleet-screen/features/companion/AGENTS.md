# Admiral Companion

A Desktop Companion **is** a character from The World. Use [the shared character implementation and its ownership rule](../character/AGENTS.md) directly. The companion follows the same changes, including breaking changes; fix the shared Admiral at its source rather than giving the desktop a lookalike or an independent animation policy.

The desktop hosts the floating Admiral. The browser page and the desktop window share one Console chat and Flow. Keep placement, native events and window controls in the host adapter. Conversation selection, navigation and feature screens belong to the shared screen. `stepAdmiralTalk` in `fleet-protocol/features/admiral/shared/admiral-talk.ts` owns talk transitions. Every way into Flow goes through `command-board-store.ts`, with the active screen bound via `bindFlowWindow`.

A person can also take Commodores out of the sidebar. Each one stands on the same stage as the Admiral with `companion-commodore-source.ts` in place of the Admiral's source, and shares one socket per server. Unlike the Admiral they stay out whatever the Console window or The World shows. There is one quick input: main lends it to whoever was pressed, and with the Console open a press goes to the conversation there. Do not give them Admiral-only controls such as planning or delegation.

The desktop character follows the Console chosen at startup, or the home server when none was chosen. Its badges also collect what waits on the other connected servers, labeled with their names. The chat and its notices follow the active server. Avatar softness stays a home-server display setting.

While the person plans an operation, the planning deck (`features/admiral/client/deck`) stands where the Admiral stands and the Commodores it calls stand on it. The Console, the desktop, The World and the phone chat all render that one component. The deck draws the Admiral too, so its host sets `onDeck` on this overlay: the body goes down, the news keeps coming. Folding never closes the plan, which lives on the server; what is left beside the Admiral is `AdmiralBerth`. Only the person launches.

This surface owns staging: paths within the work area, the camera, pointer hit testing and chat anchors, and when to render or sleep. Supply those observations to the shared character code; do not infer a second identity, pose, or expression here. The Admiral moves only when a person drags it, when it strolls by itself, or when it steps off something the host asked it not to cover. Native window management and network transport stay with the host.
