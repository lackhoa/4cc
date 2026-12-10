// Exploration (plan-difference-shading.md, outer wall step): per reference mesh, how much each
// face of each triangle sees out (mesh_outer_wall.ts), as histograms.
// Run: npx --no-install tsx tmp/explore_outer_wall_visibility.ts <mesh name> ...
// mesh names: head_skin body_skin skull mandible teeth head_bones trunk arm_l leg_l
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parse_obj_mesh_raw } from "../src/reference";
import type { RawObjMesh } from "../src/reference";
import { is_arm_bone_name, is_leg_bone_name } from "../src/limb_bone_names";
import { build_triangle_cells } from "../src/triangle_cells";
import { triangle_face_visibility } from "../src/mesh_outer_wall";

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
const bins_text = (values: number[]): string => {
  const bins = new Array<number>(10).fill(0);
  for (const value of values) bins[Math.min(9, Math.floor(value * 10))]++;
  return bins.map((count) => String(count).padStart(6)).join("");
};
for (const mesh_name of process.argv.slice(2)) {
  const { corners, names } = meshes[mesh_name]();
  const triangle_count = corners.length / 9;
  const started_ms = performance.now();
  const cells = build_triangle_cells(corners, triangle_count);
  const visibility = triangle_face_visibility(corners, triangle_count, cells);
  const visibility_ms = performance.now() - started_ms;
  const best: number[] = [], worst: number[] = [], margin: number[] = [];
  let front_wins = 0, back_wins = 0, ties = 0;
  for (let triangle = 0; triangle < triangle_count; triangle++) {
    const front = visibility.front[triangle], back = visibility.back[triangle];
    if (front < 0) continue;
    best.push(Math.max(front, back));
    worst.push(Math.min(front, back));
    margin.push(Math.abs(front - back));
    if (front > back) front_wins++;
    else if (back > front) back_wins++;
    else ties++;
  }
  console.log(`${mesh_name}: ${triangle_count} triangles, visibility in ${visibility_ms.toFixed(0)} ms (cell ${cells.cell_size.toFixed(2)})`);
  console.log(`  bins 0.0-0.1 ... 0.9-1.0`);
  console.log(`  best face  ${bins_text(best)}`);
  console.log(`  worst face ${bins_text(worst)}`);
  console.log(`  |front-back|${bins_text(margin)}`);
  console.log(`  front sees more ${front_wins}, back ${back_wins}, equal ${ties}`);
  // Which objects have most triangles whose best face sees little.
  const low_by_object = new Map<string, number>();
  for (let triangle = 0; triangle < triangle_count; triangle++) {
    const value = Math.max(visibility.front[triangle], visibility.back[triangle]);
    if (value < 0 || value >= 0.1) continue;
    low_by_object.set(names[triangle], (low_by_object.get(names[triangle]) ?? 0) + 1);
  }
  const low_list = [...low_by_object.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12);
  console.log(`  best face under 0.1 by object: ${low_list.map(([name, count]) => `${name} ${count}`).join(", ")}`);
}
