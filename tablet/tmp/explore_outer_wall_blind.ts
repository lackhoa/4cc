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
import { pieces_of_triangles } from "../src/mesh_outward_winding";
import { welded_vertex_of_corner } from "../src/mesh_search_grid";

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
  // Holes in the measured surface: dropped triangles far from every kept one (an inner wall
  // sits about a wall's thickness, 3 mm on the head skin, under a kept one).
  {
    const kept_buckets = new Map<string, number[]>();
    for (let triangle = 0; triangle < triangle_count; triangle++) {
      if (outer_wall.is_dropped[triangle] === 1) continue;
      const key = key_of(centroid(triangle, 0), centroid(triangle, 1), centroid(triangle, 2));
      let list = kept_buckets.get(key);
      if (list === undefined) { list = []; kept_buckets.set(key, list); }
      list.push(triangle);
    }
    const HOLE_SMALLEST_MM = 5;
    const far_by_object = new Map<string, number>();
    let far_count = 0;
    for (let triangle = 0; triangle < triangle_count; triangle++) {
      if (outer_wall.is_dropped[triangle] !== 1) continue;
      const x = centroid(triangle, 0), y = centroid(triangle, 1), z = centroid(triangle, 2);
      const bx = Math.floor(x / BUCKET_MM), by = Math.floor(y / BUCKET_MM), bz = Math.floor(z / BUCKET_MM);
      let nearest = Infinity;
      for (let i = -2; i <= 2; i++) for (let j = -2; j <= 2; j++) for (let k = -2; k <= 2; k++) {
        for (const other of kept_buckets.get(`${bx + i},${by + j},${bz + k}`) ?? []) {
          nearest = Math.min(nearest, Math.hypot(centroid(other, 0) - x, centroid(other, 1) - y, centroid(other, 2) - z));
        }
      }
      if (nearest <= HOLE_SMALLEST_MM) continue;
      far_count++;
      far_by_object.set(names[triangle], (far_by_object.get(names[triangle]) ?? 0) + 1);
    }
    console.log(`  dropped more than ${HOLE_SMALLEST_MM} mm (centroid to centroid) from every kept triangle: ${far_count}; by object: ${top_text(far_by_object)}`);
  }
}
