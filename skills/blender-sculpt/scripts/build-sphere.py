# Build the test sphere for the brush tests: radius 1 m, uniform voxel quads (edge 12.5 mm), no symmetry, Sculpt Mode.
import bpy, sys
out = sys.argv[sys.argv.index("--") + 1]
for o in list(bpy.data.objects): bpy.data.objects.remove(o)
bpy.ops.mesh.primitive_uv_sphere_add(radius=1.0, segments=192, ring_count=96, location=(0, 0, 0))
o = bpy.context.active_object; o.name = "ball"; o.data.name = "ball"
o.data.remesh_voxel_size = 0.0125
bpy.ops.object.voxel_remesh()
me = o.data; me.use_mirror_x = False; me.use_mirror_y = False; me.use_mirror_z = False
bpy.ops.object.shade_smooth()
bpy.ops.object.mode_set(mode='SCULPT')
print("BUILT", len(me.vertices), "verts", len(me.polygons), "faces", bpy.context.mode)
bpy.ops.wm.save_as_mainfile(filepath=out)
