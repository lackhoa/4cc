// Checks the added line of a divide (plan-five-sided-patch-surface.md step 6, Q5 B):
// patch_divide.ts added_line_of_divide and divide_with_added_line, which change nothing.
// Run from tablet/: npx tsx tmp/check_divide_added_line.ts
import { StrokeId, TabletDocument, VertexId, add_straight_stroke, bezier_point, pin_vertex_to_stroke, stroke_by_id, stroke_control_points } from "../src/document";
import { added_line_of_divide, divide_with_added_line } from "../src/patch_divide";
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
  return { built, doc: built.doc, a, b, ab, bc, cd, da, pinned };
}

const rounded = (x: number) => Math.round(x * 1000) / 1000;
const far_point = (doc: TabletDocument, far: { stroke: StrokeId; t: number } | { vertex: VertexId }) => {
  if ("vertex" in far) return "vertex";
  const p = bezier_point(stroke_control_points(stroke_by_id(doc, far.stroke), doc), far.t);
  return [rounded(p.x), rounded(p.y)];
};

{
  // From the bottom side at x 2 to the right side low, at y 1: the bottom end is farther
  // from the corner (2 against 1), so the added line starts there and runs up to (2, 4).
  const s = square();
  const start = s.pinned(2, 0, s.ab);
  const line = add_straight_stroke(s.doc, start, s.pinned(4, 1, s.bc), "skull");
  const before_json = JSON.stringify(s.doc);
  const added = added_line_of_divide(s.doc, s.doc.patches[0], line);
  expect_true("low: an added line", added !== null);
  expect("low: starts at the bottom end", added?.start, start);
  expect("low: far end on the top side at x 2", added === null ? null : ["stroke" in added.far ? added.far.stroke : null, far_point(s.doc, added.far)], [s.cd, [2, 4]]);
  const divide = divide_with_added_line(s.doc, s.doc.patches[0], line);
  expect_true("low: divides", divide !== null && !("reason" in divide));
  if (divide !== null && !("reason" in divide)) {
    // Each piece is filled: divide_with_added_line refuses a piece with no fill.
    expect("low: pieces have 3, 4, 4 sides, each filled", divide.sides, [3, 4, 4]);
    const added_id = s.doc.next_stroke_id;
    expect_true("low: the three-sided piece is the drawn line with the corner", divide.pieces[0].includes(line) && divide.pieces[0].includes(s.ab) && divide.pieces[0].includes(s.bc) && !divide.pieces[0].includes(added_id));
    expect_true("low: both four-sided pieces have the added line", divide.pieces[1].includes(added_id) && divide.pieces[2].includes(added_id));
    expect_true("low: the other four-sided piece has the left side, not the drawn line", divide.pieces[2].includes(s.da) && !divide.pieces[2].includes(line));
  }
  expect_true("low: nothing changes", JSON.stringify(s.doc) === before_json);
}

{
  // From the bottom side at x 3 to the right side high, at y 3: the right end is farther
  // (3 against 1), so the added line starts there and runs left to (0, 3).
  const s = square();
  const right_end = s.pinned(4, 3, s.bc);
  const line = add_straight_stroke(s.doc, s.pinned(3, 0, s.ab), right_end, "skull");
  const added = added_line_of_divide(s.doc, s.doc.patches[0], line);
  expect("high: starts at the right end", added?.start, right_end);
  expect("high: far end on the left side at y 3", added === null ? null : ["stroke" in added.far ? added.far.stroke : null, far_point(s.doc, added.far)], [s.da, [0, 3]]);
  const divide = divide_with_added_line(s.doc, s.doc.patches[0], line);
  expect("high: pieces have 3, 4, 4 sides, each filled", divide === null || "reason" in divide ? divide : divide.sides, [3, 4, 4]);
}

{
  // To the opposite side: no added line.
  const s = square();
  const line = add_straight_stroke(s.doc, s.pinned(2, 0, s.ab), s.pinned(2, 4, s.cd), "skull");
  expect("opposite side: no added line", added_line_of_divide(s.doc, s.doc.patches[0], line), null);
  expect("opposite side: divide_with_added_line says none", divide_with_added_line(s.doc, s.doc.patches[0], line), null);
}

{
  // From a corner to a side: no added line.
  const s = square();
  const line = add_straight_stroke(s.doc, s.a, s.pinned(4, 2, s.bc), "skull");
  expect("from a corner: no added line", added_line_of_divide(s.doc, s.doc.patches[0], line), null);
}

finish();
