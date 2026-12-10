// Exploration (plan-difference-shading.md, outer wall step): what are the triangles that see
// out from neither face, and what does outer_wall_of_triangles drop?
// Run: npx --no-install tsx tmp/explore_outer_wall_blind.ts <mesh name> ...
// mesh names: head_skin body_skin skull mandible teeth head_bones trunk arm_l leg_l
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parse_obj_mesh_raw } from "../src/reference";
import type { RawObjMesh } from "../src/reference";
import { is_arm_bone_name, is_leg_bone_name } from "../src/limb_bone_names";
import { outer_wall_of_triangles } from "../src/mesh_outer_wall";
import { pieces_of_triangles, ray_crossings } from "../src/mesh_outward_winding";
import { build_mesh_search_grid, build_outer_wall_search_grid, nearest_point_on_mesh_search_grid, welded_vertex_of_corner } from "../src/mesh_search_grid";
import { reference_mesh_from_positions } from "../src/reference";
import { v3 } from "../src/math";

const models_directory = path.join(path.dirname(fileURLToPath(import.meta.url)), "../../data/reference-models");
function raw_mesh_of_file(file_name: string): RawObjMesh {
  return parse_obj_mesh_raw(fs.readFileSync(path.join(models_directory, file_name), "utf8"))!;
}
function corners_of(raws: RawObjMesh[], keeps_object_name: (name: string) => boolean): { corners: Float64Array; names: string[] } {
  const corners: number[] = [];
  const names: string[] = [];
  for (const raw of raws) {
    for (let triangle = 0; triangle < raw.triangle_indices.length / 3; triangle++) {
      if (!keeps_object_name(raw.triangle_object_names[triangle])) continue;
      names.push(raw.triangle_object_names[triangle]);
      for (let corner = 0; corner < 3; corner++) {
        const position = raw.positions[raw.triangle_indices[triangle * 3 + corner]];
        corners.push(position.x, position.y, position.z);
      }
    }
  }
  return { corners: Float64Array.from(corners), names };
}
const every = (): boolean => true;
const meshes: Record<string, () => { corners: Float64Array; names: string[] }> = {
  head_skin: () => corners_of([raw_mesh_of_file("z-anatomy-head-skin_head.obj")], every),
  body_skin: () => corners_of([raw_mesh_of_file("z-anatomy-body-skin.obj")], every),
  skull: () => corners_of([raw_mesh_of_file("z-anatomy-head-skull.obj")], every),
  mandible: () => corners_of([raw_mesh_of_file("z-anatomy-head-mandible.obj")], every),
  teeth: () => corners_of([raw_mesh_of_file("z-anatomy-head-teeth-upper.obj")], every),
  head_bones: () => corners_of(["z-anatomy-head-skull.obj", "z-anatomy-head-mandible.obj", "z-anatomy-head-teeth-upper.obj"].map(raw_mesh_of_file), every),
  trunk: () => corners_of([raw_mesh_of_file("z-anatomy-body-skeleton.obj")], (name) => !is_arm_bone_name(name) && !is_leg_bone_name(name)),
  arm_l: () => corners_of([raw_mesh_of_file("z-anatomy-body-skeleton.obj")], (name) => is_arm_bone_name(name) && name.endsWith(".l")),
  leg_l: () => corners_of([raw_mesh_of_file("z-anatomy-body-skeleton.obj")], (name) => is_leg_bone_name(name) && name.endsWith(".l")),
};
const BLIND_LARGEST = 0.1;
const SEEING_SMALLEST = 0.5;
const top_text = (counts: Map<string, number>): string => [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10).map(([name, count]) => `${name} ${count}`).join(", ");
for (const mesh_name of process.argv.slice(2)) {
  const { corners, names } = meshes[mesh_name]();
  const triangle_count = corners.length / 9;
  const vertex_of_corner = welded_vertex_of_corner(corners, triangle_count);
  const started_ms = performance.now();
  const outer_wall = outer_wall_of_triangles(corners, vertex_of_corner, triangle_count, 1);
  const outer_wall_ms = performance.now() - started_ms;
  const { front, back } = outer_wall.visibility;
  const best = (triangle: number): number => Math.max(front[triangle], back[triangle]);
  const centroid = (triangle: number, axis: number): number => (corners[triangle * 9 + axis] + corners[triangle * 9 + 3 + axis] + corners[triangle * 9 + 6 + axis]) / 3;
  // Seeing triangles' centroids in a coarse hash for nearest-distance queries.
  const BUCKET_MM = 4;
  const buckets = new Map<string, number[]>();
  const key_of = (x: number, y: number, z: number): string => `${Math.floor(x / BUCKET_MM)},${Math.floor(y / BUCKET_MM)},${Math.floor(z / BUCKET_MM)}`;
  for (let triangle = 0; triangle < triangle_count; triangle++) {
    if (best(triangle) < SEEING_SMALLEST) continue;
    const key = key_of(centroid(triangle, 0), centroid(triangle, 1), centroid(triangle, 2));
    let list = buckets.get(key);
    if (list === undefined) { list = []; buckets.set(key, list); }
    list.push(triangle);
  }
  const distance_to_seeing = (triangle: number): number => {
    const x = centroid(triangle, 0), y = centroid(triangle, 1), z = centroid(triangle, 2);
    const bx = Math.floor(x / BUCKET_MM), by = Math.floor(y / BUCKET_MM), bz = Math.floor(z / BUCKET_MM);
    let nearest = Infinity;
    for (let ring = 0; ring <= 4; ring++) {
      for (let i = -ring; i <= ring; i++) for (let j = -ring; j <= ring; j++) for (let k = -ring; k <= ring; k++) {
        if (Math.max(Math.abs(i), Math.abs(j), Math.abs(k)) !== ring) continue;
        const list = buckets.get(`${bx + i},${by + j},${bz + k}`);
        if (list === undefined) continue;
        for (const other of list) {
          const distance = Math.hypot(centroid(other, 0) - x, centroid(other, 1) - y, centroid(other, 2) - z);
          if (distance < nearest) nearest = distance;
        }
      }
      if (nearest <= ring * BUCKET_MM) break;
    }
    return nearest;
  };
  const distance_bins = [1, 3, 6, 12, Infinity];
  const blind_by_distance = new Array<number>(distance_bins.length).fill(0);
  const dropped_by_distance = new Array<number>(distance_bins.length).fill(0);
  let blind_count = 0, blind_dropped = 0;
  const blind_by_object = new Map<string, number>();
  for (let triangle = 0; triangle < triangle_count; triangle++) {
    if (front[triangle] < 0) continue;
    const is_blind = best(triangle) < BLIND_LARGEST;
    const is_dropped = outer_wall.is_dropped[triangle] === 1;
    if (!is_blind && !is_dropped) continue;
    const distance = distance_to_seeing(triangle);
    const bin = distance_bins.findIndex((limit) => distance < limit);
    if (is_blind) {
      blind_count++;
      blind_by_distance[bin]++;
      blind_by_object.set(names[triangle], (blind_by_object.get(names[triangle]) ?? 0) + 1);
      if (is_dropped) blind_dropped++;
    }
    if (is_dropped) dropped_by_distance[bin]++;
  }
  // Pieces that are blind throughout.
  const pieces = pieces_of_triangles(vertex_of_corner, triangle_count);
  type PieceCounts = { triangles: number; blind: number };
  const counts_of_piece = new Map<number, PieceCounts>();
  for (let triangle = 0; triangle < triangle_count; triangle++) {
    const piece = pieces.piece[triangle];
    let counts = counts_of_piece.get(piece);
    if (counts === undefined) { counts = { triangles: 0, blind: 0 }; counts_of_piece.set(piece, counts); }
    counts.triangles++;
    if (best(triangle) < BLIND_LARGEST) counts.blind++;
  }
  let blind_piece_count = 0, blind_piece_triangles = 0, blind_closed_piece_count = 0;
  for (const [piece, counts] of counts_of_piece) {
    if (counts.blind !== counts.triangles) continue;
    blind_piece_count++;
    blind_piece_triangles += counts.triangles;
    if (pieces.closed_pieces.has(piece)) blind_closed_piece_count++;
  }
  const dropped_by_object = new Map<string, number>();
  let dropped_seeing = 0;
  for (let triangle = 0; triangle < triangle_count; triangle++) {
    if (outer_wall.is_dropped[triangle] !== 1) continue;
    dropped_by_object.set(names[triangle], (dropped_by_object.get(names[triangle]) ?? 0) + 1);
    if (best(triangle) >= SEEING_SMALLEST) dropped_seeing++;
  }
  console.log(`${mesh_name}: ${triangle_count} triangles, outer wall in ${outer_wall_ms.toFixed(0)} ms; ${counts_of_piece.size} pieces (${pieces.closed_pieces.size} closed), ${outer_wall.undecided_piece_count} undecided`);
  console.log(`  blind (best face < ${BLIND_LARGEST}): ${blind_count}; distance to a seeing triangle (best >= ${SEEING_SMALLEST}) <1 / 1-3 / 3-6 / 6-12 / >12 mm: ${blind_by_distance.join(" / ")}`);
  console.log(`  blind by object: ${top_text(blind_by_object)}`);
  console.log(`  pieces blind throughout: ${blind_piece_count} (${blind_closed_piece_count} closed), ${blind_piece_triangles} triangles`);
  console.log(`  turned ${outer_wall.turned_triangle_count}; dropped ${outer_wall.dropped_triangle_count} (of the blind: ${blind_dropped}; dropped with best face >= ${SEEING_SMALLEST}: ${dropped_seeing})`);
  console.log(`  dropped by distance to a seeing triangle <1 / 1-3 / 3-6 / 6-12 / >12 mm: ${dropped_by_distance.join(" / ")}`);
  console.log(`  dropped by object: ${top_text(dropped_by_object)}`);
  // Holes in the measured surface: how far is each dropped triangle's centroid from the kept
  // surface (nearest point on the outer-wall grid)? An inner wall sits about a wall's
  // thickness under a kept one (3 mm on the head skin); further means a lost cavity surface.
  const positions = [];
  for (let at = 0; at < corners.length; at += 3) positions.push(v3(corners[at], corners[at + 1], corners[at + 2]));
  const reference_mesh = reference_mesh_from_positions(positions, positions.map((_, index) => index));
  const kept_grid = build_outer_wall_search_grid(reference_mesh, 1).grid;
  const hole_bins_mm = [2, 4, 6, Infinity];
  const hole_bins_text = (counts: number[]): string => counts.join(" / ");
  const holes_all = new Array<number>(hole_bins_mm.length).fill(0);
  const holes_by_object = new Map<string, number[]>();
  for (let triangle = 0; triangle < triangle_count; triangle++) {
    if (outer_wall.is_dropped[triangle] !== 1) continue;
    const distance = nearest_point_on_mesh_search_grid(kept_grid, v3(centroid(triangle, 0), centroid(triangle, 1), centroid(triangle, 2))).distance;
    const bin = hole_bins_mm.findIndex((limit) => distance < limit);
    holes_all[bin]++;
    let counts = holes_by_object.get(names[triangle]);
    if (counts === undefined) { counts = new Array<number>(hole_bins_mm.length).fill(0); holes_by_object.set(names[triangle], counts); }
    counts[bin]++;
  }
  console.log(`  dropped, distance to the kept surface <2 / 2-4 / 4-6 / >6 mm: ${hole_bins_text(holes_all)}`);
  const cavity_objects = [...holes_by_object.entries()].filter(([name]) => /nasal|oral|orbit|auric|concha|helix|tragus|ear|digit|thorax|arm/i.test(name));
  for (const [name, counts] of cavity_objects.slice(0, 24)) console.log(`    ${name}: ${hole_bins_text(counts)}`);
  // The old "face inward" samples of tmp/difference_shading_reference_outside_check.ts
  // (every step-th triangle of the old grid, parity along its normal): how many of those
  // that read inward see out from neither face?
  const old_grid = build_mesh_search_grid(reference_mesh);
  const sample_step = Math.max(1, Math.floor(triangle_count / 150));
  let sampled = 0, sampled_inward = 0, sampled_inward_blind = 0;
  for (let triangle = 0; triangle < triangle_count; triangle += sample_step) {
    const at = triangle * 9;
    const c = old_grid.corners;
    const ab = [c[at + 3] - c[at], c[at + 4] - c[at + 1], c[at + 5] - c[at + 2]];
    const ac = [c[at + 6] - c[at], c[at + 7] - c[at + 1], c[at + 8] - c[at + 2]];
    const normal = [ab[1] * ac[2] - ab[2] * ac[1], ab[2] * ac[0] - ab[0] * ac[2], ab[0] * ac[1] - ab[1] * ac[0]];
    const length = Math.hypot(normal[0], normal[1], normal[2]);
    if (length === 0) continue;
    const unit = normal.map((value) => value / length);
    const origin = [0, 1, 2].map((axis) => (c[at + axis] + c[at + 3 + axis] + c[at + 6 + axis]) / 3 + unit[axis] * 0.02);
    let inside_votes = 0;
    for (const tip of [[0.0123, 0.0071, -0.0097], [-0.031, 0.022, 0.017], [0.019, -0.027, 0.029]]) {
      if (ray_crossings(c, triangle_count, origin[0], origin[1], origin[2], unit[0] + tip[0], unit[1] + tip[1], unit[2] + tip[2]) % 2 === 1) inside_votes++;
    }
    sampled++;
    if (inside_votes < 2) continue;
    sampled_inward++;
    if (best(triangle) < BLIND_LARGEST) sampled_inward_blind++;
  }
  console.log(`  old grid samples facing inward: ${sampled_inward}/${sampled}, of them blind (best face < ${BLIND_LARGEST}): ${sampled_inward_blind}`);
}
