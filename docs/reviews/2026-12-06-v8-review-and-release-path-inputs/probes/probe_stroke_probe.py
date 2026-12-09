# Exercise state + stroke_probe begin/compare/release in background Blender, moving vertices by hand as a stroke would.
import importlib.util
import traceback

import bpy
import numpy as np
from bpy_extras import view3d_utils
from mathutils import Vector

spec = importlib.util.spec_from_file_location(
    "cub_probe2", "/Users/jameskaranja/Developer/projects/mcp-servers/computer-use-mcp/libexec/blender-bridge/computer_use_bridge.py")
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)
reader = mod._Bridge()

bpy.ops.object.select_all(action="SELECT")
bpy.ops.object.delete()
bpy.ops.mesh.primitive_uv_sphere_add(segments=64, ring_count=32, radius=1)
obj = bpy.context.object
with bpy.context.temp_override(object=obj, active_object=obj):
    bpy.ops.object.mode_set(mode="SCULPT")

window, index, count, views, chosen = mod._find_view({})
area, space, region, rv = views[chosen]
print("region", region.width, region.height, "persp", rv.view_perspective)
target = Vector((0, 0, 1)) if abs((rv.view_rotation @ Vector((0, 0, -1))).z) > 0.5 else None
# a point on the sphere facing the viewer
toward = -(rv.view_rotation @ Vector((0, 0, -1)))
surface_point = toward.normalized()
pixel = view3d_utils.location_3d_to_region_2d(region, rv, surface_point)
print("pixel", pixel)


def go(name, fn):
    try:
        out = fn()
        print("OK  ", name, {k: out[k] for k in list(out)[:8]} if isinstance(out, dict) else out)
        return out
    except Exception as error:
        print("FAIL", name, type(error).__name__, error, getattr(error, "details", ""))
        traceback.print_exc(limit=2)


state = go("state", lambda: reader.state({"parts": ["brush", "geometry"]}))
cx, cy, cz = surface_point
begin = go("begin", lambda: reader.stroke_probe({"phase": "begin", "context_id": state["context_id"],
                                                  "spheres": [[cx, cy, cz, 0.3]], "at": [[pixel.x, pixel.y]]}))
if begin:
    flat = np.empty(len(obj.data.vertices) * 3, dtype=np.float32)
    obj.data.vertices.foreach_get("co", flat)
    pos = flat.reshape(-1, 3)
    near = np.linalg.norm(pos - np.array(surface_point), axis=1) < 0.1
    pos[near] *= 1.01  # push the intended patch outward
    obj.data.vertices.foreach_set("co", pos.ravel())  # the probe moves the mesh, as a stroke would
    obj.data.update()
    cmp = go("compare", lambda: reader.stroke_probe({"phase": "compare", "baseline": begin["baseline"], "context_id": state["context_id"]}))
    state2 = reader.state({"parts": ["brush", "geometry"]})
    print("context unchanged after the edit:", state2["context_id"] == state["context_id"])
    go("second begin while baseline held", lambda: reader.stroke_probe({"phase": "begin", "context_id": state["context_id"],
                                                                         "spheres": [[cx, cy, cz, 0.3]], "at": [[pixel.x, pixel.y]]}))
    go("release", lambda: reader.stroke_probe({"phase": "release", "baseline": begin["baseline"]}))
