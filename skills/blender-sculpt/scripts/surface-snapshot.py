"""Inspect a saved sculpt at its active Multires level in a separate background Blender process.
The supplied .blend is opened with auto-execution disabled and is never saved by this reader.
"""
import argparse
import hashlib
import json
from pathlib import Path
import sys
import bpy
import numpy as np
from mathutils import Vector

parser = argparse.ArgumentParser()
parser.add_argument("phase", choices=("begin", "compare"))
parser.add_argument("checkpoint", type=Path)
parser.add_argument("request", type=Path)
args = parser.parse_args(sys.argv[sys.argv.index("--") + 1:])
request = json.loads(args.request.read_text())
obj = bpy.context.view_layer.objects.active
if not obj or obj.type != "MESH" or obj.name != request["object"] or obj.mode != "SCULPT":
    raise ValueError("Checkpoint has a different active sculpt object")
if obj.use_dynamic_topology_sculpting:
    raise ValueError("Dynamic topology cannot preserve vertex correspondence")
levels = [(m, m.sculpt_levels) for m in obj.modifiers if m.type == "MULTIRES" and m.show_viewport]
bpy.ops.object.mode_set(mode="OBJECT")
for modifier, level in levels:
    modifier.levels = level
bpy.context.view_layer.update()
graph = bpy.context.view_layer.depsgraph
evaluated = obj.evaluated_get(graph)
mesh = evaluated.data
if not mesh.polygons or len(mesh.vertices) > 4000000:
    raise ValueError("Checkpoint needs a nonempty mesh with at most four million vertices")
matrix = np.array(evaluated.matrix_world)
flat = np.empty(len(mesh.vertices)*3, dtype=np.float32)
mesh.vertices.foreach_get("co", flat)
world = flat.reshape(-1,3) @ matrix[:3,:3].T + matrix[:3,3]
corners = np.empty(len(mesh.loops), dtype=np.int32)
sizes = np.empty(len(mesh.polygons), dtype=np.int32)
mesh.loops.foreach_get("vertex_index", corners)
mesh.polygons.foreach_get("loop_total", sizes)
fingerprint = hashlib.sha256(corners.tobytes()+sizes.tobytes()).hexdigest()
if args.phase == "begin":
    intended = np.zeros(len(world), dtype=bool)
    for name in request.get("groups", []):
        group = evaluated.vertex_groups[name]
        intended |= np.fromiter((any(m.group == group.index and m.weight > 0 for m in v.groups) for v in mesh.vertices),
                                dtype=bool, count=len(world))
    for x,y,z,radius in request.get("spheres", []):
        if radius <= 0:
            raise ValueError("Radius must be positive")
        intended |= np.linalg.norm(world-(x,y,z), axis=1) <= radius
    if not intended.any() or intended.all():
        raise ValueError("Need disjoint nonempty intended and protected regions")
    ray = request["ray"]
    origin, direction = Vector(ray["origin"]), Vector(ray["direction"]).normalized()
    if request["orthographic"]:
        bounds = [o.matrix_world @ Vector(corner) for o in graph.objects if o.type == "MESH" for corner in o.bound_box]
        origin += direction * (min((corner-origin).dot(direction) for corner in bounds) - 1)
    visible, location, normal, face, owner, _ = bpy.context.scene.ray_cast(graph, origin, direction)
    if not visible or owner.original != obj:
        raise ValueError("Pen would miss the visible intended surface")
    # Scene ray_cast may return a base face id. Raycast the evaluated polygons to recover their exact membership.
    from mathutils.bvhtree import BVHTree
    tree = BVHTree.FromPolygons(world.tolist(), [p.vertices[:] for p in mesh.polygons])
    hit, _, face, _ = tree.ray_cast(origin, direction)
    if hit is None or (hit-location).length > 1e-5 or not intended[list(mesh.polygons[face].vertices)].all():
        raise ValueError("Starting point is outside intended high-resolution surface")
    mesh.vertices.foreach_get("normal", flat)
    normals = flat.reshape(-1,3)[intended] @ np.linalg.inv(matrix[:3,:3])
    normals /= np.maximum(np.linalg.norm(normals, axis=1, keepdims=True), 1e-16)
    with args.checkpoint.open("xb") as handle:
        np.savez(handle, world=world, intended=intended, normals=normals, topology=fingerprint, matrix=matrix)
    report = {"vertices": len(world), "faces": len(sizes), "multires_levels": [level for _,level in levels]}
else:
    with np.load(args.checkpoint, allow_pickle=False) as previous:
        if str(previous["topology"]) != fingerprint or previous["world"].shape != world.shape or not np.array_equal(matrix, previous["matrix"]):
            raise ValueError("Snapshot correspondence or object transform changed")
        delta = world - previous["world"]
        intended = previous["intended"]
        distance = np.linalg.norm(delta, axis=1)
        signed = np.sum(delta[intended] * previous["normals"], axis=1)
        report = {"intended_max": float(distance[intended].max()), "protected_max": float(distance[~intended].max()),
                  "signed_min": float(signed.min()), "signed_max": float(signed.max()), "vertices": len(world),
                  "intended_vertices": int(intended.sum()), "protected_vertices": int((~intended).sum()),
                  "unmeasured_fraction": 0.0, "source": "saved_evaluated_mesh"}
print("SCULPT_SNAPSHOT " + json.dumps(report, allow_nan=False))
