# Desktop Companion

Use [The World's character implementation and ownership rule](../the-world/AGENTS.md) directly. The companion follows the same changes, including breaking changes; fix a shared character at its source rather than giving the desktop a lookalike or an independent animation policy.

This surface owns desktop staging: paths within the work area, the camera, pointer hit testing and chat anchors, and when to render or sleep. Supply those observations to the shared character code; do not infer a second identity, pose, or expression here. Native window management and network transport stay with the host.
