// Browser check of plan-five-sided-patch-surface.md step 5a: adds to the trial copy
// documents/five-sided-trial.json (never Khoa's drawing) one straight line across a
// four-sided patch near the camera's pivot, its ends pinned at the middle of two opposite
// sides, as the pin button would leave it. Prints the line's id.
// With `next` (step 7's browser check): the ends are on two sides next to each other, so
// the press adds a line; the line runs from the first side's middle to the second side's.
// Run from tablet/: npx tsx tmp/trial_add_pinned_line.ts [next]
import { readFileSync, writeFileSync } from "node:fs";
import { TabletDocument, add_straight_stroke, add_vertex, bezier_point, patch_layer, pin_vertex_to_stroke, stroke_by_id, stroke_control_points, vertex_by_id, vertex_position } from "../src/document";
import { v3, v3_length, v3_sub } from "../src/math";
import { divide_with_added_line, patch_divided_by_line } from "../src/patch_divide";
import { resolve_patch_fill } from "../src/patch";

const is_next = process.argv[2] === "next";

const path = "documents/five-sided-trial.json";
const file = JSON.parse(readFileSync(path, "utf8"));
const doc = file.document as TabletDocument;
const pivot = v3(file.camera.pivot.x, file.camera.pivot.y, file.camera.pivot.z);
const middle_of = (stroke_id: number) => bezier_point(stroke_control_points(stroke_by_id(doc, stroke_id), doc), 0.5);
const candidates = doc.patches
  .filter((p) => p.strokes.length === 4 && resolve_patch_fill(p, doc) !== null)
  .map((p) => ({ p, distance: v3_length(v3_sub(middle_of(p.strokes[0]), pivot)) }))
  .sort((a, b) => a.distance - b.distance);
for (const { p } of candidates.slice(0, 40)) {
  const trial = JSON.parse(JSON.stringify(doc)) as TabletDocument;
  const [side_a, side_b, side_c] = p.strokes;
  const side_far = is_next ? side_b : side_c;
  const bone = vertex_by_id(trial, stroke_by_id(trial, side_a).p0_vertex).bone_id;
  const a = add_vertex(trial, middle_of(side_a), bone);
  pin_vertex_to_stroke(trial, a, side_a);
  const c = add_vertex(trial, middle_of(side_far), bone);
  pin_vertex_to_stroke(trial, c, side_far);
  const line = add_straight_stroke(trial, a, c, patch_layer(p, trial));
  if (is_next) {
    const with_added = divide_with_added_line(trial, trial.patches.find((q) => q.id === p.id)!, line);
    if (with_added === null || "reason" in with_added) continue;
  } else {
    const divide = patch_divided_by_line(trial, line);
    if (divide === null || "reason" in divide || divide.patch.id !== p.id) continue;
  }
  file.document = trial;
  writeFileSync(path, JSON.stringify(file, null, 1));
  console.log(`line ${line} across patch ${p.id}, ends v${a} v${c} at ${JSON.stringify(vertex_position(trial, a))}`);
  process.exit(0);
}
console.log("no patch near the pivot takes such a line");
