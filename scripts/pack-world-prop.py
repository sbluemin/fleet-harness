"""Blender 5.x: blender -b model.blend --python-exit-code 1 -P scripts/pack-world-prop.py -- OUT.glb [--slot trail] [--challenge] [--objects A B]

Pack a modeled accessory for The World: one mesh, vertex colors, material kinds and baked shade.

Name each Blender material KIND or KIND.anything ("metal.gold", "cloth.navy", "fur"). Its Principled Base
Color (or Viewport Display color without nodes) is the paint. A color attribute named "Paint" multiplies it.
Kinds: matte metal brushed glass gem cloth knit fur wood leather glaze leaf stone pearl ice glow.
Order and shading live in PROP_MATERIALS in the-world/client/props/prop-finish.ts.

COLOR_0 alpha stores (kind + .02 + .96 * shade) / 16. It is data, not opacity. The GLB stays opaque,
uncompressed and texture-free, because the runtime has no Draco, Meshopt or KTX2 decoder.
"""
import argparse
import json
import math
import sys
from pathlib import Path

import bmesh
import bpy
from mathutils import Vector
from mathutils.bvhtree import BVHTree

KINDS = ("matte", "metal", "brushed", "glass", "gem", "cloth", "knit", "fur",
         "wood", "leather", "glaze", "leaf", "stone", "pearl", "ice", "glow")
RAYS = 48


def limits(slot, challenge):
    # The trail draws up to six copies at once.
    if slot == "trail":
        return (2000, 80) if challenge else (1000, 40)
    return (9000, 300) if challenge else (4000, 160)


def paint_of(material):
    if material.node_tree:
        for node in material.node_tree.nodes:
            if node.type == "BSDF_PRINCIPLED":
                return node.inputs["Base Color"].default_value[:3]
    return material.diffuse_color[:3]


def kind_of(material):
    name = material.name.split(".")[0].lower() if material else ""
    if name not in KINDS:
        raise ValueError(f"Material {material.name if material else '(none)'!r} must start with one of: {' '.join(KINDS)}")
    return KINDS.index(name)


def shade_at(tree, point, normal, reach, spin):
    tangent = normal.orthogonal().normalized()
    side = normal.cross(tangent)
    start = point + normal * reach * .012
    lost = 0.
    for i in range(RAYS):
        # Cosine-weighted golden spiral. The offset per vertex turns banding into fine noise.
        u = (i + .5) / RAYS
        a = i * 2.399963 + spin
        r = math.sqrt(u)
        ray = (tangent * (r * math.cos(a)) + side * (r * math.sin(a)) + normal * math.sqrt(1 - u)).normalized()
        distance = tree.ray_cast(start, ray, reach)[3]
        if distance is not None:
            lost += 1 - (distance / reach) ** .7
    return max(0., 1 - lost / RAYS)


def gather(names):
    deps = bpy.context.evaluated_depsgraph_get()
    chosen = [bpy.data.objects[n] for n in names] if names else [
        o for o in bpy.context.scene.objects if o.type in {"MESH", "CURVE", "SURFACE", "FONT"} and not o.hide_render]
    parts = []
    for obj in chosen:
        mesh = bpy.data.meshes.new_from_object(obj.evaluated_get(deps), preserve_all_data_layers=True, depsgraph=deps)
        mesh.transform(obj.matrix_world)
        if obj.matrix_world.determinant() < 0:
            mesh.flip_normals()
        bm = bmesh.new()
        bm.from_mesh(mesh)
        bmesh.ops.triangulate(bm, faces=bm.faces)
        bm.to_mesh(mesh)
        bm.free()
        parts.append((obj, mesh))
    if not parts:
        raise ValueError("Nothing to pack")
    return parts


def pack(names):
    points, faces, colors, normals = [], [], [], []
    counts = {}
    for obj, mesh in gather(names):
        paint = mesh.color_attributes.get("Paint")
        base = len(points)
        points.extend(v.co.copy() for v in mesh.vertices)
        slots = [(kind_of(m), paint_of(m)) for m in mesh.materials]
        if not slots:
            raise ValueError(f"{obj.name} has no material")
        for face in mesh.polygons:
            kind, tone = slots[min(face.material_index, len(slots) - 1)]
            counts[KINDS[kind]] = counts.get(KINDS[kind], 0) + 1
            faces.append([base + i for i in face.vertices])
            for loop in face.loop_indices:
                extra = (1, 1, 1)
                if paint:
                    extra = paint.data[loop if paint.domain == "CORNER" else mesh.loops[loop].vertex_index].color[:3]
                normals.append(mesh.corner_normals[loop].vector.copy())
                colors.append(([a * b for a, b in zip(tone, extra)], kind))
    tree = BVHTree.FromPolygons(points, faces)
    low, high = [Vector([fn(axis) for axis in zip(*points)]) for fn in (min, max)]
    reach = .22 * (high - low).length
    cache = {}
    rgba = []
    for loop, vertex in enumerate(i for f in faces for i in f):
        normal = normals[loop]
        key = (vertex, *(round(c, 2) for c in normal))
        if key not in cache:
            cache[key] = shade_at(tree, points[vertex], normal, reach, vertex * 1.7)
        tone, kind = colors[loop]
        rgba.append((*tone, (kind + .02 + .96 * cache[key]) / 16))
    mesh = bpy.data.meshes.new("Prop")
    mesh.from_pydata(points, [], faces)
    mesh.shade_smooth()
    mesh.normals_split_custom_set(normals)
    attribute = mesh.color_attributes.new("Color", "FLOAT_COLOR", "CORNER")
    attribute.data.foreach_set("color", [c for color in rgba for c in color])
    mesh.color_attributes.active_color = attribute
    material = bpy.data.materials.new("Prop")
    material.use_nodes = True
    material.node_tree.nodes["Principled BSDF"].inputs["Base Color"].default_value = (1, 1, 1, 1)
    mesh.materials.append(material)
    return mesh, counts


def export(mesh, out):
    obj = bpy.data.objects.new("Prop", mesh)
    bpy.context.scene.collection.objects.link(obj)
    bpy.context.view_layer.update()  # A new object cannot be selected before this.
    for other in bpy.context.view_layer.objects:
        other.select_set(other == obj)
    bpy.context.view_layer.objects.active = obj
    bpy.ops.export_scene.gltf(
        filepath=str(out), export_format="GLB", use_selection=True, export_yup=True, export_apply=False,
        export_texcoords=False, export_normals=True, export_tangents=False, export_animations=False,
        export_vertex_color="ACTIVE", export_all_vertex_colors=False,
        export_draco_mesh_compression_enable=False, export_extras=False)


def verify(out, slot, challenge):
    data = out.read_bytes()
    size = int.from_bytes(data[12:16], "little")
    gltf = json.loads(data[20:20 + size])
    (mesh,) = gltf["meshes"]
    (part,) = mesh["primitives"]
    color = gltf["accessors"][part["attributes"]["COLOR_0"]]
    if color["type"] != "VEC4" or color["componentType"] == 5121:
        raise RuntimeError("COLOR_0 needs four channels with at least 16 bits")
    if gltf.get("extensionsRequired"):
        raise RuntimeError(f"Unsupported extensions: {gltf['extensionsRequired']}")
    triangles = gltf["accessors"][part["indices"]]["count"] // 3
    most, kib = limits(slot, challenge)
    report = {"file": out.name, "triangles": triangles, "limit": most, "kib": round(len(data) / 1024, 1), "limitKib": kib}
    report["pass"] = triangles <= most and len(data) <= kib * 1024
    return report


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("out", type=Path)
    parser.add_argument("--slot", default="head", choices=("head", "face", "neck", "back", "hand", "buddy", "halo", "trail"))
    parser.add_argument("--challenge", action="store_true", help="epic, legendary or mythic reward")
    parser.add_argument("--objects", nargs="+", default=[])
    args = parser.parse_args(sys.argv[sys.argv.index("--") + 1:])
    out = args.out.resolve()
    packed, kinds = pack(args.objects)
    export(packed, out)
    result = {**verify(out, args.slot, args.challenge), "faces": kinds}
    print("PROP " + json.dumps(result))
    if not result["pass"]:
        raise SystemExit("Over the size limit")
