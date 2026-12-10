// Acceptance check (plan-difference-shading.md, outer wall step): for every reference mesh of
// Q6, walk in and out from points on the outer wall and read the signed surface difference,
// against the grid the app builds today (build_mesh_search_grid: winding by volume and ray
// votes, every triangle kept) and against the experimental outer-wall grid
// (build_outer_wall_search_grid: winding by what each face sees, inner walls left out).
// Run: npx --no-install tsx tmp/outer_wall_depth_walk_check.ts <mesh name> ...
// mesh names: head_skin body_skin skull mandible teeth head_bones_metres trunk arm_l arm_r leg_l leg_r
//
// Samples: triangles of the file whose better face sees out at least half its rays
// (mesh_outer_wall.ts triangle_face_visibility), so the outward side is known without the
// winding: the face that sees more. The sample point is the centroid; a step of d mm goes
// along the outward normal (out) or against it (in).
//
// Truth, per mesh: a step counts only while it is where it should be by ray parity (majority
// of 3 rays): an inward step inside, an outward step outside.
// - bones (skull, mandible, teeth, head bones joined, trunk, arm, leg): parity against the
//   whole mesh of the file. An inward step that went through a thin bone, or into the
//   cranial cavity, is not counted.
// - skins (head skin, body skin): parity against the kept outer wall of the new grid. For the
//   head skin this is the only way to call a point 10 mm under the scalp "inside", but it is
//   circular (the wall being tested decides the truth); the counts of dropped triangles far
//   from any seeing surface back it up (tmp/explore_outer_wall_blind.ts).
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { v3 } from "../src/math";
import { parse_obj_mesh_raw, reference_mesh_from_positions } from "../src/reference";
import type { RawObjMesh, ReferenceMesh } from "../src/reference";
import { is_arm_bone_name, is_leg_bone_name } from "../src/limb_bone_names";
import { build_mesh_search_grid, build_outer_wall_search_grid, signed_distance_to_mesh } from "../src/mesh_search_grid";
import type { MeshSearchGrid } from "../src/mesh_search_grid";
import { build_triangle_cells } from "../src/triangle_cells";
import { triangle_face_visibility } from "../src/mesh_outer_wall";
import { ray_crossings } from "../src/mesh_outward_winding";
import { WORLD_PER_MM } from "../src/reference_skull_view";

const models_directory = path.join(path.dirname(fileURLToPath(import.meta.url)), "../../data/reference-models");
function raw_mesh_of_file(file_name: string): RawObjMesh {
  return parse_obj_mesh_raw(fs.readFileSync(path.join(models_directory, file_name), "utf8"))!;
}
function mesh_of(raws: RawObjMesh[], keeps_object_name: (name: string) => boolean, scale: number): ReferenceMesh {
  const positions = [];
  const indices: number[] = [];
  for (const raw of raws) {
    const first_index = positions.length;
    for (const position of raw.positions) positions.push(v3(position.x * scale, position.y * scale, position.z * scale));
    for (let triangle = 0; triangle < raw.triangle_indices.length / 3; triangle++) {
      if (!keeps_object_name(raw.triangle_object_names[triangle])) continue;
      for (let corner = 0; corner < 3; corner++) indices.push(first_index + raw.triangle_indices[triangle * 3 + corner]);
    }
  }
  return reference_mesh_from_positions(positions, indices);
}
const every = (): boolean => true;
type MeshCase = { mesh: () => ReferenceMesh; world_per_mm: number; truth: "whole_mesh" | "kept_outer_wall" };
const skeleton = (): RawObjMesh => raw_mesh_of_file("z-anatomy-body-skeleton.obj");
const cases: Record<string, MeshCase> = {
  head_skin: { mesh: () => mesh_of([raw_mesh_of_file("z-anatomy-head-skin_head.obj")], every, 1), world_per_mm: 1, truth: "kept_outer_wall" },
  body_skin: { mesh: () => mesh_of([raw_mesh_of_file("z-anatomy-body-skin.obj")], every, 1), world_per_mm: 1, truth: "kept_outer_wall" },
  skull: { mesh: () => mesh_of([raw_mesh_of_file("z-anatomy-head-skull.obj")], every, 1), world_per_mm: 1, truth: "whole_mesh" },
  mandible: { mesh: () => mesh_of([raw_mesh_of_file("z-anatomy-head-mandible.obj")], every, 1), world_per_mm: 1, truth: "whole_mesh" },
  teeth: { mesh: () => mesh_of([raw_mesh_of_file("z-anatomy-head-teeth-upper.obj")], every, 1), world_per_mm: 1, truth: "whole_mesh" },
  // As the app builds it: skull, mandible and upper teeth as one mesh, in metres.
  head_bones_metres: { mesh: () => mesh_of(["z-anatomy-head-skull.obj", "z-anatomy-head-mandible.obj", "z-anatomy-head-teeth-upper.obj"].map(raw_mesh_of_file), every, WORLD_PER_MM), world_per_mm: WORLD_PER_MM, truth: "whole_mesh" },
  trunk: { mesh: () => mesh_of([skeleton()], (name) => !is_arm_bone_name(name) && !is_leg_bone_name(name), 1), world_per_mm: 1, truth: "whole_mesh" },
  arm_l: { mesh: () => mesh_of([skeleton()], (name) => is_arm_bone_name(name) && name.endsWith(".l"), 1), world_per_mm: 1, truth: "whole_mesh" },
  arm_r: { mesh: () => mesh_of([skeleton()], (name) => is_arm_bone_name(name) && name.endsWith(".r"), 1), world_per_mm: 1, truth: "whole_mesh" },
  leg_l: { mesh: () => mesh_of([skeleton()], (name) => is_leg_bone_name(name) && name.endsWith(".l"), 1), world_per_mm: 1, truth: "whole_mesh" },
  leg_r: { mesh: () => mesh_of([skeleton()], (name) => is_leg_bone_name(name) && name.endsWith(".r"), 1), world_per_mm: 1, truth: "whole_mesh" },
};
const SAMPLE_COUNT = 200;
const SEEING_SMALLEST = 0.5;
const DEPTHS_MM = [0.5, 1.5, 3, 6, 10, 20];
const PARITY_TIPS = [[0.0123, 0.0071, -0.0097], [-0.031, 0.022, 0.017], [0.019, -0.027, 0.029]];
function is_inside_by_parity(corners: Float64Array, triangle_count: number, x: number, y: number, z: number): boolean {
  let inside_votes = 0;
  for (const [tip_x, tip_y, tip_z] of PARITY_TIPS) {
    // A direction off every axis, so it does not run along an edge of the mesh's grid.
    if (ray_crossings(corners, triangle_count, x, y, z, 0.577 + tip_x, 0.577 + tip_y, 0.577 + tip_z) % 2 === 1) inside_votes++;
  }
  return inside_votes >= 2;
}
const median_of = (values: number[]): number => {
  if (values.length === 0) return NaN;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
};
for (const case_name of process.argv.slice(2)) {
  const mesh_case = cases[case_name];
  const mesh = mesh_case.mesh();
  const triangle_count = mesh.triangle_positions.length / 3;
  let started_ms = performance.now();
  const old_grid = build_mesh_search_grid(mesh);
  const old_ms = performance.now() - started_ms;
  started_ms = performance.now();
  const outer = build_outer_wall_search_grid(mesh, mesh_case.world_per_mm);
  const new_ms = performance.now() - started_ms;
  const new_grid = outer.grid;
  // The file's corners, for the samples and the whole-mesh parity.
  const corners = new Float64Array(triangle_count * 9);
  mesh.triangle_positions.forEach((position, corner) => corners.set([position.x, position.y, position.z], corner * 3));
  const visibility = triangle_face_visibility(corners, triangle_count, build_triangle_cells(corners, triangle_count));
  const truth_corners = mesh_case.truth === "whole_mesh" ? corners : new_grid.corners;
  const truth_triangle_count = mesh_case.truth === "whole_mesh" ? triangle_count : new_grid.triangle_count;
  const seeing: number[] = [];
  for (let triangle = 0; triangle < triangle_count; triangle++) {
    if (Math.max(visibility.front[triangle], visibility.back[triangle]) >= SEEING_SMALLEST) seeing.push(triangle);
  }
  type Walk = { readings: number[]; right_sign: number };
  const new_walk = (): Walk => ({ readings: [], right_sign: 0 });
  const walks = { old_in: DEPTHS_MM.map(new_walk), old_out: DEPTHS_MM.map(new_walk), new_in: DEPTHS_MM.map(new_walk), new_out: DEPTHS_MM.map(new_walk), old_in_all: DEPTHS_MM.map(new_walk), new_in_all: DEPTHS_MM.map(new_walk) };
  const step = Math.max(1, Math.floor(seeing.length / SAMPLE_COUNT));
  const record = (walk: Walk, reading: number, should_be_negative: boolean): void => {
    walk.readings.push(reading);
    if ((reading < 0) === should_be_negative) walk.right_sign++;
  };
  for (let at = 0; at < seeing.length; at += step) {
    const triangle = seeing[at];
    const base = triangle * 9;
    const ab = [corners[base + 3] - corners[base], corners[base + 4] - corners[base + 1], corners[base + 5] - corners[base + 2]];
    const ac = [corners[base + 6] - corners[base], corners[base + 7] - corners[base + 1], corners[base + 8] - corners[base + 2]];
    const normal = [ab[1] * ac[2] - ab[2] * ac[1], ab[2] * ac[0] - ab[0] * ac[2], ab[0] * ac[1] - ab[1] * ac[0]];
    const length = Math.hypot(normal[0], normal[1], normal[2]);
    if (length === 0) continue;
    // Out is the side that sees more.
    const out_sign = visibility.front[triangle] >= visibility.back[triangle] ? 1 : -1;
    const out = normal.map((value) => (value / length) * out_sign);
    const center = [0, 1, 2].map((axis) => (corners[base + axis] + corners[base + 3 + axis] + corners[base + 6 + axis]) / 3);
    DEPTHS_MM.forEach((depth_mm, depth_at) => {
      const depth = depth_mm * mesh_case.world_per_mm;
      const inner = center.map((value, axis) => value - out[axis] * depth);
      // Every inward step, inside by parity or not: the coordinator's goal for the skull vault
      // and the head skin (20 mm in reads inside), which parity against the file does not count.
      const inner_point = v3(inner[0], inner[1], inner[2]);
      record(walks.old_in_all[depth_at], signed_distance_to_mesh(old_grid, inner_point) / mesh_case.world_per_mm, true);
      record(walks.new_in_all[depth_at], signed_distance_to_mesh(new_grid, inner_point) / mesh_case.world_per_mm, true);
      if (is_inside_by_parity(truth_corners, truth_triangle_count, inner[0], inner[1], inner[2])) {
        const point = v3(inner[0], inner[1], inner[2]);
        record(walks.old_in[depth_at], signed_distance_to_mesh(old_grid, point) / mesh_case.world_per_mm, true);
        record(walks.new_in[depth_at], signed_distance_to_mesh(new_grid, point) / mesh_case.world_per_mm, true);
      }
      const outer_point = center.map((value, axis) => value + out[axis] * depth);
      if (!is_inside_by_parity(truth_corners, truth_triangle_count, outer_point[0], outer_point[1], outer_point[2])) {
        const point = v3(outer_point[0], outer_point[1], outer_point[2]);
        record(walks.old_out[depth_at], signed_distance_to_mesh(old_grid, point) / mesh_case.world_per_mm, false);
        record(walks.new_out[depth_at], signed_distance_to_mesh(new_grid, point) / mesh_case.world_per_mm, false);
      }
    });
  }
  console.log(`${case_name}: ${triangle_count} triangles; grid build old ${old_ms.toFixed(0)} ms (${old_grid.turned_triangle_count} turned), new ${new_ms.toFixed(0)} ms (${new_grid.turned_triangle_count} turned, ${outer.dropped_triangle_count} dropped); samples from ${seeing.length} seeing triangles every ${step}; truth by parity against ${mesh_case.truth}`);
  console.log(`  depth mm | in: counted, old median / right sign, new median / right sign | out: counted, old median / right sign, new median / right sign | in, every step: count, old right sign, new right sign`);
  DEPTHS_MM.forEach((depth_mm, depth_at) => {
    const cell = (walk: Walk): string => `${median_of(walk.readings).toFixed(2).padStart(7)} / ${walk.right_sign}`.padEnd(16);
    const counted_in = walks.old_in[depth_at].readings.length;
    const counted_out = walks.old_out[depth_at].readings.length;
    console.log(`  ${depth_mm.toFixed(1).padStart(5)}    | ${String(counted_in).padStart(3)}  ${cell(walks.old_in[depth_at])} ${cell(walks.new_in[depth_at])} | ${String(counted_out).padStart(3)}  ${cell(walks.old_out[depth_at])} ${cell(walks.new_out[depth_at])} | ${walks.old_in_all[depth_at].readings.length} ${walks.old_in_all[depth_at].right_sign} ${walks.new_in_all[depth_at].right_sign}`);
  });
}
