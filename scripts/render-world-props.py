"""Blender 5.x: blender -b --factory-startup --python-exit-code 1 -P scripts/render-world-props.py -- DIR [--slot stem=back ...].

Write transparent 256px WebP siblings for a set's GLBs. Default view is head.
Material kinds and shade packed by pack-world-prop.py (COLOR_0 alpha) become Cycles materials.
Specify overrides by filename stem, or pass --default-slot for a single-slot folder.
"""
import argparse
import json
import sys
from math import cos, radians, sin
from pathlib import Path

import bpy
import numpy as np
from mathutils import Vector

# Azimuth/elevation in degrees. World +Z faces Blender -Y after glTF import.
VIEWS = {
    "head": (24, 20), "face": (12, 7), "neck": (15, 15), "back": (153, 16),
    "hand": (32, 15), "buddy": (25, 12), "halo": (18, 34), "trail": (48, 38),
}

# The order matches PROP_MATERIALS in prop-finish.ts. Values are Principled inputs, "bump" is
# (noise scale, stretch along up, distance).
KINDS = (
    {"Roughness": .7},
    {"Metallic": 1, "Roughness": .16},
    {"Metallic": 1, "Roughness": .4, "bump": (60, 8, .002)},
    {"Roughness": .04, "Coat Weight": 1, "Coat Roughness": .02},
    {"Roughness": .05, "Coat Weight": 1, "Coat Roughness": .02, "Specular IOR Level": .9},
    {"Roughness": .9, "Sheen Weight": .35, "weave": (54, .003)},
    {"Roughness": .95, "Sheen Weight": .4, "knit": (21, .012)},
    {"Roughness": 1, "Sheen Weight": .6, "bump": (60, .2, .012)},
    {"Roughness": .45, "bump": (36, .14, .004)},
    {"Roughness": .38, "bump": (70, 1, .003)},
    {"Roughness": .12, "Coat Weight": .8, "Coat Roughness": .05},
    {"Roughness": .5, "Subsurface Weight": .15, "bump": (30, 1, .002)},
    {"Roughness": .85, "bump": (40, 1, .008)},
    {"Roughness": .2, "Coat Weight": 1, "Coat Roughness": .08, "Thin Film Thickness": 420},
    {"Roughness": .14, "Coat Weight": .6, "Subsurface Weight": .25},
    {"Roughness": 1, "glow": 1},
)


def math_node(tree, operation, a, b=None):
    node = tree.nodes.new("ShaderNodeMath")
    node.operation = operation
    for socket, value in zip(node.inputs, (a, b)):
        if value is None:
            continue
        if isinstance(value, (int, float)):
            socket.default_value = value
        else:
            tree.links.new(value, socket)
    return node.outputs[0]


def surface(kind, name):
    """One Cycles material. Generated detail stays in model space, as in the runtime shader."""
    look = dict(KINDS[kind])
    material = bpy.data.materials.new(f"Kind {kind}")
    if not material.node_tree:
        material.use_nodes = True
    tree = material.node_tree
    shader = next(n for n in tree.nodes if n.type == "BSDF_PRINCIPLED")
    paint = tree.nodes.new("ShaderNodeVertexColor")
    paint.layer_name = name
    shade = math_node(tree, "SUBTRACT", math_node(tree, "MULTIPLY", paint.outputs["Alpha"], 16), kind)
    shade = math_node(tree, "ADD", math_node(tree, "MULTIPLY", shade, .55), .45)
    color = tree.nodes.new("ShaderNodeVectorMath")
    color.operation = "SCALE"
    tree.links.new(paint.outputs["Color"], color.inputs[0])
    tree.links.new(shade, color.inputs["Scale"])
    tree.links.new(color.outputs[0], shader.inputs["Base Color"])
    if look.pop("glow", 0):
        tree.links.new(paint.outputs["Color"], shader.inputs["Emission Color"])
        shader.inputs["Emission Strength"].default_value = .75
    height = distance = None
    space = tree.nodes.new("ShaderNodeTexCoord").outputs["Object"]
    if "bump" in look:
        scale, stretch, distance = look.pop("bump")
        mapping = tree.nodes.new("ShaderNodeMapping")
        mapping.inputs["Scale"].default_value = (scale, scale, scale * stretch)
        tree.links.new(space, mapping.inputs["Vector"])
        noise = tree.nodes.new("ShaderNodeTexNoise")
        noise.inputs["Scale"].default_value = 1
        tree.links.new(mapping.outputs[0], noise.inputs["Vector"])
        height = noise.outputs[0]
    for pattern in ("weave", "knit"):
        if pattern not in look:
            continue
        rate, distance = look.pop(pattern)
        split = tree.nodes.new("ShaderNodeSeparateXYZ")
        tree.links.new(space, split.inputs[0])
        turn = math_node(tree, "MULTIPLY", split.outputs[0], rate * 3.14159)
        rise = math_node(tree, "MULTIPLY", split.outputs[2], rate * 3.14159)
        if pattern == "knit":
            rise = math_node(tree, "ADD", rise, math_node(tree, "MULTIPLY", math_node(tree, "ABSOLUTE", math_node(tree, "SINE", turn)), 1.6))
        height = math_node(tree, "MULTIPLY", math_node(tree, "ABSOLUTE", math_node(tree, "SINE", turn)),
                           math_node(tree, "ABSOLUTE", math_node(tree, "SINE", rise)))
    if height:
        bump = tree.nodes.new("ShaderNodeBump")
        bump.inputs["Strength"].default_value = .8
        bump.inputs["Distance"].default_value = distance
        tree.links.new(height, bump.inputs["Height"])
        tree.links.new(bump.outputs[0], shader.inputs["Normal"])
    for socket, value in look.items():
        shader.inputs[socket].default_value = value
    return material


def packed_colors(path):
    """COLOR_0 for every face corner as pack-world-prop.py stored it, or None for an older model."""
    data = path.read_bytes()
    size = int.from_bytes(data[12:16], "little")
    gltf = json.loads(data[20:20 + size])
    parts = [part for mesh in gltf["meshes"] for part in mesh["primitives"]]
    if len(parts) != 1 or "COLOR_0" not in parts[0]["attributes"] or "indices" not in parts[0]:
        return None

    def read(index):
        accessor = gltf["accessors"][index]
        view = gltf["bufferViews"][accessor["bufferView"]]
        kind = {5121: "u1", 5123: "<u2", 5125: "<u4", 5126: "<f4"}[accessor["componentType"]]
        width = {"SCALAR": 1, "VEC3": 3, "VEC4": 4}[accessor["type"]]
        start = 28 + size + view.get("byteOffset", 0) + accessor.get("byteOffset", 0)
        step = view.get("byteStride", width * np.dtype(kind).itemsize)
        return np.ndarray((accessor["count"], width), kind, data, start, (step, np.dtype(kind).itemsize))

    colors = read(parts[0]["attributes"]["COLOR_0"])
    if colors.dtype.kind == "u":
        colors = colors / np.iinfo(colors.dtype).max
    # The highest packed code is (15 + .98) / 16. Opaque alpha means no material data.
    if colors.shape[1] != 4 or colors[:, 3].max() > .9995:
        return None
    return colors[read(parts[0]["indices"])[:, 0]].astype("f4")


def restore_kinds(obj, colors):
    """Split a packed mesh into Cycles materials. Blender imports COLOR_0 with 8 bits, too few for the kind and shade."""
    mesh = obj.data
    if len(mesh.loops) != len(colors):
        raise RuntimeError(f"{obj.name}: {len(mesh.loops)} corners imported, {len(colors)} stored")
    attribute = mesh.color_attributes.new("Packed", "FLOAT_COLOR", "CORNER")
    attribute.data.foreach_set("color", colors.ravel())
    name = attribute.name
    slots = {}
    found = []
    for face in mesh.polygons:
        kind = int(colors[face.loop_indices[0]][3] * 16 + .0005)
        found.append(slots.setdefault(kind, len(slots)))
    mesh.materials.clear()
    for kind in slots:
        mesh.materials.append(surface(kind, name))
    for face, slot in zip(mesh.polygons, found):
        face.material_index = slot


def reflections(world):
    """Metal and glass need something to reflect. Hidden behind the transparent film."""
    tree = world.node_tree
    background = next(n for n in tree.nodes if n.type == "BACKGROUND")
    split = tree.nodes.new("ShaderNodeSeparateXYZ")
    tree.links.new(tree.nodes.new("ShaderNodeTexCoord").outputs["Generated"], split.inputs[0])
    ramp = tree.nodes.new("ShaderNodeValToRGB")
    tree.links.new(math_node(tree, "ADD", math_node(tree, "MULTIPLY", split.outputs[2], .5), .5), ramp.inputs[0])
    stops = ((0, (.13, .11, .11)), (.46, (.2, .17, .16)), (.53, (.85, .78, .68)), (.62, (.36, .43, .55)), (1, (.5, .62, .82)))
    while len(ramp.color_ramp.elements) < len(stops):
        ramp.color_ramp.elements.new(.5)
    for element, (at, color) in zip(ramp.color_ramp.elements, stops):
        element.position = at
        element.color = (*color, 1)
    tree.links.new(ramp.outputs[0], background.inputs["Color"])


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

    colors = packed_colors(path)
    if colors is not None:
        restore_kinds(next(o for o in scene.objects if o.type == "MESH"), colors)
        scene.cycles.samples = 64
        if not scene.world.node_tree:
            scene.world.use_nodes = True
        reflections(scene.world)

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
