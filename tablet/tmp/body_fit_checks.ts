// Three checks of the one body fit (plan-body-landmarks.md, after step 7), numbers only;
// writes nothing:
//  1. how far each named body point of the template is from the nearest vertex of the bone
//     mesh it belongs on (and from the nearest vertex of any bone), unwarped;
//  2. which head vertices the body fit moves most against the head-only fit;
//  3. the femur's length and bend with the guessed marks (hip_joint, crotch, coccyx_tip) left
//     out one at a time and all three;
//  4. removed landmarks (Q14): a non-limb mark, a middle joint, a first joint, the ankle and
//     both foot marks removed in memory, PASS/FAIL lines; throws if one fails.
// The fit runs in the man's pose (posed_body_landmarks).
// Usage (from tablet/):
//   npx --no-install tsx tmp/body_fit_checks.ts [--template <document name>]
// The template defaults to skull-zanatomy; in the body-landmarks worktree pass
// --template tmp-body-landmarks-with-points.
import { readFileSync } from "node:fs";
import { BODY_LANDMARK_NAMES, BodyLandmark, BodyLandmarkName, template_named_vertex_world_position } from "../src/body_landmarks";
import { TURNED_LIMB_SEGMENTS, measure_limb_bones, posed_body_landmarks, solve_body_fit, turned_limb_segments_with_both_ends_drawn } from "../src/body_fit";
import { default_camera } from "../src/camera";
import { TabletDocument, empty_document } from "../src/document";
import {
  FigureDrawingFrame, FigureDrawingMarksFile, body_landmarks_of_figure_drawing, figure_drawing_frame, figure_to_man_height_ratio, loomis_chin_bottom_row_pixels,
} from "../src/figure_drawing_frame";
import { placed_landmarks_of_fit_landmarks_file, thin_plate_warp_point } from "../src/landmark_fit";
import { FitLandmarksFile } from "../src/loomis_girl_plate";
import { V3, v3_add, v3_length, v3_normalize, v3_scale, v3_sub } from "../src/math";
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
function check_fit_residuals(template_document: TabletDocument, loomis_file: FitLandmarksFile, drawn: ReturnType<typeof body_landmarks_of_figure_drawing>, height_ratio: number, bones: Map<string, V3[]>): void {
  console.log(`\n=== 1b. the warped point and its warped bone vertex against the target (stiffness ${loomis_file.stiffness})`);
  const posed = posed_body_landmarks(template_document, drawn, height_ratio);
  const fit = solve_body_fit(template_document, loomis_file, posed);
  if (fit === null) throw new Error("no fit");
  const parts: string[] = [];
  for (const landmark of posed) {
    const template_position = template_named_vertex_world_position(template_document, landmark.vertex_name);
    const warped = thin_plate_warp_point(fit.warp, template_position);
    parts.push(`${landmark.vertex_name} ${format_mm(v3_length(v3_sub(warped, landmark.target_position)))}`);
  }
  console.log(`  ${parts.join(", ")}`);
  const fingertip = posed.find((landmark) => landmark.vertex_name === "middle_finger_tip")!;
  const finger_bone = bones.get("Distal phalanx of third finger of hand.l")!;
  const warped_finger_bone = finger_bone.map((p) => thin_plate_warp_point(fit.warp, p));
  console.log(`    warped distal phalanx (third finger) nearest vertex to the fingertip target: ${format_mm(nearest_vertex(fingertip.target_position, warped_finger_bone).distance)} mm`);
  // The pose moves the arms' and the legs' targets off the drawing's marks: how far each
  // moved target is from where the drawing has it.
  const moved_parts: string[] = [];
  for (const landmark of posed) {
    const drawn_target = drawn.find((entry) => entry.vertex_name === landmark.vertex_name)!.target_position;
    const offset = v3_sub(drawn_target, landmark.target_position);
    if (v3_length(offset) < 0.0001) continue;
    moved_parts.push(`${landmark.vertex_name} ${format_mm(v3_length(offset))} (drawn minus posed ${format_mm_vector(offset)})`);
  }
  console.log(`    the drawing's mark against the posed target, mm: ${moved_parts.join("; ")}`);
}

// ---- 2. head vertices against the head-only fit

function check_head_vertices(template_document: TabletDocument, loomis_file: FitLandmarksFile, drawn: ReturnType<typeof body_landmarks_of_figure_drawing>, height_ratio: number): void {
  const head_landmarks = placed_landmarks_of_fit_landmarks_file(template_document, loomis_file);
  const lowest_head_landmark_y = Math.min(...head_landmarks.map((landmark) => landmark.template_position.y));
  const named_vertices = template_document.vertices.filter((vertex) => vertex.name !== undefined);
  const fit = solve_body_fit(template_document, loomis_file, posed_body_landmarks(template_document, drawn, height_ratio));
  if (fit === null) throw new Error("no fit");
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
  console.log("\n=== 2. head vertices moved most against the head-only fit (template position mm; nearest named vertex)");
  for (const entry of moved.slice(0, 12)) {
    const nearest_named = named_vertices.reduce((best, vertex) => (v3_length(v3_sub(vertex.position, entry.template_position)) < v3_length(v3_sub(best.position, entry.template_position)) ? vertex : best));
    console.log(`  vertex ${String(entry.vertex_id).padStart(5)} at ${format_mm_vector(entry.template_position).padEnd(18)} moved ${format_mm(entry.distance)} mm by ${format_mm_vector(entry.shift)}; nearest named: ${nearest_named.name} ${format_mm(v3_length(v3_sub(nearest_named.position, entry.template_position)))} mm away`);
  }
}

// ---- 3. the femur with the guessed marks left out

function check_femur_without_guessed_marks(template_document: TabletDocument, loomis_file: FitLandmarksFile, drawn: ReturnType<typeof body_landmarks_of_figure_drawing>, height_ratio: number, bones: Map<string, V3[]>): void {
  const left_out_sets: BodyLandmarkName[][] = [[], ["hip_joint"], ["crotch"], ["coccyx_tip"], ["hip_joint", "crotch", "coccyx_tip"]];
  console.log("\n=== 3. femur (and tibia) with marks left out");
  for (const left_out of left_out_sets) {
    // NOTE: posing needs hip_joint (the legs are turned from it), so the marks are posed
    // first and left out of the fit after.
    const posed = posed_body_landmarks(template_document, drawn, height_ratio).filter((landmark) => !left_out.includes(landmark.vertex_name));
    const fit = solve_body_fit(template_document, loomis_file, posed);
    if (fit === null) throw new Error(`without ${left_out.join(", ")}: no fit`);
    const measured = measure_limb_bones(bones, fit.warp);
    const femur = measured.find((bone) => bone.bone_name === "Femur.l")!;
    const tibia = measured.find((bone) => bone.bone_name === "Tibia.l")!;
    const label = left_out.length === 0 ? "all marks" : `without ${left_out.join(", ")}`;
    console.log(`  ${label.padEnd(40)} femur ${format_mm(femur.length_after)} mm, bend ${format_mm(femur.bend)} mm; tibia ${format_mm(tibia.length_after)} mm, bend ${format_mm(tibia.bend)} mm`);
  }
}

// ---- 4. removed landmarks (plan-body-landmarks.md Q14)

type CheckTally = { passed: number; failed: number };

function report_check(tally: CheckTally, label: string, is_passed: boolean, detail: string): void {
  if (is_passed) tally.passed += 1;
  else tally.failed += 1;
  const verdict = is_passed ? "PASS" : "FAIL";
  console.log(`  ${verdict} ${label}: ${detail}`);
}

function marks_file_with_removed(marks_file: FigureDrawingMarksFile, removed_names: BodyLandmarkName[]): FigureDrawingMarksFile {
  const copy = structuredClone(marks_file);
  for (const mark of copy.body_marks) {
    if (removed_names.includes(mark.name)) mark.is_removed = true;
  }
  return copy;
}

function target_named(landmarks: readonly BodyLandmark[], name: BodyLandmarkName): V3 | null {
  const landmark = landmarks.find((entry) => entry.vertex_name === name);
  if (landmark === undefined) return null;
  return landmark.target_position;
}

// The farthest any landmark of `names` moved between two posed sets, world units.
function largest_move(first: readonly BodyLandmark[], second: readonly BodyLandmark[], names: readonly BodyLandmarkName[]): number {
  let largest = 0;
  for (const name of names) largest = Math.max(largest, v3_length(v3_sub(target_named(first, name)!, target_named(second, name)!)));
  return largest;
}

// Along the man's segment from `from` to `to`, `length` long.
function along_man_segment(template_document: TabletDocument, from: BodyLandmarkName, to: BodyLandmarkName, length: number): V3 {
  const man_segment = v3_sub(template_named_vertex_world_position(template_document, to), template_named_vertex_world_position(template_document, from));
  return v3_scale(v3_normalize(man_segment), length);
}

function man_segment_length(template_document: TabletDocument, from: BodyLandmarkName, to: BodyLandmarkName): number {
  return v3_length(v3_sub(template_named_vertex_world_position(template_document, to), template_named_vertex_world_position(template_document, from)));
}

const ARM_NAMES: readonly BodyLandmarkName[] = ["shoulder_joint", "elbow", "wrist", "middle_finger_tip"];
const LEG_NAMES: readonly BodyLandmarkName[] = ["hip_joint", "knee", "ankle", "heel", "big_toe_tip"];

function check_removed_landmarks(template_document: TabletDocument, loomis_file: FitLandmarksFile, frame: FigureDrawingFrame, marks_file: FigureDrawingMarksFile): CheckTally {
  console.log("\n=== 4. removed landmarks");
  const tally: CheckTally = { passed: 0, failed: 0 };
  const tolerance = 1e-9;
  const drawn_all = body_landmarks_of_figure_drawing(frame, marks_file);
  const height_ratio = figure_to_man_height_ratio(template_document, frame, marks_file);
  const posed_all = posed_body_landmarks(template_document, drawn_all, height_ratio);
  const fit_all = solve_body_fit(template_document, loomis_file, posed_all)!;
  console.log(`  all marks: ${drawn_all.length} drawn, ${fit_all.placed_landmarks.length} placed; height ratio ${height_ratio.toFixed(4)}`);

  // 4a. a mark that is not a limb point: out of the drawn and the fit, nothing else moves.
  const rib_file = marks_file_with_removed(marks_file, ["lowest_rib_side"]);
  const drawn_rib = body_landmarks_of_figure_drawing(frame, rib_file);
  const posed_rib = posed_body_landmarks(template_document, drawn_rib, figure_to_man_height_ratio(template_document, frame, rib_file));
  const fit_rib = solve_body_fit(template_document, loomis_file, posed_rib);
  report_check(tally, "lowest_rib_side removed: out of the drawn and the posed landmarks", drawn_rib.length === drawn_all.length - 1 && target_named(drawn_rib, "lowest_rib_side") === null && target_named(posed_rib, "lowest_rib_side") === null, `${drawn_rib.length} drawn, ${posed_rib.length} posed`);
  const others = posed_rib.map((landmark) => landmark.vertex_name);
  const rib_move = largest_move(posed_all, posed_rib, others);
  report_check(tally, "lowest_rib_side removed: every other posed target unchanged", rib_move < tolerance, `largest move ${rib_move.toExponential(2)}`);
  report_check(tally, "lowest_rib_side removed: the fit solves with one landmark fewer", fit_rib !== null && fit_rib.placed_landmarks.length === fit_all.placed_landmarks.length - 1, `${fit_rib?.placed_landmarks.length} placed`);
  report_check(tally, "lowest_rib_side removed: no limb segment dropped", turned_limb_segments_with_both_ends_drawn(drawn_rib).length === TURNED_LIMB_SEGMENTS.length, `${turned_limb_segments_with_both_ends_drawn(drawn_rib).length} of ${TURNED_LIMB_SEGMENTS.length} segments`);
  if (fit_rib !== null) {
    // The removed landmark's own vertex is now free: how far the fit puts it from where the drawing had it.
    const rib_template = template_named_vertex_world_position(template_document, "lowest_rib_side");
    const rib_warped = thin_plate_warp_point(fit_rib.warp, rib_template);
    console.log(`    lowest_rib_side's vertex warped ${format_mm(v3_length(v3_sub(rib_warped, target_named(drawn_all, "lowest_rib_side")!)))} mm from its (removed) mark`);
  }

  // 4b. the elbow: the arm bridges it along the man's directions at his lengths times the
  // height ratio; the wrist -> fingertip segment keeps the drawing's length; the legs do not move.
  const elbow_file = marks_file_with_removed(marks_file, ["elbow"]);
  const drawn_elbow = body_landmarks_of_figure_drawing(frame, elbow_file);
  const elbow_ratio = figure_to_man_height_ratio(template_document, frame, elbow_file);
  const posed_elbow = posed_body_landmarks(template_document, drawn_elbow, elbow_ratio);
  const fit_elbow = solve_body_fit(template_document, loomis_file, posed_elbow);
  report_check(tally, "elbow removed: out of the posed landmarks", drawn_elbow.length === drawn_all.length - 1 && target_named(posed_elbow, "elbow") === null, `${posed_elbow.length} posed`);
  const shoulder = target_named(posed_elbow, "shoulder_joint")!;
  const bridged_elbow = v3_add(shoulder, along_man_segment(template_document, "shoulder_joint", "elbow", man_segment_length(template_document, "shoulder_joint", "elbow") * elbow_ratio));
  const expected_wrist = v3_add(bridged_elbow, along_man_segment(template_document, "elbow", "wrist", man_segment_length(template_document, "elbow", "wrist") * elbow_ratio));
  const wrist_error = v3_length(v3_sub(target_named(posed_elbow, "wrist")!, expected_wrist));
  report_check(tally, "elbow removed: wrist = shoulder + man upper arm and forearm times the ratio", wrist_error < tolerance, `error ${wrist_error.toExponential(2)}; shoulder -> wrist ${format_mm(v3_length(v3_sub(target_named(posed_elbow, "wrist")!, shoulder)))} mm (all marks ${format_mm(v3_length(v3_sub(target_named(posed_all, "wrist")!, target_named(posed_all, "shoulder_joint")!)))} mm)`);
  const drawn_hand_length = v3_length(v3_sub(target_named(drawn_elbow, "middle_finger_tip")!, target_named(drawn_elbow, "wrist")!));
  const expected_fingertip = v3_add(target_named(posed_elbow, "wrist")!, along_man_segment(template_document, "wrist", "middle_finger_tip", drawn_hand_length));
  const fingertip_error = v3_length(v3_sub(target_named(posed_elbow, "middle_finger_tip")!, expected_fingertip));
  report_check(tally, "elbow removed: fingertip at the drawn hand length from the wrist", fingertip_error < tolerance, `error ${fingertip_error.toExponential(2)}`);
  const elbow_leg_move = largest_move(posed_all, posed_elbow, [...LEG_NAMES, "shoulder_joint"]);
  report_check(tally, "elbow removed: shoulder and legs unchanged", elbow_leg_move < tolerance, `largest move ${elbow_leg_move.toExponential(2)}`);
  report_check(tally, "elbow removed: its two segments not turned", turned_limb_segments_with_both_ends_drawn(drawn_elbow).length === TURNED_LIMB_SEGMENTS.length - 2, `${turned_limb_segments_with_both_ends_drawn(drawn_elbow).length} segments`);
  report_check(tally, "elbow removed: the fit solves", fit_elbow !== null && fit_elbow.placed_landmarks.length === fit_all.placed_landmarks.length - 1, `${fit_elbow?.placed_landmarks.length} placed`);

  // 4c. the shoulder (a chain's first joint): the drawn elbow becomes the start.
  const shoulder_file = marks_file_with_removed(marks_file, ["shoulder_joint"]);
  const drawn_shoulder = body_landmarks_of_figure_drawing(frame, shoulder_file);
  const posed_shoulder = posed_body_landmarks(template_document, drawn_shoulder, figure_to_man_height_ratio(template_document, frame, shoulder_file));
  const elbow_stays = v3_length(v3_sub(target_named(posed_shoulder, "elbow")!, target_named(drawn_shoulder, "elbow")!));
  report_check(tally, "shoulder removed: the elbow stays where it was drawn", elbow_stays < tolerance, `moved ${elbow_stays.toExponential(2)}`);
  const shoulder_wrist_move = largest_move(posed_all, posed_shoulder, ["wrist", "middle_finger_tip"]);
  console.log(`    (wrist and fingertip move ${format_mm(shoulder_wrist_move)} mm at most against all marks: the arm now hangs from the drawn elbow)`);
  report_check(tally, "shoulder removed: the fit solves", solve_body_fit(template_document, loomis_file, posed_shoulder) !== null, "");

  // 4d. the ankle: bridged from the knee; the feet hang from the bridged ankle at the drawn foot scale.
  const ankle_file = marks_file_with_removed(marks_file, ["ankle"]);
  const drawn_ankle = body_landmarks_of_figure_drawing(frame, ankle_file);
  const ankle_ratio = figure_to_man_height_ratio(template_document, frame, ankle_file);
  const posed_ankle = posed_body_landmarks(template_document, drawn_ankle, ankle_ratio);
  const bridged_ankle = v3_add(target_named(posed_ankle, "knee")!, along_man_segment(template_document, "knee", "ankle", man_segment_length(template_document, "knee", "ankle") * ankle_ratio));
  const foot_scale = v3_length(v3_sub(target_named(drawn_ankle, "big_toe_tip")!, target_named(drawn_ankle, "heel")!)) / man_segment_length(template_document, "heel", "big_toe_tip");
  const man_heel_offset = v3_sub(template_named_vertex_world_position(template_document, "heel"), template_named_vertex_world_position(template_document, "ankle"));
  const heel_error = v3_length(v3_sub(target_named(posed_ankle, "heel")!, v3_add(bridged_ankle, v3_scale(man_heel_offset, foot_scale))));
  report_check(tally, "ankle removed: heel hangs from the bridged ankle at the drawn foot scale", heel_error < tolerance, `error ${heel_error.toExponential(2)}; foot scale ${foot_scale.toFixed(4)}`);
  const ankle_arm_move = largest_move(posed_all, posed_ankle, ARM_NAMES);
  report_check(tally, "ankle removed: arms unchanged", ankle_arm_move < tolerance, `largest move ${ankle_arm_move.toExponential(2)}`);
  report_check(tally, "ankle removed: the fit solves", solve_body_fit(template_document, loomis_file, posed_ankle) !== null, "");

  // 4e. both foot marks: the figure height keeps their rows; the feet scale by the height ratio.
  const feet_file = marks_file_with_removed(marks_file, ["heel", "big_toe_tip"]);
  const feet_ratio = figure_to_man_height_ratio(template_document, frame, feet_file);
  report_check(tally, "heel and big toe removed: the height ratio is unchanged", Math.abs(feet_ratio - height_ratio) < tolerance, `${feet_ratio.toFixed(4)} against ${height_ratio.toFixed(4)}`);
  const posed_feet = posed_body_landmarks(template_document, body_landmarks_of_figure_drawing(frame, feet_file), feet_ratio);
  report_check(tally, "heel and big toe removed: out of the posed landmarks", target_named(posed_feet, "heel") === null && target_named(posed_feet, "big_toe_tip") === null, `${posed_feet.length} posed`);
  report_check(tally, "heel and big toe removed: the fit solves", solve_body_fit(template_document, loomis_file, posed_feet) !== null, "");

  console.log(`  removed landmarks: ${tally.passed} passed, ${tally.failed} failed`);
  return tally;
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
  const height_ratio = figure_to_man_height_ratio(template_document, frame, marks_file);
  console.log(`figure height / man height: ${height_ratio.toFixed(4)}`);
  const bones = bone_vertices_by_object_name();
  check_points_against_bones(template_document, bones);
  check_fit_residuals(template_document, loomis_file, drawn, height_ratio, bones);
  check_head_vertices(template_document, loomis_file, drawn, height_ratio);
  check_femur_without_guessed_marks(template_document, loomis_file, drawn, height_ratio, bones);
  const tally = check_removed_landmarks(template_document, loomis_file, frame, marks_file);
  if (tally.failed > 0) throw new Error(`${tally.failed} checks failed`);
}

main();
