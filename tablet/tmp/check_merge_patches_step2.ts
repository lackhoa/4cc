// Node check for "merge patches" step 2 (src/patch_merge.ts): after the line between the
// patches goes, the two outline lines at each of its ends become one where they run on with
// a turn under 30 degrees; corners, points with a third line and joins that would cost a
// patch its fill are left alone. The three panels of the Q2 figure
// (figure-merge-patches-which-lines-merge.html), then the ring around a tube.
//   npx --no-install tsx tmp/check_merge_patches_step2.ts
//
// The figure's panel 2 keeps Q as a point with the outline A-P-E merged: as drawn that
// patch has 5 corners (A, E, the right side's corner, Q, D) and the app fills only 2-4
// sides, and the turn drawn at Q is about 23 degrees (under 30, so it would merge). Built
// here instead: a quad on the left and a triangle on the right, Q turning by 45 degrees.
import { StrokeId, add_stroke, smooth_strokes, stroke_by_id } from "../src/document";
import { v3 } from "../src/math";
import { resolve_patch_fill } from "../src/patch";
import { merge_lines_through_removed_line_ends, merge_patches_across_lines, merge_patches_across_lines_unchecked, merge_patches_refusal_reason, turn_degrees_through_point } from "../src/patch_merge";
import { stroke_merge_refusal_reason, merge_adjacent_strokes } from "../src/stroke_merge";
import { build_document, build_tube, counts, expect, expect_true, filled_patch_count, finish } from "./merge_patches_test_documents";

// Panel 1: A(0,0) P(1,0) E(2,0) on the bottom, Q(1,1) D(0,1) on the top. The left patch
// A-P-Q-D is a quad, the right patch P-E-Q a triangle; they share P-Q. At P the outline
// A-P-E runs straight; at Q, D-Q-E turns by 45 degrees.
function panel_one(q_turn_y = 1) {
  const built = build_document();
  const A = built.point(0, 0), P = built.point(1, 0), E = built.point(2, 0), Q = built.point(1, 1), D = built.point(0, 1);
  // Moving E up turns the outline at Q by less (E at (2, y): D-Q runs along x, Q-E toward (1, y - 1)).
  built.doc.vertices.find((vertex) => vertex.id === E)!.position.y = q_turn_y === 1 ? 0 : q_turn_y;
  const AP = built.line(A, P), PE = built.line(P, E), EQ = built.line(E, Q), QD = built.line(Q, D), DA = built.line(D, A), PQ = built.line(P, Q);
  const left = built.patch([AP, PQ, QD, DA]);
  const right = built.patch([PE, EQ, PQ]);
  return { ...built, A, P, E, Q, D, AP, PE, EQ, QD, DA, PQ, left, right };
}

console.log("-- panel 1: before");
{
  const f = panel_one();
  expect("counts", counts(f.doc), { patches: 2, lines: 6, points: 5 });
  expect("turn at P", Math.round(turn_degrees_through_point(f.doc, stroke_by_id(f.doc, f.AP), stroke_by_id(f.doc, f.PE), f.P)!), 0);
  expect("turn at Q", Math.round(turn_degrees_through_point(f.doc, stroke_by_id(f.doc, f.QD), stroke_by_id(f.doc, f.EQ), f.Q)!), 45);
  expect("filled", filled_patch_count(f.doc), 2);
}

console.log("-- panel 2: after (P goes, the corner at Q stays)");
{
  const f = panel_one();
  expect("refusal", merge_patches_refusal_reason(f.doc, [f.PQ]), null);
  const merged = merge_patches_across_lines(f.doc, [f.PQ])!;
  expect("counts (line P-Q gone, A-P and P-E one line, P gone)", counts(f.doc), { patches: 1, lines: 4, points: 4 });
  expect("joins", merged.merged_lines, [{ kept: f.AP, removed: f.PE, through_vertex: f.P }]);
  expect_true("P is gone (no point, no pin)", !f.doc.vertices.some((vertex) => vertex.id === f.P) && f.doc.vertex_pins.length === 0);
  expect_true("Q stays a point", f.doc.vertices.some((vertex) => vertex.id === f.Q));
  const bottom = stroke_by_id(f.doc, f.AP);
  expect("the joined bottom line runs A to E", [bottom.p0_vertex, bottom.p3_vertex], [f.A, f.E]);
  expect("merged patch lines", f.doc.patches[0].strokes, [f.AP, f.QD, f.DA, f.EQ]);
  expect_true("merged patch fills", resolve_patch_fill(f.doc.patches[0], f.doc) !== null);
}

console.log("-- panel 3: the corner at Q is not merged, but can be joined by hand afterwards");
{
  const f = panel_one();
  merge_patches_across_lines(f.doc, [f.PQ]);
  const lines_at_q = f.doc.strokes.filter((stroke) => stroke.p0_vertex === f.Q || stroke.p3_vertex === f.Q).map((stroke) => stroke.id);
  expect("two lines still end at Q", lines_at_q, [f.EQ, f.QD]);
  // "merge (W)" on the two lines: one side fewer, the patch keeps a fill (3 sides).
  expect("joining them by hand is allowed", stroke_merge_refusal_reason(f.doc, f.QD, f.EQ), null);
}

console.log("-- a gentle turn merges, the figure's own 23 degrees too");
{
  // E at (2, 1 - tan(23 deg)): D-Q-E turns by about 23 degrees.
  const f = panel_one(1 - Math.tan((23 * Math.PI) / 180));
  expect("turn at Q", Math.round(turn_degrees_through_point(f.doc, stroke_by_id(f.doc, f.QD), stroke_by_id(f.doc, f.EQ), f.Q)!), 23);
  // At P the bottom now turns by 23 degrees as well (E moved up): both merge, 2 sides left.
  const merged = merge_patches_across_lines(f.doc, [f.PQ]);
  expect("joins at P and Q", merged?.merged_lines.map((join) => join.through_vertex), [f.P, f.Q]);
  expect("counts", counts(f.doc), { patches: 1, lines: 3, points: 3 });
}

console.log("-- a point with a third line is left alone");
{
  const f = panel_one();
  const spur = f.line(f.P, f.point(1, -1));
  const merged = merge_patches_across_lines_unchecked(f.doc, [f.PQ]);
  expect("no join at P (three lines end there)", merge_lines_through_removed_line_ends(f.doc, merged.removed_line_end_vertices), []);
  expect_true("spur still there", f.doc.strokes.some((stroke) => stroke.id === spur));
  // With P a corner, the merged patch has 5 corners (A, P, E, Q, D): refused as a whole.
  const g = panel_one();
  g.line(g.P, g.point(1, -1));
  expect("refused as a whole", merge_patches_refusal_reason(g.doc, [g.PQ]), `the patch made from patches ${g.left}, ${g.right} would have no fill (a patch fills only with 2, 3 or 4 sides)`);
}

console.log("-- a join that would cost another patch its fill is skipped");
{
  // Below A-P-E, a 2-sided patch: A-P, P-E and a curve E-A bowing down, smooth at E, so its
  // corners are A and P. Joining A-P and P-E at P would leave it one side.
  const f = panel_one();
  const EA: StrokeId = add_stroke(f.doc, f.E, f.A, v3(0, -0.6, 0), v3(0, -0.6, 0), "skull");
  smooth_strokes(f.doc, f.PE, EA);
  const below = f.patch([f.AP, f.PE, EA]);
  expect_true("the patch below fills before", resolve_patch_fill(f.doc.patches.find((patch) => patch.id === below)!, f.doc) !== null);
  const merged = merge_patches_across_lines_unchecked(f.doc, [f.PQ]);
  // Why it is skipped: the join, done anyway on a copy, leaves the patch below without a fill.
  const copy = structuredClone(f.doc);
  merge_adjacent_strokes(copy, f.AP, f.PE);
  const below_in_copy = copy.patches.find((patch) => patch.id === below);
  expect_true("joined anyway, the patch below loses its fill", below_in_copy === undefined || resolve_patch_fill(below_in_copy, copy) === null);
  expect("no join at P", merge_lines_through_removed_line_ends(f.doc, merged.removed_line_end_vertices), []);
  expect_true("the patch below still fills", resolve_patch_fill(f.doc.patches.find((patch) => patch.id === below)!, f.doc) !== null);
}

console.log("-- the ring: each lengthwise line is one line after");
{
  const tube = build_tube(3);
  const doc = tube.built.doc;
  const merged = merge_patches_across_lines(doc, tube.ring_lines[1])!;
  expect("counts", counts(doc), { patches: 4, lines: 12, points: 8 });
  expect("four joins, one at each point of the ring", merged.merged_lines.map((join) => join.through_vertex), tube.ring_points[1]);
  expect("each patch has 4 lines", doc.patches.map((patch) => patch.strokes.length), [4, 4, 4, 4]);
  for (let k = 0; k < 4; k++) {
    const line = stroke_by_id(doc, tube.lengthwise_lines[0][k]);
    expect(`lengthwise line ${k} runs ring 0 to ring 2`, [line.p0_vertex, line.p3_vertex], [tube.ring_points[0][k], tube.ring_points[2][k]]);
  }
  expect("filled", filled_patch_count(doc), 4);
  expect("no pins left", doc.vertex_pins.length, 0);
}

finish();
