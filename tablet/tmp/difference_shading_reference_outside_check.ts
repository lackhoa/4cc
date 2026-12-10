// Does each reference mesh of the difference shading know its outside everywhere?
// (plan-difference-shading.md step 2.) For each mesh of Q6's table (corners welded by
// position, as the files repeat a vertex at a seam):
// - edges: consistent (used once each way), flipped (used twice the same way: the two
//   triangles are wound against each other), boundary (used once: a hole), non-manifold
//   (more than two triangles);
// - pieces (mesh_outward_winding.ts): closed ones with negative signed volume are wound
//   inside-out, as are open ones whose triangles mostly have the inside in front;
// - the outside test, which does not trust any winding: for sampled triangles, a ray from
//   just in front of the triangle along its normal crosses the mesh an even number of times
//   when the normal points out. Counted on the file as it is and on the search grid's copy,
//   after the inward pieces are turned round.
// Then, for the thick-shell head skin, what the signed surface difference reads at depths
// below the outer wall. The files are in mm; the app's Frankfurt frame turns them by a
// rotation (right-handed: side, up, side x up) and scales them, which keeps every side.
// Reads the OBJ files of data/reference-models, writes nothing.
// Run: npx --no-install tsx tmp/difference_shading_reference_outside_check.ts
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parse_obj_mesh_raw, reference_mesh_from_positions } from "../src/reference";
import type { RawObjMesh } from "../src/reference";
import { is_arm_bone_name, is_leg_bone_name } from "../src/limb_bone_names";
import { build_mesh_search_grid, signed_distance_to_mesh, welded_vertex_of_corner } from "../src/mesh_search_grid";
import type { MeshSearchGrid } from "../src/mesh_search_grid";
import { inward_facing_triangles, ray_crossings } from "../src/mesh_outward_winding";
import { v3 } from "../src/math";

const models_directory = path.join(path.dirname(fileURLToPath(import.meta.url)), "../../data/reference-models");

function raw_mesh_of_file(file_name: string): RawObjMesh {
  const raw = parse_obj_mesh_raw(fs.readFileSync(path.join(models_directory, file_name), "utf8"));
  if (raw === null) throw new Error(`${file_name}: not an OBJ mesh`);
  return raw;
}

// The mesh made of the objects kept, as the app's loaders make it (in mm here).
function grid_of_objects(raw: RawObjMesh, keeps_object_name: (object_name: string) => boolean): MeshSearchGrid {
  const kept_indices: number[] = [];
  for (let triangle = 0; triangle < raw.triangle_indices.length / 3; triangle++) {
    if (!keeps_object_name(raw.triangle_object_names[triangle])) continue;
    kept_indices.push(raw.triangle_indices[triangle * 3], raw.triangle_indices[triangle * 3 + 1], raw.triangle_indices[triangle * 3 + 2]);
  }
  return build_mesh_search_grid(reference_mesh_from_positions(raw.positions, kept_indices));
}

// The corners of the objects kept, as the file has them.
function file_corners_of_objects(raw: RawObjMesh, keeps_object_name: (object_name: string) => boolean): Float64Array {
  const corners: number[] = [];
  for (let triangle = 0; triangle < raw.triangle_indices.length / 3; triangle++) {
    if (!keeps_object_name(raw.triangle_object_names[triangle])) continue;
    for (let corner = 0; corner < 3; corner++) {
      const position = raw.positions[raw.triangle_indices[triangle * 3 + corner]];
      corners.push(position.x, position.y, position.z);
    }
  }
  return Float64Array.from(corners);
}

type EdgeCounts = { consistent: number; flipped: number; boundary: number; non_manifold: number };

function edge_counts_of(corners: Float64Array, triangle_count: number): EdgeCounts {
  const vertex_of_corner = welded_vertex_of_corner(corners, triangle_count);
  // Per undirected edge: how many triangles walk it from lower to higher vertex, and back.
  const uses = new Map<string, { forward: number; backward: number }>();
  for (let triangle = 0; triangle < triangle_count; triangle++) {
    for (let corner = 0; corner < 3; corner++) {
      const from = vertex_of_corner[triangle * 3 + corner];
      const to = vertex_of_corner[triangle * 3 + (corner + 1) % 3];
      if (from === to) continue;
      const key = `${Math.min(from, to)},${Math.max(from, to)}`;
      let use = uses.get(key);
      if (use === undefined) {
        use = { forward: 0, backward: 0 };
        uses.set(key, use);
      }
      if (from < to) use.forward++;
      else use.backward++;
    }
  }
  const counts: EdgeCounts = { consistent: 0, flipped: 0, boundary: 0, non_manifold: 0 };
  for (const use of uses.values()) {
    const total = use.forward + use.backward;
    if (total === 1) counts.boundary++;
    else if (total > 2) counts.non_manifold++;
    else if (use.forward === 1) counts.consistent++;
    else counts.flipped++;
  }
  return counts;
}

function unit_normal_and_center(corners: Float64Array, triangle: number): { normal: [number, number, number]; center: [number, number, number] } | null {
  const at = triangle * 9;
  const ab_x = corners[at + 3] - corners[at], ab_y = corners[at + 4] - corners[at + 1], ab_z = corners[at + 5] - corners[at + 2];
  const ac_x = corners[at + 6] - corners[at], ac_y = corners[at + 7] - corners[at + 1], ac_z = corners[at + 8] - corners[at + 2];
  const normal_x = ab_y * ac_z - ab_z * ac_y, normal_y = ab_z * ac_x - ab_x * ac_z, normal_z = ab_x * ac_y - ab_y * ac_x;
  const length = Math.sqrt(normal_x * normal_x + normal_y * normal_y + normal_z * normal_z);
  if (length < 1e-12) return null;
  return {
    normal: [normal_x / length, normal_y / length, normal_z / length],
    center: [(corners[at] + corners[at + 3] + corners[at + 6]) / 3, (corners[at + 1] + corners[at + 4] + corners[at + 7]) / 3, (corners[at + 2] + corners[at + 5] + corners[at + 8]) / 3],
  };
}

type OutsideSamples = { sampled: number; points_out: number; points_in: number };

// Every `step`-th triangle: is the point 0.02 mm in front of it outside the mesh (an even
// number of crossings along a ray tipped a little off the normal)? Three rays vote, so a ray
// that leaves through a hole is outvoted.
function outside_samples_of(corners: Float64Array, triangle_count: number, sample_count: number): OutsideSamples {
  const samples: OutsideSamples = { sampled: 0, points_out: 0, points_in: 0 };
  const step = Math.max(1, Math.floor(triangle_count / sample_count));
  const tips: [number, number, number][] = [[0.0123, 0.0071, -0.0097], [-0.031, 0.022, 0.017], [0.019, -0.027, 0.029]];
  for (let triangle = 0; triangle < triangle_count; triangle += step) {
    const frame = unit_normal_and_center(corners, triangle);
    if (frame === null) continue;
    const [normal_x, normal_y, normal_z] = frame.normal;
    const origin_x = frame.center[0] + normal_x * 0.02, origin_y = frame.center[1] + normal_y * 0.02, origin_z = frame.center[2] + normal_z * 0.02;
    let inside_votes = 0;
    for (const tip of tips) {
      const crossings = ray_crossings(corners, triangle_count, origin_x, origin_y, origin_z, normal_x + tip[0], normal_y + tip[1], normal_z + tip[2]);
      if (crossings % 2 === 1) inside_votes++;
    }
    samples.sampled++;
    if (inside_votes >= 2) samples.points_in++;
    else samples.points_out++;
  }
  return samples;
}

function report_mesh(mesh_name: string, raw: RawObjMesh, keeps_object_name: (object_name: string) => boolean, sample_count: number): void {
  const file_corners = file_corners_of_objects(raw, keeps_object_name);
  const triangle_count = file_corners.length / 9;
  const build_started_ms = performance.now();
  const grid = grid_of_objects(raw, keeps_object_name);
  const build_ms = performance.now() - build_started_ms;
  const file_samples = outside_samples_of(file_corners, triangle_count, sample_count);
  const grid_samples = outside_samples_of(grid.corners, triangle_count, sample_count);
  const turned_objects = new Map<string, number>();
  const file_inward = inward_facing_triangles(file_corners, welded_vertex_of_corner(file_corners, triangle_count), triangle_count);
  let kept_triangle = 0;
  for (let triangle = 0; triangle < raw.triangle_indices.length / 3; triangle++) {
    const object_name = raw.triangle_object_names[triangle];
    if (!keeps_object_name(object_name)) continue;
    if (file_inward[kept_triangle]) turned_objects.set(object_name, (turned_objects.get(object_name) ?? 0) + 1);
    kept_triangle++;
  }
  console.log(`${mesh_name}: ${triangle_count} triangles; edges ${JSON.stringify(edge_counts_of(file_corners, triangle_count))}`);
  console.log(`    as in the file: ${file_samples.points_in}/${file_samples.sampled} sampled triangles face inward`);
  console.log(`    search grid: ${grid.turned_triangle_count} triangles turned round (grid built in ${build_ms.toFixed(0)} ms), then ${grid_samples.points_in}/${grid_samples.sampled} face inward`);
  if (turned_objects.size > 0) {
    const names = [...turned_objects.keys()];
    const side_l = names.filter((name) => name.endsWith(".l")).length;
    const side_r = names.filter((name) => name.endsWith(".r")).length;
    console.log(`    turned in ${names.length} objects (${side_l} ending .l, ${side_r} ending .r): ${names.slice(0, 8).join(", ")}${names.length > 8 ? ", ..." : ""}`);
  }
}

const keeps_every_object = (): boolean => true;
const started_ms = performance.now();
const head_skin = raw_mesh_of_file("z-anatomy-head-skin_head.obj");
report_mesh("head skin (z-anatomy-head-skin_head)", head_skin, keeps_every_object, 150);
report_mesh("body skin (z-anatomy-body-skin)", raw_mesh_of_file("z-anatomy-body-skin.obj"), keeps_every_object, 150);
report_mesh("skull (z-anatomy-head-skull)", raw_mesh_of_file("z-anatomy-head-skull.obj"), keeps_every_object, 150);
report_mesh("mandible (z-anatomy-head-mandible)", raw_mesh_of_file("z-anatomy-head-mandible.obj"), keeps_every_object, 150);
report_mesh("upper teeth (z-anatomy-head-teeth-upper)", raw_mesh_of_file("z-anatomy-head-teeth-upper.obj"), keeps_every_object, 150);
// The app measures skull-draw's skull layer against skull, mandible and teeth as one mesh
// (one search grid), in metres: the ray votes then also see the other parts (a tooth in its
// socket). Joined here in mm, then once more in metres to see the same triangles turned.
function joined_raw_meshes(raws: RawObjMesh[], scale: number): RawObjMesh {
  const joined: RawObjMesh = { positions: [], triangle_indices: [], triangle_object_names: [] };
  for (const raw of raws) {
    const first_index = joined.positions.length;
    for (const position of raw.positions) joined.positions.push(v3(position.x * scale, position.y * scale, position.z * scale));
    for (const index of raw.triangle_indices) joined.triangle_indices.push(first_index + index);
    joined.triangle_object_names.push(...raw.triangle_object_names);
  }
  return joined;
}
const head_bone_raws = ["z-anatomy-head-skull.obj", "z-anatomy-head-mandible.obj", "z-anatomy-head-teeth-upper.obj"].map(raw_mesh_of_file);
report_mesh("skull + mandible + upper teeth joined (mm)", joined_raw_meshes(head_bone_raws, 1), keeps_every_object, 150);
const joined_in_metres = joined_raw_meshes(head_bone_raws, 0.001);
console.log(`    the same joined in metres: ${grid_of_objects(joined_in_metres, keeps_every_object).turned_triangle_count} triangles turned round`);
const skeleton = raw_mesh_of_file("z-anatomy-body-skeleton.obj");
const is_trunk_bone_name = (object_name: string): boolean => !is_arm_bone_name(object_name) && !is_leg_bone_name(object_name);
report_mesh("trunk bones (body skeleton)", skeleton, is_trunk_bone_name, 150);
report_mesh("arm bones .l (body skeleton)", skeleton, (object_name) => is_arm_bone_name(object_name) && object_name.endsWith(".l"), 100);
report_mesh("arm bones .r (body skeleton)", skeleton, (object_name) => is_arm_bone_name(object_name) && object_name.endsWith(".r"), 100);
report_mesh("leg bones .l (body skeleton)", skeleton, (object_name) => is_leg_bone_name(object_name) && object_name.endsWith(".l"), 100);
report_mesh("leg bones .r (body skeleton)", skeleton, (object_name) => is_leg_bone_name(object_name) && object_name.endsWith(".r"), 100);
console.log(`(checks took ${((performance.now() - started_ms) / 1000).toFixed(1)} s)`);

// The head skin is a shell ~3 mm thick: an outer wall, an inner wall facing the head's
// inside, and a rim. What does the signed surface difference read at points below the outer
// wall? Walk in from sampled triangles of the turned-round copy along their inward normal;
// a triangle is on the outer wall when a ray straight out from it crosses nothing.
{
  const grid = grid_of_objects(head_skin, keeps_every_object);
  const depths = [0.5, 1, 1.4, 1.6, 2, 2.5, 2.9, 3.1, 4, 6, 10, 20];
  const readings_by_depth = depths.map(() => [] as number[]);
  let outer_wall_count = 0;
  let other_count = 0;
  for (let triangle = 0; triangle < grid.triangle_count; triangle += 23) {
    const frame = unit_normal_and_center(grid.corners, triangle);
    if (frame === null) continue;
    const [normal_x, normal_y, normal_z] = frame.normal;
    const [center_x, center_y, center_z] = frame.center;
    const crossings_out = ray_crossings(grid.corners, grid.triangle_count, center_x + normal_x * 0.02, center_y + normal_y * 0.02, center_z + normal_z * 0.02, normal_x + 0.0123, normal_y + 0.0071, normal_z - 0.0097);
    if (crossings_out !== 0) {
      other_count++;
      continue;
    }
    outer_wall_count++;
    depths.forEach((depth, at) => {
      const below = v3(center_x - normal_x * depth, center_y - normal_y * depth, center_z - normal_z * depth);
      readings_by_depth[at].push(signed_distance_to_mesh(grid, below));
    });
  }
  console.log(`head skin shell: ${outer_wall_count} sampled triangles on the outer wall (${other_count} others: inner wall, rim, folds of the ear); the signed surface difference at each depth below the outer wall:`);
  depths.forEach((depth, at) => {
    const readings = readings_by_depth[at].sort((first, second) => first - second);
    const inside = readings.filter((reading) => reading < 0).length;
    const median = readings[Math.floor(readings.length / 2)];
    console.log(`  ${depth.toFixed(1).padStart(5)} mm in: ${inside}/${readings.length} read inside, median ${median.toFixed(2)} mm, range ${readings[0].toFixed(2)} .. ${readings[readings.length - 1].toFixed(2)}`);
  });
}
