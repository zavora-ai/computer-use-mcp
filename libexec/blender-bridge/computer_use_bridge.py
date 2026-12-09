# computer-use-mcp's read-only bridge to Blender (8.0, experimental).
#
# An agent that sculpts with the mouse cannot tell from a screenshot what surface is under a pixel, how deep it is, or
# where a point of the model sits on screen after a zoom. This add-on answers those questions and nothing else. It
# locates and measures; every stroke stays a mouse or pen stroke made through the desktop.
#
# What it is:
#   - A server on 127.0.0.1 only, on a port the system picks. It writes {protocol, port, token, pid} to
#     ~/.computer-use-mcp/blender-bridge/<pid>.json (mode 0600; COMPUTER_USE_BLENDER_BRIDGE_DIR names another folder)
#     and removes the file when Blender exits.
#   - Requests are JSON lines: {"id", "token", "command", "args"}. Every request carries the token. The commands are a
#     fixed set (status, view, locate, measure, state, stroke_probe) with arguments checked here.
#   - The socket thread only checks the token and queues the request. The work runs on Blender's main thread from a
#     bpy.app.timers timer, because bpy is not safe to read from another thread.
#
# What it never does, by construction (test/v8.0-blender-bridge.test.mjs reads this file and checks):
#   - run text from the wire as Python, call an operator, or assign to anything Blender owns. It reads.
#
# Start it for one session:  blender --python computer_use_bridge.py
# Or install it: Preferences > Add-ons > Install from Disk, pick this file, and enable "Computer Use Bridge".

bl_info = {
    "name": "Computer Use Bridge",
    "author": "Zavora Technologies",
    "version": (0, 2, 0),
    "blender": (4, 2, 0),
    "location": "No interface: listens on 127.0.0.1 while enabled",
    "description": "Read-only answers about the view and the mesh for a computer-use agent (computer-use-mcp)",
    "category": "Development",
}

import atexit
import hmac
import json
import math
import os
import queue
import secrets
import socket
import threading
import time
import zlib

import bpy
import numpy as np
from bpy_extras import view3d_utils
from mathutils import Vector
from mathutils.bvhtree import BVHTree

PROTOCOL = 1
HOST = "127.0.0.1"
MAX_LINE = 1 << 20
MAX_POINTS = 2000
MAX_GRID = 64
MAX_OBJECTS = 200
MAX_NAMES = 32
ANSWER_TIMEOUT = 8.0
IDLE_TIMEOUT = 30.0
SELF_INTERSECT_MAX_FACES = 400_000
GROUP_MAX_VERTICES = 400_000
CHANGE_CELLS = 16
FOLD_SAMPLES = 12


class BridgeError(Exception):
    """A refusal with a code the server knows (no_viewport, object_not_found, bad_arguments)."""

    def __init__(self, code, message, **details):
        super().__init__(message)
        self.code = code
        self.details = details


# ── Typed arguments ──────────────────────────────────────────────────────────

def _only(args, allowed):
    unknown = sorted(set(args) - set(allowed))
    if unknown:
        raise BridgeError("bad_arguments", "Unknown argument: " + ", ".join(str(name)[:40] for name in unknown))


def _number(value, name):
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
        raise BridgeError("bad_arguments", name + " must hold finite numbers")
    return float(value)


def _integer(args, name, low, high, default):
    value = args.get(name, default)
    if value is None:
        return None
    if isinstance(value, bool) or not isinstance(value, int) or not low <= value <= high:
        raise BridgeError("bad_arguments", "%s must be a whole number from %d to %d" % (name, low, high))
    return value


def _flag(args, name, default):
    value = args.get(name, default)
    if not isinstance(value, bool):
        raise BridgeError("bad_arguments", name + " must be true or false")
    return value


def _points(args, name, size):
    value = args.get(name)
    if value is None:
        return []
    if not isinstance(value, list) or len(value) > MAX_POINTS:
        raise BridgeError("bad_arguments", "%s must be a list of at most %d points" % (name, MAX_POINTS))
    points = []
    for point in value:
        if not isinstance(point, list) or len(point) != size:
            raise BridgeError("bad_arguments", "each point of %s needs %d numbers" % (name, size))
        points.append(tuple(_number(part, name) for part in point))
    return points


def _text(args, name):
    value = args.get(name)
    if value is None:
        return None
    if not isinstance(value, str) or not 0 < len(value) <= 255:
        raise BridgeError("bad_arguments", name + " must be a name of 1 to 255 characters")
    return value


def _names(args, name):
    value = args.get(name)
    if value is None:
        return []
    if not isinstance(value, list) or len(value) > MAX_NAMES:
        raise BridgeError("bad_arguments", "%s must be a list of at most %d names" % (name, MAX_NAMES))
    for entry in value:
        if not isinstance(entry, str) or not 0 < len(entry) <= 255:
            raise BridgeError("bad_arguments", "each entry of %s must be a name" % name)
    return list(value)


def _vec(vector, digits=6):
    return [round(float(part), digits) for part in vector]


# ── The view ─────────────────────────────────────────────────────────────────

def _find_view(args):
    """The window and its 3D viewports as (area, space, region, region_3d), and which one was asked for."""
    windows = list(bpy.context.window_manager.windows)
    if not windows:
        raise BridgeError("no_viewport", "Blender has no window (it is running in the background)", windows=0)
    index = _integer(args, "window", 0, 63, 0)
    if index >= len(windows):
        raise BridgeError("no_viewport", "Blender has %d window(s); there is no window %d" % (len(windows), index),
                          windows=len(windows))
    window = windows[index]
    views = []
    for area in window.screen.areas:
        if area.type != "VIEW_3D":
            continue
        space = area.spaces.active
        regions = [region for region in area.regions if region.type == "WINDOW"]
        for position, region in enumerate(regions):
            region_3d = getattr(region, "data", None)
            if region_3d is None:
                quad = space.region_quadviews
                region_3d = quad[position] if position < len(quad) else space.region_3d
            if region_3d is not None and region.width > 1 and region.height > 1:
                views.append((area, space, region, region_3d))
    if not views:
        raise BridgeError("no_viewport", "This Blender window shows no 3D viewport", windows=len(windows))
    chosen = _integer(args, "viewport", 0, 63, None)
    if chosen is None:
        chosen = max(range(len(views)), key=lambda entry: views[entry][2].width * views[entry][2].height)
    elif chosen >= len(views):
        raise BridgeError("no_viewport", "This window has %d 3D viewport(s); there is no viewport %d" % (len(views), chosen),
                          windows=len(windows), viewports=len(views))
    return window, index, len(windows), views, chosen


def _rect(region):
    return {"x": region.x, "y": region.y, "width": region.width, "height": region.height}


def _frame(window, index, count, views, chosen):
    """Where the viewport is (window pixels, origin bottom-left) and how it looks at the scene."""
    _area, space, region, region_3d = views[chosen]
    rotation = region_3d.view_rotation
    right = rotation @ Vector((1.0, 0.0, 0.0))
    pivot = region_3d.view_location
    at_pivot = view3d_utils.location_3d_to_region_2d(region, region_3d, pivot)
    beside = view3d_utils.location_3d_to_region_2d(region, region_3d, pivot + right)
    per_unit = (beside - at_pivot).length if at_pivot is not None and beside is not None else None
    active = window.view_layer.objects.active
    return {
        "blender": bpy.app.version_string,
        "file": os.path.basename(bpy.data.filepath),
        "window": {"index": index, "count": count, "x": window.x, "y": window.y,
                   "width": window.width, "height": window.height},
        "viewport": {"index": chosen, "count": len(views), "quad_view": len(space.region_quadviews) > 0,
                     "shading": space.shading.type},
        "region": _rect(region),
        "perspective": region_3d.view_perspective,
        "is_perspective": bool(region_3d.is_perspective),
        "view_direction": _vec(rotation @ Vector((0.0, 0.0, -1.0))),
        "view_up": _vec(rotation @ Vector((0.0, 1.0, 0.0))),
        "view_location": _vec(pivot),
        "view_distance": round(float(region_3d.view_distance), 6),
        # Where the viewer is. An orthographic view has no such point: its rays are parallel to view_direction.
        "eye": _vec(region_3d.view_matrix.inverted().translation) if region_3d.is_perspective else None,
        "pixels_per_unit": None if per_unit is None else round(per_unit, 4),
        "active_object": active.name if active is not None else None,
        "mode": active.mode if active is not None else "OBJECT",
    }


def _project(region, region_3d, point):
    """A world point as a region pixel, or None when it is behind the view."""
    found = view3d_utils.location_3d_to_region_2d(region, region_3d, Vector(point))
    return None if found is None else [round(found.x, 3), round(found.y, 3)]


def _ray(region, region_3d, pixel):
    coord = Vector((pixel[0], pixel[1]))
    origin = view3d_utils.region_2d_to_origin_3d(region, region_3d, coord)
    direction = view3d_utils.region_2d_to_vector_3d(region, region_3d, coord).normalized()
    return origin, direction


# ── The mesh ─────────────────────────────────────────────────────────────────

def _mesh_names(window):
    return [entry.name for entry in window.view_layer.objects if entry.type == "MESH"][:50]


def _mesh_object(window, name):
    found = window.view_layer.objects.active if name is None else window.view_layer.objects.get(name)
    if found is None:
        what = "There is no active object" if name is None else "No object in this view layer has that name"
        raise BridgeError("object_not_found", what, meshes=_mesh_names(window))
    if found.type != "MESH":
        raise BridgeError("object_not_found", "That object is a %s, not a mesh" % found.type, meshes=_mesh_names(window))
    return found


def _read_mesh(found):
    """Vertex positions (object space) and each face's corners, read in one pass each."""
    mesh = found.data
    count = len(mesh.vertices)
    flat = np.empty(count * 3, dtype=np.float32)
    mesh.vertices.foreach_get("co", flat)
    faces = len(mesh.polygons)
    start = np.empty(faces, dtype=np.int32)
    total = np.empty(faces, dtype=np.int32)
    mesh.polygons.foreach_get("loop_start", start)
    mesh.polygons.foreach_get("loop_total", total)
    corner = np.empty(len(mesh.loops), dtype=np.int32)
    mesh.loops.foreach_get("vertex_index", corner)
    return flat.reshape(count, 3), start, total, corner


def _world(found, positions):
    matrix = np.array(found.matrix_world, dtype=np.float64)
    return positions.astype(np.float64) @ matrix[:3, :3].T + matrix[:3, 3]


def _box(points, region=None, region_3d=None):
    """A world bounding box and, given a view, the rectangle of region pixels its corners cover (None behind the view)."""
    low, high = points.min(axis=0), points.max(axis=0)
    box = {"min": _vec(low), "max": _vec(high)}
    if region is not None:
        box.update({"region_rect": _corner_rect(region, region_3d, low, high)})
    return box


def _corner_rect(region, region_3d, low, high):
    found = []
    for x in (low[0], high[0]):
        for y in (low[1], high[1]):
            for z in (low[2], high[2]):
                pixel = view3d_utils.location_3d_to_region_2d(region, region_3d, Vector((x, y, z)))
                if pixel is None:
                    return None
                found.append(pixel)
    left = min(pixel.x for pixel in found)
    bottom = min(pixel.y for pixel in found)
    return [round(left, 3), round(bottom, 3), round(max(pixel.x for pixel in found) - left, 3),
            round(max(pixel.y for pixel in found) - bottom, 3)]


def _lag(found):
    """Why found.data may not be what the screen shows. Empty when the positions read are current."""
    reasons = []
    if found.mode == "EDIT":
        reasons.append("edit_mode")
    if getattr(found, "use_dynamic_topology_sculpting", False):
        reasons.append("dyntopo")
    if any(modifier.type == "MULTIRES" for modifier in found.modifiers):
        reasons.append("multires")
    if found.data.shape_keys is not None:
        reasons.append("shape_keys")
    return reasons


def _surface(window, obj, source):
    if source not in ("base", "evaluated"):
        raise BridgeError("bad_arguments", "surface must be base or evaluated")
    lag = _lag(obj)
    if source == "base":
        if any(m.show_viewport and m.type != "MULTIRES" for m in obj.modifiers):
            lag.append("modifiers")
        return obj, {"source": source, "current": not lag, "lag": lag}
    # In ordinary Sculpt Mode Blender updates the original vertex buffer immediately; the evaluated
    # copy can retain pre-stroke positions until saving or leaving the mode (live 5.3 fish trial).
    if obj.mode == "SCULPT" and not lag and not any(m.show_viewport for m in obj.modifiers):
        return obj, {"source": "sculpt_mesh", "current": True, "lag": [], "multires_levels": []}
    evaluated = obj.evaluated_get(window.view_layer.depsgraph)
    # Sculpt PBVH grids and live BMesh edits can be ahead of the dependency graph.
    uncertain = [reason for reason in lag if reason in ("edit_mode", "dyntopo")]
    levels = [m.sculpt_levels if obj.mode == "SCULPT" else m.levels for m in obj.modifiers
              if m.type == "MULTIRES" and m.show_viewport]
    if obj.mode == "SCULPT" and (obj.data.shape_keys or any(m.show_viewport for m in obj.modifiers)):
        uncertain.append("sculpt_evaluated_cache")
    if any(levels) and len(evaluated.data.polygons) <= len(obj.data.polygons):
        uncertain.append("multires_grid_unavailable")
    return evaluated, {"source": source, "current": not uncertain, "lag": uncertain, "multires_levels": levels}


def _topology(found, start, total, corner):
    return (found.data.name, len(found.data.vertices), len(found.data.edges), len(start),
            zlib.crc32(total), zlib.crc32(corner))


def _brush_state(window, mode):
    settings = window.scene.tool_settings
    paint = {"SCULPT": settings.sculpt, "TEXTURE_PAINT": settings.image_paint,
             "VERTEX_PAINT": settings.vertex_paint, "WEIGHT_PAINT": settings.weight_paint}.get(mode)
    brush = getattr(paint, "brush", None)
    if not brush:
        return None
    unified = getattr(paint, "unified_paint_settings", getattr(settings, "unified_paint_settings", None))
    effective = {}
    for field in ("size", "strength", "color", "unprojected_size", "use_locked_size"):
        toggle = "use_unified_" + ("size" if field in ("unprojected_size", "use_locked_size") else field)
        shared = getattr(brush, toggle) if hasattr(brush, toggle) else getattr(unified, toggle, False)
        value = getattr(unified if shared else brush, field, None)
        effective.update({field: {"source": "unified" if shared else "brush",
                                  "value": _vec(value) if field == "color" and value is not None else value}})
    texture = brush.texture
    return {"name": brush.name, "effective": effective, "front_faces_only": brush.use_frontface,
            "type": getattr(brush, "sculpt_brush_type", None) if mode == "SCULPT" else getattr(brush, "image_brush_type", None),
            "stroke_method": brush.stroke_method, "spacing": brush.spacing, "direction": brush.direction,
            "pressure_size": brush.use_pressure_size, "pressure_strength": brush.use_pressure_strength,
            "texture": texture.name if texture else None, "mapping": brush.texture_slot.map_mode,
            "texture_image": getattr(getattr(texture, "image", None), "name", None),
            "texture_scale": _vec(brush.texture_slot.scale), "hardness": getattr(brush, "hardness", None),
            "falloff": getattr(brush, "curve_distance_falloff_preset", getattr(brush, "curve_preset", None))}


def _local_intersections(world, start, total, corner, bounds):
    if len(bounds) != 2 or any(a >= b for a, b in zip(*bounds)):
        raise BridgeError("bad_arguments", "collision_region needs world min and max corners")
    if not len(start):
        return {"checked": True, "candidate_faces": 0, "crossing_pairs": 0}
    # Include every polygon whose box touches the requested feature, including large crossing polygons
    # with no vertex inside. Reindex only these faces before constructing the local BVH.
    vertices = world[corner]
    low = np.minimum.reduceat(vertices, start, axis=0)
    high = np.maximum.reduceat(vertices, start, axis=0)
    ids = np.flatnonzero(np.all(high >= bounds[0], axis=1) & np.all(low <= bounds[1], axis=1))
    if len(ids) > 50000:
        return {"checked": False, "candidate_faces": len(ids), "reason": "narrow the box to at most 50000 faces"}
    if len(ids) < 2:
        return {"checked": True, "candidate_faces": len(ids), "crossing_pairs": 0}
    corners = np.concatenate([corner[start[i]:start[i]+total[i]] for i in ids])
    local, indices = np.unique(corners, return_inverse=True)
    sizes = total[ids]
    offsets = np.cumsum(sizes) - sizes
    polygons = _polygons(offsets, sizes, indices)
    tree = BVHTree.FromPolygons(world[local].tolist(), polygons)
    crossing = [(a, b) for a, b in tree.overlap(tree) if a < b and set(polygons[a]).isdisjoint(polygons[b])]
    return {"checked": True, "candidate_faces": len(ids), "crossing_pairs": len(crossing),
            "face_pair_samples": [[int(ids[a]), int(ids[b])] for a, b in crossing[:FOLD_SAMPLES]]}


def _values(collection, property_name, dtype, size=1):
    values = np.empty(len(collection) * size, dtype=dtype)
    collection.foreach_get(property_name, values)
    return values


def _attribute_summary(mesh, name, dtype):
    attribute = mesh.attributes.get(name)
    if not attribute or not len(attribute.data):
        return None
    values = _values(attribute.data, "value", dtype)
    return {"domain": attribute.domain, "nonzero": int(np.count_nonzero(values)),
            "minimum": float(values.min()), "maximum": float(values.max()), "revision": zlib.crc32(values)}


def _geometry_state(obj):
    if not obj or obj.type != "MESH":
        return None
    mesh = obj.data
    return {"vertices": len(mesh.vertices), "faces": len(mesh.polygons), "base_lag": _lag(obj),
            "dyntopo": bool(obj.use_dynamic_topology_sculpting),
            "symmetry": [obj.use_mesh_mirror_x, obj.use_mesh_mirror_y, obj.use_mesh_mirror_z],
            "mask": _attribute_summary(mesh, ".sculpt_mask", np.float32),
            "face_sets": _attribute_summary(mesh, ".sculpt_face_set", np.int32),
            "topology_revision": [zlib.crc32(_values(mesh.loops, "vertex_index", np.int32)),
                                  zlib.crc32(_values(mesh.polygons, "loop_total", np.int32))],
            "groups": [g.name for g in list(obj.vertex_groups)[:MAX_NAMES]],
            "modifiers": [{"type": m.type, "enabled": m.show_viewport,
                           "sculpt_level": getattr(m, "sculpt_levels", None),
                           "level": getattr(m, "levels", None)} for m in list(obj.modifiers)[:MAX_NAMES]]}


def _paint_state(window, obj):
    if not obj or obj.type != "MESH":
        return None
    paint = window.scene.tool_settings.image_paint
    material = obj.active_material
    images = list(material.texture_paint_images) if material else []
    slot = material.paint_active_slot if material else -1
    image = paint.canvas if paint.mode == "IMAGE" else (images[slot] if 0 <= slot < len(images) else None)
    uv = obj.data.uv_layers.active
    uv_data = _values(uv.uv, "vector", np.float32, 2).reshape(-1, 2) if uv else None
    slots, counts = np.unique(_values(obj.data.polygons, "material_index", np.int32), return_counts=True)
    return {"mode": paint.mode, "target": image.name if image else None, "target_size": list(image.size) if image else None,
            "uv_bounds": None if uv_data is None or not len(uv_data) else [_vec(uv_data.min(0)), _vec(uv_data.max(0))],
            "polygons_per_material": dict(zip(slots.tolist(), counts.tolist())),
            "nodes": [n.type for n in material.node_tree.nodes][:MAX_NAMES] if material and material.node_tree else [],
            "active_slot": obj.active_material_index,
            "materials": [s.material.name if s.material else None for s in list(obj.material_slots)[:MAX_NAMES]],
            "uv": obj.data.uv_layers.active.name if obj.data.uv_layers.active else None}


def _object_state(obj):
    if not obj:
        return None
    return {"name": obj.name, "type": obj.type, "location": _vec(obj.location), "rotation": _vec(obj.rotation_euler),
            "dimensions": _vec(obj.dimensions), "scale": _vec(obj.scale),
            "world_matrix": [_vec(row) for row in obj.matrix_world]}


def _face_geometry(positions, start, total, corner):
    """Each face's centre and its (unnormalised) normal by Newell's method, from the positions just read."""
    faces = len(start)
    owner = np.repeat(np.arange(faces), total)
    first = start[owner]
    place = np.arange(len(corner)) - first
    following = first + (place + 1) % total[owner]
    here = positions[corner].astype(np.float64)
    there = positions[corner[following]].astype(np.float64)
    normal = np.add.reduceat(np.cross(here, there), start, axis=0)
    centre = np.add.reduceat(here, start, axis=0) / total[:, None]
    return centre, normal


def _polygons(start, total, corner):
    if len(total) and int(total.min()) == int(total.max()):
        return corner.reshape(len(total), int(total[0])).tolist()
    flat = corner.tolist()
    return [flat[begin:begin + size] for begin, size in zip(start.tolist(), total.tolist())]


class _Bridge:
    def __init__(self):
        self.sock = None
        self.port = None
        self.token = None
        self.path = None
        self.thread = None
        self.running = False
        self.jobs = queue.Queue()
        self.last_request = 0.0
        self.tree = None
        self.snapshots = {}
        self.stroke_baseline = None

    # ── Commands (main thread) ───────────────────────────────────────────────

    def status(self, args):
        _only(args, ())
        windows = list(bpy.context.window_manager.windows)
        viewports = sum(1 for window in windows for area in window.screen.areas if area.type == "VIEW_3D")
        return {"protocol": PROTOCOL, "blender": bpy.app.version_string, "pid": os.getpid(),
                "file": os.path.basename(bpy.data.filepath), "windows": len(windows), "viewports": viewports,
                "commands": sorted(COMMANDS)}

    def view(self, args):
        _only(args, ("window", "viewport", "project", "unproject"))
        window, index, count, views, chosen = _find_view(args)
        region, region_3d = views[chosen][2], views[chosen][3]
        rays = []
        for pixel in _points(args, "unproject", 2):
            origin, direction = _ray(region, region_3d, pixel)
            rays.append({"origin": _vec(origin), "direction": _vec(direction)})
        return {
            "frame": _frame(window, index, count, views, chosen),
            "viewports": [{"index": position, "region": _rect(entry[2]), "perspective": entry[3].view_perspective,
                           "view_direction": _vec(entry[3].view_rotation @ Vector((0.0, 0.0, -1.0)), 4)}
                          for position, entry in enumerate(views)],
            "projected": [_project(region, region_3d, point) for point in _points(args, "project", 3)],
            "rays": rays,
        }

    def state(self, args):
        _only(args, ("window", "viewport", "parts", "object"))
        window, index, count, views, chosen = _find_view(args)
        frame = _frame(window, index, count, views, chosen)
        parts = _names(args, "parts") or ["object", "brush", "geometry", "paint", "ui"]
        _only(dict.fromkeys(parts), ("object", "brush", "geometry", "paint", "ui"))
        name = _text(args, "object")
        obj = window.view_layer.objects.get(name) if name else window.view_layer.objects.active
        if name and obj is None:
            raise BridgeError("object_not_found", "No object in this view layer has that name")
        active = window.view_layer.objects.active
        brush = _brush_state(window, frame["mode"])
        geometry = _geometry_state(active)
        # Include actual projection and process-local IDs; names can be reused after a file or object switch.
        # Blender rewrites the inactive size representation on a stroke. Only the selected unit gates input.
        guard_brush = dict(brush) if brush else None
        if guard_brush:
            fields = brush["effective"]
            inactive = "unprojected_size" if fields["use_locked_size"]["value"] == "VIEW" else "size"
            guard_brush.update({"effective": {key: value for key, value in fields.items() if key != inactive}})
        context = [window.as_pointer(), views[chosen][2].as_pointer(), getattr(active, "session_uid", None),
                   frame, [_vec(row, 9) for row in views[chosen][3].perspective_matrix],
                   guard_brush, geometry, [_vec(row, 9) for row in active.matrix_world] if active else None]
        out = {"frame": frame, "context_id": "%08x" % zlib.crc32(json.dumps(context, sort_keys=True).encode())}
        if "object" in parts:
            out.update({"object": _object_state(obj), "selected": [o.name for o in window.view_layer.objects
                        if o.select_get(view_layer=window.view_layer)][:MAX_OBJECTS]})
        if "brush" in parts:
            out.update({"brush": brush})
        if "geometry" in parts:
            out.update({"geometry": geometry if obj == active else _geometry_state(obj)})
        if "paint" in parts:
            out.update({"paint": _paint_state(window, obj)})
        if "ui" in parts:
            out.update({"workspace": window.workspace.name,
                        "areas": [{"type": a.type, "region": _rect(a), "tab": getattr(a.spaces.active, "context", None),
                                   "regions": [{"type": r.type, "region": _rect(r)} for r in a.regions]}
                                  for a in window.screen.areas]})
        return out

    def locate(self, args):
        _only(args, ("window", "viewport", "object", "objects", "at", "nearest", "vertex_groups", "surface"))
        window, index, count, views, chosen = _find_view(args)
        region, region_3d = views[chosen][2], views[chosen][3]
        pixels = _points(args, "at", 2)
        near = _points(args, "nearest", 3)
        groups = _names(args, "vertex_groups")
        name = _text(args, "object")
        out = {"frame": _frame(window, index, count, views, chosen)}
        if _flag(args, "objects", False):
            listed = list(window.view_layer.objects)
            out.update({"objects_total": len(listed),
                        "objects": [self._describe(window, entry, region, region_3d) for entry in listed[:MAX_OBJECTS]]})
        if name is None and not (pixels or near or groups):
            return out
        found = _mesh_object(window, name)
        found, source = _surface(window, found, args.get("surface", "base"))
        positions, start, total, corner = _read_mesh(found)
        out.update({"object": found.name, "positions": source,
                    "counts": {"vertices": len(positions), "faces": len(start)}})
        if pixels or near:
            if not len(start):
                raise BridgeError("object_not_found", "That mesh has no faces", meshes=_mesh_names(window))
            tree = self._tree(found, positions, start, total, corner)
            reach = self._reach(found, positions)
            out.update({"hits": [self._hit_report(found, tree, region, region_3d, pixel, reach) for pixel in pixels],
                        "nearest": [self._nearest(found, tree, region, region_3d, point) for point in near]})
        if groups:
            out.update({"vertex_groups": self._group_centres(found, positions, groups, region, region_3d)})
        return out

    def measure(self, args):
        _only(args, ("window", "viewport", "object", "depth", "folds", "self_intersections", "changed", "keep_baseline", "surface", "collision_region"))
        window, index, count, views, chosen = _find_view(args)
        region, region_3d = views[chosen][2], views[chosen][3]
        found = _mesh_object(window, _text(args, "object"))
        found, source = _surface(window, found, args.get("surface", "base"))
        positions, start, total, corner = _read_mesh(found)
        world = _world(found, positions) if len(positions) else np.zeros((1, 3))
        out = {
            "frame": _frame(window, index, count, views, chosen),
            "object": found.name,
            "mode": found.mode,
            "counts": {"vertices": len(positions), "edges": len(found.data.edges), "faces": len(start)},
            "positions": source,
            "modifiers": [modifier.type for modifier in found.modifiers][:MAX_NAMES],
            "bounds": _box(world, region, region_3d),
            "origin": _vec(found.matrix_world.translation),
        }
        if "collision_region" in args:
            out.update({"local_intersections": _local_intersections(world, start, total, corner,
                                                                    _points(args, "collision_region", 3))})
        depth = args.get("depth")
        wants_overlap = _flag(args, "self_intersections", False)
        tree = None
        if len(start) and (depth is not None or wants_overlap):
            tree = self._tree(found, positions, start, total, corner)
        if depth is not None:
            if not isinstance(depth, dict):
                raise BridgeError("bad_arguments", "depth must be an object with columns, rows and an optional rect")
            _only(depth, ("columns", "rows", "rect"))
            out.update({"depth": self._depth(found, tree, region, region_3d, world, depth)})
        if _flag(args, "folds", True) and len(start):
            out.update({"folds": self._folds(found, tree, positions, start, total, corner, region, region_3d,
                                             wants_overlap)})
        if _flag(args, "changed", True):
            out.update({"changed": self._changed(found, positions, _topology(found, start, total, corner), source["source"], _flag(args, "keep_baseline", False),
                                                 region, region_3d)})
        return out

    def stroke_probe(self, args):
        """Read a fixed-topology native stroke against an isolated baseline. All distances are world units."""
        _only(args, ("window", "viewport", "phase", "baseline", "context_id", "at", "groups", "spheres"))
        phase = args.get("phase")
        baseline = self.stroke_baseline
        if phase in ("compare", "release"):
            if not baseline or _text(args, "baseline") != baseline["id"]:
                raise BridgeError("stroke_baseline_lost", "This measurement baseline expired or was replaced")
            if phase == "release":
                self.stroke_baseline = None
                return {"released": True}
            self.stroke_baseline["touched"] = time.monotonic()
        elif phase != "begin":
            raise BridgeError("bad_arguments", "phase must be begin, compare or release")

        where = {k: args[k] for k in ("window", "viewport") if k in args}
        state = self.state(dict(where, parts=["brush"]))
        if state["context_id"] != args.get("context_id") or state["frame"]["mode"] != "SCULPT":
            raise BridgeError("sculpt_context_changed", "View, active sculpt object or brush settings changed")
        window, _index, _count, views, chosen = _find_view(where)
        area, _space, region, rv = views[chosen]
        original = _mesh_object(window, None)
        found, source = _surface(window, original, "evaluated")
        if not source["current"]:
            # 8.0: say why. Any modifier shown in the viewport (Mirror included) can leave the evaluated mesh behind
            # the sculpt, so a checked stroke cannot read what it did.
            shown = [m.type for m in original.modifiers if m.show_viewport]
            why = ("a modifier shown in the viewport (" + ", ".join(shown[:MAX_NAMES]) + ") can leave the evaluated "
                   "mesh behind the sculpt; hide it in the viewport or apply it for checked strokes") if shown else \
                ", ".join(source["lag"]) or "the displayed surface cannot be read"
            raise BridgeError("sculpt_surface_stale", "Displayed sculpt surface is unavailable: " + why,
                              positions=source, modifiers=shown[:MAX_NAMES])
        if not len(found.data.polygons) or len(found.data.vertices) > 2000000:
            raise BridgeError("sculpt_surface_unavailable", "Checked strokes need a nonempty mesh up to two million vertices")
        positions, start, total, corner = _read_mesh(found)
        topology = _topology(found, start, total, corner)
        world = _world(found, positions)
        if phase == "compare":
            if baseline["context"] != state["context_id"] or topology != baseline["topology"]:
                raise BridgeError("sculpt_context_changed", "Mesh correspondence changed; discard this baseline")
            delta = world - baseline["world"]
            distance = np.linalg.norm(delta, axis=1)
            intended = baseline["intended"]
            signed = np.sum(delta[intended] * baseline["normals"], axis=1)
            maximum = float(distance[intended].max())
            half = world[intended][distance[intended] >= maximum * .5] if maximum else None
            return {"half_peak_bounds": _box(half) if half is not None else None,
                    "intended_vertices": int(intended.sum()), "protected_vertices": int((~intended).sum()),
                    "intended_max": float(distance[intended].max()), "signed_min": float(signed.min()),
                    "signed_max": float(signed.max()), "signed_mean": float(signed.mean()),
                    "protected_max": float(distance[~intended].max()), "unmeasured_fraction": 0.0}

        # 8.0: busy only while the other stroke is alive. A live stroke compares within seconds (400 points at 40 ms
        # is 16 s); a baseline nobody has touched for 30 s was abandoned (its server gave up waiting for begin).
        if baseline and time.monotonic() - baseline.get("touched", baseline["at"]) < 30:
            raise BridgeError("blender_bridge_busy", "Another checked stroke is measuring its result")
        groups = _names(args, "groups")
        spheres = _points(args, "spheres", 4)
        if len(spheres) > 8 or len(groups) > 8 or not (groups or spheres):
            raise BridgeError("bad_arguments", "Select the intended surface with up to eight groups or world spheres")
        intended = np.zeros(len(world), dtype=bool)
        for name in groups:
            group = found.vertex_groups.get(name)
            if group is None:
                raise BridgeError("sculpt_region_missing", "An intended vertex group is missing", group=name)
            intended |= np.fromiter((any(m.group == group.index and m.weight > 0 for m in v.groups)
                                     for v in found.data.vertices), dtype=bool, count=len(world))
        for x, y, z, radius in spheres:
            if radius <= 0:
                raise BridgeError("bad_arguments", "Intended sphere radius must be positive")
            intended |= np.linalg.norm(world - (x, y, z), axis=1) <= radius
        if not intended.any() or intended.all():
            raise BridgeError("sculpt_region_missing", "Both intended and protected vertices must exist")
        at = _points(args, "at", 2)
        if not 1 <= len(at) <= 4:
            raise BridgeError("bad_arguments", "Provide one starting sample per stroke (one to four)")
        tree = self._tree(found, positions, start, total, corner)
        reach = self._reach(found, positions)
        for px, py in at:
            obscured = any(r.type != "WINDOW" and r.width > 1 and r.height > 1
                           and r.x <= region.x + px < r.x + r.width and r.y <= region.y + py < r.y + r.height
                           for r in area.regions)
            if obscured or not (0 <= px < region.width and 0 <= py < region.height):
                raise BridgeError("sculpt_target_missed", "Stroke begins outside the unobstructed viewport")
            hit = self._hit(found, tree, region, rv, (px, py), reach)
            if hit is None or not intended[corner[start[hit[2]]:start[hit[2]] + total[hit[2]]]].all():
                raise BridgeError("sculpt_target_missed", "Stroke begins outside the intended surface", hit=_vec(hit[0]) if hit else None)
            origin, direction = _ray(region, rv, (px, py))
            if not rv.is_perspective:
                # Start in front of the scene, including objects well in front of the sculpt's own bounds.
                bounds = (o.matrix_world @ Vector(c) for o in window.view_layer.depsgraph.objects
                          if o.type == "MESH" for c in o.bound_box)
                origin = origin + direction * (min((v - origin).dot(direction) for v in bounds) - 1e-4)
            visible = window.scene.ray_cast(window.view_layer.depsgraph, origin, direction)
            if not visible[0] or visible[4].original != original:
                raise BridgeError("sculpt_target_missed", "Another visible surface obscures the intended stroke")
        normals = np.empty(len(world) * 3, dtype=np.float32)
        found.data.vertices.foreach_get("normal", normals)
        normal_matrix = np.array(found.matrix_world.inverted_safe().to_3x3(), dtype=np.float64)
        selected = normals.reshape(-1, 3)[intended] @ normal_matrix
        selected /= np.maximum(np.linalg.norm(selected, axis=1, keepdims=True), 1e-15)
        token = secrets.token_hex(16)
        self.stroke_baseline = {"id": token, "context": state["context_id"], "topology": topology, "world": world,
                                "at": time.monotonic(), "intended": intended, "normals": selected}
        return {"baseline": token, "positions": source, "intended_vertices": int(intended.sum()),
                "protected_vertices": int((~intended).sum())}

    # ── Pieces ───────────────────────────────────────────────────────────────

    def _describe(self, window, entry, region, region_3d):
        corners = np.array([list(corner) for corner in entry.bound_box], dtype=np.float32)
        world = _world(entry, corners)
        centre = (world.min(axis=0) + world.max(axis=0)) / 2.0
        described = {
            "name": entry.name,
            "type": entry.type,
            "location": _vec(entry.matrix_world.translation),
            "bounds": _box(world, region, region_3d),
            "region": _project(region, region_3d, centre),
            "visible": bool(entry.visible_get(view_layer=window.view_layer)),
            "selected": bool(entry.select_get(view_layer=window.view_layer)),
            "active": entry == window.view_layer.objects.active,
        }
        if entry.type == "MESH":
            described.update({"vertices": len(entry.data.vertices),
                              "vertex_groups": [group.name for group in entry.vertex_groups][:MAX_NAMES]})
        return described

    def _tree(self, found, positions, start, total, corner):
        """A BVH over the positions just read, kept until the mesh changes (object space)."""
        key = (found.name, len(start), zlib.crc32(positions), zlib.crc32(total), zlib.crc32(corner))
        if self.tree is not None and self.tree[0] == key:
            return self.tree[1]
        built = BVHTree.FromPolygons(positions.tolist(), _polygons(start, total, corner))
        self.tree = (key, built)
        return built

    def _reach(self, found, positions):
        """The centre and radius of a sphere around the mesh (world), to start orthographic rays outside it."""
        world = _world(found, positions)
        centre = (world.min(axis=0) + world.max(axis=0)) / 2.0
        radius = float(np.linalg.norm(world.max(axis=0) - centre))
        return Vector(centre.tolist()), radius

    def _hit(self, found, tree, region, region_3d, pixel, reach):
        """The surface under a region pixel: (world point, world normal, face index), or None off the mesh."""
        origin, direction = _ray(region, region_3d, pixel)
        if not region_3d.is_perspective:
            # An orthographic ray starts on a plane that can sit inside a large mesh; start behind the whole of it.
            origin = origin + direction * ((reach[0] - origin).dot(direction) - reach[1] * 1.01 - 1e-5)
        inverse = found.matrix_world.inverted_safe()
        location, normal, face, _distance = tree.ray_cast(inverse @ origin, (inverse.to_3x3() @ direction).normalized())
        if location is None:
            return None
        return found.matrix_world @ location, (inverse.to_3x3().transposed() @ normal).normalized(), face

    def _hit_report(self, found, tree, region, region_3d, pixel, reach):
        hit = self._hit(found, tree, region, region_3d, pixel, reach)
        if hit is None:
            return {"region": [pixel[0], pixel[1]], "hit": False}
        origin, _direction = _ray(region, region_3d, pixel)
        report = {"region": [pixel[0], pixel[1]], "hit": True, "location": _vec(hit[0]), "normal": _vec(hit[1], 4),
                  "face": hit[2]}
        if region_3d.is_perspective:
            report.update({"distance": round((hit[0] - origin).length, 6)})
        return report

    def _nearest(self, found, tree, region, region_3d, point):
        inverse = found.matrix_world.inverted_safe()
        location, normal, face, _distance = tree.find_nearest(inverse @ Vector(point))
        if location is None:
            return {"point": list(point), "found": False}
        world = found.matrix_world @ location
        return {"point": list(point), "found": True, "location": _vec(world),
                "normal": _vec((inverse.to_3x3().transposed() @ normal).normalized(), 4), "face": face,
                "distance": round((world - Vector(point)).length, 6), "region": _project(region, region_3d, world)}

    def _group_centres(self, found, positions, groups, region, region_3d):
        """The centre of each named vertex group: the weighted mean of its vertices, in world space."""
        if len(positions) > GROUP_MAX_VERTICES:
            return [{"name": name, "skipped": "more than %d vertices" % GROUP_MAX_VERTICES} for name in groups]
        wanted = {}
        for name in groups:
            group = found.vertex_groups.get(name)
            if group is not None:
                wanted.setdefault(group.index, name)
        members = {index: ([], []) for index in wanted}
        if wanted:
            for vertex in found.data.vertices:
                for membership in vertex.groups:
                    bucket = members.get(membership.group)
                    if bucket is not None and membership.weight > 0.0:
                        bucket[0].append(vertex.index)
                        bucket[1].append(membership.weight)
        by_name = {name: members[index] for index, name in wanted.items()}
        centres = []
        for name in groups:
            bucket = by_name.get(name)
            if bucket is None:
                centres.append({"name": name, "found": False})
            elif not bucket[0]:
                centres.append({"name": name, "found": True, "vertices": 0})
            else:
                weights = np.array(bucket[1], dtype=np.float64)
                local = (positions[np.array(bucket[0], dtype=np.int64)].astype(np.float64) * weights[:, None]).sum(axis=0) / weights.sum()
                world = found.matrix_world @ Vector(local.tolist())
                centres.append({"name": name, "found": True, "vertices": len(bucket[0]), "location": _vec(world),
                                "region": _project(region, region_3d, world)})
        return centres

    def _depth(self, found, tree, region, region_3d, world, depth):
        """How far the surface stands in front of the plane through the object's origin that faces the viewer."""
        columns = _integer(depth, "columns", 1, MAX_GRID, 9)
        rows = _integer(depth, "rows", 1, MAX_GRID, 9)
        rect = depth.get("rect")
        if rect is None:
            rect = self._screen_box(region, region_3d, world)
        elif not isinstance(rect, list) or len(rect) != 4:
            raise BridgeError("bad_arguments", "depth.rect needs four numbers: x, y, width, height in region pixels")
        left, bottom, width, height = (_number(part, "depth.rect") for part in rect)
        if width <= 0 or height <= 0:
            raise BridgeError("bad_arguments", "depth.rect needs a positive width and height")
        report = {"columns": columns, "rows": rows, "rect": [round(left, 3), round(bottom, 3), round(width, 3), round(height, 3)],
                  "reference": "object_origin_plane_toward_viewer"}
        if tree is None:
            report.update({"values": [[None] * columns for _row in range(rows)], "hits": 0, "min": None, "max": None})
            return report
        toward = -(region_3d.view_rotation @ Vector((0.0, 0.0, -1.0)))
        plane = found.matrix_world.translation
        centre = (world.min(axis=0) + world.max(axis=0)) / 2.0
        reach = (Vector(centre.tolist()), float(np.linalg.norm(world.max(axis=0) - centre)))
        values = []
        seen = []
        for row in range(rows):
            line = []
            for column in range(columns):
                pixel = (left + (column + 0.5) * width / columns, bottom + height - (row + 0.5) * height / rows)
                hit = self._hit(found, tree, region, region_3d, pixel, reach)
                if hit is None:
                    line.append(None)
                    continue
                value = round((hit[0] - plane).dot(toward), 6)
                line.append(value)
                seen.append(value)
            values.append(line)
        report.update({"values": values, "hits": len(seen), "min": min(seen) if seen else None,
                       "max": max(seen) if seen else None})
        return report

    def _screen_box(self, region, region_3d, world):
        """The mesh's bounding box as a rectangle of region pixels, clipped to the region; the region when it is unknown."""
        whole = [0.0, 0.0, float(region.width), float(region.height)]
        rect = _corner_rect(region, region_3d, world.min(axis=0), world.max(axis=0))
        if rect is None:
            return whole
        left, bottom = max(0.0, rect[0]), max(0.0, rect[1])
        right, top = min(float(region.width), rect[0] + rect[2]), min(float(region.height), rect[1] + rect[3])
        if right - left < 1.0 or top - bottom < 1.0:
            return whole
        return [left, bottom, right - left, top - bottom]

    def _folds(self, found, tree, positions, start, total, corner, region, region_3d, wants_overlap):
        """Faces that point back at the middle of the mesh, and (when asked) faces that pass through others."""
        centre, normal = _face_geometry(positions, start, total, corner)
        middle = (positions.min(axis=0) + positions.max(axis=0)).astype(np.float64) / 2.0
        inward = np.flatnonzero(((centre - middle) * normal).sum(axis=1) < 0.0)
        report = {"faces": len(start), "inward_faces": int(len(inward))}
        if len(inward):
            where = _world(found, centre[inward])
            picks = np.unique(np.linspace(0, len(inward) - 1, min(FOLD_SAMPLES, len(inward))).astype(np.int64))
            report.update({"inward_bounds": _box(where, region, region_3d),
                           "inward_samples": [{"location": _vec(where[pick]),
                                               "region": _project(region, region_3d, where[pick].tolist())}
                                              for pick in picks.tolist()]})
        if not wants_overlap:
            return report
        if len(start) > SELF_INTERSECT_MAX_FACES:
            report.update({"self_intersecting_faces": None,
                           "self_intersections_skipped": "more than %d faces" % SELF_INTERSECT_MAX_FACES})
            return report
        crossing = sorted({face for pair in tree.overlap(tree) for face in pair})
        report.update({"self_intersecting_faces": len(crossing)})
        if crossing:
            report.update({"self_intersecting_bounds": _box(_world(found, centre[np.array(crossing, dtype=np.int64)]),
                                                            region, region_3d)})
        return report

    def _changed(self, found, positions, topology, source, keep, region=None, region_3d=None):
        """What moved since the last measure of this object: by vertex when the mesh kept its vertices, by cell after a remesh."""
        key = (found.original.session_uid, source)
        before = self.snapshots.get(key)
        now = {"positions": positions.copy(), "topology": topology, "at": time.time()}
        if before is None:
            self.snapshots.update({key: now})
            return {"baseline": True}
        report = {"baseline": False, "seconds": round(now["at"] - before["at"], 3)}
        old = before["positions"]
        if old.shape == positions.shape and before["topology"] == topology:
            matrix = np.array(found.matrix_world, dtype=np.float64)[:3, :3]
            moved_by = np.linalg.norm((positions.astype(np.float64) - old) @ matrix.T, axis=1) if len(positions) else np.zeros(0)
            size = float(np.linalg.norm(positions.max(axis=0) - positions.min(axis=0))) if len(positions) else 0.0
            moved = np.flatnonzero(moved_by > max(size, 1e-9) * 1e-6)
            report.update({"topology_changed": False, "vertices_moved": int(len(moved))})
            if len(moved):
                where = _world(found, positions[moved])
                report.update({"max_move": round(float(moved_by[moved].max()), 6),
                               "mean_move": round(float(moved_by[moved].mean()), 6),
                               "bounds": _box(where, region, region_3d), "centre": _vec(where.mean(axis=0))})
        else:
            report.update({"topology_changed": True, "vertices_before": int(len(old)), "vertices_now": int(len(positions))})
            report.update(self._changed_cells(found, old, positions, region, region_3d))
        if not keep:
            self.snapshots.update({key: now})
        return report

    def _changed_cells(self, found, old, new, region=None, region_3d=None):
        """After a remesh no vertex matches: hash positions per cell of a coarse grid and report the cells that differ."""
        if not len(old) or not len(new):
            return {"cells_changed": None}
        low = np.minimum(old.min(axis=0), new.min(axis=0)).astype(np.float64)
        high = np.maximum(old.max(axis=0), new.max(axis=0)).astype(np.float64)
        cell = max(float((high - low).max()) / CHANGE_CELLS, 1e-9)
        side = CHANGE_CELLS + 1
        quantum = cell / 4096.0

        def digest(points):
            exact = points.astype(np.float64)
            index = np.minimum(np.floor((exact - low) / cell).astype(np.int64), CHANGE_CELLS)
            key = index[:, 0] + side * index[:, 1] + side * side * index[:, 2]
            fine = np.round((exact - low) / quantum).astype(np.int64)
            mixed = (fine[:, 0] * 73856093) ^ (fine[:, 1] * 19349663) ^ (fine[:, 2] * 83492791)
            tally = np.zeros(side ** 3, dtype=np.int64)
            np.add.at(tally, key, mixed)
            return np.bincount(key, minlength=side ** 3), tally

        count_old, hash_old = digest(old)
        count_new, hash_new = digest(new)
        used = np.flatnonzero((count_old > 0) | (count_new > 0))
        differs = np.flatnonzero((count_old != count_new) | (hash_old != hash_new))
        if not len(differs):
            return {"cells": int(len(used)), "cells_changed": 0}
        corner_low = np.stack([differs % side, (differs // side) % side, differs // (side * side)], axis=1) * cell + low
        corners = np.concatenate([corner_low, corner_low + cell])
        return {"cells": int(len(used)), "cells_changed": int(len(differs)), "cell_size": round(cell, 6),
                "bounds": _box(_world(found, corners.astype(np.float32)), region, region_3d)}

    # ── The socket (its own threads: no bpy here) ────────────────────────────

    def start(self):
        if self.running:
            return
        listener = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        listener.bind((HOST, 0))
        listener.listen(8)
        self.sock = listener
        self.port = listener.getsockname()[1]
        self.token = secrets.token_hex(32)
        self.running = True
        self.path = _write_discovery(self.port, self.token)
        self.thread = threading.Thread(target=self._accept, name="computer-use-bridge", daemon=True)
        self.thread.start()
        bpy.app.timers.register(self._pump, first_interval=0.1, persistent=True)
        atexit.register(self.stop)

    def stop(self):
        if not self.running:
            return
        self.running = False
        try:
            self.sock.close()
        except OSError:
            pass
        _remove_discovery(self.path, self.token)
        self.tree = None
        self.snapshots = {}
        self.stroke_baseline = None

    def _accept(self):
        while self.running:
            try:
                connection, _address = self.sock.accept()
            except OSError:
                return
            threading.Thread(target=self._client, args=(connection,), daemon=True).start()

    def _client(self, connection):
        pending = b""
        try:
            connection.settimeout(IDLE_TIMEOUT)
            while self.running:
                chunk = connection.recv(65536)
                if not chunk:
                    return
                pending += chunk
                if len(pending) > MAX_LINE:
                    _send(connection, {"ok": False, "error": "bad_request", "message": "request too large"})
                    return
                while b"\n" in pending:
                    line, pending = pending.split(b"\n", 1)
                    reply, keep = self._answer(line)
                    _send(connection, reply)
                    if not keep:
                        return
        except OSError:
            return
        finally:
            try:
                connection.close()
            except OSError:
                pass

    def _answer(self, line):
        """Check the token and the shape here, then wait for the main thread to do the work."""
        try:
            request = json.loads(line.decode("utf-8"))
        except (ValueError, UnicodeDecodeError):
            return {"ok": False, "error": "bad_request", "message": "a request is one line of JSON"}, False
        if not isinstance(request, dict):
            return {"ok": False, "error": "bad_request", "message": "a request is a JSON object"}, False
        ident = request.get("id")
        if not isinstance(ident, (int, str)) or isinstance(ident, bool):
            ident = None
        token = request.get("token")
        if not isinstance(token, str) or not hmac.compare_digest(token.encode("utf-8"), self.token.encode("utf-8")):
            return {"id": ident, "ok": False, "error": "bad_token", "message": "the token does not match this Blender"}, False
        command = request.get("command")
        args = request.get("args", {})
        if not isinstance(command, str) or command not in COMMANDS or not isinstance(args, dict):
            return {"id": ident, "ok": False, "error": "bad_arguments",
                    "message": "command must be one of: " + ", ".join(sorted(COMMANDS))}, True
        job = {"command": command, "args": args, "done": threading.Event(), "reply": None, "dropped": False}
        self.last_request = time.monotonic()
        self.jobs.put(job)
        if not job["done"].wait(ANSWER_TIMEOUT):
            job.update({"dropped": True})
            return {"id": ident, "ok": False, "error": "busy",
                    "message": "Blender's main thread did not answer in %d s" % ANSWER_TIMEOUT}, True
        reply = dict(job["reply"])
        reply.update({"id": ident})
        return reply, True

    def _pump(self):
        """On Blender's main thread: answer what the socket threads queued. Returns the delay to the next look."""
        if not self.running:
            return None
        while True:
            try:
                job = self.jobs.get_nowait()
            except queue.Empty:
                break
            if job["dropped"]:
                continue
            job.update({"reply": self._run(job["command"], job["args"])})
            job["done"].set()
        return 0.02 if time.monotonic() - self.last_request < 2.0 else 0.1

    def _run(self, command, args):
        try:
            handlers = {"status": self.status, "view": self.view, "locate": self.locate, "measure": self.measure, "state": self.state, "stroke_probe": self.stroke_probe}
            return {"ok": True, "result": handlers[command](args)}
        except BridgeError as refusal:
            reply = {"ok": False, "error": refusal.code, "message": str(refusal)}
            reply.update(refusal.details)
            return reply
        except Exception as failure:  # a bug here must not end the timer
            return {"ok": False, "error": "bridge_error", "message": "%s: %s" % (type(failure).__name__, failure)}


COMMANDS = ("status", "view", "locate", "measure", "state", "stroke_probe")


def _send(connection, reply):
    connection.sendall(json.dumps(reply, separators=(",", ":"), allow_nan=False).encode("utf-8") + b"\n")


# ── The discovery file ───────────────────────────────────────────────────────

def _discovery_dir():
    named = os.environ.get("COMPUTER_USE_BLENDER_BRIDGE_DIR")
    return named if named else os.path.join(os.path.expanduser("~"), ".computer-use-mcp", "blender-bridge")


def _write_discovery(port, token):
    """Port and token where only this user can read them. O_EXCL after an unlink, so a planted link is never followed."""
    folder = _discovery_dir()
    if not os.path.isdir(folder):
        os.makedirs(folder, mode=0o700, exist_ok=True)
    path = os.path.join(folder, "%d.json" % os.getpid())
    try:
        os.unlink(path)
    except FileNotFoundError:
        pass
    handle = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(handle, "w", encoding="utf-8") as out:
        json.dump({"protocol": PROTOCOL, "port": port, "token": token, "pid": os.getpid(),
                   "blender": bpy.app.version_string, "started": time.time()}, out)
    return path


def _remove_discovery(path, token):
    """Remove the file only while it is still this bridge's (another start of the add-on may have replaced it)."""
    try:
        with open(path, "r", encoding="utf-8") as source:
            if json.load(source).get("token") != token:
                return
        os.unlink(path)
    except (OSError, ValueError, AttributeError):
        pass


_BRIDGE = _Bridge()


def register():
    _BRIDGE.start()


def unregister():
    _BRIDGE.stop()


if __name__ == "__main__":
    register()
