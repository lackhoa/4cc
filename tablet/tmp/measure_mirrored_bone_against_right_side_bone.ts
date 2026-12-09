// How far the mirror image of a stored-side (`.l`) bone of the body skeleton is from the
// file's own other-side (`.r`) bone, in the drawing's world frame (the skull's Frankfurt
// frame, as the draw page shows them). The draw page shows an imported mesh's other side
// as the mirror image across x = 0; today's reference bones show the `.r` object itself.
// Matches vertices by order within the object (both sides have the same counts) and also
// by nearest vertex, and prints the largest distance of each, in mm.
// Run from tablet/: npx tsx tmp/measure_mirrored_bone_against_right_side_bone.ts
import { readFileSync } from "node:fs";
import { frankfurt_coordinates, frankfurt_frame_from_landmarks, parse_landmarks_file, parse_obj_mesh_raw } from "../src/reference";
import { V3, v3, v3_length, v3_sub } from "../src/math";

const REFERENCE_MODELS_DIRECTORY = "../data/reference-models";
const BONE_NAMES_WITHOUT_SIDE = ["Femur", "Tibia", "Humerus", "Hip bone", "Fifth rib", "Scapula", "Clavicle"];

const landmarks = parse_landmarks_file(readFileSync(`${REFERENCE_MODELS_DIRECTORY}/z-anatomy-head-skull.landmarks.txt`, "utf8"));
const frame = frankfurt_frame_from_landmarks(landmarks);
if (frame === null) throw new Error("no Frankfurt frame from the skull landmarks");
const raw = parse_obj_mesh_raw(readFileSync(`${REFERENCE_MODELS_DIRECTORY}/z-anatomy-body-skeleton.obj`, "utf8"));
if (raw === null) throw new Error("body skeleton unreadable");
console.log(`skeleton: ${raw.triangle_object_names.length} triangles`);

// The object's vertices in first-use order (each once), in Frankfurt mm.
function object_vertices_in_frankfurt_mm(object_name: string): V3[] {
  const seen = new Set<number>();
  const vertices: V3[] = [];
  raw!.triangle_object_names.forEach((name, triangle) => {
    if (name !== object_name) return;
    for (let corner = 0; corner < 3; corner++) {
      const index = raw!.triangle_indices[3 * triangle + corner];
      if (seen.has(index)) continue;
      seen.add(index);
      vertices.push(frankfurt_coordinates(frame!, raw!.positions[index]));
    }
  });
  return vertices;
}

for (const name_without_side of BONE_NAMES_WITHOUT_SIDE) {
  const stored_side_vertices = object_vertices_in_frankfurt_mm(`${name_without_side}.l`);
  const other_side_vertices = object_vertices_in_frankfurt_mm(`${name_without_side}.r`);
  const mirrored_vertices = stored_side_vertices.map((p) => v3(-p.x, p.y, p.z));
  let largest_distance_by_order = 0;
  if (mirrored_vertices.length === other_side_vertices.length) {
    mirrored_vertices.forEach((p, i) => {
      largest_distance_by_order = Math.max(largest_distance_by_order, v3_length(v3_sub(p, other_side_vertices[i])));
    });
  }
  let largest_distance_to_nearest = 0;
  let vertices_within_a_hundredth_mm = 0;
  for (const p of mirrored_vertices) {
    let nearest = Infinity;
    for (const q of other_side_vertices) nearest = Math.min(nearest, v3_length(v3_sub(p, q)));
    largest_distance_to_nearest = Math.max(largest_distance_to_nearest, nearest);
    if (nearest < 0.01) vertices_within_a_hundredth_mm++;
  }
  const mean_x = stored_side_vertices.reduce((sum, p) => sum + p.x, 0) / stored_side_vertices.length;
  console.log(`${name_without_side}: ${stored_side_vertices.length} / ${other_side_vertices.length} vertices, mean x of .l ${mean_x.toFixed(1)} mm; largest distance mirror(.l) to .r: by vertex order ${largest_distance_by_order.toFixed(2)} mm, to nearest .r vertex ${largest_distance_to_nearest.toFixed(2)} mm; ${vertices_within_a_hundredth_mm} vertices within 0.01 mm of a .r vertex`);
}
