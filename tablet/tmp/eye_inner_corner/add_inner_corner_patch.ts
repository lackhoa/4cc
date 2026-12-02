// plan-eye-inner-corner-caruncle.md steps 1-2 (Q1 = A, Q2 = A): closes the gap at the inner
// eye corner of head-corrected, where the lid lines stand 4-8 mm in front of the eyeball
// sphere and the inside of the hollow head showed through, with one small skin patch (a
// caruncle). What it adds, and nothing else:
//   - vertex A pinned on the upper lid 117 at UPPER_LID_PIN_T, vertex B pinned on the lower
//     lid 118 at LOWER_LID_PIN_T (both on the skull bone, like the lid ends 111 and 112);
//   - stroke S on the skin layer from A to B whose handles dip back toward the eyeball
//     center (BACK_HANDLE_REACH of the way), so its middle runs inside the eyeball sphere;
//   - patch [117, S, 118]: chained by shared vertices it is the triangle 111 -> A (piece of
//     117), A -> B (S), B -> 111 (piece of 118), a 3-sided Coons with its apex at the inner
//     corner 111. It has no smooth knot, so 111, A and B are its corners.
// The pins ride the lids, so while the upper lid closes onto the lower lid (blink) A moves
// with it and the patch follows. The mirror draws it on the other eye (not one-sided).
// The file is edited as JSON (records appended, counters bumped), not saved through the app,
// so the diff is only the new records; the records themselves are made by the app's own
// add_vertex / pin_vertex_to_stroke / add_stroke / add_patch on a loaded copy. Refuses
// when the file is not in the serializer's formatting, when a patch [117, S, 118] already
// exists (re-running is then a no-op), or when the loop it builds is not the corner triangle
// or an existing patch's sides change.
//   npx tsx tmp/eye_inner_corner/add_inner_corner_patch.ts documents/head-corrected.json
// Node-only (no dev server). Run from tablet/.
import fs from "node:fs";
import { default_camera } from "../../src/camera";
import {
  StrokeId, TabletDocument, VertexId, add_patch, add_stroke, add_vertex, bezier_point, empty_document, enforce_midline,
  pins_on_stroke, set_stroke_world_handle_offsets, stroke_by_id, stroke_control_points, vertex_by_id, vertex_position,
  pin_vertex_to_stroke, EYEBALL_BONE_ID, sphere_is_on_bone, set_stroke_inhibited,
} from "../../src/document";
import { V3, v3_add, v3_lerp, v3_scale, v3_sub } from "../../src/math";
import { patch_surface_grid, update_pinned_vertex_positions } from "../../src/patch";
import { apply_document_state } from "../../src/persistence";
import { sphere_drawn_sides } from "../../src/sphere";

const UPPER_LID_STROKE_ID: StrokeId = 117;
const LOWER_LID_STROKE_ID: StrokeId = 118;
const INNER_CORNER_VERTEX_ID: VertexId = 111;
// Near the eyeball's outline as seen from the front (12.5 mm off its axis). Tried 0.1 on
// both lids too, so A lands exactly on B at blink 1 (the blink mixes 117's handles toward
// 118's): then S's taper showed as a 9 mm line above the closed lid in the front view, worse
// than with 0.075 (A stops 1 mm from B at blink 1 and only a short stub shows).
const UPPER_LID_PIN_T = 0.1;
const LOWER_LID_PIN_T = 0.075;
// S's inner control points sit this fraction of the way from A (and from B) to the
// eyeball center.
const BACK_HANDLE_REACH = 0.55;
const BACK_STROKE_IS_INHIBITED = true;

type DocumentFile = {
  document: {
    next_vertex_id: number; next_stroke_id: number; next_patch_id: number;
    vertices: unknown[]; vertex_pins: unknown[]; strokes: unknown[];
    patches: { id: number; strokes: number[] }[];
  };
};

function refuse(reason: string): never {
  console.error(`refused: ${reason}; the file is not changed`);
  process.exit(1);
}

function load_document(text: string): TabletDocument {
  const loaded_document = empty_document();
  if (!apply_document_state(text, loaded_document, default_camera())) refuse("the document does not load");
  enforce_midline(loaded_document);
  update_pinned_vertex_positions(loaded_document);
  return loaded_document;
}

function grid_signature(tablet_document: TabletDocument, patch_id: number): string {
  const patch = tablet_document.patches.find((candidate) => candidate.id === patch_id);
  if (patch === undefined) return "missing";
  const grid = patch_surface_grid(patch, tablet_document);
  if (grid === null) return "null";
  const rounded = grid.positions.map((column) => column.map((point) => [point.x, point.y, point.z].map((value) => value.toFixed(9)).join(",")));
  return `${grid.columns}x${grid.rows}:${rounded.join(";")}`;
}

function point_on_stroke(tablet_document: TabletDocument, stroke_id: StrokeId, t: number): V3 {
  return bezier_point(stroke_control_points(stroke_by_id(tablet_document, stroke_id), tablet_document), t);
}

const document_path = process.argv[2];
if (document_path === undefined) {
  console.error("usage: npx tsx tmp/eye_inner_corner/add_inner_corner_patch.ts <document path>");
  process.exit(2);
}
const original_text = fs.readFileSync(document_path, "utf8");
const file = JSON.parse(original_text) as DocumentFile;
if (JSON.stringify(file, null, 1) !== original_text) refuse("the file is not in JSON.stringify(..., null, 1) formatting");

const tablet_document = load_document(original_text);
// Already there: a patch of three strokes holding both lids and one stroke between a
// vertex pinned on the upper lid and one pinned on the lower lid.
const upper_lid_pins = new Set(pins_on_stroke(tablet_document, UPPER_LID_STROKE_ID).map((pin) => pin.vertex));
const lower_lid_pins = new Set(pins_on_stroke(tablet_document, LOWER_LID_STROKE_ID).map((pin) => pin.vertex));
for (const patch of tablet_document.patches) {
  if (patch.strokes.length !== 3) continue;
  if (!patch.strokes.includes(UPPER_LID_STROKE_ID) || !patch.strokes.includes(LOWER_LID_STROKE_ID)) continue;
  const third = stroke_by_id(tablet_document, patch.strokes.find((id) => id !== UPPER_LID_STROKE_ID && id !== LOWER_LID_STROKE_ID)!);
  const joins_the_lids = (upper_lid_pins.has(third.p0_vertex) && lower_lid_pins.has(third.p3_vertex))
    || (upper_lid_pins.has(third.p3_vertex) && lower_lid_pins.has(third.p0_vertex));
  if (joins_the_lids) {
    console.log(`patch ${patch.id} already closes the inner corner (stroke ${third.id}); nothing written`);
    process.exit(0);
  }
}
const inner_corner = vertex_by_id(tablet_document, INNER_CORNER_VERTEX_ID);
for (const stroke_id of [UPPER_LID_STROKE_ID, LOWER_LID_STROKE_ID]) {
  if (stroke_by_id(tablet_document, stroke_id).p0_vertex !== INNER_CORNER_VERTEX_ID) refuse(`stroke ${stroke_id} does not start at the inner corner ${INNER_CORNER_VERTEX_ID}`);
}

const existing_patch_ids = tablet_document.patches.map((patch) => patch.id);
const grids_before = new Map(existing_patch_ids.map((patch_id) => [patch_id, grid_signature(tablet_document, patch_id)]));

// A and B: new vertices placed on the lids, then pinned there (the pin finds the same t).
const upper_pin_vertex = add_vertex(tablet_document, point_on_stroke(tablet_document, UPPER_LID_STROKE_ID, UPPER_LID_PIN_T), inner_corner.bone_id);
pin_vertex_to_stroke(tablet_document, upper_pin_vertex, UPPER_LID_STROKE_ID);
const lower_pin_vertex = add_vertex(tablet_document, point_on_stroke(tablet_document, LOWER_LID_STROKE_ID, LOWER_LID_PIN_T), inner_corner.bone_id);
pin_vertex_to_stroke(tablet_document, lower_pin_vertex, LOWER_LID_STROKE_ID);

// S: from A to B, its inner control points pulled back toward the eyeball center.
const eyeball = tablet_document.spheres.find((sphere) => sphere.transparent !== true && sphere_is_on_bone(sphere, tablet_document, EYEBALL_BONE_ID));
if (eyeball === undefined) refuse("no opaque sphere on the eyeball bone");
const eyeball_center = sphere_drawn_sides(eyeball, tablet_document, false).find((side) => !side.is_mirrored_side)!.center;
const upper_point = vertex_position(tablet_document, upper_pin_vertex);
const lower_point = vertex_position(tablet_document, lower_pin_vertex);
const skin_layer = stroke_by_id(tablet_document, UPPER_LID_STROKE_ID).layer;
const back_stroke = add_stroke(tablet_document, upper_pin_vertex, lower_pin_vertex, { x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }, skin_layer);
const first_control_point = v3_lerp(upper_point, eyeball_center, BACK_HANDLE_REACH);
const second_control_point = v3_lerp(lower_point, eyeball_center, BACK_HANDLE_REACH);
// d0 / d3 are offsets from the straight stroke's 1/3 and 2/3 points.
const straight_first = v3_add(v3_scale(upper_point, 2 / 3), v3_scale(lower_point, 1 / 3));
const straight_second = v3_add(v3_scale(upper_point, 1 / 3), v3_scale(lower_point, 2 / 3));
set_stroke_world_handle_offsets(stroke_by_id(tablet_document, back_stroke), tablet_document, {
  d0: v3_sub(first_control_point, straight_first),
  d3: v3_sub(second_control_point, straight_second),
});
// S is an open edge of the new patch (no other patch borders it), and open edges are
// always drawn as border contours (boundary_contour.ts), is_hidden or not. Inhibited, its
// middle width numbers are 0, so only a taper from each pinned end (the lid's width there)
// is drawn; the rest of it runs inside the eyeball sphere, which hides it anyway.
if (BACK_STROKE_IS_INHIBITED) set_stroke_inhibited(stroke_by_id(tablet_document, back_stroke), true);
const corner_patch = add_patch(tablet_document, [UPPER_LID_STROKE_ID, back_stroke, LOWER_LID_STROKE_ID]);

// Checks on the new records, read back through a fresh load of the written text below.
const added_vertices = [upper_pin_vertex, lower_pin_vertex].map((vertex_id) => vertex_by_id(tablet_document, vertex_id));
const added_pins = tablet_document.vertex_pins.filter((pin) => pin.vertex === upper_pin_vertex || pin.vertex === lower_pin_vertex);
const added_stroke = stroke_by_id(tablet_document, back_stroke);
const added_patch = tablet_document.patches.find((patch) => patch.id === corner_patch)!;
file.document.vertices.push(...added_vertices);
file.document.vertex_pins.push(...added_pins);
file.document.strokes.push(added_stroke);
file.document.patches.push(added_patch);
file.document.next_vertex_id = tablet_document.next_vertex_id;
file.document.next_stroke_id = tablet_document.next_stroke_id;
file.document.next_patch_id = tablet_document.next_patch_id;
const new_text = JSON.stringify(file, null, 1);

const reloaded = load_document(new_text);
for (const patch_id of existing_patch_ids) {
  if (grid_signature(reloaded, patch_id) !== grids_before.get(patch_id)) refuse(`patch ${patch_id}'s surface changed`);
}
const reloaded_patch = reloaded.patches.find((patch) => patch.id === corner_patch)!;
const corner_grid = patch_surface_grid(reloaded_patch, reloaded);
if (corner_grid === null) refuse("the new patch has no surface");
// A 3-sided Coons grid has one collapsed side (one grid edge whose points all sit on one
// corner), so its four grid corners are three distinct points: they must be 111, A and B.
const close_to = (a: V3, b: V3): boolean => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z) < 1e-7;
const collapsed_edges = [
  corner_grid.positions[0],
  corner_grid.positions[corner_grid.columns],
  corner_grid.positions.map((column) => column[0]),
  corner_grid.positions.map((column) => column[corner_grid.rows]),
].filter((edge) => edge.every((point) => close_to(point, edge[0])));
const grid_corners = [
  corner_grid.positions[0][0], corner_grid.positions[0][corner_grid.rows],
  corner_grid.positions[corner_grid.columns][0], corner_grid.positions[corner_grid.columns][corner_grid.rows],
];
const reloaded_upper = vertex_position(reloaded, upper_pin_vertex);
const reloaded_lower = vertex_position(reloaded, lower_pin_vertex);
const expected_corners = [vertex_position(reloaded, INNER_CORNER_VERTEX_ID), reloaded_upper, reloaded_lower];
const corners_are_expected = grid_corners.every((corner) => expected_corners.some((expected) => close_to(corner, expected)))
  && expected_corners.every((expected) => grid_corners.some((corner) => close_to(corner, expected)));
if (collapsed_edges.length !== 1 || !corners_are_expected) refuse("the new patch is not the triangle 111, A, B");
const all_grid_points = corner_grid.positions.flat();
const lid_far_points = [0.5, 0.9].map((t) => point_on_stroke(reloaded, UPPER_LID_STROKE_ID, t));
if (all_grid_points.some((point) => lid_far_points.some((far) => close_to(point, far)))) refuse("the new patch runs along the whole lid (the big loop)");

fs.writeFileSync(document_path, new_text);
const mm = (point: V3): string => `(${[point.x, point.y, point.z].map((value) => (value * 1000).toFixed(2)).join(", ")}) mm`;
console.log(`wrote ${document_path}`);
console.log(`vertex ${upper_pin_vertex} (A) pinned on ${UPPER_LID_STROKE_ID} at t ${added_pins.find((pin) => pin.vertex === upper_pin_vertex)!.t.toFixed(4)}: ${mm(reloaded_upper)}`);
console.log(`vertex ${lower_pin_vertex} (B) pinned on ${LOWER_LID_STROKE_ID} at t ${added_pins.find((pin) => pin.vertex === lower_pin_vertex)!.t.toFixed(4)}: ${mm(reloaded_lower)}`);
console.log(`stroke ${back_stroke} (S) on layer ${skin_layer}, middle ${mm(point_on_stroke(reloaded, back_stroke, 0.5))}`);
console.log(`patch ${corner_patch}: strokes [${added_patch.strokes.join(", ")}], ${corner_grid.columns}x${corner_grid.rows} grid; ${existing_patch_ids.length} existing patch surfaces unchanged`);
