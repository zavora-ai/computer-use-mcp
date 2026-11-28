# Read-back fixture for the sculpt tests: runs a Python snippet dropped in $PROBE_DIR/cmd.py inside Blender and writes
# what it put in `res` to cmd_result.json. Start Blender with `--python fixture.py` and PROBE_DIR set.
# It sets up scenes and reads results (vertex positions, the view's mapping). It is never used to make a stroke: every
# stroke under test goes through computer-use-mcp's mouse and keyboard. The planned read-only bridge replaces it.
import bpy, json, os, traceback
DIR = os.environ.get("PROBE_DIR")
CMD = os.path.join(DIR, "cmd.py")

def ctx():
    win = bpy.context.window_manager.windows[0]
    for area in win.screen.areas:
        if area.type == 'VIEW_3D':
            region = next(r for r in area.regions if r.type == 'WINDOW')
            return dict(window=win, screen=win.screen, area=area, region=region)
    return dict(window=win, screen=win.screen)

def tick():
    try:
        if os.path.exists(CMD):
            src = open(CMD).read(); os.remove(CMD)
            res = {}
            try:
                with bpy.context.temp_override(**ctx()):
                    exec(src, {"bpy": bpy, "res": res, "ctx": ctx})
                res["ok"] = True
            except Exception:
                res["error"] = traceback.format_exc()
            tmp = os.path.join(DIR, "cmd_result.json.tmp")
            json.dump(res, open(tmp, "w"), default=str); os.replace(tmp, os.path.join(DIR, "cmd_result.json"))
    except Exception:
        open(os.path.join(DIR, "fixture_err.txt"), "a").write(traceback.format_exc())
    return 0.1

bpy.app.timers.register(tick, first_interval=1.0, persistent=True)
