#!/bin/bash
# launch.sh <work-dir> [x y w h] [file.blend]: start a scratch Blender for the sculpt tests, with its own settings folder and
# the read-only bridge. Prints the pid. The work dir gets probe/, shots/ and bluser/.
#
# 8.0: the research harnesses (brush-tests.mjs, anatomy-run.mjs, sculpt.mjs) also need fixture.py, which runs any Python
# written to <work-dir>/probe/cmd.py inside Blender. It is loaded only with SCULPT_FIXTURE=1, in a source checkout (the
# npm package leaves it out), and only for a scratch Blender with its own settings folder.
set -e
WORK=${1:?work dir}; X=${2:-1100}; Y=${3:-40}; W=${4:-1400}; H=${5:-980}
HERE=$(cd "$(dirname "$0")" && pwd)
BLENDER=${BLENDER:-/Applications/Blender.app/Contents/MacOS/Blender}
mkdir -p "$WORK/probe" "$WORK/shots" "$WORK/bluser"
FIXTURE=()
if [ "${SCULPT_FIXTURE:-}" = "1" ]; then
  [ -f "$HERE/fixture.py" ] || { echo "SCULPT_FIXTURE=1 needs fixture.py from a source checkout" >&2; exit 2; }
  FIXTURE=(--python "$HERE/fixture.py")
fi
PROBE_DIR="$WORK/probe" BLENDER_USER_RESOURCES="$WORK/bluser" \
  "$BLENDER" -p "$X" "$Y" "$W" "$H" ${6:+"$6"} --python "$HERE/../../../libexec/blender-bridge/computer_use_bridge.py" "${FIXTURE[@]}" > "$WORK/probe/blender.log" 2>&1 &
echo $! > "$WORK/probe/blender.pid"; echo "pid $!"
