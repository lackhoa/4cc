// Step 4 of plan-body-landmarks.md tried without a figure drawing: one fit (one thin-plate
// warp) from the Loomis girl head's pairs and the body landmarks' pairs together, on a
// copy of the main model that has the 18 body points (tmp/add_body_landmark_points.ts).
// Three runs:
//   a. the head's pairs alone (what fit-head-to-loomis-girl computes today);
//   b. head + body pairs, each body target = the man's own point (the body held in place);
//   c. head + body pairs with the legs shortened: thigh (hip -> knee) and shin (knee ->
//      ankle) each 10 % shorter along their own direction, heel and big toe moved with the
//      ankle; arms and torso held in place.
// Prints for run a the warp's affine part and, per body point, how much of its move is the
// affine part; then for each run: the residual at every landmark, the move of every body
// point, how far the head's vertices land from run a, per imported bone mesh its largest
// move and for the long bones how much their shaft axis bends, and the midline checks.
// Writes nothing unless given an output prefix, which must be documents/tmp-<something>:
// then writes <prefix>-<run>.json for each run (for the picture script).
// Usage (from tablet/):
//   npx --no-install tsx tmp/try_one_fit_head_and_body.ts [documents/tmp-<name>]
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { BODY_LANDMARK_NAMES, BodyLandmark, BodyLandmarkName, placed_body_landmarks, template_named_vertex_world_position } from "../src/body_landmarks";
import { default_camera } from "../src/camera";
import { TabletDocument, empty_document } from "../src/document";
import {
  PlacedLandmark, ThinPlateWarp, fitted_document_from_landmark_pairs, imported_mesh_vertex_placement_of_landmark_fits, landmark_pairs_of_placed_landmarks,
  placed_landmarks_of_fit_landmarks_file, thin_plate_warp_from_landmarks, thin_plate_warp_point,
} from "../src/landmark_fit";
import { FitLandmarksFile } from "../src/loomis_girl_plate";
import { V3, v3, v3_add, v3_cross, v3_dot, v3_length, v3_lerp, v3_normalize, v3_scale, v3_sub } from "../src/math";
import { apply_document_state, serialize_document_state } from "../src/persistence";
import { frankfurt_coordinates, frankfurt_frame_from_landmarks, parse_landmarks_file, parse_obj_mesh_raw } from "../src/reference";
import { WORLD_PER_MM } from "../src/reference_skull_view";

const TABLET_DIRECTORY = `${import.meta.dirname}/..`;
const TEMPLATE_DOCUMENT_PATH = `${TABLET_DIRECTORY}/documents/tmp-body-landmarks-with-points.json`;
const LOOMIS_LANDMARKS_PATH = `${TABLET_DIRECTORY}/fit-landmarks/loomis-school-girl.json`;
const REFERENCE_MODELS_DIRECTORY = `${TABLET_DIRECTORY}/../data/reference-models`;
const SKELETON_FILE_PATH = `${REFERENCE_MODELS_DIRECTORY}/z-anatomy-body-skeleton.obj`;
const SKULL_LANDMARKS_FILE_PATH = `${REFERENCE_MODELS_DIRECTORY}/z-anatomy-head-skull.landmarks.txt`;

const MM_PER_METER = 1000;

function format_mm_vector(p: V3): string {
  const mm = v3_scale(p, MM_PER_METER);
  return `(${mm.x.toFixed(1).padStart(6)}, ${mm.y.toFixed(1).padStart(6)}, ${mm.z.toFixed(1).padStart(6)})`;
}

function format_mm(length_meters: number): string {
  return (length_meters * MM_PER_METER).toFixed(1).padStart(7);
}

function read_template_document(): TabletDocument {
  const tablet_document = empty_document();
  if (!apply_document_state(readFileSync(TEMPLATE_DOCUMENT_PATH, "utf8"), tablet_document, default_camera())) throw new Error(`could not read ${TEMPLATE_DOCUMENT_PATH}`);
  const landmark_fit_count = tablet_document.landmark_fits?.length ?? 0;
  if (landmark_fit_count > 0) throw new Error(`${TEMPLATE_DOCUMENT_PATH} has ${landmark_fit_count} landmark fits already: not the unfitted man`);
  console.log(`read ${TEMPLATE_DOCUMENT_PATH}: ${tablet_document.vertices.length} vertices, ${tablet_document.strokes.length} strokes, ${tablet_document.imported_meshes?.length ?? 0} imported meshes`);
  return tablet_document;
}

// ---------------------------------------------------------------------------------------
// The imported bone meshes, as the draw page places them

// Each stored-side imported mesh's vertices where the reference file has them (world
// meters, the skull's Frankfurt frame, as drawing_page_meshes.ts loads them).
type BoneVertices = { object_name: string; positions: V3[] };

function imported_bone_vertices(template_document: TabletDocument): BoneVertices[] {
  const frame = frankfurt_frame_from_landmarks(parse_landmarks_file(readFileSync(SKULL_LANDMARKS_FILE_PATH, "utf8")));
  if (frame === null) throw new Error(`no Frankfurt frame from ${SKULL_LANDMARKS_FILE_PATH}`);
  const raw = parse_obj_mesh_raw(readFileSync(SKELETON_FILE_PATH, "utf8"));
  if (raw === null) throw new Error(`${SKELETON_FILE_PATH} unreadable`);
  const file_indices_by_object_name = new Map<string, Set<number>>();
  raw.triangle_object_names.forEach((object_name, triangle) => {
    let file_indices = file_indices_by_object_name.get(object_name);
    if (file_indices === undefined) {
      file_indices = new Set();
      file_indices_by_object_name.set(object_name, file_indices);
    }
    for (let corner = 0; corner < 3; corner++) file_indices.add(raw.triangle_indices[3 * triangle + corner]);
  });
  const bones: BoneVertices[] = [];
  for (const imported_mesh of template_document.imported_meshes ?? []) {
    const file_indices = file_indices_by_object_name.get(imported_mesh.object_name);
    if (file_indices === undefined) throw new Error(`${SKELETON_FILE_PATH} has no object "${imported_mesh.object_name}"`);
    const positions = [...file_indices].map((file_index) => v3_scale(frankfurt_coordinates(frame, raw.positions[file_index]), WORLD_PER_MM));
    bones.push({ object_name: imported_mesh.object_name, positions: positions });
  }
  console.log(`read the imported bones from ${SKELETON_FILE_PATH}: ${bones.length} objects, ${bones.reduce((sum, bone) => sum + bone.positions.length, 0)} vertices`);
  return bones;
}

// The long bones whose bending is measured.
const LONG_BONE_NAMES = ["Femur.l", "Tibia.l", "Humerus.l"];

// The straight segment of a long bone: from the middle of the vertices in the first 3 % of
// its length to the middle of those in the last 3 %, along its longest direction.
type BoneAxis = { start: V3; end: V3 };

function centroid(points: readonly V3[]): V3 {
  let sum = v3(0, 0, 0);
  for (const p of points) sum = v3_add(sum, p);
  return v3_scale(sum, 1 / points.length);
}

// The direction the points spread most along: the covariance matrix's largest eigenvector
// (power iteration).
function longest_direction(points: readonly V3[]): V3 {
  const middle = centroid(points);
  const covariance = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  for (const p of points) {
    const d = v3_sub(p, middle);
    const components = [d.x, d.y, d.z];
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) covariance[i][j] += components[i] * components[j];
  }
  let direction = v3(0, 1, 0);
  for (let iteration = 0; iteration < 100; iteration++) {
    const components = [direction.x, direction.y, direction.z];
    const next = [0, 1, 2].map((i) => covariance[i][0] * components[0] + covariance[i][1] * components[1] + covariance[i][2] * components[2]);
    direction = v3_normalize(v3(next[0], next[1], next[2]));
  }
  return direction;
}

function long_bone_axis(positions: readonly V3[]): BoneAxis {
  const direction = longest_direction(positions);
  const projections = positions.map((p) => v3_dot(p, direction));
  const lowest = Math.min(...projections);
  const highest = Math.max(...projections);
  const margin = 0.03 * (highest - lowest);
  const start = centroid(positions.filter((_, i) => projections[i] <= lowest + margin));
  const end = centroid(positions.filter((_, i) => projections[i] >= highest - margin));
  return { start: start, end: end };
}

// The largest distance of the moved axis points from the straight line through the moved
// ends. 0 for an unmoved axis: the points are sampled on the straight segment.
function largest_bend_of_moved_axis(axis: BoneAxis, place: (p: V3) => V3): number {
  const sample_count = 40;
  const moved_samples: V3[] = [];
  for (let i = 0; i <= sample_count; i++) moved_samples.push(place(v3_lerp(axis.start, axis.end, i / sample_count)));
  const moved_start = moved_samples[0];
  const moved_direction = v3_normalize(v3_sub(moved_samples[sample_count], moved_start));
  let largest = 0;
  for (const sample of moved_samples) largest = Math.max(largest, v3_length(v3_cross(v3_sub(sample, moved_start), moved_direction)));
  return largest;
}

// ---------------------------------------------------------------------------------------
// Runs

type FitRun = { name: string; about: string; placed_landmarks: PlacedLandmark[] };
type FitRunResult = { run: FitRun; warp: ThinPlateWarp; fitted_document: TabletDocument };

function solve_run(template_document: TabletDocument, run: FitRun, stiffness: number): FitRunResult {
  const pairs = landmark_pairs_of_placed_landmarks(run.placed_landmarks);
  const warp = thin_plate_warp_from_landmarks(pairs, stiffness);
  const fitted_document = fitted_document_from_landmark_pairs(template_document, pairs, stiffness);
  if (warp === null || fitted_document === null) throw new Error(`run ${run.name}: no warp for its ${pairs.length} pairs`);
  console.log(`\nrun ${run.name} solved: ${run.placed_landmarks.length} landmarks, ${pairs.length} pairs after mirroring`);
  return { run: run, warp: warp, fitted_document: fitted_document };
}

function vertex_position_by_id(tablet_document: TabletDocument): Map<number, V3> {
  return new Map(tablet_document.vertices.map((vertex) => [vertex.id, vertex.position]));
}

// The warp's affine part applied to p (the warp with every landmark weight left out).
function affine_part_of_warp(warp: ThinPlateWarp, p: V3): V3 {
  return v3_add(warp.affine[0], v3_add(v3_scale(warp.affine[1], p.x), v3_add(v3_scale(warp.affine[2], p.y), v3_scale(warp.affine[3], p.z))));
}

function print_affine_analysis(result: FitRunResult, template_document: TabletDocument): void {
  const warp = result.warp;
  console.log(`\nrun ${result.run.name}: the warp's affine part, warp(p) = shift + M p + sum_i w_i |p - landmark_i|`);
  console.log(`  shift ${format_mm_vector(warp.affine[0])} mm`);
  console.log("  M (column = what one meter of x, y, z becomes):");
  for (const axis of ["x", "y", "z"] as const) {
    console.log(`    ${axis}: ${warp.affine[1][axis].toFixed(4).padStart(8)} ${warp.affine[2][axis].toFixed(4).padStart(8)} ${warp.affine[3][axis].toFixed(4).padStart(8)}`);
  }
  console.log("  per body point: move, of it the affine part (shift + (M - 1) p), and the landmark sum (the rest), mm:");
  console.log("    name                   move                        affine part                 landmark sum");
  for (const name of BODY_LANDMARK_NAMES) {
    const p = template_named_vertex_world_position(template_document, name);
    const move = v3_sub(thin_plate_warp_point(warp, p), p);
    const affine_move = v3_sub(affine_part_of_warp(warp, p), p);
    const landmark_sum = v3_sub(move, affine_move);
    console.log(`    ${name.padEnd(22)} ${format_mm_vector(move)}  ${format_mm_vector(affine_move)}  ${format_mm_vector(landmark_sum)}`);
  }
}

// The vertices that are not body points, in three height bands of the template: the head
// (at or above its lowest head landmark), the neck (down to the pit of the neck), the body
// below. Per band the largest distance from run a; for the head band every vertex over 1 mm.
function print_vertices_by_height_against_run_a(template_document: TabletDocument, fitted_positions: Map<number, V3>, run_a_positions: Map<number, V3>, head_pair_template_positions: readonly V3[], body_point_names: ReadonlySet<string>): void {
  const lowest_head_landmark_y = Math.min(...head_pair_template_positions.map((p) => p.y));
  const highest_head_landmark_y = Math.max(...head_pair_template_positions.map((p) => p.y));
  console.log(`  head landmarks span y ${format_mm(lowest_head_landmark_y).trim()} .. ${format_mm(highest_head_landmark_y).trim()} mm`);
  const pit_of_neck_y = template_named_vertex_world_position(template_document, "pit_of_neck").y;
  type Band = { name: string; vertex_count: number; largest: number; worst_vertex_id: number; over_one_mm: string[] };
  const head: Band = { name: `head (y >= ${format_mm(lowest_head_landmark_y).trim()} mm)`, vertex_count: 0, largest: 0, worst_vertex_id: -1, over_one_mm: [] };
  const neck: Band = { name: `neck (down to y ${format_mm(pit_of_neck_y).trim()} mm)`, vertex_count: 0, largest: 0, worst_vertex_id: -1, over_one_mm: [] };
  const body: Band = { name: "body below", vertex_count: 0, largest: 0, worst_vertex_id: -1, over_one_mm: [] };
  for (const vertex of template_document.vertices) {
    if (vertex.name !== undefined && body_point_names.has(vertex.name)) continue;
    let band = body;
    if (vertex.position.y >= pit_of_neck_y) band = neck;
    if (vertex.position.y >= lowest_head_landmark_y) band = head;
    const difference = v3_length(v3_sub(fitted_positions.get(vertex.id)!, run_a_positions.get(vertex.id)!));
    band.vertex_count++;
    if (difference >= band.largest) {
      band.largest = difference;
      band.worst_vertex_id = vertex.id;
    }
    // The landmarks are on the stored side; a vertex of either side is measured on it.
    const on_stored_side = v3(Math.abs(vertex.position.x), vertex.position.y, vertex.position.z);
    const nearest_head_landmark_distance = Math.min(...head_pair_template_positions.map((p) => v3_length(v3_sub(p, on_stored_side))));
    if (difference > 0.001) band.over_one_mm.push(`${vertex.id}${vertex.name === undefined ? "" : ` "${vertex.name}"`} ${format_mm(difference).trim()} (y ${format_mm(vertex.position.y).trim()}, ${format_mm(nearest_head_landmark_distance).trim()} from a head landmark)`);
  }
  for (const band of [head, neck, body]) {
    console.log(`  ${band.name}: ${band.vertex_count} vertices, largest ${format_mm(band.largest).trim()} mm at vertex ${band.worst_vertex_id}, ${band.over_one_mm.length} over 1 mm${band === head ? `: ${band.over_one_mm.join("; ")}` : ""}`);
  }
}

function print_run_report(result: FitRunResult, run_a: FitRunResult, template_document: TabletDocument, bones: readonly BoneVertices[]): void {
  const { run, warp, fitted_document } = result;
  console.log(`\n=== run ${run.name}: ${run.about}`);

  // Residuals: where the warp puts each landmark's template point, minus its target.
  let largest_residual = 0;
  const residual_lines: string[] = [];
  for (const placed of run.placed_landmarks) {
    const residual = v3_length(v3_sub(thin_plate_warp_point(warp, placed.template_position), placed.target_position));
    largest_residual = Math.max(largest_residual, residual);
    residual_lines.push(`${placed.name} ${(residual * MM_PER_METER).toFixed(4)}`);
  }
  console.log(`residual at every landmark, mm (largest ${(largest_residual * MM_PER_METER).toExponential(2)}): ${residual_lines.join("; ")}`);

  // Body points.
  const template_positions = vertex_position_by_id(template_document);
  const fitted_positions = vertex_position_by_id(fitted_document);
  const run_a_positions = vertex_position_by_id(run_a.fitted_document);
  console.log("body points: move (x, y, z) mm, length mm; target miss mm (body pair in this run)");
  for (const name of BODY_LANDMARK_NAMES) {
    const vertex = template_document.vertices.find((v) => v.name === name)!;
    const move = v3_sub(fitted_positions.get(vertex.id)!, template_positions.get(vertex.id)!);
    const placed = run.placed_landmarks.find((landmark) => landmark.name === name);
    let miss = "";
    if (placed !== undefined) miss = format_mm(v3_length(v3_sub(fitted_positions.get(vertex.id)!, placed.target_position)));
    console.log(`  ${name.padEnd(22)} ${format_mm_vector(move)} ${format_mm(v3_length(move))} ${miss}`);
  }

  // Head: every vertex that is not a body point, against run a.
  const body_point_names = new Set<string>(BODY_LANDMARK_NAMES);
  const head_pair_template_positions = run_a.run.placed_landmarks.map((landmark) => landmark.template_position);
  let largest_head_difference = 0;
  let worst_vertex_id = -1;
  let head_vertex_count = 0;
  const differences: number[] = [];
  for (const vertex of template_document.vertices) {
    if (vertex.name !== undefined && body_point_names.has(vertex.name)) continue;
    head_vertex_count++;
    const difference = v3_length(v3_sub(fitted_positions.get(vertex.id)!, run_a_positions.get(vertex.id)!));
    differences.push(difference);
    if (difference >= largest_head_difference) {
      largest_head_difference = difference;
      worst_vertex_id = vertex.id;
    }
  }
  differences.sort((x, y) => x - y);
  const worst_template_position = template_positions.get(worst_vertex_id)!;
  const nearest_head_pair_distance = Math.min(...head_pair_template_positions.map((p) => v3_length(v3_sub(p, v3(Math.abs(worst_template_position.x), worst_template_position.y, worst_template_position.z)))));
  const over_one_mm = differences.filter((difference) => difference > 0.001).length;
  console.log(`head vs run a, ${head_vertex_count} vertices: largest ${format_mm(largest_head_difference)} mm at vertex ${worst_vertex_id} (template ${format_mm_vector(worst_template_position)} mm, ${format_mm(nearest_head_pair_distance)} mm from the nearest head landmark); median ${format_mm(differences[Math.floor(differences.length / 2)])} mm; ${over_one_mm} vertices over 1 mm`);
  print_vertices_by_height_against_run_a(template_document, fitted_positions, run_a_positions, head_pair_template_positions, body_point_names);

  // Bones, placed as the draw page places them (the fitted document's stored fits).
  const place_bone_vertex = imported_mesh_vertex_placement_of_landmark_fits(fitted_document.landmark_fits ?? []);
  const bone_lines: string[] = [];
  for (const bone of bones) {
    let largest_move = 0;
    for (const p of bone.positions) largest_move = Math.max(largest_move, v3_length(v3_sub(place_bone_vertex(p), p)));
    bone_lines.push(`${bone.object_name} ${(largest_move * MM_PER_METER).toFixed(0)}`);
  }
  console.log(`bones, largest vertex move mm: ${bone_lines.join("; ")}`);
  for (const long_bone_name of LONG_BONE_NAMES) {
    const bone = bones.find((b) => b.object_name === long_bone_name);
    if (bone === undefined) throw new Error(`no imported mesh "${long_bone_name}"`);
    const axis = long_bone_axis(bone.positions);
    const length_before = v3_length(v3_sub(axis.end, axis.start));
    const length_after = v3_length(v3_sub(place_bone_vertex(axis.end), place_bone_vertex(axis.start)));
    console.log(`  ${long_bone_name.padEnd(10)} axis ${format_mm(length_before)} -> ${format_mm(length_after)} mm long, bend of the warped axis ${(largest_bend_of_moved_axis(axis, place_bone_vertex) * MM_PER_METER).toFixed(2)} mm`);
  }

  // Midline.
  const vertices_across = fitted_document.vertices.filter((vertex) => vertex.position.x < -1e-7);
  const midline_vertices_off = fitted_document.vertices.filter((vertex) => vertex.midline === true && vertex.position.x !== 0);
  console.log(`midline: ${vertices_across.length} vertices at x < 0 ${vertices_across.map((vertex) => `${vertex.id} (x ${format_mm(vertex.position.x)} mm)`).join(", ")}; ${midline_vertices_off.length} midline vertices off x = 0`);
}

// ---------------------------------------------------------------------------------------

function body_landmarks_holding_the_man(template_document: TabletDocument): BodyLandmark[] {
  return BODY_LANDMARK_NAMES.map((name) => ({ vertex_name: name, target_position: template_named_vertex_world_position(template_document, name) }));
}

// Thigh and shin each 10 % shorter along their own direction; heel and big toe moved as
// the ankle is.
function body_landmarks_with_shorter_legs(template_document: TabletDocument): BodyLandmark[] {
  const man = (name: BodyLandmarkName): V3 => template_named_vertex_world_position(template_document, name);
  const shortening = 0.9;
  const knee = v3_add(man("hip_joint"), v3_scale(v3_sub(man("knee"), man("hip_joint")), shortening));
  const ankle = v3_add(knee, v3_scale(v3_sub(man("ankle"), man("knee")), shortening));
  const ankle_move = v3_sub(ankle, man("ankle"));
  const moved: Partial<Record<BodyLandmarkName, V3>> = {
    knee: knee,
    ankle: ankle,
    heel: v3_add(man("heel"), ankle_move),
    big_toe_tip: v3_add(man("big_toe_tip"), ankle_move),
  };
  console.log(`shorter legs: knee moved ${format_mm_vector(v3_sub(knee, man("knee")))} mm, ankle, heel, big toe ${format_mm_vector(ankle_move)} mm`);
  return BODY_LANDMARK_NAMES.map((name) => ({ vertex_name: name, target_position: moved[name] ?? man(name) }));
}

function main(): void {
  const [output_prefix] = process.argv.slice(2);
  if (output_prefix !== undefined) {
    const resolved = path.resolve(output_prefix);
    const is_in_documents = path.dirname(resolved) === path.resolve(TABLET_DIRECTORY, "documents");
    if (!is_in_documents || !path.basename(resolved).startsWith("tmp-")) throw new Error(`output prefix must be documents/tmp-<name>, got ${output_prefix}`);
  }

  const template_document = read_template_document();
  const loomis_file = JSON.parse(readFileSync(LOOMIS_LANDMARKS_PATH, "utf8")) as FitLandmarksFile;
  const head_landmarks = placed_landmarks_of_fit_landmarks_file(template_document, loomis_file);
  console.log(`head landmarks of ${LOOMIS_LANDMARKS_PATH}: ${head_landmarks.length} placed of ${loomis_file.landmarks.length}, stiffness ${loomis_file.stiffness}`);
  const bones = imported_bone_vertices(template_document);

  const runs: FitRun[] = [
    { name: "a", about: "Loomis girl head pairs alone (today)", placed_landmarks: head_landmarks },
    { name: "b", about: "head pairs + body pairs holding the man's body in place", placed_landmarks: [...head_landmarks, ...placed_body_landmarks(template_document, body_landmarks_holding_the_man(template_document))] },
    { name: "c", about: "head pairs + body pairs with thigh and shin 10 % shorter", placed_landmarks: [...head_landmarks, ...placed_body_landmarks(template_document, body_landmarks_with_shorter_legs(template_document))] },
  ];
  const results = runs.map((run) => solve_run(template_document, run, loomis_file.stiffness));
  print_affine_analysis(results[0], template_document);
  print_affine_analysis(results[1], template_document);
  for (const result of results) print_run_report(result, results[0], template_document, bones);

  if (output_prefix === undefined) return;
  for (const result of results) {
    // NOTE: a dash, not a dot: the dev server takes document names of letters, digits, _ and - only.
    const output_path = `${output_prefix}-${result.run.name}.json`;
    const text = serialize_document_state(result.fitted_document, default_camera());
    writeFileSync(output_path, text);
    console.log(`wrote ${output_path}: ${text.length} bytes`);
  }
}

main();
