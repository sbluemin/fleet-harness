# The World

The characters come from [`features/character`](../character/AGENTS.md), which the desktop, chat and phone share. Change how a character looks, moves or chooses a gesture there, never here.

This feature owns the stage: terrain, routes, flight paths, seats, weather, other scene actors and world effects. Pass what the scene observes to the shared character; do not infer a second identity, pose or expression here. A shared character decision must not require loading the world map.
