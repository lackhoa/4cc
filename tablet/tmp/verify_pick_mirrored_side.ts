// One-off check (plan-tablet-select-mirrored-side step 2): in a document mirrored across
// the midline the vertex, line and patch picks also hit the mirrored pictures and say so;
// midline and one-sided items have none; on a tie the stored side wins; a document that is
// not mirrored picks as before.
// Usage (from tablet/): npx tsx tmp/verify_pick_mirrored_side.ts
import { ALL_LAYERS, Layer, add_patch, add_stroke, add_vertex, empty_document, stroke_by_id, vertex_by_id } from "../src/document";
import { mirrored_vertex_positions, pick_stroke, pick_vertex } from "../src/edit_mode";
import { mirrored_surface_grid, patch_surface_grid, pick_patch } from "../src/patch";
import { OrbitCamera, camera_world_to_screen } from "../src/camera";
import { V2, V3, v3 } from "../src/math";
import { strict as assert } from "node:assert";

// Looking down -z at the origin: the z = 0 plane faces the camera, the mirror flips screen x.
const camera: OrbitCamera = { pivot: v3(0, 0, 0), yaw: 0, pitch: 0, distance: 8 };
const canvas = { clientWidth: 800, clientHeight: 600 } as HTMLCanvasElement;
const layers: ReadonlySet<Layer> = new Set(ALL_LAYERS);
const zero = v3(0, 0, 0);
const screen_of = (world: V3): V2 => {
  const screen = camera_world_to_screen(camera, world, canvas.clientWidth, canvas.clientHeight);
  assert.ok(screen !== null);
  return screen;
};
const mirrored = (point: V3): V3 => v3(-point.x, point.y, point.z);

// A line from (0.5, 1.2) to (1.5, 1.2), and a square patch below it, all off the midline.
const doc = empty_document();
doc.is_mirrored_across_midline = true;
const line_start = add_vertex(doc, v3(0.5, 1.2, 0), "skull");
const line_end = add_vertex(doc, v3(1.5, 1.2, 0), "skull");
const line = add_stroke(doc, line_start, line_end, zero, zero, "skin");
const line_middle = v3(1.0, 1.2, 0);
const corner_a = add_vertex(doc, v3(0.5, -0.5, 0), "skull");
const corner_b = add_vertex(doc, v3(1.5, -0.5, 0), "skull");
const corner_c = add_vertex(doc, v3(1.5, 0.5, 0), "skull");
const corner_d = add_vertex(doc, v3(0.5, 0.5, 0), "skull");
const square_strokes = [
  add_stroke(doc, corner_a, corner_b, zero, zero, "skin"),
  add_stroke(doc, corner_b, corner_c, zero, zero, "skin"),
  add_stroke(doc, corner_c, corner_d, zero, zero, "skin"),
  add_stroke(doc, corner_d, corner_a, zero, zero, "skin"),
];
add_patch(doc, square_strokes);
const patch_inside = v3(1.0, 0.0, 0);
assert.ok(Math.abs(screen_of(line_middle).x - screen_of(mirrored(line_middle)).x) > 50, "the two sides are far apart on screen");

// Vertices: stored and mirrored; the mirrored position is the stroke's mirrored end.
let positions = mirrored_vertex_positions(doc);
assert.deepEqual(positions.get(line_start), v3(-0.5, 1.2, 0));
assert.deepEqual(pick_vertex(doc, camera, screen_of(v3(0.5, 1.2, 0)), canvas, layers, positions), { vertex: line_start, is_mirrored_side: false });
assert.deepEqual(pick_vertex(doc, camera, screen_of(v3(-0.5, 1.2, 0)), canvas, layers, positions), { vertex: line_start, is_mirrored_side: true });
assert.equal(pick_vertex(doc, camera, screen_of(v3(-0.5, 1.2, 0)), canvas, layers, null), null);
// The visibility filter is told the side of the candidate.
const asked_sides: boolean[] = [];
pick_vertex(doc, camera, screen_of(v3(-0.5, 1.2, 0)), canvas, layers, positions, (_world, _id, is_mirrored_side) => {
  asked_sides.push(is_mirrored_side);
  return true;
});
assert.deepEqual(asked_sides, [true]);
console.log("ok: vertex picked on each side, only with the mirrored positions");

// Lines: stored and mirrored; the mirrored test can be turned off.
assert.deepEqual(pick_stroke(doc, camera, screen_of(line_middle), canvas, layers, true), { stroke_id: line, is_mirrored_side: false });
assert.deepEqual(pick_stroke(doc, camera, screen_of(mirrored(line_middle)), canvas, layers, true), { stroke_id: line, is_mirrored_side: true });
assert.equal(pick_stroke(doc, camera, screen_of(mirrored(line_middle)), canvas, layers, false), null);
console.log("ok: line picked on each side, only when the mirrored side is tested");

// Patches: stored and mirrored; no mirrored grids = stored side only.
const grid_of_patch = (patch: Parameters<typeof patch_surface_grid>[0]) => patch_surface_grid(patch, doc);
const mirrored_grid_of_patch = (patch: Parameters<typeof patch_surface_grid>[0]) => {
  const grid = patch_surface_grid(patch, doc);
  if (grid === null) return null;
  return mirrored_surface_grid(grid);
};
assert.deepEqual(pick_patch(doc, camera, screen_of(patch_inside), canvas, layers, grid_of_patch, mirrored_grid_of_patch), { patch: 0, is_mirrored_side: false });
assert.deepEqual(pick_patch(doc, camera, screen_of(mirrored(patch_inside)), canvas, layers, grid_of_patch, mirrored_grid_of_patch), { patch: 0, is_mirrored_side: true });
assert.equal(pick_patch(doc, camera, screen_of(mirrored(patch_inside)), canvas, layers, grid_of_patch, null), null);
console.log("ok: patch picked on each side, only with the mirrored grids");

// One-sided line and patch: no mirrored picture.
stroke_by_id(doc, line).is_one_sided = true;
doc.patches[0].is_one_sided = true;
positions = mirrored_vertex_positions(doc);
assert.equal(positions.has(line_start), false, "an end of one-sided lines only has no mirrored position");
assert.equal(pick_stroke(doc, camera, screen_of(mirrored(line_middle)), canvas, layers, true), null);
assert.equal(pick_patch(doc, camera, screen_of(mirrored(patch_inside)), canvas, layers, grid_of_patch, mirrored_grid_of_patch), null);
stroke_by_id(doc, line).is_one_sided = undefined;
doc.patches[0].is_one_sided = undefined;
console.log("ok: one-sided line and patch are picked on the stored side only");

// Midline line: no mirrored picture, and its ends have no mirrored position.
stroke_by_id(doc, line).midline = true;
positions = mirrored_vertex_positions(doc);
assert.equal(positions.has(line_start), false);
assert.equal(positions.has(line_end), false);
assert.equal(pick_stroke(doc, camera, screen_of(mirrored(line_middle)), canvas, layers, true), null);
stroke_by_id(doc, line).midline = undefined;
// A vertex flagged midline has none either, even at the end of a mirrored line.
vertex_by_id(doc, corner_a).midline = true;
assert.equal(mirrored_vertex_positions(doc).has(corner_a), false);
assert.equal(mirrored_vertex_positions(doc).has(corner_b), true);
vertex_by_id(doc, corner_a).midline = undefined;
console.log("ok: midline line and midline vertex have no mirrored picture");

// Ties: a vertex at x = 0 that is not flagged midline is its own mirror image, and so is
// a line across the midline at its middle. The stored side wins.
const tie_doc = empty_document();
tie_doc.is_mirrored_across_midline = true;
const tie_centre = add_vertex(tie_doc, v3(0, 2.0, 0), "skull");
const tie_right = add_vertex(tie_doc, v3(0.6, 2.0, 0), "skull");
add_stroke(tie_doc, tie_centre, tie_right, zero, zero, "skin");
const tie_positions = mirrored_vertex_positions(tie_doc);
assert.equal(tie_positions.has(tie_centre), true);
assert.deepEqual(pick_vertex(tie_doc, camera, screen_of(v3(0, 2.0, 0)), canvas, layers, tie_positions), { vertex: tie_centre, is_mirrored_side: false });
const across_doc = empty_document();
across_doc.is_mirrored_across_midline = true;
const across_left = add_vertex(across_doc, v3(-0.6, 2.0, 0), "skull");
const across_right = add_vertex(across_doc, v3(0.6, 2.0, 0), "skull");
const across_line = add_stroke(across_doc, across_left, across_right, zero, zero, "skin");
assert.deepEqual(pick_stroke(across_doc, camera, screen_of(v3(0, 2.0, 0)), canvas, layers, true), { stroke_id: across_line, is_mirrored_side: false });
console.log("ok: on a tie the stored side wins");

// A document that is not mirrored: no mirrored positions, no mirrored line or patch.
doc.is_mirrored_across_midline = false;
assert.equal(mirrored_vertex_positions(doc).size, 0);
assert.equal(pick_stroke(doc, camera, screen_of(mirrored(line_middle)), canvas, layers, true), null);
assert.equal(pick_patch(doc, camera, screen_of(mirrored(patch_inside)), canvas, layers, grid_of_patch, mirrored_grid_of_patch), null);
assert.deepEqual(pick_stroke(doc, camera, screen_of(line_middle), canvas, layers, true), { stroke_id: line, is_mirrored_side: false });
console.log("ok: a document that is not mirrored picks the stored side only");
