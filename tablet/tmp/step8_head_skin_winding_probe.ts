// Probe for step 8: the head skin copy's samples whose winding disagrees with ray parity
// against the original (measuring_copy_depth_walk_check.ts, "winding against parity").
// Which one is wrong? Third opinion: what the triangle's two faces see out in the original
// file (mesh_outer_wall.ts triangle_face_visibility), the copy's front face vs its back face.
// Run from tablet/: npx --no-install tsx tmp/step8_head_skin_winding_probe.ts
import { readFileSync } from "node:fs";
import { parse_obj_mesh_raw } from "../src/reference";
import { triangle_face_visibility } from "../src/mesh_outer_wall";
import { build_triangle_cells } from "../src/triangle_cells";
import { ray_crossings } from "../src/mesh_outward_winding";

const directory = `${import.meta.dirname}/../../data/reference-models`;
const original = parse_obj_mesh_raw(readFileSync(`${directory}/z-anatomy-head-skin_head.obj`, "utf8"))!;
const copy = parse_obj_mesh_raw(readFileSync(`${directory}/z-anatomy-head-skin_head.measuring.obj`, "utf8"))!;
const corners_of = (raw: typeof original): Float64Array => {
  const count = raw.triangle_indices.length / 3;
  const corners = new Float64Array(count * 9);
  raw.triangle_indices.forEach((index, corner) => corners.set([raw.positions[index].x, raw.positions[index].y, raw.positions[index].z], corner * 3));
  return corners;
};
const original_corners = corners_of(original);
const original_count = original.triangle_indices.length / 3;
const copy_corners = corners_of(copy);
const copy_count = copy.triangle_indices.length / 3;
const key_of = (corners: Float64Array, triangle: number): string => {
  const at = triangle * 9;
  return [0, 1, 2].map((axis) => ((corners[at + axis] + corners[at + 3 + axis] + corners[at + 6 + axis]) / 3).toFixed(3)).join(",");
};
const original_of_key = new Map<string, number>();
for (let triangle = 0; triangle < original_count; triangle++) original_of_key.set(key_of(original_corners, triangle), triangle);
const visibility = triangle_face_visibility(original_corners, original_count, build_triangle_cells(original_corners, original_count));
const TIPS = [[0.0123, 0.0071, -0.0097], [-0.031, 0.022, 0.017], [0.019, -0.027, 0.029]];
const crossings_at = (x: number, y: number, z: number): number[] => TIPS.map(([a, b, c]) => ray_crossings(original_corners, original_count, x, y, z, 0.577 + a, 0.577 + b, 0.577 + c));
const step = Math.floor(copy_count / 300);
let agree_with_visibility = 0, against_visibility = 0;
for (let triangle = 0; triangle < copy_count; triangle += step) {
  const at = triangle * 9;
  const ab = [0, 1, 2].map((axis) => copy_corners[at + 3 + axis] - copy_corners[at + axis]);
  const ac = [0, 1, 2].map((axis) => copy_corners[at + 6 + axis] - copy_corners[at + axis]);
  const normal = [ab[1] * ac[2] - ab[2] * ac[1], ab[2] * ac[0] - ab[0] * ac[2], ab[0] * ac[1] - ab[1] * ac[0]];
  const length = Math.hypot(normal[0], normal[1], normal[2]);
  const n = normal.map((value) => value / length);
  const center = [0, 1, 2].map((axis) => (copy_corners[at + axis] + copy_corners[at + 3 + axis] + copy_corners[at + 6 + axis]) / 3);
  const ahead = crossings_at(center[0] + n[0] * 0.5, center[1] + n[1] * 0.5, center[2] + n[2] * 0.5);
  const behind = crossings_at(center[0] - n[0] * 0.5, center[1] - n[1] * 0.5, center[2] - n[2] * 0.5);
  const inside = (counts: number[]): boolean => counts.filter((count) => count % 2 === 1).length >= 2;
  if (!(inside(ahead) && !inside(behind))) continue;
  const original_triangle = original_of_key.get(key_of(copy_corners, triangle))!;
  // Same winding as the original or turned?
  const original_at = original_triangle * 9;
  const original_normal_dot = (() => {
    const oab = [0, 1, 2].map((axis) => original_corners[original_at + 3 + axis] - original_corners[original_at + axis]);
    const oac = [0, 1, 2].map((axis) => original_corners[original_at + 6 + axis] - original_corners[original_at + axis]);
    const on = [oab[1] * oac[2] - oab[2] * oac[1], oab[2] * oac[0] - oab[0] * oac[2], oab[0] * oac[1] - oab[1] * oac[0]];
    return on[0] * n[0] + on[1] * n[1] + on[2] * n[2];
  })();
  const turned = original_normal_dot < 0;
  const copy_front_sees = turned ? visibility.back[original_triangle] : visibility.front[original_triangle];
  const copy_back_sees = turned ? visibility.front[original_triangle] : visibility.back[original_triangle];
  if (copy_front_sees >= copy_back_sees) agree_with_visibility++;
  else against_visibility++;
  console.log(`copy ${triangle} (${original.triangle_object_names[original_triangle]}) at ${center.map((value) => value.toFixed(0)).join(" ")}: crossings ahead ${ahead} behind ${behind}; copy front sees ${copy_front_sees.toFixed(2)}, back sees ${copy_back_sees.toFixed(2)}`);
}
console.log(`parity says the copy faces in: ${agree_with_visibility} of them face out by what the faces see, ${against_visibility} face in`);
