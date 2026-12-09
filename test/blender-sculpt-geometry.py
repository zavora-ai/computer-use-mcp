"""Run with Blender --background --factory-startup --python-exit-code 1."""
import sys
from pathlib import Path

import bpy
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'libexec' / 'blender-bridge'))
import computer_use_bridge as bridge

reader = bridge._Bridge()
bpy.ops.object.select_all(action='SELECT')
bpy.ops.object.delete()
bpy.ops.mesh.primitive_plane_add()
obj = bpy.context.object
multi = obj.modifiers.new("Subdivision detail", "MULTIRES")
for level in range(3):
    bpy.ops.object.multires_subdivide(modifier=multi.name, mode='SIMPLE')
evaluated = obj.evaluated_get(bpy.context.view_layer.depsgraph)
high = bpy.data.meshes.new_from_object(evaluated)
peer = bpy.data.objects.new("High resolution reference", high)
bpy.context.scene.collection.objects.link(peer)
centre = min(high.vertices, key=lambda v: v.co.length)
centre.co.z += .12
high.update()
peer.select_set(True)
assert bpy.ops.object.multires_reshape(modifier=multi.name) == {'FINISHED'}
bpy.context.view_layer.update()
base = reader.measure({"surface": "base", "folds": False})
surface = reader.measure({"surface": "evaluated", "folds": False})
assert not base["positions"]["current"] and base["bounds"]["max"][2] == 0, base
assert surface["positions"]["current"] and surface["counts"]["vertices"] > 4, surface
assert abs(surface["bounds"]["max"][2] - .12) < 1e-5, surface
print("PASS Multires displacement exists only on the evaluated high-resolution surface")

obj.modifiers.remove(multi)
before = reader.measure({"folds": False})
loops = obj.data.loops
indices = np.empty(len(loops), dtype=np.int32)
loops.foreach_get("vertex_index", indices)
loops.foreach_set("vertex_index", np.roll(indices, 1))
obj.data.update()
after = reader.measure({"folds": False})
assert before["counts"] == after["counts"] and after["changed"]["topology_changed"], after
print("PASS equal-count connectivity changes invalidate correspondence")

peer.hide_set(True)
bpy.ops.object.mode_set(mode="SCULPT")
state = reader.state({"parts": ["brush", "geometry", "ui"]})
brush = bpy.context.scene.tool_settings.sculpt.brush
if brush:
    brush.use_unified_strength = False
    brush.strength = .23
    a = reader.state({"parts": ["brush"]})
    assert abs(a["brush"]["effective"]["strength"]["value"] - .23) < 1e-5
    brush.use_unified_strength = True
    bpy.context.scene.tool_settings.sculpt.unified_paint_settings.strength = .71
    b = reader.state({"parts": ["brush"]})
    assert a["context_id"] != b["context_id"] and b["brush"]["effective"]["strength"]["source"] == "unified"
    assert abs(b["brush"]["effective"]["strength"]["value"] - .71) < 1e-5
else:
    raise AssertionError("The test requires a loaded native sculpt brush")
assert state['areas'] and state['geometry']['vertices'] == 4
print("PASS effective brush setting and context invalidation")

# A large triangle spans the query box. Its vertices are all outside; an edge-only selection would miss it.
xyz = np.array([[-3,-3,0], [3,-3,0], [0,3,0], [0,-1,-1], [0,-1,1], [0,1,0]], dtype=float)
local = bridge._local_intersections(xyz, np.array([0,3]), np.array([3,3]), np.arange(6),
                                    [[-.1,-.1,-.1],[.1,.1,.1]])
assert local["checked"] and local["crossing_pairs"] == 1, local
print("PASS local collision query finds crossing sheets")
