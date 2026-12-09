# The same bridge as a Blender extension: zip this folder (or `blender --command extension build`) and install the zip.
# computer_use_bridge.py is the whole add-on; it can also be run with --python or installed alone as a single file.
from .computer_use_bridge import register, unregister  # noqa: F401
