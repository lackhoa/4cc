// Node check: "merge patches" and the bone names / bone making record (master's
// bone_making_record.ts), in memory (nothing is written).
//   A. The Femur.l ring of the main model, run as the sketchpad's merge patches button runs it:
//      begin_history_step, merge_patches_across_lines, then what end_edit_step does on the
//      main model file (name_lines_of_edit_after_bones, then set_bone_making "edited by hand"
//      for each of bones_changed_by_edit; copied here, end_edit_step lives inside
//      start_sketchpad), then end_history_step. The merged patches carry Femur.l, the record
//      says Femur.l "edited by hand" today; undo takes both back, redo brings both again.
//   B. Built tubes: "no bone" (is_set_to_no_bone) carried by a merged patch when all its
//      patches had it, and by a line joined in step 2 when either line had it.
//   npx --no-install tsx tmp/check_merge_patches_bone_record.ts <path to skull-zanatomy.json> [ring line ids, comma separated]
// The document is a path argument (read only), as check_merge_patches_femur_ring.ts.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { default_camera } from "../src/camera";
import { TabletDocument, empty_document } from "../src/document";
import { begin_history_step, create_history_state, end_history_step, redo, undo } from "../src/history";
import { bones_changed_by_edit, local_day_text, set_bone_making } from "../src/bone_making_record";
import { name_lines_of_edit_after_bones } from "../src/main_model_bone_part";
import { merge_patches_across_lines } from "../src/patch_merge";
import { apply_document_state } from "../src/persistence";
import { build_tube, expect, expect_true, finish } from "./merge_patches_test_documents";

const [document_path, ring_argument = "361,362,364,365"] = process.argv.slice(2);
assert.ok(document_path !== undefined, "usage: check_merge_patches_bone_record.ts <document.json> [ring line ids]");
const ring = ring_argument.split(",").map(Number);

console.log("-- A. the Femur.l ring of the main model, with the record and undo");
{
  const doc = empty_document();
  assert.equal(apply_document_state(readFileSync(document_path, "utf8"), doc, default_camera()), true);
  const history = create_history_state();
  const record_before = structuredClone(doc.bone_making_by_name ?? null);
  const femur_before = record_before?.["Femur.l"] ?? null;
  const patch_count_before = doc.patches.length;
  console.log(`record before: Femur.l ${JSON.stringify(femur_before)}, ${Object.keys(record_before ?? {}).length} bones in the record`);

  const now = new Date();
  begin_history_step(history, doc);
  const merged = merge_patches_across_lines(doc, ring);
  assert.ok(merged !== null, "the ring merge was refused");
  // end_edit_step (sketchpad.ts) on the main model file:
  const before_edit = JSON.parse(history.pending!) as TabletDocument;
  name_lines_of_edit_after_bones(doc, before_edit);
  const changed_bones = bones_changed_by_edit(before_edit, doc);
  for (const bone_name of changed_bones) set_bone_making(doc, bone_name, "edited by hand", now);
  end_history_step(history, doc, `merge patches across lines ${ring.join(" ")}`);

  const merged_patches = () => merged.merged_patch_ids.map((id) => doc.patches.find((patch) => patch.id === id));
  expect("merged patches", merged.merged_patch_ids.length, 4);
  expect("merged patches carry Femur.l", merged_patches().map((patch) => patch?.converted_from_reference_bone), ["Femur.l", "Femur.l", "Femur.l", "Femur.l"]);
  const joined_names = merged.merged_lines.map((join) => doc.strokes.find((stroke) => stroke.id === join.kept)?.converted_from_reference_bone);
  expect("lines joined in step 2 carry Femur.l", joined_names, merged.merged_lines.map(() => "Femur.l"));
  expect("bones the edit changed", [...changed_bones], ["Femur.l"]);
  expect("record: Femur.l", doc.bone_making_by_name?.["Femur.l"], { made: "edited by hand", changed_on: local_day_text(now) });
  expect("one undo step", { entries: history.entries.length, position: history.position }, { entries: 2, position: 1 });

  expect_true("undo", undo(history, doc));
  expect("after undo: patch count", doc.patches.length, patch_count_before);
  expect("after undo: no merged patch left", merged.merged_patch_ids.filter((id) => doc.patches.some((patch) => patch.id === id)), []);
  expect("after undo: record: Femur.l as before", doc.bone_making_by_name?.["Femur.l"] ?? null, femur_before);
  expect("after undo: the whole record as before", doc.bone_making_by_name ?? null, record_before);

  expect_true("redo", redo(history, doc));
  expect("after redo: merged patches carry Femur.l", merged_patches().map((patch) => patch?.converted_from_reference_bone), ["Femur.l", "Femur.l", "Femur.l", "Femur.l"]);
  expect("after redo: record: Femur.l", doc.bone_making_by_name?.["Femur.l"], { made: "edited by hand", changed_on: local_day_text(now) });
}

console.log("-- B1. a tube whose patches are all set to no bone: the merged patches are too");
{
  const tube = build_tube(3);
  const doc = tube.built.doc;
  for (const patch of doc.patches) patch.is_set_to_no_bone = true;
  const merged = merge_patches_across_lines(doc, tube.ring_lines[1]);
  assert.ok(merged !== null);
  const merged_patches = merged.merged_patch_ids.map((id) => doc.patches.find((patch) => patch.id === id)!);
  expect("merged patches set to no bone", merged_patches.map((patch) => patch.is_set_to_no_bone === true), [true, true, true, true]);
  expect("merged patches unnamed", merged_patches.map((patch) => patch.converted_from_reference_bone ?? null), [null, null, null, null]);
}

console.log("-- B2. one patch of each merged pair set to no bone: the merged patch is not");
{
  const tube = build_tube(3);
  const doc = tube.built.doc;
  for (const patch_id of tube.cell_patches[0]) doc.patches.find((patch) => patch.id === patch_id)!.is_set_to_no_bone = true;
  const merged = merge_patches_across_lines(doc, tube.ring_lines[1]);
  assert.ok(merged !== null);
  const merged_patches = merged.merged_patch_ids.map((id) => doc.patches.find((patch) => patch.id === id)!);
  expect("merged patches not set to no bone", merged_patches.map((patch) => patch.is_set_to_no_bone === true), [false, false, false, false]);
}

// The second row's lines are the newer ones, so the ones the join removes (the joined line
// keeps the older line's id and fields): the flag must come over from them.
console.log("-- B3. lengthwise lines of the second row set to no bone: the joined lines keep it");
{
  const tube = build_tube(3);
  const doc = tube.built.doc;
  for (const line_id of tube.lengthwise_lines[1]) doc.strokes.find((stroke) => stroke.id === line_id)!.is_set_to_no_bone = true;
  const merged = merge_patches_across_lines(doc, tube.ring_lines[1]);
  assert.ok(merged !== null);
  expect("lines joined", merged.merged_lines.length, 4);
  expect("joined lines set to no bone", merged.merged_lines.map((join) => doc.strokes.find((stroke) => stroke.id === join.kept)!.is_set_to_no_bone === true), [true, true, true, true]);
}

console.log("-- B4. a named tube: merged patches and joined lines keep the name, nothing set to no bone");
{
  const tube = build_tube(3, "Femur.l");
  const doc = tube.built.doc;
  for (const stroke of doc.strokes) stroke.converted_from_reference_bone = "Femur.l";
  const merged = merge_patches_across_lines(doc, tube.ring_lines[1]);
  assert.ok(merged !== null);
  const merged_patches = merged.merged_patch_ids.map((id) => doc.patches.find((patch) => patch.id === id)!);
  expect("merged patches", merged_patches.map((patch) => [patch.converted_from_reference_bone, patch.is_set_to_no_bone ?? null]), merged_patches.map(() => ["Femur.l", null]));
  expect("joined lines", merged.merged_lines.map((join) => doc.strokes.find((stroke) => stroke.id === join.kept)!.converted_from_reference_bone), ["Femur.l", "Femur.l", "Femur.l", "Femur.l"]);
}
finish();
