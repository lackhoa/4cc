#!/usr/bin/env bash
# Step 7g: one speed measurement of the code as it is (no pictures): the edit and camera
# sub-timers twice on the whole document (<name>_a/_b) and twice on the leg-only document
# (<name>_leg_a/_leg_b). Same as measure_7f.sh but the leg runs twice too.
# Usage (in the background): bash tmp/measure_7g.sh <name>
set -u
cd "$(dirname "$0")/.."
name="$1"
log="tmp/measure.$name.log"
: > "$log"
for run in a b; do
  timeout 400 node tmp/profile_skull_edit_frames.mjs "${name}_$run" >> "$log" 2>&1
  timeout 400 node tmp/profile_skull_camera_frames.mjs "${name}_$run" >> "$log" 2>&1
  PROFILE_DOCUMENT=skull-zanatomy.leg-only-for-profiling.json timeout 400 node tmp/profile_skull_edit_frames.mjs "${name}_leg_$run" >> "$log" 2>&1
  PROFILE_DOCUMENT=skull-zanatomy.leg-only-for-profiling.json timeout 400 node tmp/profile_skull_camera_frames.mjs "${name}_leg_$run" >> "$log" 2>&1
done
echo "measure_7g $name done" >> "$log"
