// Report for plan-five-sided-patch-surface.md step 4: on-surface lines laid over real
// patches of Khoa's working copy, the crossings found, and how far each part's curve is
// from the old surface with and without the bend (Q18). Reads
// ~/4ed/code/tablet/documents/skull-zanatomy.json into memory and writes nothing.
// Run from tablet/: npx tsx tmp/report_split_patches_skull.ts
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { default_camera } from "../src/camera";
import {
  Patch, SKULL_BONE_ID, StrokeId, TabletDocument, add_straight_stroke, add_vertex, bezier_point, empty_document, mirrored_across_midline, patch_layer,
  set_stroke_world_handle_offsets, stroke_by_id, stroke_control_points,
} from "../src/document";
import { V3, v3, v3_length, v3_lerp, v3_scale, v3_sub, v3_add } from "../src/math";
import { nearest_point_on_patch, patch_point, refit_on_surface_stroke_control_points, resolve_patch_fill } from "../src/patch";
import { bend_line_onto_patch } from "../src/patch_divide";
import {
  SplitCrossing, border_place_is_on_patch_border, border_place_position, line_part_distance_from_patch, on_surface_line_crossings, split_part_refusal, split_parts,
} from "../src/patch_split";
import { apply_document_state } from "../src/persistence";

const path = `${homedir()}/4ed/code/tablet/documents/skull-zanatomy.json`;
const hash = (): string => createHash("sha256").update(readFileSync(path)).digest("hex");
const hash_before = hash();
const doc = empty_document();
if (!apply_document_state(readFileSync(path, "utf8"), doc, default_camera())) throw new Error("does not load");

const filled = doc.patches.filter((p) => resolve_patch_fill(p, doc) !== null);
const at = (p: Patch, u: number, v: number): V3 => patch_point(p, doc, u, v)!;
const center = (p: Patch): V3 => at(p, 0.5, 0.5);
const diagonal = (p: Patch): number => Math.max(v3_length(v3_sub(at(p, 0, 0), at(p, 1, 1))), v3_length(v3_sub(at(p, 1, 0), at(p, 0, 1))));
// How curved: the middle's distance from the average of the corners, per diagonal.
const curvature = (p: Patch): number => {
  const corners = v3_scale(v3_add(v3_add(at(p, 0, 0), at(p, 1, 0)), v3_add(at(p, 0, 1), at(p, 1, 1))), 0.25);
  return v3_length(v3_sub(center(p), corners)) / diagonal(p);
};
const neighbours = (p: Patch): Patch[] =>
  filled.filter((q) => q !== p && patch_layer(q, doc) === patch_layer(p, doc) && q.strokes.some((s) => p.strokes.includes(s)));
const curvature_of = new Map(filled.map((p) => [p.id, curvature(p)]));

// Three patches in a row, as curved as can be found: A - B - C, the turn at B's centre small.
let best: { a: Patch; b: Patch; c: Patch; score: number } | null = null;
for (const b of filled) {
  const around = neighbours(b);
  for (const a of around) for (const c of around) {
    if (a.id >= c.id || neighbours(a).includes(c)) continue;
    const ab = v3_sub(center(b), center(a)), bc = v3_sub(center(c), center(b));
    const cos = (ab.x * bc.x + ab.y * bc.y + ab.z * bc.z) / (v3_length(ab) * v3_length(bc));
    if (cos < 0.7) continue;
    const score = Math.min(curvature_of.get(a.id)!, curvature_of.get(b.id)!, curvature_of.get(c.id)!);
    if (best === null || score > best.score) best = { a, b, c, score };
  }
}
if (best === null) throw new Error("no three patches in a row");

function on_surface_line(from: V3, to: V3, layer: Patch): StrokeId {
  const id = add_straight_stroke(doc, add_vertex(doc, from, SKULL_BONE_ID), add_vertex(doc, to, SKULL_BONE_ID), patch_layer(layer, doc));
  stroke_by_id(doc, id).on_surface = true;
  refit_on_surface_stroke_control_points(doc, [id]);
  return id;
}

function report(name: string, line: StrokeId): void {
  const crossings = on_surface_line_crossings(doc, line);
  console.log(`\n${name}: line ${line}, ${crossings.length} crossings`);
  for (const c of crossings) {
    const place = c.border.kind === "vertex" ? `vertex ${c.border.vertex}` : `line ${c.border.stroke} t=${c.border.t.toFixed(3)}`;
    console.log(`  t=${c.line_t.toFixed(4)} ${place} patch ${c.before ?? "-"} > ${c.after ?? "-"}${c.run_on ? " (run on)" : ""}`);
  }
  // A middle crossing between two patches with no line in common: a patch may have been stepped over.
  for (const c of crossings) {
    if (c.before === null || c.after === null) continue;
    const before = doc.patches.find((p) => p.id === c.before)!, after = doc.patches.find((p) => p.id === c.after)!;
    if (!before.strokes.some((s) => after.strokes.includes(s))) console.log(`  !! patches ${c.before} and ${c.after} share no line: stepped over?`);
  }
  // Step 4a: for each middle crossing, whether its border place is on both patches' own
  // borders (Q21), and how far it is from each patch's surface (a space between two patches
  // shows as both far, a strip on both as both near).
  const patch_of = (id: number) => doc.patches.find((p) => p.id === id)!;
  const off = (place: V3, patch: Patch): string => {
    const nearest = nearest_point_on_patch(doc, patch, place);
    return nearest === null ? "?" : `${((100 * v3_length(v3_sub(nearest.position, place))) / diagonal(patch)).toFixed(1)}%`;
  };
  for (const c of crossings) {
    if (c.before === null || c.after === null) continue;
    const place = border_place_position(doc, c.border);
    const on = (id: number) => (border_place_is_on_patch_border(doc, c.border, patch_of(id)) ? "border" : "inside");
    console.log(`  4a crossing ${c.before} > ${c.after}: on ${c.before}'s ${on(c.before)}, ${off(place, patch_of(c.before))} off it; on ${c.after}'s ${on(c.after)}, ${off(place, patch_of(c.after))} off it`);
  }
  // Step 4a: each part measured from the places where the points would be pinned (on the
  // border lines), bent onto its patch (Q20 A), and whether the divide refuses it.
  for (const part of split_parts(crossings)) {
    const patch = patch_of(part.patch);
    const size = diagonal(patch);
    const from = border_place_position(doc, part.from.border), to = border_place_position(doc, part.to.border);
    const refusal = split_part_refusal(doc, part);
    const bent = add_straight_stroke(doc, add_vertex(doc, from, SKULL_BONE_ID), add_vertex(doc, to, SKULL_BONE_ID), patch_layer(patch, doc));
    bend_line_onto_patch(doc, patch, bent);
    const with_bend = line_part_distance_from_patch(doc, bent, patch, 0, 1, 32);
    console.log(
      `  4a part on patch ${patch.id} (diagonal ${size.toFixed(3)}): ends ${off(from, patch)} and ${off(to, patch)} off it; ` +
      `bent part ${((100 * with_bend) / size).toFixed(1)}% off; ${refusal === null ? "divides" : `refused: ${refusal}`}`,
    );
  }
  for (let i = 0; i + 1 < crossings.length; i++) {
    const from = crossings[i], to = crossings[i + 1];
    if (from.after === null) continue;
    const patch = doc.patches.find((p) => p.id === from.after)!;
    const size = diagonal(patch);
    // Without the bend: the part of the line's own curve (a cut keeps the curve exactly).
    // A run-on end is not on the curve: the part is measured up to the line's end only.
    const without = line_part_distance_from_patch(doc, line, patch, from.line_t, to.line_t, 32);
    // With the bend: a straight line between the two places, bent as the divide did.
    const bent = add_straight_stroke(doc, add_vertex(doc, from.position, SKULL_BONE_ID), add_vertex(doc, to.position, SKULL_BONE_ID), patch_layer(patch, doc));
    bend_line_onto_patch(doc, patch, bent);
    const with_bend = line_part_distance_from_patch(doc, bent, patch, 0, 1, 32);
    // Refit to the laid line: a straight line between the two places, its two handles fitted
    // to the part of the line as drawn on screen (the curve's points moved onto this patch).
    const refit = add_straight_stroke(doc, add_vertex(doc, from.position, SKULL_BONE_ID), add_vertex(doc, to.position, SKULL_BONE_ID), patch_layer(patch, doc));
    fit_to_laid_part(refit, line, patch, from.line_t, to.line_t);
    const with_refit = line_part_distance_from_patch(doc, refit, patch, 0, 1, 32);
    const straight = v3_length(v3_sub(from.position, to.position));
    const percent = (x: number) => `${x.toFixed(4)} (${((100 * x) / size).toFixed(1)}%)`;
    console.log(
      `  part ${i} on patch ${patch.id} (diagonal ${size.toFixed(3)}, curvature ${curvature_of.get(patch.id)!.toFixed(3)}, chord ${straight.toFixed(3)}): ` +
      `farthest from surface: without bend ${percent(without)}, with bend ${percent(with_bend)}, refit to laid line ${percent(with_refit)}`,
    );
  }
}

// The two handles of `target` (straight, ends already placed) fitted, least squares, to
// points of `line` between from_t and to_t moved onto `patch`, each at its share of the
// length along them (as bend_line_onto_patch does).
function fit_to_laid_part(target: StrokeId, line: StrokeId, patch: Patch, from_t: number, to_t: number): void {
  const stroke = stroke_by_id(doc, target);
  const ends = stroke_control_points(stroke, doc);
  const curve = stroke_control_points(stroke_by_id(doc, line), doc);
  const inner: V3[] = [];
  for (let i = 1; i < 12; i++) inner.push(nearest_point_on_patch(doc, patch, bezier_point(curve, from_t + ((to_t - from_t) * i) / 12))!.position);
  const path = [ends.p0, ...inner, ends.p3];
  const run = [0];
  for (let i = 1; i < path.length; i++) run.push(run[i - 1] + v3_length(v3_sub(path[i], path[i - 1])));
  const total = run[run.length - 1];
  if (total < 1e-12) return;
  let s11 = 0, s12 = 0, s22 = 0, r1 = v3(0, 0, 0), r2 = v3(0, 0, 0);
  inner.forEach((point, i) => {
    const t = run[i + 1] / total;
    const b1 = 3 * (1 - t) * (1 - t) * t, b2 = 3 * (1 - t) * t * t;
    const residual = v3_sub(point, v3_lerp(ends.p0, ends.p3, t));
    s11 += b1 * b1; s12 += b1 * b2; s22 += b2 * b2;
    r1 = v3_add(r1, v3_scale(residual, b1));
    r2 = v3_add(r2, v3_scale(residual, b2));
  });
  const det = s11 * s22 - s12 * s12;
  if (Math.abs(det) < 1e-12) return;
  delete stroke.has_one_handle;
  set_stroke_world_handle_offsets(stroke, doc, {
    d0: v3_scale(v3_sub(v3_scale(r1, s22), v3_scale(r2, s12)), 1 / det),
    d3: v3_scale(v3_sub(v3_scale(r2, s11), v3_scale(r1, s12)), 1 / det),
  });
}

const { a, b, c } = best;
console.log(`patches in a row: ${a.id} - ${b.id} - ${c.id} (least curvature ${best.score.toFixed(3)})`);
report("1. centre of A to centre of C (both ends inside)", on_surface_line(center(a), center(c), b));
// 2. past both rims of B's neighbours: from beyond A's far side to beyond C's far side.
const far_a = v3_lerp(center(b), center(a), 2.2), far_c = v3_lerp(center(b), center(c), 2.2);
report("2. A, B, C and past them", on_surface_line(far_a, far_c, b));
// 3. Over the midline: the patch whose centre is nearest x = 0, to its mirror image.
const near_midline = [...filled].sort((p, q) => Math.abs(center(p).x) - Math.abs(center(q).x))[0];
const m = center(near_midline);
console.log(`\nnear the midline: patch ${near_midline.id}, centre x = ${m.x.toFixed(3)}`);
report("3. over the midline", on_surface_line(v3_lerp(m, mirrored_across_midline(m), -0.5), v3_lerp(m, mirrored_across_midline(m), 1.5), near_midline));

console.log(`\nfile unchanged: ${hash() === hash_before}`);
export type { TabletDocument, SplitCrossing };
