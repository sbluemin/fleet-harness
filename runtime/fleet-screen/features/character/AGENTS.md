# Character

Every Mongle, Quaker and Admiral is drawn from here: chat, sidebar, phone, desktop and The World. A character on one surface **is** the character on the others, so change it at this source and let every surface change together, including breaking changes. Do not keep a copy, compatibility adapter or pinned version for one surface.

| Directory | Owns |
|---|---|
| `look/` | Bodies, coats, colors, hats and capes. `surface-values.ts` lists, side by side, the values the small avatar and the walking body deliberately do not share |
| `motion/` | Poses, expressions, and which one takes precedence |
| `props/` | Every outfit and how it is worn. How one is earned stays with the game in `features/the-world/client/props/unlocks/`, one rule per outfit |
| `portrait/` | The small avatar: chat, sidebar, phone |
| `actor/` | The walking 3D body: The World and the desktop |

- A character receives who it is, what it is doing and what it wears. It never reads a server, a store or a map. `features/admiral/shared/admiral-actor.ts` turns server state into that input.
- The stage decides where and when: terrain, routes, seats, weather and distances belong to `features/the-world`, the desktop work area to `features/companion`. The stage passes what it observed; the choice of gesture and expression is made here.
- Marks that say who someone is look the same everywhere: the Admiral's hat, the Quakers' caps and insignia, the Commodore's gold star (`look/insignia-glsl.ts`). Never give one surface its own version.
- When a look or motion changes, check both the small avatar and the walking body, the latter in The World and on the desktop.
- `look/actor-glsl.ts` compiles one program per body kind (`ACTOR_KIND`) and guards its loops with `uLoopZero`, because a single program took too long to link on Windows (ANGLE). Keep that split.
