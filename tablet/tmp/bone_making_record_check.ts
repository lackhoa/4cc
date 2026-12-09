// Check of src/bone_making_record.ts on a copy of the main model
// (plan-which-bone-each-drawn-piece-belongs-to.md step 1). Reads the file named on the
// command line, writes nothing.
// Run: npx tsx tmp/bone_making_record_check.ts documents/<copy of the main model>.json
import fs from "node:fs";
import { delete_stroke, empty_document } from "../src/document";
import type { TabletDocument } from "../src/document";
import { begin_history_step, create_history_state, end_history_step, redo, undo } from "../src/history";
import { bone_making_text, bones_changed_by_edit, local_day_text, set_bone_making } from "../src/bone_making_record";
import { default_camera } from "../src/camera";
import { apply_document_state, serialize_document_state } from "../src/persistence";

const file_path = process.argv[2];
if (file_path === undefined) throw new Error("name the main model's file");
const file_text = fs.readFileSync(file_path, "utf8");

let failures = 0;
function expect(label: string, actual: unknown, wanted: unknown): void {
  const ok = JSON.stringify(actual) === JSON.stringify(wanted);
  if (!ok) failures++;
  console.log(`${ok ? "ok  " : "FAIL"} ${label}${ok ? "" : `: got ${JSON.stringify(actual).slice(0, 300)}, wanted ${JSON.stringify(wanted).slice(0, 300)}`}`);
}

function loaded(text: string): TabletDocument {
  const tablet_document = empty_document();
  if (!apply_document_state(text, tablet_document, default_camera())) throw new Error("not loadable");
  return tablet_document;
}
const copy_of = (tablet_document: TabletDocument): TabletDocument => JSON.parse(JSON.stringify(tablet_document)) as TabletDocument;
const sorted = (names: Iterable<string>): string[] => [...names].sort();

const original = loaded(file_text);
const bone_names = new Set<string>();
for (const stroke of original.strokes) if (stroke.converted_from_reference_bone !== undefined) bone_names.add(stroke.converted_from_reference_bone);
for (const patch of original.patches) if (patch.converted_from_reference_bone !== undefined) bone_names.add(patch.converted_from_reference_bone);
console.log(`${bone_names.size} bone names in ${file_path}; record in the file: ${original.bone_making_by_name === undefined ? "none" : Object.keys(original.bone_making_by_name).length + " entries"}`);
if (original.bone_making_by_name === undefined) {
  expect("a file without the record: every bone reads not known", [...bone_names].filter((name) => bone_making_text(original, name) !== "not known"), []);
}

expect("no change: no bone", sorted(bones_changed_by_edit(original, copy_of(original))), []);

const femur_stroke = original.strokes.find((stroke) => stroke.converted_from_reference_bone === "Femur.l")!;
const moved = copy_of(original);
moved.vertices.find((vertex) => vertex.id === femur_stroke.p0_vertex)!.position.x += 0.001;
const bones_at_point = sorted(new Set(original.strokes.filter((stroke) => stroke.converted_from_reference_bone !== undefined && (stroke.p0_vertex === femur_stroke.p0_vertex || stroke.p3_vertex === femur_stroke.p0_vertex)).map((stroke) => stroke.converted_from_reference_bone!)));
expect("a femur point moved: the bones whose lines end on it", sorted(bones_changed_by_edit(original, moved)), bones_at_point);

const renamed = copy_of(original);
renamed.strokes.find((stroke) => stroke.id === femur_stroke.id)!.converted_from_reference_bone = "Tibia.l";
expect("a femur line given to the tibia: both", sorted(bones_changed_by_edit(original, renamed)), ["Femur.l", "Tibia.l"]);

const unnamed = copy_of(original);
delete unnamed.strokes.find((stroke) => stroke.id === femur_stroke.id)!.converted_from_reference_bone;
expect("a femur line set to no bone: the femur", sorted(bones_changed_by_edit(original, unnamed)), ["Femur.l"]);

const femur_patch = original.patches.find((patch) => patch.converted_from_reference_bone === "Femur.l")!;
const patch_deleted = copy_of(original);
patch_deleted.patches = patch_deleted.patches.filter((patch) => patch.id !== femur_patch.id);
expect("a femur patch deleted: the femur", sorted(bones_changed_by_edit(original, patch_deleted)), ["Femur.l"]);

const stroke_deleted = copy_of(original);
delete_stroke(stroke_deleted, femur_stroke.id);
expect("a femur line deleted: the femur among the bones", bones_changed_by_edit(original, stroke_deleted).has("Femur.l"), true);

const unnamed_stroke = original.strokes.find((stroke) => stroke.converted_from_reference_bone === undefined)!;
const unnamed_changed = copy_of(original);
unnamed_changed.strokes.find((stroke) => stroke.id === unnamed_stroke.id)!.d0.x += 0.001;
const unnamed_stroke_bones = sorted(bones_changed_by_edit(original, unnamed_changed));
expect(`a line with no bone name (${unnamed_stroke.id}) reshaped: no bone`, unnamed_stroke_bones, []);

// The record: set, kept by a save and a load, and by undo and redo.
const recorded = copy_of(original);
const now = new Date();
set_bone_making(recorded, "Femur.l", "by program", now);
set_bone_making(recorded, "Tibia.l", "edited by hand", now);
expect("record text", [bone_making_text(recorded, "Femur.l"), bone_making_text(recorded, "Tibia.l"), bone_making_text(recorded, "Patella.l")], [`by program, ${local_day_text(now)}`, `edited by hand, ${local_day_text(now)}`, "not known"]);
const reloaded = loaded(serialize_document_state(recorded, default_camera()));
expect("record survives a save and a load", reloaded.bone_making_by_name, recorded.bone_making_by_name);

const history = create_history_state();
begin_history_step(history, reloaded);
set_bone_making(reloaded, "Femur.l", "edited by hand", now);
reloaded.strokes.find((stroke) => stroke.id === femur_stroke.id)!.converted_from_reference_bone = "Tibia.l";
end_history_step(history, reloaded, "set bone");
undo(history, reloaded);
expect("undo: the record as before the step", bone_making_text(reloaded, "Femur.l"), `by program, ${local_day_text(now)}`);
redo(history, reloaded);
expect("redo: the record as after the step", bone_making_text(reloaded, "Femur.l"), `edited by hand, ${local_day_text(now)}`);

console.log(failures === 0 ? "ALL OK" : `${failures} FAILED`);
process.exitCode = failures === 0 ? 0 : 1;
