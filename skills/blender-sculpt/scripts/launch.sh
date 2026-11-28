#!/bin/bash
# launch.sh <work-dir> [x y w h] [file.blend]: start a scratch Blender for the sculpt tests, with its own settings folder and the
# read-back fixture. Prints the pid. The work dir gets probe/, shots/ and bluser/.
set -e
WORK=${1:?work dir}; X=${2:-1100}; Y=${3:-40}; W=${4:-1400}; H=${5:-980}
HERE=$(cd "$(dirname "$0")" && pwd)
mkdir -p "$WORK/probe" "$WORK/shots" "$WORK/bluser"
PROBE_DIR="$WORK/probe" BLENDER_USER_RESOURCES="$WORK/bluser" \
  /Applications/Blender.app/Contents/MacOS/Blender -p "$X" "$Y" "$W" "$H" ${6:+"$6"} --python "$HERE/fixture.py" > "$WORK/probe/blender.log" 2>&1 &
echo $! > "$WORK/probe/blender.pid"; echo "pid $!"
