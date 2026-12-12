// Checks the "split patches" press for one line with both ends on a patch's border
// (plan-five-sided-patch-surface.md step 5a, patch_divide.ts apply_split_patch).
// Run from tablet/: npx tsx tmp/check_split_patch.ts
import { StrokeId, TabletDocument, VertexId, add_straight_stroke, pin_vertex_to_stroke, stroke_by_id } from "../src/document";
import { begin_history_step, create_history_state, end_history_step, redo, undo } from "../src/history";
import { resolve_patch_fill } from "../src/patch";
import { apply_split_patch } from "../src/patch_divide";
import { merge_patches_across_lines } from "../src/patch_merge";
import { build_document, expect, expect_true, finish } from "./merge_patches_test_documents";

// The square [0, 4] x [0, 4], sides ab (bottom), bc (right), cd (top), da (left).
function square() {
  const built = build_document();
  const a = built.point(0, 0), b = built.point(4, 0), c = built.point(4, 4), d = built.point(0, 4);
  const ab = built.line(a, b), bc = built.line(b, c), cd = built.line(c, d), da = built.line(d, a);
  built.patch([ab, bc, cd, da]);
  const pinned = (x: number, y: number, host: StrokeId): VertexId => {
    const vertex = built.point(x, y);
    pin_vertex_to_stroke(built.doc, vertex, host);
    return vertex;
  };
  return { built, doc: built.doc, ab, bc, cd, da, pinned };
}

const all_filled = (doc: TabletDocument) => doc.patches.every((p) => resolve_patch_fill(p, doc) !== null);

{
  // Pinned on the bottom and top sides: two patches with the old one's properties, one undo step.
  const s = square();
  const old = s.doc.patches[0];
  old.fill_color = { r: 0.2, g: 0.4, b: 0.6 } as never;
  old.is_one_sided = true;
  old.converted_from_reference_bone = "femur";
  const line = add_straight_stroke(s.doc, s.pinned(2, 0, s.ab), s.pinned(2, 4, s.cd), "skull");
  stroke_by_id(s.doc, line).on_surface = true;
  const history = create_history_state();
  const before_json = JSON.stringify(s.doc);
  begin_history_step(history, s.doc);
  const result = apply_split_patch(s.doc, line);
  end_history_step(history, s.doc, "split patches");
  const after_json = JSON.stringify(s.doc);
  expect_true("pinned across: divided", !("reason" in result));
  expect("pinned across: patches", s.doc.patches.length, 2);
  expect_true("pinned across: all filled", all_filled(s.doc));
  expect_true("pinned across: the line borders both", s.doc.patches.every((p) => p.strokes.includes(line)));
  expect_true("pinned across: the line is no longer on surface", stroke_by_id(s.doc, line).on_surface !== true);
  expect("pinned across: properties kept", s.doc.patches.map((p) => [p.fill_color, p.is_one_sided, p.converted_from_reference_bone]), [
    [{ r: 0.2, g: 0.4, b: 0.6 }, true, "femur"], [{ r: 0.2, g: 0.4, b: 0.6 }, true, "femur"],
  ]);
  undo(history, s.doc);
  expect_true("pinned across: undo gives back the document exactly", JSON.stringify(s.doc) === before_json);
  redo(history, s.doc);
  expect_true("pinned across: redo gives back the split", JSON.stringify(s.doc) === after_json);
}

{
  // One end pinned, the other loose inside the patch: refused, nothing changes.
  const s = square();
  const line = add_straight_stroke(s.doc, s.pinned(2, 0, s.ab), s.built.point(2, 2), "skull");
  const before_json = JSON.stringify(s.doc);
  const result = apply_split_patch(s.doc, line);
  expect("one end loose: refused", "reason" in result ? result.reason : "divided", "the line's ends are not on one patch's border");
  expect_true("one end loose: nothing changes", JSON.stringify(s.doc) === before_json);
}

{
  // Pinned on the bottom side and the right side: one piece would have five sides, so the
  // press adds a line from the bottom end up to the top side (step 7, Q5 B): three
  // patches in the old one's place, one undo step. A neighbour above the top side keeps
  // its lines.
  const s = square();
  const e = s.built.point(4, 8), f = s.built.point(0, 8);
  const c = stroke_by_id(s.doc, s.cd).p0_vertex, d = stroke_by_id(s.doc, s.cd).p3_vertex;
  const ce = s.built.line(c, e), ef = s.built.line(e, f), fd = s.built.line(f, d);
  s.built.patch([s.cd, ce, ef, fd]);
  const neighbour_json = JSON.stringify(s.doc.patches[1]);
  const old_id = s.doc.patches[0].id;
  const line = add_straight_stroke(s.doc, s.pinned(2, 0, s.ab), s.pinned(4, 1, s.bc), "skull");
  const strokes_before = s.doc.strokes.length;
  const history = create_history_state();
  const before_json = JSON.stringify(s.doc);
  begin_history_step(history, s.doc);
  const result = apply_split_patch(s.doc, line);
  end_history_step(history, s.doc, "split patches");
  const after_json = JSON.stringify(s.doc);
  expect_true("to the next side: divided", !("reason" in result));
  expect("to the next side: three pieces", "reason" in result ? null : result.pieces.length, 3);
  expect("to the next side: one more line", s.doc.strokes.length, strokes_before + 1);
  expect("to the next side: patches", s.doc.patches.length, 4);
  expect_true("to the next side: the old patch is gone", !s.doc.patches.some((p) => p.id === old_id));
  expect_true("to the next side: all filled", all_filled(s.doc));
  expect_true("to the next side: the neighbour is unchanged", s.doc.patches.some((p) => JSON.stringify(p) === neighbour_json));
  undo(history, s.doc);
  expect_true("to the next side: one undo gives back the document exactly", JSON.stringify(s.doc) === before_json);
  redo(history, s.doc);
  expect_true("to the next side: redo gives back the split", JSON.stringify(s.doc) === after_json);
  // Deleting the added line as the app's delete does (merge_patches_across_lines when it
  // is allowed): record what comes out.
  const added = s.doc.strokes[s.doc.strokes.length - 1].id;
  const merged = merge_patches_across_lines(s.doc, [added]);
  console.log(`     delete the added line: ${merged === null ? "merge refused" : `merged; patches ${s.doc.patches.length}, sides ${s.doc.patches.map((p) => p.strokes.length).join(" ")}, all filled ${all_filled(s.doc)}`}`);
}

finish();
