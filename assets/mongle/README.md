# Mongle avatar sources

Edit the renderer here, not in the generated files. `appearance.mts` owns the palettes, numeric codes, camera and timing. `vertex.mts` computes the pose and transitions once per triangle vertex. `fragment.mts` contains the SDF, face, clothing, props, material and lighting. The existing avatar contract still owns preset identities and the default fuzz value. The World and Companion keep their own staging and character rig; the exported SDF strings and palettes retain their existing paths.

After installing the workspace dependencies, run from the root:

```sh
pnpm --dir runtime/fleet-core exec node --import tsx ../../scripts/sync-mongle.mts
pnpm --dir runtime/fleet-core exec node --import tsx ../../scripts/sync-mongle.mts --check
```

Commit the sources and generated `@fleet-console/ui/mongle-3d-glsl` module together. Web and Desktop use this module. CI checks for missing or stale files without writing them.

When checking both shader variants, compare the same preset, tone override, role, theme, time, previous/current state and activity, and transition fraction.
