// Exploration: is the ray walk right? A cube, then the skull's topmost triangle.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parse_obj_mesh_raw } from "../src/reference";
import { build_triangle_cells } from "../src/triangle_cells";
import { triangle_face_visibility } from "../src/mesh_outer_wall";
import { ray_crossings } from "../src/mesh_outward_winding";

// cube
const cube_positions = [];
for (const x of [-1, 1]) for (const y of [-1, 1]) for (const z of [-1, 1]) cube_positions.push([x * 10, y * 10, z * 10]);
const faces = [[0, 1, 3, 2], [4, 6, 7, 5], [0, 4, 5, 1], [2, 3, 7, 6], [0, 2, 6, 4], [1, 5, 7, 3]];
const cube: number[] = [];
for (const [a, b, c, d] of faces) for (const index of [a, b, c, a, c, d]) cube.push(...cube_positions[index]);
const cube_corners = Float64Array.from(cube);
const cube_visibility = triangle_face_visibility(cube_corners, 12, build_triangle_cells(cube_corners, 12));
console.log(`cube front ${[...cube_visibility.front].map((v) => v.toFixed(2)).join(" ")}`);
console.log(`cube back  ${[...cube_visibility.back].map((v) => v.toFixed(2)).join(" ")}`);

const here = path.dirname(fileURLToPath(import.meta.url));
const raw = parse_obj_mesh_raw(fs.readFileSync(path.join(here, "../../data/reference-models/z-anatomy-head-skull.obj"), "utf8"))!;
const corners: number[] = [];
for (const index of raw.triangle_indices) corners.push(raw.positions[index].x, raw.positions[index].y, raw.positions[index].z);
const skull = Float64Array.from(corners);
const triangle_count = skull.length / 9;
// the triangle with the highest centre on each axis
for (let axis = 0; axis < 3; axis++) {
  let best = 0, best_value = -Infinity;
  for (let t = 0; t < triangle_count; t++) {
    const value = (skull[t * 9 + axis] + skull[t * 9 + 3 + axis] + skull[t * 9 + 6 + axis]) / 3;
    if (value > best_value) { best_value = value; best = t; }
  }
  const one = skull.slice(best * 9, best * 9 + 9);
  const cells = build_triangle_cells(skull, triangle_count);
  const visibility = triangle_face_visibility(skull, triangle_count, cells);
  const center = [0, 1, 2].map((a) => (one[a] + one[3 + a] + one[6 + a]) / 3);
  const out = [0, 0, 0]; out[axis] = 1;
  const crossings = ray_crossings(skull, triangle_count, center[0] + out[0] * 0.05, center[1] + out[1] * 0.05, center[2] + out[2] * 0.05, out[0] + 0.01, out[1] + 0.013, out[2] + 0.017);
  console.log(`skull top on axis ${axis}: triangle ${best} at ${center.map((v) => v.toFixed(1)).join(",")}: front ${visibility.front[best].toFixed(2)} back ${visibility.back[best].toFixed(2)}; brute crossings going out along +axis ${crossings}`);
  let low = 0;
  for (let t = 0; t < triangle_count; t++) if (Math.max(visibility.front[t], visibility.back[t]) < 0.1) low++;
  if (axis === 0) console.log(`  low ${low}; cells ${cells.cells_x}x${cells.cells_y}x${cells.cells_z}`);
}
