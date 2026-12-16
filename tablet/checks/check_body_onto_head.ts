// Node check for the man's body fitted under the character's head (src/body_onto_head.ts).
// Run from tablet/:
//   node_modules/.bin/esbuild checks/check_body_onto_head.ts --bundle --platform=node --format=esm --outfile=tmp/check_body_onto_head.mjs && node tmp/check_body_onto_head.mjs <data folder>
// The data folder is a tablet/ folder: documents/ and fit-landmarks/ are read from it, nothing
// is written into it.

import { readFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { default_camera } from "../src/camera";
import { measure_limb_bones, midline_check } from "../src/body_fit";
import { BodySurfacePoint, body_surface_points, outline_edge_point, outline_mark_coordinate, surface_points_moved_by_warp } from "../src/body_outline_marks";
import { LandmarkFit, TabletDocument, bezier_point, empty_document, stroke_by_id, stroke_control_points, vertex_by_id, vertex_world_position } from "../src/document";
import { FigureDrawingMarksFile, FigureOutlineMarkName, figure_drawing_frame, figure_height_world, loomis_chin_bottom_row_pixels, side_pixel_of_world, world_y_of_front_row } from "../src/figure_drawing_frame";
import { BACK_OF_HEAD_RIM_VERTEX, CHIN_VERTEX, DRAWN_BACK_OF_HEAD_COLUMN_PIXELS, DRAWN_CHIN_FRONT_COLUMN_PIXELS, HEAD_RIM_STROKES, character_document_from_fit, figure_drawing_frame_of_head_document, fit_body_onto_head, man_document_moved_by_fit, points_only_arm_lines_use } from "../src/body_onto_head";
import { document_problems } from "../src/document_commands";
import { imported_mesh_vertex_placement_of_bone, is_trunk_bone_name } from "../src/drawing_page_meshes";
import { imported_mesh_vertex_placement_of_landmark_fits, thin_plate_warp_point } from "../src/landmark_fit";
import { is_arm_bone_name, is_leg_bone_name } from "../src/limb_bone_names";
import { V3, v3_length, v3_scale, v3_sub } from "../src/math";
import { apply_document_state, serialize_document_state } from "../src/persistence";
import { frankfurt_coordinates, frankfurt_frame_from_landmarks, parse_landmarks_file, parse_obj_mesh_raw } from "../src/reference";
import { WORLD_PER_MM } from "../src/reference_skull_view";

const MM_PER_METER = 1000;
const SHOULDER_BLADE_NAME = "Scapula.l";
const data_folder = process.argv[2];
if (data_folder === undefined) throw new Error("give the data folder (a tablet/ folder) as the first argument");

let failures = 0;
function check(name: string, ok: boolean, detail = ""): void {
  if (!ok) failures++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail === "" ? "" : `: ${detail}`}`);
}
function mm(world: number): string {
  return (world * MM_PER_METER).toFixed(1);
}
function read_document(name: string): TabletDocument {
  const document = empty_document();
  if (!apply_document_state(readFileSync(`${data_folder}/documents/${name}.json`, "utf8"), document, default_camera())) throw new Error(`loading ${name} failed`);
  return document;
}
function read_fit_landmarks(name: string) {
  return JSON.parse(readFileSync(`${data_folder}/fit-landmarks/${name}.json`, "utf8"));
}

const man_document = read_document("skull-zanatomy");
const head_document = read_document("head-corrected");
const marks_file: FigureDrawingMarksFile = read_fit_landmarks("figure-drawing-body");
const man_body_line_count = man_document.strokes.filter((stroke) => stroke.id >= 239).length;
console.log(`man: ${man_document.strokes.length} lines, ${man_body_line_count} of the body`);

// ---- the drawing's frame ----------------------------------------------------------------

const frame = figure_drawing_frame_of_head_document(marks_file.frame_marks, head_document);
console.log(`frame of her head: ${JSON.stringify(frame)}`);
check("her head is 212.8 mm high", Math.abs(frame.head_height_world * MM_PER_METER - 212.8) < 0.5, mm(frame.head_height_world));
check("1175 pixels per metre, within 3 (the Loomis scale)", Math.abs(frame.pixels_per_world_unit - 1175) < 3, frame.pixels_per_world_unit.toFixed(2));
check("the chin row is at y = -130.1 mm", Math.abs(world_y_of_front_row(frame, marks_file.frame_marks.front_chin_row_pixels) * MM_PER_METER + 130.1) < 0.1);
const figure_height = figure_height_world(frame, marks_file);
check("the figure is 1263 mm high, within 5", Math.abs(figure_height * MM_PER_METER - 1263) < 5, mm(figure_height));
function distance_behind_drawn_column(vertex_id: number, drawn_column_pixels: number): number {
  const position = vertex_world_position(head_document, vertex_by_id(head_document, vertex_id));
  return (side_pixel_of_world(frame, position).x - drawn_column_pixels) / frame.pixels_per_world_unit;
}
const chin_behind = distance_behind_drawn_column(CHIN_VERTEX, DRAWN_CHIN_FRONT_COLUMN_PIXELS);
const back_behind = distance_behind_drawn_column(BACK_OF_HEAD_RIM_VERTEX, DRAWN_BACK_OF_HEAD_COLUMN_PIXELS);
check("her head is as far off the drawn one at the chin as at the back", Math.abs(chin_behind + back_behind) * MM_PER_METER < 1, `chin ${mm(chin_behind)} mm behind, back ${mm(back_behind)} mm behind`);
console.log(`Loomis frame: ${JSON.stringify(figure_drawing_frame(marks_file.frame_marks, loomis_chin_bottom_row_pixels(read_fit_landmarks("loomis-school-girl"))))}`);

// ---- the fit ----------------------------------------------------------------------------

// The drawn outline of the trunk, read off the drawing halfway between outline marks.
const DRAWN_EDGE_BETWEEN_MARKS: { name: FigureOutlineMarkName; view: "front" | "side"; column_pixels: number; row_pixels: number }[] = [
  { name: "waist_side", view: "front", column_pixels: 1514, row_pixels: 606 },
  { name: "waist_side", view: "front", column_pixels: 1556, row_pixels: 775 },
  { name: "chest_front", view: "side", column_pixels: 2094, row_pixels: 610 },
  { name: "belly_front", view: "side", column_pixels: 2098, row_pixels: 715 },
  { name: "belly_front", view: "side", column_pixels: 2095, row_pixels: 732 },
];
const FARTHEST_RIM_LINE_MM = 1;
const FARTHEST_OUTLINE_MM = 3; // the man's surface moved by the fit, point by point
// The surface rebuilt from the fitted lines: a long line has only its ends and handles to
// follow the fit with, so it cannot dip as sharply as the fit does at the waist.
const FARTHEST_OUTLINE_OF_LINES_MM = 7;
const LARGEST_BEND_MM = 12;
const FARTHEST_OVER_MIDLINE_MM = 0.2;

const started_at = performance.now();
const fit = fit_body_onto_head(man_document, head_document, marks_file);
const fitted_document = man_document_moved_by_fit(man_document, fit);
console.log(`pairs: ${fit.head_rim_pairs.length} on the head's rim, ${fit.joint_pairs.length} joint marks, ${fit.outline_marks.length} outline marks, ${fit.repeated_outline_marks.length} repeated (${fit.repeated_outline_marks.map((placed) => placed.mark.name).join(", ")}); ${(performance.now() - started_at).toFixed(0)} ms`);

for (const stroke_id of HEAD_RIM_STROKES) {
  const man_control_points = stroke_control_points(stroke_by_id(man_document, stroke_id), man_document);
  const head_control_points = stroke_control_points(stroke_by_id(head_document, stroke_id), head_document);
  let farthest = 0;
  for (let place = 0; place <= 40; place++) {
    const moved = thin_plate_warp_point(fit.trunk_fit.warp, bezier_point(man_control_points, place / 40));
    farthest = Math.max(farthest, v3_length(v3_sub(moved, bezier_point(head_control_points, place / 40))));
  }
  check(`the man's rim line ${stroke_id} lands on hers`, farthest * MM_PER_METER < FARTHEST_RIM_LINE_MM, `farthest ${(farthest * MM_PER_METER).toFixed(2)} mm`);
}

const midline = midline_check(fitted_document);
check("no point crossed the midline and no midline point left it", midline.vertices_at_negative_x === 0 && midline.midline_vertices_off_zero === 0, JSON.stringify(midline));
const man_surface_points = body_surface_points(man_document);
const fitted_surface_points = body_surface_points(fitted_document);
const man_lowest_x_by_patch = lowest_x_by_patch(man_surface_points);
const patches_over_midline = [...lowest_x_by_patch(fitted_surface_points)].filter(([, x]) => x * MM_PER_METER < -FARTHEST_OVER_MIDLINE_MM);
check("no body patch reaches over the midline", patches_over_midline.length === 0, patches_over_midline.map(([id, x]) => `patch ${id} ${mm(x)} mm (man ${mm(man_lowest_x_by_patch.get(id)!)})`).join(", "));
function lowest_x_by_patch(points: readonly BodySurfacePoint[]): Map<number, number> {
  const lowest = new Map<number, number>();
  for (const point of points) lowest.set(point.patch_id, Math.min(lowest.get(point.patch_id) ?? Infinity, point.position.x));
  return lowest;
}

const skull_landmarks = parse_landmarks_file(readFileSync(`${data_folder}/../data/reference-models/z-anatomy-head-skull.landmarks.txt`, "utf8"));
const skull_frame = frankfurt_frame_from_landmarks(skull_landmarks);
if (skull_frame === null) throw new Error("the skull's landmarks give no frame");
const skeleton = parse_obj_mesh_raw(readFileSync(`${data_folder}/../data/reference-models/z-anatomy-body-skeleton.obj`, "utf8"));
const bone_vertices = new Map<string, V3[]>();
for (let corner = 0; corner < skeleton.triangle_indices.length; corner++) {
  const object_name = skeleton.triangle_object_names[Math.floor(corner / 3)];
  const position = v3_scale(frankfurt_coordinates(skull_frame, skeleton.positions[skeleton.triangle_indices[corner]]), WORLD_PER_MM);
  const positions = bone_vertices.get(object_name);
  if (positions === undefined) bone_vertices.set(object_name, [position]);
  else positions.push(position);
}
const bones_by_arm_fit = measure_limb_bones(bone_vertices, fit.arm_fit.warp).filter((bone) => is_arm_bone_name(bone.bone_name));
const bones_by_trunk_fit = measure_limb_bones(bone_vertices, fit.trunk_fit.warp).filter((bone) => !is_arm_bone_name(bone.bone_name));
for (const bone of [...bones_by_arm_fit, ...bones_by_trunk_fit]) {
  check(`${bone.bone_name} stays straight`, bone.bend * MM_PER_METER < LARGEST_BEND_MM, `${mm(bone.length_before)} -> ${mm(bone.length_after)} mm, bend ${mm(bone.bend)}`);
}

// ---- where the two fits meet ------------------------------------------------------------

function distance_between_fits(position: V3): number {
  return v3_length(v3_sub(thin_plate_warp_point(fit.arm_fit.warp, position), thin_plate_warp_point(fit.trunk_fit.warp, position)));
}
function print_distances_between_fits(label: string, positions: readonly V3[]): void {
  const distances = positions.map(distance_between_fits);
  const mean = distances.reduce((sum, distance) => sum + distance, 0) / distances.length;
  console.log(`between the fits, ${label}: ${positions.length} places, largest ${mm(Math.max(...distances))} mm, mean ${mm(mean)} mm`);
}
const points_of_arm_lines = new Set(man_document.strokes.filter((stroke) => stroke.layer === "arm").flatMap((stroke) => [stroke.p0_vertex, stroke.p3_vertex]));
const points_only_of_arm_lines = points_only_arm_lines_use(man_document);
const shared_point_ids = [...points_of_arm_lines].filter((vertex_id) => !points_only_of_arm_lines.has(vertex_id));
const man_position = (vertex_id: number): V3 => vertex_world_position(man_document, vertex_by_id(man_document, vertex_id));
print_distances_between_fits("points arm lines share with other lines", shared_point_ids.map(man_position));
console.log(`  ${shared_point_ids.map((vertex_id) => `${vertex_id}: ${mm(distance_between_fits(man_position(vertex_id)))}`).join(", ")}`);
for (const pin of man_document.vertex_pins) {
  const host_layer = stroke_by_id(man_document, pin.host_stroke).layer;
  if (points_only_of_arm_lines.has(pin.vertex) === (host_layer === "arm")) continue;
  if (!points_of_arm_lines.has(pin.vertex) && host_layer !== "arm") continue;
  console.log(`  pin across the join: point ${pin.vertex} on ${host_layer} line ${pin.host_stroke}, ${mm(distance_between_fits(man_position(pin.vertex)))} mm`);
}
print_distances_between_fits("shoulder blade", bone_vertices.get(SHOULDER_BLADE_NAME)!);
const points_lines_use = new Set(man_document.strokes.flatMap((stroke) => [stroke.p0_vertex, stroke.p3_vertex]));
for (const vertex of man_document.vertices) {
  if (vertex.name === undefined || points_lines_use.has(vertex.id)) continue;
  const distance = distance_between_fits(man_position(vertex.id));
  if (distance * MM_PER_METER > 1) console.log(`  named point ${vertex.name} no line uses: ${mm(distance)} mm between the fits`);
}

// ---- the outline ------------------------------------------------------------------------

const surface_points_by_fit = man_surface_points.map((point) => {
  const body_fit = point.layer === "arm" ? fit.arm_fit : fit.trunk_fit;
  return { ...point, position: thin_plate_warp_point(body_fit.warp, point.template_position) };
});
for (const { mark, points_in_band, edge_point, placed_landmark } of fit.outline_marks) {
  const target = placed_landmark.target_position;
  const distance_from_mark = (points: readonly BodySurfacePoint[]): number => {
    const { edge_point: fitted_edge } = outline_edge_point(points, mark.name, world_y_of_front_row(fit.frame, mark.row_pixels));
    return coordinate_of_view(mark.view, fitted_edge.position) - outline_mark_coordinate(fit.frame, mark);
  };
  const off_by_fit = distance_from_mark(surface_points_by_fit);
  const off_by_lines = distance_from_mark(fitted_surface_points);
  const is_on_mark = Math.abs(off_by_fit) * MM_PER_METER < FARTHEST_OUTLINE_MM && Math.abs(off_by_lines) * MM_PER_METER < FARTHEST_OUTLINE_OF_LINES_MM;
  check(`${mark.name} edge on its mark`, is_on_mark, `${mm(off_by_fit)} mm off by the fit, ${mm(off_by_lines)} mm by the fitted lines; ${points_in_band} points in the band, edge on patch ${edge_point.patch_id} (${edge_point.layer}), moved ${mm(coordinate_of_view(mark.view, target) - coordinate_of_view(mark.view, edge_point.position))} mm to (${mm(target.x)}, ${mm(target.y)}, ${mm(target.z)})`);
}
const first_fit_surface_points = surface_points_moved_by_warp(man_surface_points, fit.joint_fit.warp);
for (const drawn of DRAWN_EDGE_BETWEEN_MARKS) {
  const off_of = (points: readonly BodySurfacePoint[]): number => {
    const { edge_point } = outline_edge_point(points, drawn.name, world_y_of_front_row(fit.frame, drawn.row_pixels));
    return coordinate_of_view(drawn.view, edge_point.position) - outline_mark_coordinate(fit.frame, drawn);
  };
  const patch_of = (points: readonly BodySurfacePoint[]): string => {
    const { edge_point } = outline_edge_point(points, drawn.name, world_y_of_front_row(fit.frame, drawn.row_pixels));
    return `${edge_point.patch_id}, ${edge_point.layer}`;
  };
  console.log(`between marks, ${drawn.view} row ${drawn.row_pixels}: edge ${mm(off_of(fitted_surface_points))} mm outside the drawn one, on patch ${patch_of(fitted_surface_points)} (${mm(off_of(first_fit_surface_points))} without outline marks)`);
}
function coordinate_of_view(view: "front" | "side", position: V3): number {
  if (view === "front") return position.x;
  return position.z;
}

// ---- one document -----------------------------------------------------------------------

const character_document = character_document_from_fit(man_document, head_document, fit);
const saved_character_json = serialize_document_state(character_document, default_camera());
const loaded_character_document = empty_document();
if (!apply_document_state(saved_character_json, loaded_character_document, default_camera())) throw new Error("loading the joined document failed");

const is_new_piece_of = (pieces: readonly { id: number }[]): ((piece: { id: number }) => boolean) => {
  const ids = new Set(pieces.map((piece) => piece.id));
  return (piece) => !ids.has(piece.id);
};
const added_strokes = character_document.strokes.filter(is_new_piece_of(head_document.strokes));
const added_vertices = character_document.vertices.filter(is_new_piece_of(head_document.vertices));
const added_patches = character_document.patches.filter(is_new_piece_of(head_document.patches));
const ends_of_added_strokes = new Set(added_strokes.flatMap((stroke) => [stroke.p0_vertex, stroke.p3_vertex]));
const added_line_ends = added_vertices.filter((vertex) => ends_of_added_strokes.has(vertex.id));
const added_points_without_line = added_vertices.filter((vertex) => !ends_of_added_strokes.has(vertex.id));
const added_pin_count = character_document.vertex_pins.length - head_document.vertex_pins.length;
const added_knot_count = character_document.smooth_knots.length - head_document.smooth_knots.length;
console.log(`added to her head: ${added_strokes.length} lines, ${added_line_ends.length} points on lines, ${added_points_without_line.length} points without a line (${added_points_without_line.map((vertex) => vertex.name).join(", ")}), ${added_patches.length} patches, ${added_pin_count} pins, ${added_knot_count} smooth knots, ${character_document.imported_meshes!.length} bones; ${(saved_character_json.length / 1024).toFixed(0)} KB saved`);
check("every body line is in the joined document", added_strokes.length === man_body_line_count);
check("every added point without a line has a name", added_points_without_line.every((vertex) => vertex.name !== undefined));

for (const [label, joined] of [["", character_document], [" after save and load", loaded_character_document]] as const) {
  const changed: string[] = [];
  for (const key of ["vertices", "strokes", "patches", "vertex_pins", "vertex_surface_pins", "smooth_knots", "spheres", "bones", "animations"] as const) {
    // The head's pieces come first, in their own order; the body's are added after them.
    const joined_head_pieces = joined[key].slice(0, head_document[key].length);
    if (!isDeepStrictEqual(joined_head_pieces, head_document[key])) changed.push(key);
  }
  check(`her head is unchanged in the joined document${label}`, changed.length === 0, changed.join(", "));
}
const problems_of_head = new Set(document_problems(head_document));
const added_problems = document_problems(loaded_character_document).filter((problem) => !problems_of_head.has(problem));
check("the joined document has no problem her head does not have", added_problems.length === 0, added_problems.join("; "));

const FARTHEST_PIN_OFF_ITS_LINE_MM = 0.01;
const farthest_pin = Math.max(...character_document.vertex_pins.slice(head_document.vertex_pins.length).map((pin) => {
  const host_control_points = stroke_control_points(stroke_by_id(character_document, pin.host_stroke), character_document);
  const position = vertex_world_position(character_document, vertex_by_id(character_document, pin.vertex));
  return v3_length(v3_sub(position, bezier_point(host_control_points, pin.t)));
}));
check("every pinned body point is on its line", farthest_pin * MM_PER_METER < FARTHEST_PIN_OFF_ITS_LINE_MM, `farthest ${(farthest_pin * MM_PER_METER).toFixed(4)} mm`);

// ---- the bones in the joined document ---------------------------------------------------

const BONE_VERTICES_PER_GROUP = 200;
const FARTHEST_BONE_VERTEX_MM = 0.001;
const BONE_GROUPS = [
  { group_name: "trunk", layer: "skull", is_bone_name: is_trunk_bone_name, body_fit: fit.trunk_fit },
  { group_name: "shoulder blade", layer: "arm", is_bone_name: (bone_name: string) => bone_name === SHOULDER_BLADE_NAME, body_fit: fit.trunk_fit },
  { group_name: "other arm", layer: "arm", is_bone_name: (bone_name: string) => is_arm_bone_name(bone_name) && bone_name !== SHOULDER_BLADE_NAME, body_fit: fit.arm_fit },
  { group_name: "leg", layer: "leg", is_bone_name: is_leg_bone_name, body_fit: fit.trunk_fit },
] as const;
type BoneVertex = { bone_name: string; position: V3 };
type BoneVertexPlacement = (vertex: BoneVertex) => V3;
for (const { group_name, layer, is_bone_name, body_fit } of BONE_GROUPS) {
  const group_bone_names = man_document.imported_meshes!.map((mesh) => mesh.object_name).filter(is_bone_name);
  const vertices: BoneVertex[] = group_bone_names.flatMap((bone_name) => bone_vertices.get(bone_name)!.map((position) => ({ bone_name, position })));
  const sample = Array.from({ length: BONE_VERTICES_PER_GROUP }, (_, place) => vertices[Math.floor((place * vertices.length) / BONE_VERTICES_PER_GROUP)]);
  const farthest_between = (place_a: BoneVertexPlacement, place_b: BoneVertexPlacement): number => Math.max(...sample.map((vertex) => v3_length(v3_sub(place_a(vertex), place_b(vertex)))));
  const placement_by_fits = (landmark_fits: readonly LandmarkFit[]): BoneVertexPlacement => (vertex) => imported_mesh_vertex_placement_of_bone(landmark_fits, layer, vertex.bone_name)(vertex.position);
  const farthest = farthest_between(placement_by_fits(loaded_character_document.landmark_fits!), (vertex) => thin_plate_warp_point(body_fit.warp, vertex.position));
  check(`${group_name} bones are moved by their own fit`, farthest * MM_PER_METER < FARTHEST_BONE_VERTEX_MM, `farthest ${(farthest * MM_PER_METER).toFixed(5)} mm of ${sample.length} places`);

  const fits_without_bone_choice = loaded_character_document.landmark_fits!.map((landmark_fit) => ({ landmark_pairs: landmark_fit.landmark_pairs, stiffness: landmark_fit.stiffness }));
  const place_by_every_fit = imported_mesh_vertex_placement_of_landmark_fits(fits_without_bone_choice);
  const unchanged_without_bone_choice = farthest_between(placement_by_fits(fits_without_bone_choice), (vertex) => place_by_every_fit(vertex.position)) === 0;
  const unchanged_without_fits = farthest_between(placement_by_fits(man_document.landmark_fits ?? []), (vertex) => vertex.position) === 0;
  check(`${group_name} bones of a document without the layers and names fields stay as they were`, unchanged_without_bone_choice && unchanged_without_fits);
}

function nearest_distance(position: V3, others: readonly V3[]): number {
  return Math.min(...others.map((other) => v3_length(v3_sub(position, other))));
}
const place_bone = (bone_name: string): ((position: V3) => V3) => {
  const bone_group = BONE_GROUPS.find(({ is_bone_name }) => is_bone_name(bone_name))!;
  return (position) => thin_plate_warp_point(bone_group.body_fit.warp, position);
};
function print_gap_between_bones(label: string, bone_name: string, is_other_bone_name: (bone_name: string) => boolean): void {
  const other_names = [...bone_vertices.keys()].filter(is_other_bone_name);
  const gap_of = (moves: boolean): number => {
    const placed = (name: string): V3[] => (moves ? bone_vertices.get(name)!.map(place_bone(name)) : bone_vertices.get(name)!);
    const others = other_names.flatMap(placed);
    return Math.min(...placed(bone_name).map((position) => nearest_distance(position, others)));
  };
  console.log(`${label}: nearest ${mm(gap_of(false))} mm in the man, ${mm(gap_of(true))} mm fitted`);
}
print_gap_between_bones("upper arm bone to shoulder blade", "Humerus.l", (name) => name === SHOULDER_BLADE_NAME);
print_gap_between_bones("shoulder blade to ribs", SHOULDER_BLADE_NAME, (name) => /rib/i.test(name) && name.endsWith(".l"));

// The skin behind a blade vertex: the rearmost skin or arm surface point of the fitted body
// within this distance of it, sideways and in height.
const SKIN_BEHIND_BLADE_REACH = 0.004;
const back_surface = body_surface_points(man_document_moved_by_fit(man_document, fit)).filter((point) => point.layer !== "leg").map((point) => point.position);
let blade_vertices_judged = 0;
let blade_vertices_outside = 0;
let least_depth_under_skin = Infinity;
for (const position of bone_vertices.get(SHOULDER_BLADE_NAME)!.map(place_bone(SHOULDER_BLADE_NAME))) {
  let rearmost_skin_z = Infinity;
  for (const surface_point of back_surface) {
    const is_over_vertex = Math.abs(surface_point.x - position.x) < SKIN_BEHIND_BLADE_REACH && Math.abs(surface_point.y - position.y) < SKIN_BEHIND_BLADE_REACH;
    if (is_over_vertex && surface_point.z < rearmost_skin_z) rearmost_skin_z = surface_point.z;
  }
  if (rearmost_skin_z === Infinity) continue;
  blade_vertices_judged++;
  const depth_under_skin = position.z - rearmost_skin_z;
  if (depth_under_skin < 0) blade_vertices_outside++;
  if (depth_under_skin < least_depth_under_skin) least_depth_under_skin = depth_under_skin;
}
check("the shoulder blade is under the skin of the back", blade_vertices_judged > 0 && blade_vertices_outside === 0, `${blade_vertices_outside} of ${blade_vertices_judged} vertices outside, nearest to the skin ${mm(least_depth_under_skin)} mm`);

console.log(failures === 0 ? "all checks pass" : `${failures} checks FAILED`);
process.exitCode = failures === 0 ? 0 : 1;
