// Checks for the "a drawn line divides a patch" prototype (plan-shape-over-patches.md, steps
// 2 and 3): patch_divide on small made-up drawings in the z = 0 plane.
// Run from tablet/: npx tsx tmp/check_patch_divide.ts
import { StrokeId, TabletDocument, VertexId, pin_vertex_to_stroke } from "../src/document";
import { chain_into_loop, cut_loop_into_sides, patch_surface_grid, resolve_patch_fill } from "../src/patch";
import { apply_patch_divide, patch_divide, patch_divided_by_line } from "../src/patch_divide";
import { merge_patches_across_lines, merge_patches_refusal_reason } from "../src/patch_merge";
import { build_document, expect, expect_true, finish } from "./merge_patches_test_documents";
import { stroke_by_id } from "../src/document";
import { begin_history_step, create_history_state, end_history_step, undo } from "../src/history";

// A 4 by 4 square a b c d, counter-clockwise from the origin, one patch on it.
function square() {
  const built = build_document();
  const a = built.point(0, 0), b = built.point(4, 0), c = built.point(4, 4), d = built.point(0, 4);
  const ab = built.line(a, b), bc = built.line(b, c), cd = built.line(c, d), da = built.line(d, a);
  built.patch([ab, bc, cd, da]);
  // A point pinned on a line, near (x, y).
  const pinned = (x: number, y: number, host: StrokeId): VertexId => {
    const vertex = built.point(x, y);
    pin_vertex_to_stroke(built.doc, vertex, host);
    return vertex;
  };
  return { built, doc: built.doc, a, b, c, d, ab, bc, cd, da, pinned };
}

function side_count(doc: TabletDocument, strokes: StrokeId[]): number {
  const loop = chain_into_loop(strokes.map((id) => stroke_by_id(doc, id)), doc);
  if (loop === null) return -1;
  return cut_loop_into_sides(loop, doc)?.length ?? -1;
}

function sorted(ids: number[]): number[] {
  return [...ids].sort((x, y) => x - y);
}

// 1. Pin to pin across to the opposite side: two pieces of 4 sides.
{
  const s = square();
  const e = s.pinned(2, 0, s.ab), f = s.pinned(2, 4, s.cd);
  const ef = s.built.line(e, f);
  const result = patch_divide(s.doc, s.doc.patches[0], ef);
  expect("opposite: divides", "reason" in result ? result.reason : "ok", "ok");
  if (!("reason" in result)) {
    expect("opposite: pieces' lines", result.pieces.map(sorted).sort(), [sorted([s.ab, s.bc, s.cd, ef]), sorted([s.ab, s.cd, s.da, ef])].sort());
    expect("opposite: sides", result.pieces.map((p) => side_count(s.doc, p)), [4, 4]);
    expect_true("opposite: both pieces fill", result.pieces.every((p) => resolve_patch_fill({ id: -1, strokes: p }, s.doc) !== null));
  }
}

// 2. From a corner to a pin on the far side: pieces of 4 and 3 sides.
{
  const s = square();
  const f = s.pinned(2, 4, s.cd);
  const af = s.built.line(s.a, f);
  const result = patch_divide(s.doc, s.doc.patches[0], af);
  expect("corner: divides", "reason" in result ? result.reason : "ok", "ok");
  if (!("reason" in result)) expect("corner: sides", result.pieces.map((p) => side_count(s.doc, p)).sort(), [3, 4]);
}

// 3. Corner to corner (the diagonal): two triangles.
{
  const s = square();
  const ac = s.built.line(s.a, s.c);
  const result = patch_divide(s.doc, s.doc.patches[0], ac);
  expect("diagonal: divides", "reason" in result ? result.reason : "ok", "ok");
  if (!("reason" in result)) expect("diagonal: sides", result.pieces.map((p) => side_count(s.doc, p)), [3, 3]);
}

// 4. To the side next to it: one piece of 3, the other of 5 sides, both filled (no refusal
// for the number of sides since plan-five-sided-patch-surface.md step 8; the button adds a
// line for this case first, see check_split_patch.ts).
{
  const s = square();
  const e = s.pinned(2, 0, s.ab), g = s.pinned(4, 2, s.bc);
  const eg = s.built.line(e, g);
  const result = patch_divide(s.doc, s.doc.patches[0], eg);
  expect("adjacent: divides", "reason" in result ? result.reason : "ok", "ok");
  if (!("reason" in result)) expect("adjacent: sides", result.pieces.map((p) => side_count(s.doc, p)).sort(), [3, 5]);
}

// 4b. A five-sided patch (a house: square with a roof point) divided by a line from the
// bottom side to the roof's left slope: two pieces, both filled.
{
  const built = build_document();
  const a = built.point(0, 0), b = built.point(4, 0), c = built.point(4, 4), r = built.point(2, 6), d = built.point(0, 4);
  const ab = built.line(a, b), bc = built.line(b, c), cr = built.line(c, r), rd = built.line(r, d), da = built.line(d, a);
  built.patch([ab, bc, cr, rd, da]);
  const e = built.point(2, 0);
  pin_vertex_to_stroke(built.doc, e, ab);
  const f = built.point(1, 5);
  pin_vertex_to_stroke(built.doc, f, rd);
  const ef = built.line(e, f);
  const result = patch_divide(built.doc, built.doc.patches[0], ef);
  expect("five-sided: divides", "reason" in result ? result.reason : "ok", "ok");
  if (!("reason" in result)) {
    apply_patch_divide(built.doc, result);
    expect("five-sided: two patches", built.doc.patches.length, 2);
    expect_true("five-sided: both filled", built.doc.patches.every((p) => resolve_patch_fill(p, built.doc) !== null));
    expect("five-sided: sides", built.doc.patches.map((p) => side_count(built.doc, p.strokes)).sort(), [4, 5]);
  }
}

// 5. Both ends on one line: refused.
{
  const s = square();
  const e = s.pinned(1, 0, s.ab), e2 = s.pinned(3, 0, s.ab);
  const line = s.built.line(e, e2);
  const result = patch_divide(s.doc, s.doc.patches[0], line);
  expect("one line: refused", "reason" in result ? result.reason : "ok", "both ends of the line are on one border line");
}

// 6. One end on another patch: a second square b x y c beside the first, sharing bc. A line
// from a pin on ab to a pin on xy (the far side of the second square) divides neither.
{
  const s = square();
  const x = s.built.point(8, 0), y = s.built.point(8, 4);
  const bx = s.built.line(s.b, x), xy = s.built.line(x, y), yc = s.built.line(y, s.c);
  s.built.patch([bx, xy, yc, s.bc]);
  const e = s.pinned(2, 0, s.ab), h = s.pinned(8, 2, xy);
  const line = s.built.line(e, h);
  expect("other patch: no divide", patch_divided_by_line(s.doc, line), null);
}

// 7. Divide applied: two patches in the old one's place, with its properties; the neighbour
// across bc keeps its surface exactly (the pins on ab and cd are not on its lines, but the
// neighbour's loop is re-found every frame, so check it).
{
  const s = square();
  const x = s.built.point(8, 0), y = s.built.point(8, 4);
  const bx = s.built.line(s.b, x), xy = s.built.line(x, y), yc = s.built.line(y, s.c);
  s.built.patch([bx, xy, yc, s.bc]);
  const old = s.doc.patches[0];
  old.layer = "leg";
  old.fill_color = { r: 0.5, g: 0.25, b: 0 } as never;
  old.is_one_sided = true;
  old.converted_from_reference_bone = "Femur.l";
  const neighbour = s.doc.patches[1];
  const before = JSON.stringify(patch_surface_grid(neighbour, s.doc));
  // Pins on bc too: a vertex pinned on the shared line must not change the neighbour.
  const e = s.pinned(2, 0, s.ab), f = s.pinned(2, 4, s.cd);
  const ef = s.built.line(e, f);
  s.pinned(4, 1, s.bc);
  const divide = patch_divided_by_line(s.doc, ef);
  expect_true("apply: found", divide !== null && !("reason" in divide));
  if (divide !== null && !("reason" in divide)) {
    const ids = apply_patch_divide(s.doc, divide);
    expect("apply: patch count", s.doc.patches.length, 3);
    expect("apply: pieces in the old place", s.doc.patches.slice(0, 2).map((p) => p.id), ids);
    expect_true("apply: old patch gone", !s.doc.patches.includes(old));
    for (const piece of s.doc.patches.slice(0, 2)) {
      expect(`apply: piece ${piece.id} properties`, [piece.layer, piece.fill_color, piece.is_one_sided, piece.converted_from_reference_bone], ["leg", { r: 0.5, g: 0.25, b: 0 }, true, "Femur.l"]);
      expect_true(`apply: piece ${piece.id} fills`, resolve_patch_fill(piece, s.doc) !== null);
    }
    expect_true("apply: neighbour surface unchanged", JSON.stringify(patch_surface_grid(neighbour, s.doc)) === before);
  }
}

// 8. A line already crossing the patch (both ends on its corners, but listed in it) is the
// patch's own line: no divide.
{
  const s = square();
  const ac = s.built.line(s.a, s.c);
  s.doc.patches[0].strokes.push(ac);
  expect("own line: refused", (() => { const r = patch_divide(s.doc, s.doc.patches[0], ac); return "reason" in r ? r.reason : "ok"; })(), "the line is already on the patch's border");
}

// 9. Undo (Q9): drawing the line is one step and the divide its own step after it, so one
// undo gives back the one patch with the line still there, and a second undo takes the
// line away.
{
  const s = square();
  const history = create_history_state();
  const e = s.pinned(2, 0, s.ab), f = s.pinned(2, 4, s.cd);
  begin_history_step(history, s.doc);
  const ef = s.built.line(e, f);
  end_history_step(history, s.doc, "draw line");
  begin_history_step(history, s.doc);
  const divide = patch_divided_by_line(s.doc, ef);
  if (divide !== null && !("reason" in divide)) apply_patch_divide(s.doc, divide);
  end_history_step(history, s.doc, "divide patch");
  expect("undo: after divide", s.doc.patches.length, 2);
  undo(history, s.doc);
  expect("undo: once, patches", s.doc.patches.map((p) => sorted(p.strokes)), [sorted([s.ab, s.bc, s.cd, s.da])]);
  expect_true("undo: once, line kept", s.doc.strokes.some((stroke) => stroke.id === ef));
  undo(history, s.doc);
  expect_true("undo: twice, line gone", !s.doc.strokes.some((stroke) => stroke.id === ef));
}

// Step 12 (Q16): deleting the dividing line joins the two pieces back into one patch, and
// the line's ends, pinned on ab and cd, go with it.
{
  const s = square();
  const e = s.pinned(2, 0, s.ab), f = s.pinned(2, 4, s.cd);
  const ef = s.built.line(e, f);
  const divide = patch_divided_by_line(s.doc, ef);
  if (divide !== null && !("reason" in divide)) apply_patch_divide(s.doc, divide);
  expect("join: divided first", s.doc.patches.length, 2);
  expect("join: may join", merge_patches_refusal_reason(s.doc, [ef]), null);
  const merged = merge_patches_across_lines(s.doc, [ef]);
  expect_true("join: joined", merged !== null);
  expect("join: one patch", s.doc.patches.length, 1);
  expect("join: its lines", sorted(s.doc.patches[0].strokes), sorted([s.ab, s.bc, s.cd, s.da]));
  expect_true("join: it fills", resolve_patch_fill(s.doc.patches[0], s.doc) !== null);
  expect("join: no pins left", s.doc.vertex_pins.length, 0);
  expect_true("join: the line's ends are gone", !s.doc.vertices.some((vertex) => vertex.id === e || vertex.id === f));
}

// A pinned end that another line still uses stays (only stray points go).
{
  const s = square();
  const e = s.pinned(2, 0, s.ab), f = s.pinned(2, 4, s.cd);
  const ef = s.built.line(e, f);
  const outside = s.built.point(2, -2);
  s.built.line(e, outside);
  const divide = patch_divided_by_line(s.doc, ef);
  if (divide !== null && !("reason" in divide)) apply_patch_divide(s.doc, divide);
  merge_patches_across_lines(s.doc, [ef]);
  expect("join, end in use: one patch", s.doc.patches.length, 1);
  expect_true("join, end in use: e still pinned", s.doc.vertex_pins.some((pin) => pin.vertex === e));
  expect_true("join, end in use: f gone", !s.doc.vertices.some((vertex) => vertex.id === f));
}

finish();
