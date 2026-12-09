# Probe the add-on's new pure helpers in background Blender (no window, no socket).
# blender --background --factory-startup --python probe_bridge_bg.py
import importlib.util
import sys
import time
import traceback
from types import SimpleNamespace

import bpy
import numpy as np

spec = importlib.util.spec_from_file_location(
    "cub_probe", "/Users/jameskaranja/Developer/projects/mcp-servers/computer-use-mcp/libexec/blender-bridge/computer_use_bridge.py")
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)  # __name__ is not __main__: register() is not called, no socket

window = SimpleNamespace(scene=bpy.context.scene, view_layer=bpy.context.view_layer)
cube = bpy.data.objects["Cube"]
bpy.context.view_layer.objects.active = cube


def attempt(name, fn):
    try:
        out = fn()
        print("OK  ", name, str(out)[:300])
    except Exception:
        print("FAIL", name)
        traceback.print_exc(limit=3)


attempt("_geometry_state", lambda: mod._geometry_state(cube))
attempt("_object_state", lambda: mod._object_state(cube))
attempt("_paint_state", lambda: mod._paint_state(window, cube))
attempt("_surface base", lambda: mod._surface(window, cube, "base")[1])
attempt("_surface evaluated", lambda: mod._surface(window, cube, "evaluated")[1])
for mode in ("SCULPT", "TEXTURE_PAINT", "VERTEX_PAINT", "WEIGHT_PAINT"):
    attempt("_brush_state " + mode, lambda mode=mode: mod._brush_state(window, mode))

positions, start, total, corner = mod._read_mesh(cube)
world = mod._world(cube, positions)
attempt("_topology", lambda: mod._topology(cube, start, total, corner))
attempt("_local_intersections", lambda: mod._local_intersections(world, start, total, corner, [(-2, -2, -2), (2, 2, 2)]))

# Sculpt Mode on the cube, then the brush state (the guard reads this on every checked stroke)
try:
    with bpy.context.temp_override(object=cube, active_object=cube):
        bpy.ops.object.mode_set(mode="SCULPT")
    print("mode", cube.mode)
    attempt("_brush_state SCULPT in sculpt mode", lambda: mod._brush_state(window, "SCULPT"))
    attempt("_surface evaluated in sculpt", lambda: mod._surface(window, cube, "evaluated")[1])
    with bpy.context.temp_override(object=cube, active_object=cube):
        bpy.ops.object.mode_set(mode="OBJECT")
except Exception:
    traceback.print_exc(limit=3)

# Timing of the vertex-group membership expression stroke_probe uses, on a dense mesh
bpy.ops.mesh.primitive_grid_add(x_subdivisions=1000, y_subdivisions=1000, size=2)
grid = bpy.context.active_object
group = grid.vertex_groups.new(name="lid")
group.add(list(range(0, len(grid.data.vertices), 7)), 1.0, "REPLACE")
count = len(grid.data.vertices)
t0 = time.monotonic()
member = np.fromiter((any(m.group == group.index and m.weight > 0 for m in v.groups) for v in grid.data.vertices), dtype=bool, count=count)
print("vertices", count, "group membership seconds", round(time.monotonic() - t0, 2), "members", int(member.sum()))
