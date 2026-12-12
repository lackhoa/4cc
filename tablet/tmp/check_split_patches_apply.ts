// Checks the "split patches" press (plan-five-sided-patch-surface.md step 5,
// patch_split.ts apply_split_patches) on made-up patches.
// Run from tablet/: npx tsx tmp/check_split_patches_apply.ts
import { StrokeId, TabletDocument, add_straight_stroke, bezier_point, pin_by_vertex, set_stroke_world_handle_offsets, stroke_by_id, stroke_control_points } from "../src/document";
import { begin_history_step, create_history_state, end_history_step, redo, undo } from "../src/history";
import { v3, v3_length, v3_sub } from "../src/math";
import { nearest_point_on_patch, resolve_patch_fill } from "../src/patch";
import { apply_split_patches } from "../src/patch_split";
import { build_document, expect, expect_true, finish } from "./merge_patches_test_documents";

// Squares side by side along x, each 4 wide: square k is [4k, 4k + 4] x [0, 4].
function squares(count: number) {
  const built = build_document();
  const bottom = Array.from({ length: count + 1 }, (_, k) => built.point(4 * k, 0));
  const top = Array.from({ length: count + 1 }, (_, k) => built.point(4 * k, 4));
  const uprights = bottom.map((b, k) => built.line(b, top[k]));
  const bottoms: StrokeId[] = [], tops: StrokeId[] = [];
  for (let k = 0; k < count; k++) {
    bottoms.push(built.line(bottom[k], bottom[k + 1]));
    tops.push(built.line(top[k], top[k + 1]));
    built.patch([bottoms[k], uprights[k + 1], tops[k], uprights[k]]);
  }
  return { built, doc: built.doc, uprights, bottoms, tops };
}

function on_surface_line(doc: TabletDocument, built: ReturnType<typeof build_document>, from: [number, number], to: [number, number]): StrokeId {
  const id = add_straight_stroke(doc, built.point(...from), built.point(...to), "skull");
  stroke_by_id(doc, id).on_surface = true;
  return id;
}

// The lines that are not borders of any patch, and whether any is still on surface.
function loose_lines(doc: TabletDocument): StrokeId[] {
  return doc.strokes.filter((s) => !doc.patches.some((p) => p.strokes.includes(s.id))).map((s) => s.id);
}

const all_filled = (doc: TabletDocument) => doc.patches.every((p) => resolve_patch_fill(p, doc) !== null);
const none_on_surface = (doc: TabletDocument) => doc.strokes.every((s) => s.on_surface !== true);

{
  // A line over one patch, past both borders: two patches, the two overhangs stay as lines.
  const s = squares(1);
  const old_id = s.doc.patches[0].id;
  s.doc.patches[0].fill_color = { r: 0.2, g: 0.4, b: 0.6 } as never;
  s.doc.patches[0].is_one_sided = true;
  s.doc.patches[0].converted_from_reference_bone = "femur";
  const line = on_surface_line(s.doc, s.built, [-1, 2], [5, 2]);
  // In one history step, as the button does: undo gives back the document exactly.
  const history = create_history_state();
  const before_json = JSON.stringify(s.doc);
  begin_history_step(history, s.doc);
  const result = apply_split_patches(s.doc, line)!;
  end_history_step(history, s.doc, "split patches");
  const after_json = JSON.stringify(s.doc);
  undo(history, s.doc);
  expect_true("past both borders: undo gives back the document exactly", JSON.stringify(s.doc) === before_json);
  redo(history, s.doc);
  expect_true("past both borders: redo gives back the split", JSON.stringify(s.doc) === after_json);
  expect("past both borders: divided", result.divided.map((d) => d.patch), [old_id]);
  expect("past both borders: refused", result.refused, []);
  expect("past both borders: patches", s.doc.patches.length, 2);
  expect_true("past both borders: all filled", all_filled(s.doc));
  expect_true("past both borders: nothing on surface", none_on_surface(s.doc));
  expect("past both borders: the two overhangs are loose lines", loose_lines(s.doc).length, 2);
  expect("past both borders: properties kept", s.doc.patches.map((p) => [p.fill_color, p.is_one_sided, p.converted_from_reference_bone]), [
    [{ r: 0.2, g: 0.4, b: 0.6 }, true, "femur"], [{ r: 0.2, g: 0.4, b: 0.6 }, true, "femur"],
  ]);
  // The cut points are pinned on x = 0 and x = 4.
  const middle = s.doc.strokes.find((st) => !s.uprights.includes(st.id) && s.doc.patches.every((p) => p.strokes.includes(st.id)))!;
  expect("past both borders: the middle piece's ends are pinned on the uprights",
    [pin_by_vertex(s.doc, middle.p0_vertex)?.host_stroke, pin_by_vertex(s.doc, middle.p3_vertex)?.host_stroke], [s.uprights[0], s.uprights[1]]);
}

{
  // Three patches, both ends inside: all three are divided, the ends run on to x = 0 and x = 12.
  const s = squares(3);
  const line = on_surface_line(s.doc, s.built, [1, 2], [11, 2.5]);
  const result = apply_split_patches(s.doc, line)!;
  expect("three patches, ends inside: divided", result.divided.length, 3);
  expect("three patches, ends inside: refused", result.refused, []);
  expect("three patches, ends inside: patches", s.doc.patches.length, 6);
  expect_true("three patches, ends inside: all filled", all_filled(s.doc));
  expect("three patches, ends inside: no loose lines", loose_lines(s.doc), []);
}

{
  // A line inside one patch divides it: both ends run on to the borders.
  const s = squares(1);
  const line = on_surface_line(s.doc, s.built, [1, 1], [3, 2]);
  const result = apply_split_patches(s.doc, line)!;
  expect("inside one patch: divided", result.divided.length, 1);
  const l = stroke_by_id(s.doc, line);
  expect("inside one patch: ends pinned on x = 0 and x = 4",
    [pin_by_vertex(s.doc, l.p0_vertex)?.host_stroke, pin_by_vertex(s.doc, l.p3_vertex)?.host_stroke], [s.uprights[0], s.uprights[1]]);
}

{
  // Q22 A: a U out of square 0 into square 1 and back. The dip into square 1 has both ends on
  // one border line and is refused; both parts on square 0 divide it (the second divides one
  // of the first's pieces).
  const s = squares(2);
  const line = on_surface_line(s.doc, s.built, [2, 1], [2, 3]);
  set_stroke_world_handle_offsets(stroke_by_id(s.doc, line), s.doc, { d0: v3(5, -2 / 3, 0), d3: v3(5, 2 / 3, 0) });
  const result = apply_split_patches(s.doc, line)!;
  expect("a dip: divided", result.divided.length, 2);
  expect("a dip: refused", result.refused.map((r) => r.reason), ["both ends of the line are on one border line"]);
  expect("a dip: patches", s.doc.patches.length, 4);
  expect_true("a dip: all filled", all_filled(s.doc));
}

{
  // Q21 A: two patches over each other in a strip; square 0 divides, square 1 is refused.
  const built = build_document();
  const square = (x0: number, z: number) => {
    const [a, b, c, d] = [built.point(x0, 0, z), built.point(x0 + 4, 0, z), built.point(x0 + 4, 4, z), built.point(x0, 4, z)];
    built.patch([built.line(a, b), built.line(b, c), built.line(c, d), built.line(d, a)]);
  };
  square(0, 0);
  square(3.5, 0.001);
  const line = on_surface_line(built.doc, built, [-1, 2], [9, 2]);
  const result = apply_split_patches(built.doc, line)!;
  expect("patches over each other: divided", result.divided.length, 1);
  expect("patches over each other: refused", result.refused.map((r) => r.reason), ["an end of the line is not on the patch's border"]);
}

{
  // A curved patch: bottom and top bow up by 0.5 in z (the middle 0.375 up, 9% of its width,
  // about as curved as a skull patch). The part, bent, is within 2% of the
  // patch's size (4) of the surface as it was.
  const s = squares(1);
  for (const id of [s.bottoms[0], s.tops[0]]) {
    set_stroke_world_handle_offsets(stroke_by_id(s.doc, id), s.doc, { d0: v3(4 / 3, 0, 0.5), d3: v3(-4 / 3, 0, 0.5) });
  }
  const before = structuredClone(s.doc);
  const old_patch = before.patches[0];
  const line = on_surface_line(s.doc, s.built, [-1, 1.5], [5, 2.5]);
  const result = apply_split_patches(s.doc, line)!;
  expect("curved patch: divided", result.divided.length, 1);
  const middle = s.doc.strokes.find((st) => !s.uprights.includes(st.id) && s.doc.patches.every((p) => p.strokes.includes(st.id)))!;
  const points = stroke_control_points(middle, s.doc);
  let largest = 0;
  for (let i = 0; i <= 64; i++) {
    const p = bezier_point(points, i / 64);
    const nearest = nearest_point_on_patch(before, old_patch, p);
    if (nearest !== null) largest = Math.max(largest, v3_length(v3_sub(nearest.position, p)));
  }
  console.log(`     curved patch: the bent part is ${((100 * largest) / 4).toFixed(2)}% of the patch's size off its old surface`);
  expect_true("curved patch: bent part within 2%", largest / 4 < 0.02);
}

{
  // A line over no patch: null, nothing changed.
  const s = squares(1);
  const line = on_surface_line(s.doc, s.built, [10, 10], [12, 10]);
  const before = JSON.stringify(s.doc);
  // (its nearest surface point is the corner, on the rim, so it lies on no patch)
  expect("over no patch: null", apply_split_patches(s.doc, line), null);
  expect_true("over no patch: unchanged", JSON.stringify(s.doc) === before);
}

finish();
