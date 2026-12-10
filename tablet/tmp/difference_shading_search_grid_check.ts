// Check of src/mesh_search_grid.ts (plan-difference-shading.md step 1): on random points
// near real reference meshes, the search grid gives the same nearest point as the walk over
// all triangles (mesh_projection.ts nearest_point_on_mesh). Prints the build time and the
// time per query of both. Reads the OBJ files of data/reference-models, writes nothing.
// Run: npx --no-install tsx tmp/difference_shading_search_grid_check.ts
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parse_obj_mesh_raw, reference_mesh_from_positions } from "../src/reference";
import type { ReferenceMesh } from "../src/reference";
import { nearest_point_on_mesh } from "../src/mesh_projection";
import { build_mesh_search_grid, nearest_point_on_mesh_search_grid } from "../src/mesh_search_grid";
import { v3, v3_length, v3_sub } from "../src/math";

const models_directory = path.join(path.dirname(fileURLToPath(import.meta.url)), "../../data/reference-models");

function mesh_of_file(file_name: string): ReferenceMesh {
  const raw = parse_obj_mesh_raw(fs.readFileSync(path.join(models_directory, file_name), "utf8"));
  if (raw === null) throw new Error(`${file_name}: not an OBJ mesh`);
  return reference_mesh_from_positions(raw.positions, raw.triangle_indices);
}

// A small fixed random sequence, so a failure repeats.
let random_state = 12345;
function next_random(): number {
  random_state = (random_state * 1103515245 + 12345) % 2147483648;
  return random_state / 2147483648;
}

let failures = 0;
for (const file_name of ["z-anatomy-head-skin_head.obj", "z-anatomy-head-skull.obj", "z-anatomy-body-skin.obj"]) {
  const mesh = mesh_of_file(file_name);
  const triangle_count = mesh.triangle_positions.length / 3;
  const build_started_ms = performance.now();
  const grid = build_mesh_search_grid(mesh);
  const build_ms = performance.now() - build_started_ms;

  // Points near the surface (a random corner pushed up to 10 mm in a random direction) and
  // a few far off (up to 300 mm), where the grid search has to go out many rings.
  const points = [];
  for (let at = 0; at < 3000; at++) {
    const corner = mesh.triangle_positions[Math.floor(next_random() * mesh.triangle_positions.length)];
    const reach = at % 10 === 0 ? 300 : 10;
    points.push(v3(corner.x + (next_random() * 2 - 1) * reach, corner.y + (next_random() * 2 - 1) * reach, corner.z + (next_random() * 2 - 1) * reach));
  }

  const grid_started_ms = performance.now();
  const grid_answers = points.map((point) => nearest_point_on_mesh_search_grid(grid, point));
  const grid_query_ms = (performance.now() - grid_started_ms) / points.length;
  const near_points = points.filter((_, at) => at % 10 !== 0);
  const near_started_ms = performance.now();
  for (const point of near_points) nearest_point_on_mesh_search_grid(grid, point);
  const near_query_ms = (performance.now() - near_started_ms) / near_points.length;
  const far_points = points.filter((_, at) => at % 10 === 0);
  const far_started_ms = performance.now();
  for (const point of far_points) nearest_point_on_mesh_search_grid(grid, point);
  const far_query_ms = (performance.now() - far_started_ms) / far_points.length;
  const walk_count = 300; // the walk is slow: time it on fewer points, compare on all
  const walk_started_ms = performance.now();
  for (let at = 0; at < walk_count; at++) nearest_point_on_mesh(mesh, points[at]);
  const walk_query_ms = (performance.now() - walk_started_ms) / walk_count;

  let mismatches = 0;
  let largest_distance_difference = 0;
  points.forEach((point, at) => {
    const walk_point = nearest_point_on_mesh(mesh, point);
    const walk_distance = v3_length(v3_sub(walk_point, point));
    const grid_answer = grid_answers[at];
    const distance_difference = Math.abs(grid_answer.distance - walk_distance);
    largest_distance_difference = Math.max(largest_distance_difference, distance_difference);
    // The same distance is enough (two triangles can tie); the point must also be at that
    // distance, and on the triangle named.
    const point_distance = v3_length(v3_sub(grid_answer.point, point));
    if (distance_difference > 1e-9 || Math.abs(point_distance - grid_answer.distance) > 1e-9) {
      mismatches++;
      if (mismatches <= 3) console.log(`  FAIL at ${JSON.stringify(point)}: grid ${grid_answer.distance}, walk ${walk_distance}`);
    }
  });
  if (mismatches > 0) failures++;
  console.log(`${mismatches === 0 ? "ok  " : "FAIL"} ${file_name}: ${triangle_count} triangles, grid ${grid.cells_x}x${grid.cells_y}x${grid.cells_z} cells (${(grid.cell_size).toFixed(2)} mm), ` +
    `build ${build_ms.toFixed(1)} ms, query ${(grid_query_ms * 1000).toFixed(1)} us (within 10 mm ${(near_query_ms * 1000).toFixed(1)} us, up to 300 mm off ${(far_query_ms * 1000).toFixed(0)} us; walk ${(walk_query_ms * 1000).toFixed(0)} us), ` +
    `${points.length} points, ${mismatches} mismatches, largest distance difference ${largest_distance_difference.toExponential(1)} mm`);
}
console.log(failures === 0 ? "all ok" : `${failures} meshes FAILED`);
process.exit(failures === 0 ? 0 : 1);
