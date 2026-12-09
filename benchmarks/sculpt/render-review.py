"""Render matched review plates from registered candidate and reference .blend files in separate runs.
Run inside background Blender. Does not save changes to the input file.
"""
import argparse
import json
from pathlib import Path
import sys

import bpy
from mathutils import Vector

parser = argparse.ArgumentParser()
parser.add_argument("setup", type=Path, help="Shared camera, lighting, frames and evidence specification")
parser.add_argument("directory", type=Path)
args = parser.parse_args(sys.argv[sys.argv.index("--") + 1:])
spec = json.loads(args.setup.read_text())
args.directory.mkdir(parents=True, exist_ok=False)
scene = bpy.context.scene
scene.render.engine = "CYCLES"
scene.cycles.device = "CPU"
scene.cycles.samples = spec.get("samples", 32)
scene.render.resolution_x, scene.render.resolution_y = spec.get("resolution", [768, 768])
scene.render.resolution_percentage = 100
scene.render.image_settings.file_format = "PNG"
scene.view_settings.view_transform = spec.get("view_transform", "AgX")
scene.view_settings.look = "None"
scene.view_settings.exposure = spec.get("exposure", 0)
scene.view_settings.gamma = 1
for lamp in scene.objects:
    if lamp.type == "LIGHT":
        lamp.hide_render = True
world = bpy.data.worlds.new("Review background")
world.use_nodes = True
world.node_tree.nodes.get("Background").inputs["Color"].default_value = (.18, .18, .18, 1)
world.node_tree.nodes.get("Background").inputs["Strength"].default_value = .3
scene.world = world
scene.use_nodes = False
scene.render.use_sequencer = False
camera = bpy.data.cameras.new("Registered review camera")
eye = bpy.data.objects.new(camera.name, camera)
scene.collection.objects.link(eye)
scene.camera = eye
camera.lens = spec["lens_mm"]
camera.sensor_width = 36
camera.clip_start = .0001
clay = bpy.data.materials.new("Neutral review clay")
clay.use_nodes = True
shader = clay.node_tree.nodes.get("Principled BSDF")
shader.inputs["Base Color"].default_value = (.35,.35,.35,1)
shader.inputs["Roughness"].default_value = .6
target = Vector(spec["look_at"])
lamp_data = bpy.data.lights.new("Review area light", "AREA")
lamp = bpy.data.objects.new(lamp_data.name, lamp_data)
scene.collection.objects.link(lamp)
lamp_data.energy = spec["light_watts"]
lamp_data.shape = "DISK"
lamp_data.size = spec["light_diameter"]
evidence = []
for pose in spec["poses"]:
    scene.frame_set(pose["frame"])
    for view, position in spec["cameras"].items():
        eye.location = position
        eye.rotation_euler = (target-eye.location).to_track_quat("-Z", "Y").to_euler()
        for light, location in spec["lights"].items():
            lamp.location = location
            lamp.rotation_euler = (target-lamp.location).to_track_quat("-Z","Y").to_euler()
            for material in ("clay", "appearance"):
                bpy.context.view_layer.material_override = clay if material == "clay" else None
                filename = f"{len(evidence):04d}.png"
                scene.render.filepath = str(args.directory.resolve() / filename)
                bpy.ops.render.render(write_still=True)
                evidence.append({"file": filename, "pose": pose, "view": view, "light": light, "material": material})
(args.directory / "review.json").write_text(json.dumps({"source": bpy.data.filepath, "registered_setup": spec,
    "evidence": evidence, "review": {"neutral_geometry": None, "appearance": None, "deformation": None,
    "reviewer": None, "observations": [], "inherited_assets": [], "authored_geometry": []}}, indent=2))
