// Marks the upper lid as closing onto the lower lid (plan-native-head-blink.md step 8):
// sets `closes_onto_stroke: 118` on stroke 117 of the document file given, and nothing
// else. The file is edited as JSON, not loaded and saved through the app, so the diff is the
// one new line (and the comma before it). Refuses when the two strokes do not run from the
// same p0 vertex to the same p3 vertex (stroke_closes_onto would ignore the field), or when
// the file is not in the serializer's own formatting (serialize_document_state:
// JSON.stringify(..., null, 1)), since then rewriting it would change more than the field.
// Re-running is a no-op.
//   npx tsx tmp/set_blink_closes_onto_stroke.ts <document path>
// Node-only (no dev server).
import fs from "node:fs";
import { default_camera } from "../src/camera";
import { TabletDocument, empty_document, stroke_by_id, stroke_closes_onto } from "../src/document";
import { apply_document_state } from "../src/persistence";

const UPPER_LID_STROKE_ID = 117;
const LOWER_LID_STROKE_ID = 118;

type StrokeInFile = { id: number; p0_vertex: number; p3_vertex: number; closes_onto_stroke?: number };
type DocumentFile = { document: { strokes: StrokeInFile[] } };

function refuse(reason: string): never {
  console.error(`refused: ${reason}; the file is not changed`);
  process.exit(1);
}

const document_path = process.argv[2];
if (document_path === undefined) {
  console.error("usage: npx tsx tmp/set_blink_closes_onto_stroke.ts <document path>");
  process.exit(2);
}
const original_text = fs.readFileSync(document_path, "utf8");
const file = JSON.parse(original_text) as DocumentFile;
if (JSON.stringify(file, null, 1) !== original_text) refuse("the file is not in JSON.stringify(..., null, 1) formatting");

const upper_lid = file.document.strokes.find((stroke) => stroke.id === UPPER_LID_STROKE_ID);
const lower_lid = file.document.strokes.find((stroke) => stroke.id === LOWER_LID_STROKE_ID);
if (upper_lid === undefined) refuse(`no stroke ${UPPER_LID_STROKE_ID}`);
if (lower_lid === undefined) refuse(`no stroke ${LOWER_LID_STROKE_ID}`);
const ends_are_shared = upper_lid.p0_vertex === lower_lid.p0_vertex && upper_lid.p3_vertex === lower_lid.p3_vertex;
if (!ends_are_shared) {
  refuse(
    `stroke ${UPPER_LID_STROKE_ID} runs ${upper_lid.p0_vertex} -> ${upper_lid.p3_vertex}, `
    + `stroke ${LOWER_LID_STROKE_ID} runs ${lower_lid.p0_vertex} -> ${lower_lid.p3_vertex}: not the same two ends in the same order`,
  );
}
if (upper_lid.closes_onto_stroke === LOWER_LID_STROKE_ID) {
  console.log(`stroke ${UPPER_LID_STROKE_ID} already closes onto ${LOWER_LID_STROKE_ID}; nothing written`);
  process.exit(0);
}
if (upper_lid.closes_onto_stroke !== undefined) refuse(`stroke ${UPPER_LID_STROKE_ID} already closes onto ${upper_lid.closes_onto_stroke}`);

upper_lid.closes_onto_stroke = LOWER_LID_STROKE_ID;
const new_text = JSON.stringify(file, null, 1);

// The app reads the field back: loaded the way the sketchpad loads a file, the upper lid
// closes onto the lower lid.
const loaded_document: TabletDocument = empty_document();
apply_document_state(new_text, loaded_document, default_camera());
const loaded_target = stroke_closes_onto(loaded_document, stroke_by_id(loaded_document, UPPER_LID_STROKE_ID));
if (loaded_target === null || loaded_target.id !== LOWER_LID_STROKE_ID) refuse("the loaded document does not read the field back");

// The lines that differ, as a line diff with one changed run would show them.
const original_lines = original_text.split("\n");
const new_lines = new_text.split("\n");
let first_differing_line = 0;
while (original_lines[first_differing_line] === new_lines[first_differing_line]) first_differing_line += 1;
let lines_matching_at_end = 0;
while (
  original_lines[original_lines.length - 1 - lines_matching_at_end] === new_lines[new_lines.length - 1 - lines_matching_at_end]
) {
  lines_matching_at_end += 1;
}
const removed_lines = original_lines.slice(first_differing_line, original_lines.length - lines_matching_at_end);
const added_lines = new_lines.slice(first_differing_line, new_lines.length - lines_matching_at_end);
for (const line of removed_lines) console.log(`- ${line}`);
for (const line of added_lines) console.log(`+ ${line}`);

fs.writeFileSync(document_path, new_text);
console.log(`wrote ${document_path}: stroke ${UPPER_LID_STROKE_ID} closes onto ${LOWER_LID_STROKE_ID}`);
