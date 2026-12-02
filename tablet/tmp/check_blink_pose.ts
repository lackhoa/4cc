// Check of the blink (plan-native-head-blink.md steps 1-3), on a copy of the head document,
// in memory only: <document.json> is read, never written. Stroke 117 (upper lid) gets
// closes_onto_stroke = 118 (lower lid) in memory.
// 1. The field: counted only between strokes with the same two ends; a save and load keeps
//    it; delete_stroke and split_stroke of either stroke drop it; a layer copy does not carry it.
// a. The document's text (history snapshot and saved file) is the same before and after the
//    per-frame pass (pins, then the patch, mirrored grid and on-surface checks) at every
//    weight, and again after going back to 0.
// b. Vertex 117 (pinned on the lid) at weight 1 is near the measured closed position.
// c. At weight 0 every control point, on both sides, and every vertex position equals those
//    of the document without the field, exactly.
// d. The mirrored side's lid, its pinned vertex and its patches move too.
// e. Chains: the read-time blink at weight 1 against the old written pass, run until it
//    settles, on a copy with 117's handles set to 118's as stored.
// Prints the numbers; exits 1 when a check fails.
// Run from tablet/: npx tsx tmp/check_blink_pose.ts tmp/head-corrected-copy.json
import { readFileSync } from "node:fs";
import { default_camera } from "../src/camera";
import {
  ALL_LAYERS, StrokeControlPoints, TabletDocument, copy_layer_strokes, delete_stroke, empty_document, set_blink_weight, split_stroke,
  stroke_by_id, stroke_closes_onto, stroke_control_points, stroke_control_points_of_side, vertex_position, vertex_world_position,
} from "../src/document";
import { V3, v3, v3_length, v3_sub } from "../src/math";
import {
  SurfaceGrid, begin_patch_geometry_check_pass, cached_mirrored_grid, cached_patch_geometry, document_patch_geometry_cache,
  on_surface_stroke_samples, update_pinned_vertex_positions,
} from "../src/patch";
import { apply_document_state, serialize_document_state } from "../src/persistence";

const document_path = process.argv[2];
if (document_path === undefined) throw new Error("usage: npx tsx tmp/check_blink_pose.ts <document.json>");
const document_text = readFileSync(document_path, "utf8");
const UPPER_LID = 117;
const LOWER_LID = 118;
const PINNED_ON_LID = 117;
// Positions in meters.
const MEASURED_CLOSED = v3(0.03025, -0.03586, 0.07520);
const MEASURED_OPEN = v3(0.02475, -0.02610, 0.07728);
// The facts file gives the measured positions to 4 decimals of its 10 cm unit, so 5 decimals of a meter.
const MEASURED_TOLERANCE = 1e-5;
// Measured half-closed positions (facts-native-head-blink.md, second subagent).
const MEASURED_PARTIAL: [number, V3][] = [[0.25, v3(0.02613, -0.02854, 0.07676)], [0.5, v3(0.02750, -0.03098, 0.07624)], [0.75, v3(0.02887, -0.03342, 0.07572)]];
const CHAIN_TOLERANCE = 1e-10;

let failure_count = 0;
function check(condition: boolean, message: string): void {
  console.log(`${condition ? "ok  " : "FAIL"} ${message}`);
  if (!condition) failure_count++;
}

function loaded(): TabletDocument {
  const tablet_document = empty_document();
  if (!apply_document_state(document_text, tablet_document, default_camera())) throw new Error(`could not load ${document_path}`);
  return tablet_document;
}

function with_lid_link(): TabletDocument {
  const tablet_document = loaded();
  stroke_by_id(tablet_document, UPPER_LID).closes_onto_stroke = LOWER_LID;
  return tablet_document;
}

function point_text(point: V3): string {
  return `(${point.x.toFixed(5)}, ${point.y.toFixed(5)}, ${point.z.toFixed(5)})`;
}

function mirrored(point: V3): V3 {
  return v3(-point.x, point.y, point.z);
}

function points_of(points: StrokeControlPoints): V3[] {
  return [points.p0, points.p1, points.p2, points.p3];
}

function largest_point_difference(a: V3[], b: V3[]): number {
  if (a.length !== b.length) return Infinity;
  let largest = 0;
  for (let i = 0; i < a.length; i++) largest = Math.max(largest, v3_length(v3_sub(a[i], b[i])));
  return largest;
}

function grid_points(grid: SurfaceGrid): V3[] {
  return grid.positions.flat();
}

function document_texts(tablet_document: TabletDocument): string {
  return JSON.stringify(tablet_document) + "\n" + serialize_document_state(tablet_document, default_camera());
}

// What the sketchpad does per full request (request_render: pins, then a new check pass) and
// what its frame then reads: every patch grid, its mirror image, the on-surface samples.
function per_frame_pass(tablet_document: TabletDocument): void {
  update_pinned_vertex_positions(tablet_document);
  const cache = document_patch_geometry_cache(tablet_document);
  begin_patch_geometry_check_pass(cache, tablet_document);
  for (const patch of tablet_document.patches) {
    const geometry = cached_patch_geometry(cache, patch, tablet_document);
    if (geometry !== null) cached_mirrored_grid(geometry);
  }
  for (const stroke of tablet_document.strokes) if (stroke.on_surface === true) on_surface_stroke_samples(stroke, tablet_document);
}

function patch_grid(tablet_document: TabletDocument, patch_id: number, is_mirrored_side: boolean): SurfaceGrid | null {
  const patch = tablet_document.patches.find((candidate) => candidate.id === patch_id);
  if (patch === undefined) return null;
  const geometry = cached_patch_geometry(document_patch_geometry_cache(tablet_document), patch, tablet_document);
  if (geometry === null) return null;
  return is_mirrored_side ? cached_mirrored_grid(geometry) : geometry.grid;
}

// Every stroke's control points on both sides, and every vertex's world position.
function all_world_points(tablet_document: TabletDocument): V3[] {
  const points: V3[] = [];
  for (const stroke of tablet_document.strokes) {
    points.push(...points_of(stroke_control_points_of_side(stroke, tablet_document, false)));
    points.push(...points_of(stroke_control_points_of_side(stroke, tablet_document, true)));
  }
  for (const vertex of tablet_document.vertices) points.push(vertex_world_position(tablet_document, vertex));
  return points;
}

function all_exactly_equal(a: V3[], b: V3[]): boolean {
  if (a.length !== b.length) return false;
  return a.every((point, i) => Object.is(point.x, b[i].x) && Object.is(point.y, b[i].y) && Object.is(point.z, b[i].z));
}

console.log(`document: ${document_path}`);

// 1. The field.
{
  const tablet_document = with_lid_link();
  check(stroke_closes_onto(tablet_document, stroke_by_id(tablet_document, UPPER_LID))?.id === LOWER_LID, "1. 117 closes onto 118 (same p0 and p3 vertices)");
  const other = tablet_document.strokes.find((stroke) => stroke.p0_vertex !== stroke_by_id(tablet_document, LOWER_LID).p0_vertex)!;
  other.closes_onto_stroke = LOWER_LID;
  check(stroke_closes_onto(tablet_document, other) === null, `1. stroke ${other.id} naming 118 with other ends is ignored`);
  other.closes_onto_stroke = 999999;
  check(stroke_closes_onto(tablet_document, other) === null, "1. a missing target is ignored");
  other.closes_onto_stroke = other.id;
  check(stroke_closes_onto(tablet_document, other) === null, "1. a stroke naming itself is ignored");
  delete other.closes_onto_stroke;
  const reversed = with_lid_link();
  const lower = stroke_by_id(reversed, LOWER_LID);
  [lower.p0_vertex, lower.p3_vertex] = [lower.p3_vertex, lower.p0_vertex];
  check(stroke_closes_onto(reversed, stroke_by_id(reversed, UPPER_LID)) === null, "1. a target running the other way is ignored");

  const round_trip = empty_document();
  apply_document_state(serialize_document_state(tablet_document, default_camera()), round_trip, default_camera());
  check(stroke_by_id(round_trip, UPPER_LID).closes_onto_stroke === LOWER_LID, "1. save and load keep the field (version 7)");
  check(JSON.parse(serialize_document_state(tablet_document, default_camera())).version === 7, "1. the file version stays 7");

  const target_deleted = with_lid_link();
  delete_stroke(target_deleted, LOWER_LID);
  check(stroke_by_id(target_deleted, UPPER_LID).closes_onto_stroke === undefined, "1. deleting 118 drops 117's field");
  const own_split = with_lid_link();
  split_stroke(own_split, UPPER_LID, 0.3, null, 0.3);
  check(own_split.strokes.every((stroke) => stroke.closes_onto_stroke === undefined), "1. splitting 117 drops the field (and the new half has none)");
  const target_split = with_lid_link();
  split_stroke(target_split, LOWER_LID, 0.3, null, 0.3);
  check(stroke_by_id(target_split, UPPER_LID).closes_onto_stroke === undefined, "1. splitting 118 drops 117's field");
  const layer_copied = with_lid_link();
  const from_layer = stroke_by_id(layer_copied, UPPER_LID).layer;
  const to_layer = ALL_LAYERS.find((layer) => layer !== from_layer)!;
  const stroke_count_before = layer_copied.strokes.length;
  copy_layer_strokes(layer_copied, from_layer, to_layer);
  const copies = layer_copied.strokes.slice(stroke_count_before);
  check(copies.length > 0 && copies.every((stroke) => stroke.closes_onto_stroke === undefined), `1. a layer copy (${from_layer} to ${to_layer}, ${copies.length} strokes) does not carry the field`);
}

// c. Weight 0 equals the document without the field, exactly.
const without_field = loaded();
per_frame_pass(without_field);
const points_without_field = all_world_points(without_field);
const tablet_document = with_lid_link();
per_frame_pass(tablet_document);
check(all_exactly_equal(all_world_points(tablet_document), points_without_field), `c. weight 0 (never set): ${points_without_field.length} control points (both sides) and vertex positions equal the document without the field, exactly`);

// a, b, d.
const text_at_start = document_texts(tablet_document);
const rest_vertex = vertex_position(tablet_document, PINNED_ON_LID);
console.log(`     vertex ${PINNED_ON_LID} at rest ${point_text(rest_vertex)} (measured ${point_text(MEASURED_OPEN)})`);
check(v3_length(v3_sub(rest_vertex, MEASURED_OPEN)) < MEASURED_TOLERANCE, "b. vertex 117 at rest is the measured open position");
const rest_upper_mirrored = points_of(stroke_control_points_of_side(stroke_by_id(tablet_document, UPPER_LID), tablet_document, true)).map(mirrored);
const rest_grid_27 = grid_points(patch_grid(tablet_document, 27, false)!);
const rest_grid_27_mirrored = grid_points(patch_grid(tablet_document, 27, true)!);
const rest_124_mirrored = points_of(stroke_control_points_of_side(stroke_by_id(tablet_document, 124), tablet_document, true)).map(mirrored);

for (const [weight, measured] of MEASURED_PARTIAL) {
  set_blink_weight(tablet_document, weight);
  per_frame_pass(tablet_document);
  const position = vertex_position(tablet_document, PINNED_ON_LID);
  console.log(`     weight ${weight}: vertex 117 ${point_text(position)}, measured ${point_text(measured)}, ${v3_length(v3_sub(position, measured)).toExponential(2)} apart`);
  check(document_texts(tablet_document) === text_at_start, `a. weight ${weight}: the document text is unchanged after the per-frame pass`);
}

set_blink_weight(tablet_document, 1);
per_frame_pass(tablet_document);
per_frame_pass(tablet_document);
check(document_texts(tablet_document) === text_at_start, "a. weight 1: the document text (history snapshot and saved file) is unchanged after two per-frame passes");
const closed_vertex = vertex_position(tablet_document, PINNED_ON_LID);
const closed_distance = v3_length(v3_sub(closed_vertex, MEASURED_CLOSED));
console.log(`     vertex 117 at weight 1 ${point_text(closed_vertex)} (measured ${point_text(MEASURED_CLOSED)}), ${closed_distance.toExponential(2)} apart; stored position ${point_text(tablet_document.vertices.find((vertex) => vertex.id === PINNED_ON_LID)!.position)}`);
check(closed_distance < MEASURED_TOLERANCE, "b. vertex 117 at weight 1 is the measured closed position");
const upper = stroke_control_points(stroke_by_id(tablet_document, UPPER_LID), tablet_document);
const lower = stroke_control_points(stroke_by_id(tablet_document, LOWER_LID), tablet_document);
check(largest_point_difference(points_of(upper), points_of(lower)) < 1e-12, "b. at weight 1 the upper lid's control points are the lower lid's");

const closed_upper_mirrored = points_of(stroke_control_points_of_side(stroke_by_id(tablet_document, UPPER_LID), tablet_document, true)).map(mirrored);
const closed_124_mirrored = points_of(stroke_control_points_of_side(stroke_by_id(tablet_document, 124), tablet_document, true)).map(mirrored);
const closed_grid_27 = grid_points(patch_grid(tablet_document, 27, false)!);
const closed_grid_27_mirrored = grid_points(patch_grid(tablet_document, 27, true)!);
console.log(`     mirrored side: upper lid moved by up to ${largest_point_difference(rest_upper_mirrored, closed_upper_mirrored).toFixed(4)}, stroke 124 by up to ${largest_point_difference(rest_124_mirrored, closed_124_mirrored).toFixed(4)}, patch 27 grid by up to ${largest_point_difference(rest_grid_27_mirrored, closed_grid_27_mirrored).toFixed(4)}`);
const upper_mirror_difference = largest_point_difference(closed_upper_mirrored, points_of(upper).map(mirrored));
console.log(`     mirrored upper lid against the stored one mirrored: ${upper_mirror_difference.toExponential(2)} apart`);
check(upper_mirror_difference < 1e-12, "d. the mirrored upper lid is the stored one mirrored");
// Stroke 124 runs from vertex 117 to 114.
const end_124_difference = v3_length(v3_sub(closed_124_mirrored[0], mirrored(closed_vertex)));
console.log(`     mirrored stroke 124's p0 against the blinked vertex 117 mirrored: ${end_124_difference.toExponential(2)} apart`);
check(end_124_difference < 1e-12, "d. the mirrored stroke 124 starts on the mirror image of the blinked vertex 117");
check(largest_point_difference(rest_grid_27, closed_grid_27) > 0.001, "d. patch 27 moved on the stored side");
check(largest_point_difference(closed_grid_27_mirrored, closed_grid_27.map(mirrored)) < 1e-12 && largest_point_difference(rest_grid_27_mirrored, closed_grid_27_mirrored) > 0.001, "d. patch 27 moved on the mirrored side, as the stored one mirrored");

// e. Chains: the old written pass on a copy whose lid is closed as stored.
const written = loaded();
const written_upper = stroke_by_id(written, UPPER_LID);
const written_lower = stroke_by_id(written, LOWER_LID);
written_upper.d0 = { ...written_lower.d0 };
written_upper.d3 = { ...written_lower.d3 };
let settle_passes = 0;
for (; settle_passes < 20; settle_passes++) {
  const before = JSON.stringify(written);
  per_frame_pass(written);
  if (JSON.stringify(written) === before) break;
}
const written_points = all_world_points(written);
const blinked_points = all_world_points(tablet_document);
const written_grids: V3[] = [];
const blinked_grids: V3[] = [];
for (const patch of written.patches) {
  for (const is_mirrored_side of [false, true]) {
    const written_grid = patch_grid(written, patch.id, is_mirrored_side);
    const blinked_grid = patch_grid(tablet_document, patch.id, is_mirrored_side);
    if (written_grid !== null) written_grids.push(...grid_points(written_grid));
    if (blinked_grid !== null) blinked_grids.push(...grid_points(blinked_grid));
  }
}
const chain_difference = largest_point_difference(written_points, blinked_points);
const grid_difference = largest_point_difference(written_grids, blinked_grids);
console.log(`     written pass settled after ${settle_passes} changing passes; largest difference from the read-time blink: control points and vertices ${chain_difference.toExponential(2)}, all patch grids (both sides) ${grid_difference.toExponential(2)}`);
console.log(`     (the written copy is not the open head: it is up to ${largest_point_difference(written_points, points_without_field).toFixed(4)} from it, vertex 117 written at ${point_text(vertex_position(written, PINNED_ON_LID))})`);
check(chain_difference < CHAIN_TOLERANCE && grid_difference < CHAIN_TOLERANCE, "e. at weight 1 the read-time blink matches the written pass on a closed copy");

// a. Back to 0.
set_blink_weight(tablet_document, 0);
per_frame_pass(tablet_document);
check(document_texts(tablet_document) === text_at_start, "a. back at weight 0: the document text is unchanged after the per-frame pass");
check(all_exactly_equal(all_world_points(tablet_document), points_without_field), "c. back at weight 0: control points and vertex positions equal the document without the field, exactly");

console.log(failure_count === 0 ? "all checks passed" : `${failure_count} check(s) failed`);
process.exit(failure_count === 0 ? 0 : 1);
