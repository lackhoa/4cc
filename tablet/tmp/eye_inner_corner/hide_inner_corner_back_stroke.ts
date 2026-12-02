// The inner-corner patch's back edge S (stroke 273 in head-corrected, from
// add_inner_corner_patch.ts) borders only that patch, so it was drawn as a border piece:
// thin lines from the corner toward the iris, and a stub on the shut eye. A hidden stroke now
// gets no border piece (sketchpad.ts border_piece_look_of, head_meshes.ts
// head_border_piece_look_of), so S becomes hidden, and its is_inhibited (set only to thin
// that outline) is removed. The file is edited as JSON in place, like
// add_inner_corner_patch.ts, so the diff is only S's lines. Refuses when the file is not in
// the serializer's formatting, or when a patch surface changes on reload.
//   npx tsx tmp/eye_inner_corner/hide_inner_corner_back_stroke.ts documents/head-corrected.json
// Node-only (no dev server). Run from tablet/.
import fs from "node:fs";
import { default_camera } from "../../src/camera";
import { StrokeId, TabletDocument, empty_document, enforce_midline, set_stroke_inhibited, stroke_by_id } from "../../src/document";
import { patch_surface_grid, update_pinned_vertex_positions } from "../../src/patch";
import { apply_document_state } from "../../src/persistence";

const BACK_STROKE_ID: StrokeId = 273;

type StrokeRecord = { id: number; is_inhibited?: boolean; is_hidden?: boolean };
type DocumentFile = { document: { strokes: StrokeRecord[] } };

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
  console.error("usage: npx tsx tmp/eye_inner_corner/hide_inner_corner_back_stroke.ts <document path>");
  process.exit(2);
}
const original_text = fs.readFileSync(document_path, "utf8");
const file = JSON.parse(original_text) as DocumentFile;
if (JSON.stringify(file, null, 1) !== original_text) refuse("the file is not in JSON.stringify(..., null, 1) formatting");

const tablet_document = load_document(original_text);
const patch_ids = tablet_document.patches.map((patch) => patch.id);
const grids_before = new Map(patch_ids.map((patch_id) => [patch_id, grid_signature(tablet_document, patch_id)]));

// The app's own setter on the record (it also drops width_middle_offsets, which an
// inhibited stroke does not store), then the hidden flag.
const back_stroke_record = file.document.strokes.find((stroke) => stroke.id === BACK_STROKE_ID)!;
set_stroke_inhibited(back_stroke_record as Parameters<typeof set_stroke_inhibited>[0], false);
back_stroke_record.is_hidden = true;
const new_text = JSON.stringify(file, null, 1);

const reloaded = load_document(new_text);
for (const patch_id of patch_ids) {
  if (grid_signature(reloaded, patch_id) !== grids_before.get(patch_id)) refuse(`patch ${patch_id}'s surface changed`);
}
const reloaded_back_stroke = stroke_by_id(reloaded, BACK_STROKE_ID);
if (reloaded_back_stroke.is_hidden !== true || reloaded_back_stroke.is_inhibited === true) refuse(`stroke ${BACK_STROKE_ID} did not reload hidden and not inhibited`);

fs.writeFileSync(document_path, new_text);
console.log(`wrote ${document_path}`);
console.log(`stroke ${BACK_STROKE_ID}: ${JSON.stringify(reloaded_back_stroke)}; ${patch_ids.length} patch surfaces unchanged`);
