// Node check for "merge patches" step 1 (src/patch_merge.ts): the line goes and the two
// patches beside it become one; each refusal; the bone name cases. Documents built in code.
//   npx --no-install tsx tmp/check_merge_patches_step1.ts
import { merge_patches_across_lines, merge_patches_across_lines_unchecked, merge_patches_refusal_reason } from "../src/patch_merge";
import { resolve_patch_fill } from "../src/patch";
import { build_document, build_tube, counts, expect, expect_true, filled_patch_count, finish } from "./merge_patches_test_documents";

// Two triangles across the diagonal of a square: one 4-sided patch after.
function two_triangles(bone_a?: string, bone_b?: string) {
  const built = build_document();
  const [p0, p1, p2, p3] = [built.point(0, 0), built.point(1, 0), built.point(1, 1), built.point(0, 1)];
  const bottom = built.line(p0, p1), right = built.line(p1, p2), top = built.line(p2, p3), left = built.line(p3, p0);
  const diagonal = built.line(p0, p2);
  built.patch([bottom, right, diagonal], bone_a);
  built.patch([diagonal, top, left], bone_b);
  return { ...built, bottom, right, top, left, diagonal, p0, p1, p2, p3 };
}

console.log("-- one line between two patches");
{
  const t = two_triangles();
  expect("before", counts(t.doc), { patches: 2, lines: 5, points: 4 });
  expect("refusal", merge_patches_refusal_reason(t.doc, [t.diagonal]), null);
  const merged = merge_patches_across_lines(t.doc, [t.diagonal]);
  expect("after", counts(t.doc), { patches: 1, lines: 4, points: 4 });
  expect("merged patch lines", t.doc.patches[0].strokes, [t.bottom, t.right, t.top, t.left]);
  expect("merged patch id is new", merged?.merged_patch_ids, [2]);
  expect("merged from", merged?.merged_from, [[0, 1]]);
  expect("removed line ends", merged?.removed_line_end_vertices, [t.p0, t.p2]);
  expect_true("merged patch fills", resolve_patch_fill(t.doc.patches[0], t.doc) !== null);
}

console.log("-- a ring around a tube (3 rings, 2 rows of 4 cells; the middle ring goes)");
{
  const tube = build_tube(3);
  const doc = tube.built.doc;
  expect("before", counts(doc), { patches: 8, lines: 20, points: 12 });
  expect("filled before", filled_patch_count(doc), 8);
  expect("refusal", merge_patches_refusal_reason(doc, tube.ring_lines[1]), null);
  // Step 1 alone (merge_patches_across_lines also runs step 2: check_merge_patches_step2.ts).
  const merged = merge_patches_across_lines_unchecked(doc, tube.ring_lines[1]);
  expect("after", counts(doc), { patches: 4, lines: 16, points: 12 });
  expect("filled after", filled_patch_count(doc), 4);
  expect("merged from (each cell with the one beyond the ring)", merged?.merged_from, [0, 1, 2, 3].map((k) => [tube.cell_patches[0][k], tube.cell_patches[1][k]]));
  // The lengthwise lines stay (step 1 alone does not merge them).
  const lengthwise = tube.lengthwise_lines.flat();
  expect_true("every lengthwise line still there", lengthwise.every((id) => doc.strokes.some((stroke) => stroke.id === id)));
  expect("each merged patch lists 6 lines", doc.patches.map((patch) => patch.strokes.length), [6, 6, 6, 6]);
}

console.log("-- refusals (and nothing changes)");
{
  const t = two_triangles();
  const before = JSON.stringify(t.doc);
  expect("outline line", merge_patches_refusal_reason(t.doc, [t.bottom]), `line ${t.bottom} does not have a patch on both sides`);
  expect("all or nothing: diagonal and outline line", merge_patches_refusal_reason(t.doc, [t.diagonal, t.bottom]), `line ${t.bottom} does not have a patch on both sides`);
  expect("merge_patches_across_lines refuses", merge_patches_across_lines(t.doc, [t.diagonal, t.bottom]), null);
  expect("no line", merge_patches_refusal_reason(t.doc, []), "no line selected");
  expect_true("document unchanged after the refusals", JSON.stringify(t.doc) === before);
}
{
  const t = two_triangles();
  const loose = t.line(t.point(5, 5), t.point(6, 5));
  expect("line in no patch", merge_patches_refusal_reason(t.doc, [loose]), `line ${loose} does not have a patch on both sides`);
}
{
  const t = two_triangles();
  t.patch([t.diagonal, t.top, t.left]);
  expect("line shared by three patches", merge_patches_refusal_reason(t.doc, [t.diagonal]), `line ${t.diagonal} is a side of 3 patches, not of two`);
}
{
  // A line ending on the inside of the diagonal (pinned to it).
  const t = two_triangles();
  const rider = t.point(0.5, 0.5);
  const spur = t.line(rider, t.p1);
  t.doc.vertex_pins.push({ vertex: rider, host_stroke: t.diagonal, t: 0.5 });
  expect("point of another line on it", merge_patches_refusal_reason(t.doc, [t.diagonal]), `a point of line ${spur} sits on line ${t.diagonal}, which would go`);
}
{
  // Two quads side by side, no smooth knots, the outline bent by 45 degrees at both ends of
  // the middle line (a corner, so step 2 leaves it): the merged patch has 6 corners. Refused
  // until plan-five-sided-patch-surface step 1; now two corners become bends and it fills.
  const built = build_document();
  const p = [built.point(0, 0), built.point(1, 0), built.point(2, 1), built.point(2, 2), built.point(1, 1), built.point(0, 1)];
  const bottom_a = built.line(p[0], p[1]), bottom_b = built.line(p[1], p[2]), right = built.line(p[2], p[3]);
  const top_b = built.line(p[3], p[4]), top_a = built.line(p[4], p[5]), left = built.line(p[5], p[0]), middle = built.line(p[1], p[4]);
  const a = built.patch([bottom_a, middle, top_a, left]);
  const b = built.patch([bottom_b, right, top_b, middle]);
  void a; void b;
  expect("six-cornered merged patch is not refused", merge_patches_refusal_reason(built.doc, [middle]), null);
}
{
  // Midline line of a mirrored document: one stored patch, its mirror across.
  const t = two_triangles();
  t.doc.is_mirrored_across_midline = true;
  t.doc.strokes.find((stroke) => stroke.id === t.left)!.midline = true;
  expect("midline line", merge_patches_refusal_reason(t.doc, [t.left]), `line ${t.left} is on the midline: across it is the mirror image of its patch, not a patch of its own`);
}
{
  // A surface pin on one of the removed patches is dropped (the point stays where it is).
  const t = two_triangles();
  const pinned = t.point(0.7, 0.2);
  t.line(pinned, t.point(3, 3));
  t.doc.vertex_surface_pins.push({ vertex: pinned, patch: 0, u: 0.3, v: 0.3 });
  merge_patches_across_lines(t.doc, [t.diagonal]);
  expect("surface pin of a removed patch dropped", t.doc.vertex_surface_pins.length, 0);
}

console.log("-- bone names");
{
  const t = two_triangles("Femur.l", "Femur.l");
  merge_patches_across_lines(t.doc, [t.diagonal]);
  expect("same name on both", t.doc.patches[0].converted_from_reference_bone, "Femur.l");
}
{
  const t = two_triangles("Femur.l", undefined);
  merge_patches_across_lines(t.doc, [t.diagonal]);
  expect("name on one side only", t.doc.patches[0].converted_from_reference_bone, "Femur.l");
}
{
  const t = two_triangles(undefined, undefined);
  merge_patches_across_lines(t.doc, [t.diagonal]);
  expect("no name", t.doc.patches[0].converted_from_reference_bone, undefined);
}
{
  const t = two_triangles("Femur.l", "Tibia.l");
  expect("two names", merge_patches_refusal_reason(t.doc, [t.diagonal]), `line ${t.diagonal} lies between patches of two bones, Femur.l and Tibia.l`);
}
{
  // Femur.l | unnamed | Tibia.l: each line alone is fine, both together would mix the names.
  const tube = build_tube(4);
  const doc = tube.built.doc;
  doc.patches.find((patch) => patch.id === tube.cell_patches[0][0])!.converted_from_reference_bone = "Femur.l";
  doc.patches.find((patch) => patch.id === tube.cell_patches[2][0])!.converted_from_reference_bone = "Tibia.l";
  expect("first line alone", merge_patches_refusal_reason(doc, [tube.ring_lines[1][0]]), null);
  expect("through an unnamed patch", merge_patches_refusal_reason(doc, [tube.ring_lines[1][0], tube.ring_lines[2][0]]), "the patches that would become one carry two bone names, Femur.l and Tibia.l");
}

finish();
