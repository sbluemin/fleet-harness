"""Blender 5.x: blender -b --factory-startup --python-exit-code 1 -P scripts/render-world-props.py -- DIR [--slot stem=back ...].

Write transparent 256px WebP siblings for a set's GLBs. Default view is head.
Specify overrides by filename stem, or pass --default-slot for a single-slot folder.
"""
import argparse
import sys
from math import cos, radians, sin
from pathlib import Path

import bpy
from mathutils import Vector

# Azimuth/elevation in degrees. World +Z faces Blender -Y after glTF import.
VIEWS = {
    "head": (24, 20), "face": (12, 7), "neck": (15, 15), "back": (153, 16),
    "hand": (32, 15), "buddy": (25, 12), "halo": (18, 34), "trail": (48, 38),
}


def render(path, slot):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    if "FINISHED" not in bpy.ops.import_scene.gltf(filepath=str(path)):
        raise RuntimeError(f"Import failed for {path}")
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    scene.cycles.samples = 24
    scene.cycles.use_denoising = True
    scene.render.resolution_x = scene.render.resolution_y = 256
    scene.render.resolution_percentage = 100
    scene.render.film_transparent = True
    scene.render.image_settings.file_format = "WEBP"
    scene.render.image_settings.color_mode = "RGBA"
    scene.render.image_settings.quality = 95
    scene.render.filepath = str(path.with_suffix(".webp"))
    scene.view_settings.view_transform = "Standard"
    scene.view_settings.look = "None"
    scene.world = bpy.data.worlds.new("Studio")
    scene.world.color = (0.29, 0.3, 0.34)

    az, el = map(radians, VIEWS[slot])
    eye = Vector((sin(az)*cos(el), -cos(az)*cos(el), sin(el)))
    rotation = (-eye).to_track_quat("-Z", "Y")
    inverse = rotation.inverted()
    points = []
    deps = bpy.context.evaluated_depsgraph_get()
    for obj in scene.objects:
        if obj.type == "LIGHT":
            obj.hide_render = True
        if obj.type == "MESH" and not obj.hide_render:
            mesh = obj.evaluated_get(deps)
            transform = inverse.to_matrix().to_4x4() @ mesh.matrix_world
            points.extend(transform @ v.co for v in mesh.data.vertices)
    if not points:
        raise ValueError(f"No mesh in {path}")
    low, high = [Vector([fn(axis) for axis in zip(*points)]) for fn in (min, max)]
    center = rotation @ ((high + low) / 2)
    span = high - low
    size = max(span.x, span.y)
    if size <= 0:
        raise ValueError(f"Empty projection for {path}")

    def place(data, offset):
        obj = bpy.data.objects.new(data.name, data)
        scene.collection.objects.link(obj)
        obj.location = center + rotation @ Vector(offset)
        obj.rotation_euler = (center - obj.location).to_track_quat("-Z", "Y").to_euler()
        return obj

    camera = bpy.data.cameras.new("Portrait")
    camera.type = "ORTHO"
    camera.ortho_scale = size / 0.84
    camera.clip_start = size / 1000
    camera.clip_end = 8 * size + 2 * span.z
    scene.camera = place(camera, (0, 0, 4 * size + span.z))
    for name, offset, radius, power, color in (
        ("Key", (-1.7, 2.4, 2.5), 2.8, 125, (1, .91, .79)),
        ("Fill", (2, .2, 1.5), 2.4, 52, (.72, .86, 1)),
        ("Rim", (1, 2, -1.8), 1.8, 145, (1, .93, .81)),
    ):
        light = bpy.data.lights.new(name, "AREA")
        light.shape = "DISK"
        light.size = radius * size
        light.energy = 0.6 * power * size * size
        light.color = color
        place(light, Vector(offset) * size)
    if "FINISHED" not in bpy.ops.render.render(write_still=True):
        raise RuntimeError(f"Render failed for {path}")


if __name__ == "__main__":
    if not bpy.app.background:
        raise RuntimeError("Run in a disposable background Blender process")
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("folder", type=Path)
    parser.add_argument("--default-slot", choices=VIEWS, default="head")
    parser.add_argument("--slot", nargs="+", default=[], metavar="stem=slot")
    args = parser.parse_args(sys.argv[sys.argv.index("--") + 1:])
    files = sorted(args.folder.resolve().glob("*.glb"))
    if not files:
        parser.error("No .glb files")
    slots = dict(pair.split("=", 1) for pair in args.slot)
    if slots.keys() - {p.stem for p in files} or set(slots.values()) - VIEWS.keys():
        parser.error("Unknown filename stem or slot")
    for model in files:
        render(model, slots.get(model.stem, args.default_slot))
