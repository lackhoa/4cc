// The eye's inner corner in head-corrected (plan-eye-inner-corner-caruncle.md): the small
// caruncle patch from add_inner_corner_patch.ts (patch 100, its back stroke 273, the
// vertices 247 and 248 and their pins on the lid strokes 117 and 118) is removed, and one big
// flat socket patch goes behind the eyeball instead, so no view through the corner gap shows
// the inside or the far side of the head. The socket patch: a flat quad at z = 50 mm, its
// four corners on the skull bone (they do not move with the blink or the eyeball's turn), four
// straight hidden strokes on the skin layer (a hidden stroke draws no line and no border
// piece, and the skin layer decides where the patch is hidden), mirrored by the document. It
// has no fill_color: a patch without one is drawn flat in the background color in the picture
// view, and a flat quad has no silhouette, so it draws no contour.
// The file is edited as JSON in place, like add_inner_corner_patch.ts; new ids come from the
// document's next ids. Refuses when the file is not in the serializer's formatting, when a
// removed record is still used, or when another patch's surface changes on reload.
//   npx tsx tmp/eye_inner_corner/replace_corner_patch_with_socket_patch.ts documents/head-corrected.json
// Node-only (no dev server). Run from tablet/.
import fs from "node:fs";
import { default_camera } from "../../src/camera";
import { TabletDocument, empty_document, enforce_midline } from "../../src/document";
import { patch_surface_grid, update_pinned_vertex_positions } from "../../src/patch";
import { apply_document_state } from "../../src/persistence";

const REMOVED_PATCH_ID = 100;
const REMOVED_STROKE_ID = 273;
const REMOVED_VERTEX_IDS = [247, 248];
// Going round the quad, in mm in the skull's frame (x from the midline, y up, z forward).
const SOCKET_CORNERS_MM: [number, number, number][] = [[0, 40, 50], [47, 40, 50], [47, -88, 50], [0, -106, 50]];

type Vec3 = { x: number; y: number; z: number };
type VertexRecord = { id: number; bone_id: string; position: Vec3 };
type StrokeRecord = { id: number; layer: string; p0_vertex: number; p3_vertex: number; d0: Vec3; d3: Vec3; is_hidden?: boolean };
type PatchRecord = { id: number; strokes: number[] };
type DocumentRecord = {
  next_vertex_id: number; next_stroke_id: number; next_patch_id: number;
  vertices: VertexRecord[]; strokes: StrokeRecord[]; patches: PatchRecord[];
  vertex_pins: { vertex: number; host_stroke: number }[];
  vertex_surface_pins: { vertex: number; patch: number }[];
  smooth_knots: { vertex: number; stroke_a: number; stroke_b: number }[];
};
type DocumentFile = { document: DocumentRecord };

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
  const patch = tablet_document.patches.find((candidate) => candidate.id === patch_id)!;
  const grid = patch_surface_grid(patch, tablet_document);
  if (grid === null) return "null";
  const rounded = grid.positions.map((column) => column.map((point) => [point.x, point.y, point.z].map((value) => value.toFixed(9)).join(",")));
  return `${grid.columns}x${grid.rows}:${rounded.join(";")}`;
}

const document_path = process.argv[2];
if (document_path === undefined) {
  console.error("usage: npx tsx tmp/eye_inner_corner/replace_corner_patch_with_socket_patch.ts <document path>");
  process.exit(2);
}
const original_text = fs.readFileSync(document_path, "utf8");
const file = JSON.parse(original_text) as DocumentFile;
if (JSON.stringify(file, null, 1) !== original_text) refuse("the file is not in JSON.stringify(..., null, 1) formatting");
const record = file.document;

const tablet_document = load_document(original_text);
const kept_patch_ids = tablet_document.patches.map((patch) => patch.id).filter((patch_id) => patch_id !== REMOVED_PATCH_ID);
const grids_before = new Map(kept_patch_ids.map((patch_id) => [patch_id, grid_signature(tablet_document, patch_id)]));

// The removed records, and the only places they may still be used: the removed patch uses the
// removed stroke, the removed stroke the removed vertices, and those vertices are pinned.
const removed_patch = record.patches.find((patch) => patch.id === REMOVED_PATCH_ID);
if (removed_patch === undefined || !removed_patch.strokes.includes(REMOVED_STROKE_ID)) refuse(`patch ${REMOVED_PATCH_ID} is not the corner patch with stroke ${REMOVED_STROKE_ID}`);
if (record.patches.some((patch) => patch.id !== REMOVED_PATCH_ID && patch.strokes.includes(REMOVED_STROKE_ID))) refuse(`stroke ${REMOVED_STROKE_ID} borders another patch`);
const strokes_on_removed_vertices = record.strokes.filter((stroke) => REMOVED_VERTEX_IDS.includes(stroke.p0_vertex) || REMOVED_VERTEX_IDS.includes(stroke.p3_vertex));
if (strokes_on_removed_vertices.some((stroke) => stroke.id !== REMOVED_STROKE_ID)) refuse("a removed vertex ends another stroke");
if (record.vertex_pins.some((pin) => pin.host_stroke === REMOVED_STROKE_ID)) refuse(`a vertex is pinned to stroke ${REMOVED_STROKE_ID}`);
if (record.vertex_surface_pins.some((pin) => pin.patch === REMOVED_PATCH_ID || REMOVED_VERTEX_IDS.includes(pin.vertex))) refuse("a surface pin uses a removed record");
if (record.smooth_knots.some((knot) => REMOVED_VERTEX_IDS.includes(knot.vertex) || knot.stroke_a === REMOVED_STROKE_ID || knot.stroke_b === REMOVED_STROKE_ID)) refuse("a smooth knot uses a removed record");
if (JSON.stringify((file.document as unknown as { animations?: unknown }).animations ?? []).match(/"(vertex|stroke|patch)":\s*(247|248|273|100)\b/)) refuse("an animation uses a removed record");

record.patches = record.patches.filter((patch) => patch.id !== REMOVED_PATCH_ID);
record.strokes = record.strokes.filter((stroke) => stroke.id !== REMOVED_STROKE_ID);
record.vertices = record.vertices.filter((vertex) => !REMOVED_VERTEX_IDS.includes(vertex.id));
record.vertex_pins = record.vertex_pins.filter((pin) => !REMOVED_VERTEX_IDS.includes(pin.vertex));

// The socket patch, with new ids.
const corner_vertex_ids = SOCKET_CORNERS_MM.map(([x, y, z]) => {
  const id = record.next_vertex_id++;
  record.vertices.push({ id, bone_id: "skull", position: { x: x / 1000, y: y / 1000, z: z / 1000 } });
  return id;
});
const side_stroke_ids = corner_vertex_ids.map((from_vertex, index) => {
  const id = record.next_stroke_id++;
  const to_vertex = corner_vertex_ids[(index + 1) % corner_vertex_ids.length];
  record.strokes.push({ id, layer: "skin", p0_vertex: from_vertex, p3_vertex: to_vertex, d0: { x: 0, y: 0, z: 0 }, d3: { x: 0, y: 0, z: 0 }, is_hidden: true });
  return id;
});
const socket_patch_id = record.next_patch_id++;
record.patches.push({ id: socket_patch_id, strokes: side_stroke_ids });
const new_text = JSON.stringify(file, null, 1);

const reloaded = load_document(new_text);
for (const patch_id of kept_patch_ids) {
  if (grid_signature(reloaded, patch_id) !== grids_before.get(patch_id)) refuse(`patch ${patch_id}'s surface changed`);
}
if (reloaded.patches.some((patch) => patch.id === REMOVED_PATCH_ID)) refuse(`patch ${REMOVED_PATCH_ID} is still there`);
if (grid_signature(reloaded, socket_patch_id) === "null") refuse("the socket patch has no surface");

fs.writeFileSync(document_path, new_text);
console.log(`wrote ${document_path}`);
console.log(`removed patch ${REMOVED_PATCH_ID}, stroke ${REMOVED_STROKE_ID}, vertices ${REMOVED_VERTEX_IDS.join(", ")} and their pins`);
console.log(`socket patch ${socket_patch_id}: strokes ${side_stroke_ids.join(", ")}, vertices ${corner_vertex_ids.join(", ")}; ${kept_patch_ids.length} other patch surfaces unchanged`);
