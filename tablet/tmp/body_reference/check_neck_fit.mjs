// plan-body-reference-model.md step 3: does the top vertebra sit under the skull?
// Both files are in the same frame (mm, Blender axes, z up), so this is checked on the files
// as stored; the tablet moves both through the same transform.
// Prints the nearest skull vertex to the atlas (C1) and the gap between the atlas's top
// faces and the skull's occipital condyles.
// Run from tablet/: node tmp/body_reference/check_neck_fit.mjs
import fs from "node:fs";

function read_obj_objects(path) {
  const positions = [];
  const objects = new Map(); // name -> set of vertex indices
  let current = null;
  for (const line of fs.readFileSync(path, "utf8").split("\n")) {
    const parts = line.trim().split(/\s+/);
    if (parts[0] === "v") positions.push([+parts[1], +parts[2], +parts[3]]);
    if (parts[0] === "o") {
      current = new Set();
      objects.set(parts.slice(1).join(" "), current);
    }
    if (parts[0] === "f") for (const corner of parts.slice(1)) current?.add(parseInt(corner.split("/")[0], 10) - 1);
  }
  return { positions, objects };
}

const skull = read_obj_objects("../data/reference-models/z-anatomy-head-skull.obj");
const skeleton = read_obj_objects("../data/reference-models/z-anatomy-body-skeleton.obj");
const atlas_points = [...skeleton.objects.get("Atlas (C1)")].map((index) => skeleton.positions[index]);
const atlas_top_z = Math.max(...atlas_points.map((p) => p[2]));
console.log(`atlas: ${atlas_points.length} vertices, top z ${atlas_top_z.toFixed(1)} mm`);

let nearest = { distance: Infinity, atlas: null, skull: null };
for (const a of atlas_points) {
  for (const s of skull.positions) {
    const distance = Math.hypot(a[0] - s[0], a[1] - s[1], a[2] - s[2]);
    if (distance < nearest.distance) nearest = { distance, atlas: a, skull: s };
  }
}
const format = (p) => p.map((value) => value.toFixed(1)).join(", ");
console.log(`nearest skull vertex to the atlas: ${nearest.distance.toFixed(2)} mm (atlas ${format(nearest.atlas)}, skull ${format(nearest.skull)})`);

// The skull's vertices within 15 mm of the atlas: the condyles. How many lie below the atlas's top?
const near_skull = skull.positions.filter((s) => atlas_points.some((a) => Math.hypot(a[0] - s[0], a[1] - s[1], a[2] - s[2]) < 15));
const lowest_near_skull_z = Math.min(...near_skull.map((p) => p[2]));
console.log(`skull vertices within 15 mm of the atlas: ${near_skull.length}, lowest z ${lowest_near_skull_z.toFixed(1)} mm`);
for (const limit of [1, 2, 3, 5]) {
  const count = atlas_points.filter((a) => skull.positions.some((s) => Math.hypot(a[0] - s[0], a[1] - s[1], a[2] - s[2]) < limit)).length;
  console.log(`atlas vertices within ${limit} mm of a skull vertex: ${count}`);
}
