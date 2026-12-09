"""Independent fixed-correspondence judge. Run in background Blender, with no input tools or bridge."""
import argparse
import json
from pathlib import Path
import sys

import bpy
import numpy as np
from mathutils import Vector
from mathutils.bvhtree import BVHTree

parser = argparse.ArgumentParser()
parser.add_argument("reference", type=Path)
parser.add_argument("input", type=Path)
parser.add_argument("candidate", type=Path)
parser.add_argument("--output", type=Path)
args = parser.parse_args(sys.argv[sys.argv.index("--") + 1:])


def extract(path):
    bpy.ops.wm.open_mainfile(filepath=str(path.resolve()), use_scripts=False)
    objects = [o for o in bpy.context.scene.objects if o.get("benchmark_subject")]
    if len(objects) != 1:
        raise ValueError("Expected one registered benchmark subject")
    obj = objects[0]
    if obj.use_dynamic_topology_sculpting:
        raise ValueError("Fixed-correspondence judge cannot score a dynamic-topology candidate")
    if obj.mode == "SCULPT":
        levels = [(m, m.sculpt_levels) for m in obj.modifiers if m.type == "MULTIRES" and m.show_viewport]
        bpy.ops.object.mode_set(mode="OBJECT")
        for m, level in levels:
            m.levels = level
        bpy.context.view_layer.update()
    graph = bpy.context.view_layer.depsgraph
    meshes = {}
    for o in bpy.context.scene.objects:
        if o.type != "MESH":
            continue
        evaluated = o.evaluated_get(graph)
        mesh = evaluated.data
        world = np.array(evaluated.matrix_world)
        xyz = np.array([v.co[:] for v in mesh.vertices]) @ world[:3, :3].T + world[:3, 3]
        faces = [tuple(p.vertices) for p in mesh.polygons]
        groups = {g.name: np.array([v.index for v in mesh.vertices if any(m.group == g.index and m.weight > 0 for m in v.groups)], int)
                  for g in o.vertex_groups}
        meshes[o.name] = (xyz, faces, groups)
    return obj.name, obj["benchmark_subject"], meshes


def mesh_info(xyz, faces):
    tri = np.array([(f[0], f[k], f[k+1]) for f in faces for k in range(1, len(f)-1)])
    a, b, c = xyz[tri].transpose(1, 0, 2)
    cross = np.cross(b-a, c-a)
    area = np.linalg.norm(cross, axis=1)
    weights = np.zeros(len(xyz))
    normals = np.zeros(xyz.shape)
    for column in tri.T:
        np.add.at(weights, column, area/6)
        np.add.at(normals, column, cross)
    normals /= np.maximum(1e-18, np.linalg.norm(normals, axis=1, keepdims=True))
    return normals, weights


def quantile(values, weights, fraction):
    order = np.argsort(values)
    c = np.cumsum(weights[order])
    return float(values[order[np.searchsorted(c, fraction*c[-1])]])


def oblique(xyz, faces, rays, direction):
    tree = BVHTree.FromPolygons(xyz.tolist(), faces)
    return np.array([tree.ray_cast(o, direction)[0] is not None for o in rays])


def surface_tree(vertices, faces):
    return BVHTree.FromPolygons(vertices.tolist(), faces)


ref_name, subject, ref = extract(args.reference)
name, kind, start = extract(args.input)
current_name, current_kind, end = extract(args.candidate)
if (name, kind) != (ref_name, subject) or (current_name, current_kind) != (name, kind) or set(ref) != set(start) or set(start) != set(end):
    raise ValueError("Candidate changed registered subject or scene mesh inventory")
target, faces, groups = ref[name]
roi = groups["Intended"]
if not len(roi) or len(roi) == len(target):
    raise ValueError("Empty intended or protected region")
for label in ref:
    for scene in (start, end):
        if ref[label][1] != scene[label][1] or ref[label][0].shape != scene[label][0].shape:
            raise ValueError("Mesh correspondence lost for " + label)
normal, weight = mesh_info(target, faces)
# An unseen oblique silhouette, on a fixed grid fitted once to the reference.
view = Vector((.61, -1, .37)).normalized()
right = Vector((0, 0, 1)).cross(view).normalized()
up = view.cross(right).normalized()
uv = target @ np.array([right, up]).T
span = np.ptp(uv, axis=0)
extent = float(np.ptp(target, axis=0).max())
u, v = [np.linspace(low-.06*w, high+.06*w, 96) for low, high, w in zip(uv.min(0), uv.max(0), span)]
rays = [right*float(x) + up*float(y) + view*(extent + float(np.max(target @ view))) for x in u for y in v]
silhouette = oblique(target, faces, rays, -view)


def metrics(scene):
    xyz = scene[name][0]
    dist = np.linalg.norm(xyz-target, axis=1)
    candidate_normals, _ = mesh_info(xyz, faces)
    angles = np.degrees(np.arccos(np.clip(np.sum(normal*candidate_normals, axis=1), -1, 1)))
    mask = np.ones(len(xyz), bool)
    mask[roi] = False
    collateral = max([float(dist[mask].max())] + [float(np.linalg.norm(scene[k][0]-ref[k][0], axis=1).max()) for k in ref if k != name])
    projected = oblique(xyz, faces, rays, -view)
    data = {"intended_p50_mm": quantile(dist[roi], weight[roi], .5)*1000,
            "intended_p95_mm": quantile(dist[roi], weight[roi], .95)*1000,
            "intended_rms_mm": float(np.sqrt(np.average(dist[roi]**2, weights=weight[roi])))*1000,
            "normal_p95_degrees": quantile(angles[roi], weight[roi], .95),
            "protected_max_mm": collateral*1000,
            "oblique_iou": float(np.count_nonzero(projected & silhouette) / np.count_nonzero(projected | silhouette))}
    if subject == "eyelid":
        globe = surface_tree(*scene["Globe"][:2])
        ref_globe = surface_tree(*ref["Globe"][:2])
        ids = groups["Margin"]
        def gaps(tree, values):
            return np.array([tree.find_nearest(p)[3] for p in values])
        data.update(canthus_max_mm=float(dist[groups["Canthi"]].max()*1000),
                    margin_gap_error_max_mm=float(np.max(np.abs(gaps(globe, xyz[ids])-gaps(ref_globe, target[ids])))*1000),
                    margin_segment_error_max_mm=float(np.max(np.abs(np.linalg.norm(np.diff(xyz[ids], axis=0), axis=1)-
                                                                       np.linalg.norm(np.diff(target[ids], axis=0), axis=1))))*1000)
    else:
        def thickness(coords):
            tree = surface_tree(coords, faces)
            hits = [tree.ray_cast(Vector((0, d*extent, 0)), Vector((0, -d, 0)))[0] for d in (1, -1)]
            if any(hit is None for hit in hits):
                raise ValueError("Fish lost a centre-section surface")
            return (hits[0]-hits[1]).length
        data.update(far_flank_max_mm=float(dist[groups["Far flank"]].max()*1000),
                    thickness_error_mm=abs(thickness(xyz)-thickness(target))*1000)
    return data


before, after = metrics(start), metrics(end)
# Synthetic control thresholds, named in output. These are never production likeness tolerances.
gates = {"intended_improved": after["intended_rms_mm"] < before["intended_rms_mm"] - 1e-6,
         "protected_preserved": after["protected_max_mm"] <= max(1e-4, before["protected_max_mm"]+1e-5),
         "oblique_preserved": after["oblique_iou"] >= before["oblique_iou"]-.001}
feature = "margin_gap_error_max_mm" if subject == "eyelid" else "thickness_error_mm"
gates["p95_preserved_or_improved"] = after["intended_p95_mm"] <= before["intended_p95_mm"] + 1e-5
gates["normals_preserved_or_improved"] = after["normal_p95_degrees"] <= before["normal_p95_degrees"] + .01
if subject == "eyelid":
    gates["margin_continuity_preserved"] = after["margin_segment_error_max_mm"] <= before["margin_segment_error_max_mm"] + 1e-5
gates["feature_preserved_or_improved"] = after[feature] <= before[feature]+1e-5
report = {"subject": subject, "before": before, "after": after, "gates": gates, "passed": all(gates.values()),
          "units": "mm and degrees", "registration": "fixed world transform and vertex correspondence",
          "oblique_resolution": [96, 96]}
encoded = json.dumps(report, indent=2, allow_nan=False)
if args.output:
    args.output.write_text(encoded+'\n')
print(encoded)
