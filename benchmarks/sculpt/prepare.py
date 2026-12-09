"""Create a fresh synthetic edit fixture and a separately stored intact judge mesh, in metres."""
import argparse
import hashlib
import json
import math
from pathlib import Path
import sys

import bpy
import numpy as np
from mathutils import Quaternion, Vector

parser = argparse.ArgumentParser()
parser.add_argument("subject", choices=["eyelid", "flank"])
parser.add_argument("directory", type=Path)
parser.add_argument("--calibrate", choices=["flat", "convex", "concave", "oblique", "thin"])
parser.add_argument("--brush", choices=["Draw", "Clay", "Crease Sharp", "Grab", "Smooth"])
parser.add_argument("--density", type=int, choices=[64,128], default=64)
parser.add_argument("--zoom", type=float, choices=[1,2], default=1)
parser.add_argument("--fishsim", type=Path, help="Metric Borgundfjord specimen (USDZ); preserves scan scale and topology")
parser.add_argument("--multires", action="store_true", help="Run the same fixture with a live Multires sculpt level")
parser.add_argument("--variant", type=int, choices=range(3), default=0)
args = parser.parse_args(sys.argv[sys.argv.index("--") + 1:])
root = args.directory.resolve()
root.mkdir(parents=True, exist_ok=True)
candidate = root / "input.blend"
reference = root / "judge" / "reference.blend"
if candidate.exists() or reference.exists():
    raise FileExistsError("Use a fresh fixture directory; existing meshes are preserved.")
reference.parent.mkdir(exist_ok=True)
bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
scene.unit_settings.system = "METRIC"
variant = 1 + 0.09 * args.variant


def surface(name, points, faces):
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata(points, [], faces)
    mesh.update()
    obj = bpy.data.objects.new(name, mesh)
    scene.collection.objects.link(obj)
    mesh.polygons.foreach_set("use_smooth", np.ones(len(mesh.polygons), dtype=bool))
    return obj


def label(obj, name, indices):
    group = obj.vertex_groups.new(name=name)
    group.add(list(map(int, indices)), 1, "REPLACE")


def sphere(name, center, axes):
    bpy.ops.mesh.primitive_uv_sphere_add(segments=96, ring_count=64, location=center)
    obj = bpy.context.object
    obj.name = name
    for vertex in obj.data.vertices:
        vertex.co = Vector([v * a for v, a in zip(vertex.co, axes)])
    obj.data.update()
    return obj


def lid():
    # A parametric upper lid wrapping a 12 mm globe. Its edge is an explicit row of the mesh.
    radius = .012 * variant
    globe = sphere("Globe", (0, 0, 0), (radius,) * 3)
    nx, nt = 100, 36
    points, faces, intended, margin, corners, defect = [], [], [], [], [], []
    for j in range(nt + 1):
        t = j / nt
        for i in range(nx + 1):
            u = i / nx * 2 - 1
            x = .96 * u
            theta = (.34 + .04 * args.variant) * (1 - u * u) + t * 1.15
            span = math.sqrt(1 - x*x)
            r = radius + .00045
            p = (r*x, -r*span*math.cos(theta), r*span*math.sin(theta))
            index = len(points)
            points.append(p)
            if abs(u) < .78 and t < .73:
                intended.append(index)
            if j == 0:
                margin.append(index)
                if abs(u) > .92:
                    corners.append(index)
            # Sink the mid-lid toward the globe and flatten its arch.
            weight = max(0, 1 - (u / .58)**2)**2 * max(0, 1 - (t / .46)**2)**2
            defect.append((0, 0, -.00095 * weight))
            if i < nx and j < nt:
                k = index
                faces.append((k, k+1, k+nx+2, k+nx+1))
    obj = surface("Upper lid", points, faces)
    label(obj, "Margin", margin)
    label(obj, "Canthi", corners)
    return obj, intended, defect, [0, -.012 * variant, .005 * variant], .045 * variant


def fish():
    # Closed fusiform control mesh, with a narrow caudal peduncle and two opposed flanks.
    rings, slices = 144, 96
    points, faces, intended, far, defect = [], [], [], [], []
    for j in range(1, rings):
        u = j / rings
        x = (u - .5) * .32 * variant
        profile = math.sin(math.pi * u) ** .65 * (1 - .7 * u)
        for i in range(slices):
            theta = 2 * math.pi * i / slices
            y = -.038 * profile * math.cos(theta)
            z = .068 * profile * math.sin(theta)
            index = len(points)
            points.append((x, y, z))
            if abs(x) < .052 and abs(z) < .036 and y < -.006:
                intended.append(index)
            if y > 0:
                far.append(index)
            weight = max(0, 1 - (x/.034)**2 - (z/.024)**2)**2 if y < 0 else 0
            defect.append((0, .0035 * weight, 0))
            if j < rings-1:
                k = (j-1)*slices + (i+1)%slices
                faces.append((index, index+slices, k+slices, k))
    for j, x in [(0, -.16*variant), (rings-2, .16*variant)]:
        pole = len(points)
        points.append((x, 0, 0))
        defect.append((0, 0, 0))
        for i in range(slices):
            a, b = j*slices+i, j*slices+(i+1)%slices
            faces.append((pole, a, b) if j == 0 else (pole, b, a))
    obj = surface("Fish body", points, faces)
    label(obj, "Far flank", far)
    return obj, intended, defect, [0, -.022, 0], .20 * variant


def scanned_flank(source):
    if args.subject != "flank":
        raise ValueError("--fishsim requires a flank task")
    bpy.ops.wm.usd_import(filepath=str(source.resolve()), import_materials=False)
    meshes = [o for o in scene.objects if o.type == "MESH"]
    if len(meshes) != 1:
        raise ValueError("Expected one specimen mesh, got %d" % len(meshes))
    scan = meshes[0]
    matrix = np.array(scan.matrix_world)
    points = np.array([v.co[:] for v in scan.data.vertices]) @ matrix[:3,:3].T + matrix[:3,3]
    # Register rigidly, once. Principal axes name the long, thin and deep directions, without rescaling.
    centred = points - points.mean(0)
    _, axes = np.linalg.eigh(centred.T @ centred)
    left, forward, up = axes[:,2], axes[:,0], axes[:,1]
    basis = np.column_stack((left, forward, up))
    if np.linalg.det(basis) < 0:
        basis[:,0] *= -1
    registered = centred @ basis
    length = float(np.ptp(registered[:,0]))
    if not .12 < length < 2:
        raise ValueError("Unexpected length in metres; inspect specimen units before registration")
    window = (np.abs(registered[:,0]) < .025*length) & (np.abs(registered[:,2]) < .025*length)
    if not window.any():
        raise ValueError("Centre cross-section is missing")
    y = float(registered[window,1].min())
    intended = (np.abs(registered[:,0]) < .16*length) & (np.abs(registered[:,2]) < .12*length) & (registered[:,1] < 0)
    defect = np.maximum(0, 1-(registered[:,0]/(.105*length))**2-(registered[:,2]/(.075*length))**2)**2
    offsets = np.zeros(registered.shape)
    offsets[:,1] = np.where(registered[:,1] < 0, defect*.01*length, 0)
    obj = surface("Fish body", registered.tolist(), [p.vertices[:] for p in scan.data.polygons])
    label(obj, "Far flank", np.flatnonzero(registered[:,1] > 0))
    for other in list(scene.objects):
        if other != obj:
            bpy.data.objects.remove(other, do_unlink=True)
    obj["specimen"] = source.stem
    obj["source_sha256"] = hashlib.sha256(source.read_bytes()).hexdigest()
    obj["source_doi"] = "10.18710/OY9QWA"
    return obj, np.flatnonzero(intended), offsets, [0, y, 0], length*.63


def calibration_surface(kind, density):
    points, faces, intended = [], [], []
    for sheet in range(2 if kind == "thin" else 1):
        for j in range(density+1):
            for i in range(density+1):
                x, z = .12*(i/density-.5), .12*(j/density-.5)
                curvature = {"convex": 5, "concave": -5}.get(kind, 0)
                # A low-amplitude ripple also provides a response for Smooth.
                y = -.022 + curvature*(x*x+z*z) + (.5*x if kind == "oblique" else 0)
                y += .0003*math.cos(x*500)*math.cos(z*500) + sheet*.0025
                k = len(points)
                points.append((x,y,z))
                if not sheet and abs(x)<.04 and abs(z)<.04:
                    intended.append(k)
                if i < density and j < density:
                    quad = (k,k+1,k+density+2,k+density+1)
                    faces.append(quad if not sheet else tuple(reversed(quad)))
    obj = surface("Calibration "+kind, points, faces)
    return obj, intended, np.zeros((len(points),3)), [0,-.022,0], .18


if args.calibrate:
    if args.fishsim or args.subject != "flank":
        raise ValueError("Calibration uses the flank stroke recipe on its own fixture")
    obj, intended, offsets, focus, distance = calibration_surface(args.calibrate, args.density)
elif args.fishsim:
    obj, intended, offsets, focus, distance = scanned_flank(args.fishsim)
else:
    obj, intended, offsets, focus, distance = lid() if args.subject == "eyelid" else fish()
distance /= args.zoom
label(obj, "Intended", intended)
obj["benchmark_subject"] = args.subject
obj["benchmark_variant"] = args.variant
bpy.ops.object.select_all(action="DESELECT")
obj.select_set(True)
bpy.context.view_layer.objects.active = obj
obj.use_mesh_mirror_x = False
# Register a fixed orthographic front view; the hidden judge looks from an oblique direction.
for area in bpy.context.screen.areas:
    if area.type == "VIEW_3D":
        space = area.spaces.active
        space.overlay.show_overlays = False
        space.show_region_asset_shelf = False
        space.clip_start = .0001
        space.region_3d.view_rotation = Quaternion((1, 0, 0), math.pi / 2)
        space.region_3d.view_distance = distance
        space.region_3d.view_location = focus
        space.region_3d.view_perspective = "ORTHO"
if args.multires:
    modifier = obj.modifiers.new("Sculpt detail", "MULTIRES")
    bpy.ops.object.multires_subdivide(modifier=modifier.name, mode="SIMPLE")
bpy.context.preferences.filepaths.save_version = 0
bpy.ops.wm.save_as_mainfile(filepath=str(reference))
for v, offset in zip(obj.data.vertices, offsets):
    v.co += Vector(offset)
obj.data.update()
bpy.ops.object.mode_set(mode="SCULPT")
brush_name = args.brush or ("Grab" if args.subject == "eyelid" else "Draw")
if brush_name != "Draw":
    bpy.ops.brush.asset_activate(asset_library_type="ESSENTIALS",
                                 relative_asset_identifier="brushes/essentials_brushes-mesh_sculpt.blend/Brush/" + brush_name)
brush = scene.tool_settings.sculpt.brush
if brush:
    brush.use_unified_size = False
    brush.use_unified_strength = False
    brush.use_frontface = True
    brush.size = 36
    brush.strength = .24
bpy.ops.wm.save_as_mainfile(filepath=str(candidate))
print(json.dumps({"input": str(candidate), "reference": str(reference), "subject": args.subject, "focus": focus,
                  "units": "metres", "source": str(args.fishsim) if args.fishsim else "procedural control", "variant": args.variant}))
