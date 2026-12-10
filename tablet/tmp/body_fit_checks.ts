// Three checks of the one body fit (plan-body-landmarks.md, after step 7), numbers only;
// writes nothing:
//  1. how far each named body point of the template is from the nearest vertex of the bone
//     mesh it belongs on (and from the nearest vertex of any bone), unwarped;
//  2. which head vertices the body fit moves most against the head-only fit, both leg settings;
//  3. the femur's length and bend with the guessed marks (hip_joint, crotch, coccyx_tip) left
//     out one at a time and all three, both leg settings.
// Usage (from tablet/):
//   npx --no-install tsx tmp/body_fit_checks.ts [--template <document name>]
// The template defaults to skull-zanatomy; in the body-landmarks worktree pass
// --template tmp-body-landmarks-with-points.
import { readFileSync } from "node:fs";
import { BODY_LANDMARK_NAMES, BodyLandmarkName, template_named_vertex_world_position } from "../src/body_landmarks";
import { LegPose, measure_limb_bones, posed_body_landmarks, solve_body_fit } from "../src/body_fit";
import { default_camera } from "../src/camera";
import { TabletDocument, empty_document } from "../src/document";
import { FigureDrawingMarksFile, body_landmarks_of_figure_drawing, figure_drawing_frame, loomis_chin_bottom_row_pixels } from "../src/figure_drawing_frame";
import { placed_landmarks_of_fit_landmarks_file, thin_plate_warp_point } from "../src/landmark_fit";
import { FitLandmarksFile } from "../src/loomis_girl_plate";
import { V3, v3_length, v3_scale, v3_sub } from "../src/math";
import { apply_document_state } from "../src/persistence";
import { frankfurt_coordinates, frankfurt_frame_from_landmarks, parse_landmarks_file, parse_obj_mesh_raw } from "../src/reference";
import { WORLD_PER_MM } from "../src/reference_skull_view";

const TABLET_DIRECTORY = `${import.meta.dirname}/..`;
const REFERENCE_MODELS_DIRECTORY = `${TABLET_DIRECTORY}/../data/reference-models`;
const MM_PER_METER = 1000;

function format_mm(length_meters: number): string {
  return (length_meters * MM_PER_METER).toFixed(1);
}

function format_mm_vector(p: V3): string {
  const mm = v3_scale(p, MM_PER_METER);
  return `(${mm.x.toFixed(0)}, ${mm.y.toFixed(0)}, ${mm.z.toFixed(0)})`;
}

function read_template_document(name: string): TabletDocument {
  const document_path = `${TABLET_DIRECTORY}/documents/${name}.json`;
  const tablet_document = empty_document();
  if (!apply_document_state(readFileSync(document_path, "utf8"), tablet_document, default_camera())) throw new Error(`could not read ${document_path}`);
  console.log(`read ${document_path}: ${tablet_document.vertices.length} vertices`);
  return tablet_document;
}

// As tmp/try_body_fit_numbers.ts: every bone object of the skeleton file, world units.
function bone_vertices_by_object_name(): Map<string, V3[]> {
  const skull_landmarks_path = `${REFERENCE_MODELS_DIRECTORY}/z-anatomy-head-skull.landmarks.txt`;
  const skeleton_path = `${REFERENCE_MODELS_DIRECTORY}/z-anatomy-body-skeleton.obj`;
  const frame = frankfurt_frame_from_landmarks(parse_landmarks_file(readFileSync(skull_landmarks_path, "utf8")));
  if (frame === null) throw new Error(`no Frankfurt frame from ${skull_landmarks_path}`);
  const raw = parse_obj_mesh_raw(readFileSync(skeleton_path, "utf8"));
  if (raw === null) throw new Error(`${skeleton_path} unreadable`);
  const file_indices_by_object_name = new Map<string, Set<number>>();
  raw.triangle_object_names.forEach((object_name, triangle) => {
    let file_indices = file_indices_by_object_name.get(object_name);
    if (file_indices === undefined) {
      file_indices = new Set();
      file_indices_by_object_name.set(object_name, file_indices);
    }
    for (let corner = 0; corner < 3; corner++) file_indices.add(raw.triangle_indices[3 * triangle + corner]);
  });
  const bones = new Map<string, V3[]>();
  for (const [object_name, file_indices] of file_indices_by_object_name) {
    bones.set(object_name, [...file_indices].map((file_index) => v3_scale(frankfurt_coordinates(frame, raw.positions[file_index]), WORLD_PER_MM)));
  }
  console.log(`read ${skeleton_path}: ${bones.size} objects`);
  return bones;
}

type NearestVertex = { distance: number; position: V3 };

function nearest_vertex(point: V3, positions: readonly V3[]): NearestVertex {
  let best: NearestVertex = { distance: Infinity, position: point };
  for (const position of positions) {
    const distance = v3_length(v3_sub(point, position));
    if (distance < best.distance) best = { distance, position };
  }
  return best;
}

// ---- 1. the named points against their bones

// The bones each point belongs on: a tip on the end bone; a joint centre between its two bones.
const BONES_OF_POINT: { name: BodyLandmarkName; bone_names: string[] }[] = [
  { name: "middle_finger_tip", bone_names: ["Distal phalanx of third finger of hand.l"] },
  { name: "big_toe_tip", bone_names: ["Distal phalanx of first finger of foot.l"] },
  { name: "heel", bone_names: ["Calcaneus.l"] },
  { name: "wrist", bone_names: ["Radius.l", "Lunate bone.l", "Scaphoid bone.l"] },
  { name: "elbow", bone_names: ["Humerus.l", "Ulna.l", "Radius.l"] },
  { name: "knee", bone_names: ["Femur.l", "Tibia.l"] },
];

function check_points_against_bones(template_document: TabletDocument, bones: Map<string, V3[]>): void {
  console.log("\n=== 1. named points against the bone meshes (unwarped, mm)");
  for (const entry of BONES_OF_POINT) {
    const point = template_named_vertex_world_position(template_document, entry.name);
    const parts: string[] = [];
    for (const bone_name of entry.bone_names) {
      const positions = bones.get(bone_name);
      if (positions === undefined) throw new Error(`the skeleton has no object "${bone_name}"`);
      parts.push(`${bone_name} ${format_mm(nearest_vertex(point, positions).distance)}`);
    }
    let nearest_bone_name = "";
    let nearest_overall: NearestVertex = { distance: Infinity, position: point };
    for (const [bone_name, positions] of bones) {
      const nearest = nearest_vertex(point, positions);
      if (nearest.distance < nearest_overall.distance) {
        nearest_overall = nearest;
        nearest_bone_name = bone_name;
      }
    }
    console.log(`  ${entry.name.padEnd(18)} at ${format_mm_vector(point)}: ${parts.join("; ")}; nearest of all: ${nearest_bone_name} ${format_mm(nearest_overall.distance)} at ${format_mm_vector(nearest_overall.position)}`);
  }
  // How far the fingertip and toe tip lie beyond the end of their bone, along the bone's
  // length: the bone's farthest vertex from the joint before it, against the point.
  const finger_bone = bones.get("Distal phalanx of third finger of hand.l")!;
  const wrist = template_named_vertex_world_position(template_document, "wrist");
  const fingertip = template_named_vertex_world_position(template_document, "middle_finger_tip");
  const farthest_finger_vertex = finger_bone.reduce((best, p) => (v3_length(v3_sub(p, wrist)) > v3_length(v3_sub(best, wrist)) ? p : best));
  console.log(`  fingertip from the wrist ${format_mm(v3_length(v3_sub(fingertip, wrist)))} mm; the distal phalanx's farthest vertex from the wrist ${format_mm(v3_length(v3_sub(farthest_finger_vertex, wrist)))} mm at ${format_mm_vector(farthest_finger_vertex)}`);
  const toe_bone = bones.get("Distal phalanx of first finger of foot.l")!;
  const heel = template_named_vertex_world_position(template_document, "heel");
  const toe_tip = template_named_vertex_world_position(template_document, "big_toe_tip");
  const farthest_toe_vertex = toe_bone.reduce((best, p) => (v3_length(v3_sub(p, heel)) > v3_length(v3_sub(best, heel)) ? p : best));
  console.log(`  big toe tip from the heel point ${format_mm(v3_length(v3_sub(toe_tip, heel)))} mm; the big toe's distal phalanx farthest vertex from it ${format_mm(v3_length(v3_sub(farthest_toe_vertex, heel)))} mm at ${format_mm_vector(farthest_toe_vertex)}`);
  const calcaneus = bones.get("Calcaneus.l")!;
  const lowest_back_calcaneus = calcaneus.reduce((best, p) => (p.z < best.z ? p : best));
  const lowest_calcaneus = calcaneus.reduce((best, p) => (p.y < best.y ? p : best));
  console.log(`  heel point ${format_mm_vector(heel)}; calcaneus backmost vertex ${format_mm_vector(lowest_back_calcaneus)}, lowest vertex ${format_mm_vector(lowest_calcaneus)}`);
}

// How far the warp leaves each body point from its target (the yellow dot of try-body-fit):
// nonzero when the stiffness smooths the spline instead of meeting the pairs.
function check_fit_residuals(template_document: TabletDocument, loomis_file: FitLandmarksFile, drawn: ReturnType<typeof body_landmarks_of_figure_drawing>, bones: Map<string, V3[]>): void {
  console.log(`\n=== 1b. the warped point and its warped bone vertex against the target (stiffness ${loomis_file.stiffness})`);
  for (const leg_pose of ["legs_as_drawn", "legs_in_man_direction"] as LegPose[]) {
    const posed = posed_body_landmarks(template_document, drawn, leg_pose);
    const fit = solve_body_fit(template_document, loomis_file, posed);
    if (fit === null) throw new Error(`${leg_pose}: no fit`);
    const parts: string[] = [];
    for (const landmark of posed) {
      const template_position = template_named_vertex_world_position(template_document, landmark.vertex_name);
      const warped = thin_plate_warp_point(fit.warp, template_position);
      parts.push(`${landmark.vertex_name} ${format_mm(v3_length(v3_sub(warped, landmark.target_position)))}`);
    }
    console.log(`  ${leg_pose}: ${parts.join(", ")}`);
    const fingertip = posed.find((landmark) => landmark.vertex_name === "middle_finger_tip")!;
    const finger_bone = bones.get("Distal phalanx of third finger of hand.l")!;
    const warped_finger_bone = finger_bone.map((p) => thin_plate_warp_point(fit.warp, p));
    console.log(`    warped distal phalanx (third finger) nearest vertex to the fingertip target: ${format_mm(nearest_vertex(fingertip.target_position, warped_finger_bone).distance)} mm`);
    // The pose moves some targets off the drawing's marks (the arms always, the legs in the
    // man's direction): how far each moved target is from where the drawing has it.
    const moved_parts: string[] = [];
    for (const landmark of posed) {
      const drawn_target = drawn.find((entry) => entry.vertex_name === landmark.vertex_name)!.target_position;
      const offset = v3_sub(drawn_target, landmark.target_position);
      if (v3_length(offset) < 0.0001) continue;
      moved_parts.push(`${landmark.vertex_name} ${format_mm(v3_length(offset))} (drawn minus posed ${format_mm_vector(offset)})`);
    }
    console.log(`    the drawing's mark against the posed target, mm: ${moved_parts.join("; ")}`);
  }
}

// ---- 2. head vertices against the head-only fit

function check_head_vertices(template_document: TabletDocument, loomis_file: FitLandmarksFile, drawn: ReturnType<typeof body_landmarks_of_figure_drawing>): void {
  const head_landmarks = placed_landmarks_of_fit_landmarks_file(template_document, loomis_file);
  const lowest_head_landmark_y = Math.min(...head_landmarks.map((landmark) => landmark.template_position.y));
  const named_vertices = template_document.vertices.filter((vertex) => vertex.name !== undefined);
  for (const leg_pose of ["legs_as_drawn", "legs_in_man_direction"] as LegPose[]) {
    const fit = solve_body_fit(template_document, loomis_file, posed_body_landmarks(template_document, drawn, leg_pose));
    if (fit === null) throw new Error(`${leg_pose}: no fit`);
    const fitted_by_id = new Map(fit.fitted_document.vertices.map((vertex) => [vertex.id, vertex.position]));
    const head_only_by_id = new Map(fit.head_only_fitted_document.vertices.map((vertex) => [vertex.id, vertex.position]));
    type Moved = { vertex_id: number; template_position: V3; distance: number; shift: V3 };
    const moved: Moved[] = [];
    // NOTE: as head_distance_from_head_only_fit: the head is every vertex at or above the
    // lowest head landmark that is not a body point; positions are bone space of bone
    // "skull", whose parent_from_bone is the identity, so they are world positions.
    for (const vertex of template_document.vertices) {
      if (vertex.name !== undefined && (BODY_LANDMARK_NAMES as readonly string[]).includes(vertex.name)) continue;
      if (vertex.position.y < lowest_head_landmark_y) continue;
      const shift = v3_sub(fitted_by_id.get(vertex.id)!, head_only_by_id.get(vertex.id)!);
      moved.push({ vertex_id: vertex.id, template_position: vertex.position, distance: v3_length(shift), shift });
    }
    moved.sort((a, b) => b.distance - a.distance);
    console.log(`\n=== 2. head vertices moved most against the head-only fit, ${leg_pose} (template position mm; nearest named vertex)`);
    for (const entry of moved.slice(0, 12)) {
      const nearest_named = named_vertices.reduce((best, vertex) => (v3_length(v3_sub(vertex.position, entry.template_position)) < v3_length(v3_sub(best.position, entry.template_position)) ? vertex : best));
      console.log(`  vertex ${String(entry.vertex_id).padStart(5)} at ${format_mm_vector(entry.template_position).padEnd(18)} moved ${format_mm(entry.distance)} mm by ${format_mm_vector(entry.shift)}; nearest named: ${nearest_named.name} ${format_mm(v3_length(v3_sub(nearest_named.position, entry.template_position)))} mm away`);
    }
  }
}

// ---- 3. the femur with the guessed marks left out

function check_femur_without_guessed_marks(template_document: TabletDocument, loomis_file: FitLandmarksFile, drawn: ReturnType<typeof body_landmarks_of_figure_drawing>, bones: Map<string, V3[]>): void {
  const left_out_sets: BodyLandmarkName[][] = [[], ["hip_joint"], ["crotch"], ["coccyx_tip"], ["hip_joint", "crotch", "coccyx_tip"]];
  for (const leg_pose of ["legs_as_drawn", "legs_in_man_direction"] as LegPose[]) {
    console.log(`\n=== 3. femur (and tibia) with marks left out, ${leg_pose}`);
    for (const left_out of left_out_sets) {
      // NOTE: posing needs hip_joint (legs in the man's direction start from it), so the
      // marks are posed first and left out of the fit after.
      const posed = posed_body_landmarks(template_document, drawn, leg_pose).filter((landmark) => !left_out.includes(landmark.vertex_name));
      const fit = solve_body_fit(template_document, loomis_file, posed);
      if (fit === null) throw new Error(`${leg_pose} without ${left_out.join(", ")}: no fit`);
      const measured = measure_limb_bones(bones, fit.warp);
      const femur = measured.find((bone) => bone.bone_name === "Femur.l")!;
      const tibia = measured.find((bone) => bone.bone_name === "Tibia.l")!;
      const label = left_out.length === 0 ? "all marks" : `without ${left_out.join(", ")}`;
      console.log(`  ${label.padEnd(40)} femur ${format_mm(femur.length_after)} mm, bend ${format_mm(femur.bend)} mm; tibia ${format_mm(tibia.length_after)} mm, bend ${format_mm(tibia.bend)} mm`);
    }
  }
}

function main(): void {
  const args = process.argv.slice(2);
  const template_argument_index = args.indexOf("--template");
  let template_name = "skull-zanatomy";
  if (template_argument_index >= 0) template_name = args[template_argument_index + 1];
  const template_document = read_template_document(template_name);
  const loomis_file = JSON.parse(readFileSync(`${TABLET_DIRECTORY}/fit-landmarks/loomis-school-girl.json`, "utf8")) as FitLandmarksFile;
  // --marks <path> reads another marks file (e.g. the committed marks, while the page's file holds a test's drags).
  const marks_argument_index = args.indexOf("--marks");
  const marks_path = marks_argument_index >= 0 ? args[marks_argument_index + 1] : `${TABLET_DIRECTORY}/fit-landmarks/figure-drawing-body.json`;
  console.log(`marks: ${marks_path}; template: ${template_name}`);
  const marks_file = JSON.parse(readFileSync(marks_path, "utf8")) as FigureDrawingMarksFile;
  const frame = figure_drawing_frame(marks_file.frame_marks, loomis_chin_bottom_row_pixels(loomis_file));
  const drawn = body_landmarks_of_figure_drawing(frame, marks_file);
  const bones = bone_vertices_by_object_name();
  check_points_against_bones(template_document, bones);
  check_fit_residuals(template_document, loomis_file, drawn, bones);
  check_head_vertices(template_document, loomis_file, drawn);
  check_femur_without_guessed_marks(template_document, loomis_file, drawn, bones);
}

main();
