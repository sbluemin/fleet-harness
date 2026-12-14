# Mongle avatar sources

Edit the renderer here, not in the generated files. `appearance.mts` owns the palettes, numeric codes, camera and timing. `vertex.mts` computes the pose and transitions once per triangle vertex. `fragment.mts` contains the SDF, face, clothing, props, material and lighting. The existing avatar contract still owns preset identities and the default fuzz value. The World and Companion keep their own staging and character rig; the exported SDF strings and palettes retain their existing paths.

After installing the workspace dependencies, run from the root:

```sh
pnpm --dir runtime/fleet-core exec node --import tsx ../../scripts/sync-mongle.mts
pnpm --dir runtime/fleet-core exec node --import tsx ../../scripts/sync-mongle.mts --check
```

The command uses the workspace's existing TypeScript loader to read the preset module. It does not run the Console. Commit both sources and generated assets. CI checks for missing or stale files without writing them. Each host builds from its own checkout subtree:

- Web and Desktop: the existing `@fleet-console/ui/mongle-3d-glsl` module. No raw asset loader is needed.
- Android: `app/src/main/assets/mongle/` contains `spec.json`, the GLES 3 vertex shader and the fragment body. Supply `#version 300 es` and `#define IS_QUAKER 0` or `1` before the fragment body.
- iOS: `FleetNative/Resources/Mongle/` contains the same `spec.json` and a Metal source wrapper compiled with the `IS_QUAKER` macro. Neither mobile build runs a generator or reads the web tree.

Keep shader math in the GLSL/Metal common subset. A change to shader inputs also needs a check of the Swift uniform buffer layout, GLES locations, and both variants on actual rendering surfaces. Compare the same preset, tone override, role, theme, time, previous/current state and activity, and transition fraction. Metal's top-left pixel origin is converted before evaluating the fur noise; the native transparent surfaces premultiply the shader's straight RGB when blending.
