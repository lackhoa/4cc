// Checks the fill of patches with five or more sides: the corners that turn least become
// bends until four sides are left (plan-five-sided-patch-surface.md step 1, Q1 A, Q2 A).
// Run from tablet/: npx tsx tmp/check_five_sided_fill.ts
import { VertexId, stroke_by_id, vertex_position } from "../src/document";
import {
  chain_into_loop, cut_loop_into_sides, patch_surface_grid, pin_vertex_to_surface, resolve_patch_fill,
  update_pinned_vertex_positions,
} from "../src/patch";
import { lines_between_patches, merge_patches_across_lines, merge_two_patches_refusal_reason } from "../src/patch_merge";
import { build_document, expect, expect_true, finish } from "./merge_patches_test_documents";

// A patch through the points in order, one straight line between each two.
function ring(coordinates: [number, number][]) {
  const built = build_document();
  const points: VertexId[] = coordinates.map(([x, y]) => built.point(x, y));
  const lines = points.map((p, i) => built.line(p, points[(i + 1) % points.length]));
  built.patch(lines);
  return { built, doc: built.doc, points, lines, patch: built.doc.patches[0] };
}

function corner_count(r: ReturnType<typeof ring>): number {
  const loop = chain_into_loop(r.patch.strokes.map((id) => stroke_by_id(r.doc, id)), r.doc)!;
  return cut_loop_into_sides(loop, r.doc)!.length;
}

// The vertices where a side of the fill has a bend: inside a side, between two of its pieces.
function bend_vertices(r: ReturnType<typeof ring>): VertexId[] {
  const fill = resolve_patch_fill(r.patch, r.doc);
  if (fill === null || fill.kind !== "coons") return [];
  const bends: VertexId[] = [];
  for (const side of fill.sides) for (let i = 1; i < side.length; i++) bends.push(side[i].start.vertex);
  return bends.sort();
}

function grid_is_finite(r: ReturnType<typeof ring>): boolean {
  const grid = patch_surface_grid(r.patch, r.doc);
  return grid !== null && grid.positions.every((row) => row.every((p) => Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z)));
}

{
  // Five sides: a square whose bottom side has a slight corner at m.
  const r = ring([[0, 0], [2, 0.4], [4, 0], [4, 4], [0, 4]]);
  expect("five: the loop has five corners", corner_count(r), 5);
  const fill = resolve_patch_fill(r.patch, r.doc);
  expect_true("five: has a fill", fill !== null);
  expect("five: four sides", fill !== null && fill.kind === "coons" ? fill.sides.length : -1, 4);
  expect("five: the bend is at m", bend_vertices(r), [r.points[1]]);
  expect_true("five: every grid point is a finite number", grid_is_finite(r));
}

{
  // Six sides: slight corners at m (bottom) and n (top).
  const r = ring([[0, 0], [2, 0.4], [4, 0], [4, 4], [2, 3.7], [0, 4]]);
  expect("six: the loop has six corners", corner_count(r), 6);
  expect("six: the bends are at m and n", bend_vertices(r), [r.points[1], r.points[4]].sort());
  expect_true("six: every grid point is a finite number", grid_is_finite(r));
}

{
  // Seven sides: slight corners at m (bottom), o (right) and n (top).
  const r = ring([[0, 0], [2, 0.4], [4, 0], [4.5, 2], [4, 4], [2, 3.7], [0, 4]]);
  expect("seven: the loop has seven corners", corner_count(r), 7);
  expect("seven: the bends are at m, o and n", bend_vertices(r), [r.points[1], r.points[3], r.points[5]].sort());
  expect_true("seven: every grid point is a finite number", grid_is_finite(r));
}

{
  // Seven sides, the slightest corner the last one in the loop's order: the joined side
  // runs across the start of the loop.
  const r = ring([[0, 0], [4, 0], [4, 4], [3, 4.6], [1, 4.6], [0, 4], [-0.2, 2]]);
  expect("seam: the loop has seven corners", corner_count(r), 7);
  const fill = resolve_patch_fill(r.patch, r.doc);
  expect("seam: four sides", fill !== null && fill.kind === "coons" ? fill.sides.length : -1, 4);
  expect("seam: every piece is used once", fill !== null && fill.kind === "coons" ? fill.sides.flat().length : -1, 7);
  expect_true("seam: every grid point is a finite number", grid_is_finite(r));
}

{
  // Three and four sides: the fill is as before, one line per side, no bend.
  const triangle = ring([[0, 0], [4, 0], [2, 3]]);
  const triangle_fill = resolve_patch_fill(triangle.patch, triangle.doc);
  expect("three: three sides of one line", triangle_fill !== null && triangle_fill.kind === "coons" ? triangle_fill.sides.map((s) => s.length) : null, [1, 1, 1]);
  const square = ring([[0, 0], [4, 0], [4, 4], [0, 4]]);
  const square_fill = resolve_patch_fill(square.patch, square.doc);
  expect("four: four sides of one line", square_fill !== null && square_fill.kind === "coons" ? square_fill.sides.map((s) => s.length) : null, [1, 1, 1, 1]);
}

{
  // A vertex held on a five-sided patch gets a position on its surface.
  const r = ring([[0, 0], [2, 0.4], [4, 0], [4, 4], [0, 4]]);
  const held = r.built.point(9, 9);
  pin_vertex_to_surface(r.doc, held, r.patch, 0.5, 0.5);
  update_pinned_vertex_positions(r.doc);
  const p = vertex_position(r.doc, held);
  expect_true("held: moved onto the patch", p.x > 0.5 && p.x < 3.5 && p.y > 0.5 && p.y < 3.5 && Math.abs(p.z) < 1e-9);
}

{
  // Merge: two four-sided patches whose joined border has six corners. Refused before step 1
  // ("a patch fills only with 2, 3 or 4 sides"); now one patch with a fill.
  const built = build_document();
  const a = built.point(0, 0), b = built.point(2, 0.3), c = built.point(2, 2), d = built.point(0, 2);
  const e = built.point(4, 0), f = built.point(4, 3);
  const ab = built.line(a, b), bc = built.line(b, c), cd = built.line(c, d), da = built.line(d, a);
  const be = built.line(b, e), ef = built.line(e, f), fc = built.line(f, c);
  built.patch([ab, bc, cd, da]);
  built.patch([be, ef, fc, bc]);
  const [left, right] = built.doc.patches;
  expect("merge: not refused", merge_two_patches_refusal_reason(built.doc, left, right), null);
  const merged = merge_patches_across_lines(built.doc, lines_between_patches(built.doc, left, right));
  expect_true("merge: merged", merged !== null);
  expect("merge: one patch", built.doc.patches.length, 1);
  expect_true("merge: it has a fill", resolve_patch_fill(built.doc.patches[0], built.doc) !== null);
}

finish();
