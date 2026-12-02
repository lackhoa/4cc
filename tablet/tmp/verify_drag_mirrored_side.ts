// One-off check (plan-tablet-select-mirrored-side, mirrored-side drags): a selection shown
// on the mirrored side is dragged and nudged there, the stored item moving the mirrored way
// so the mirrored picture stays under the pen; the stored side drags exactly as before.
// Usage (from tablet/): npx tsx tmp/verify_drag_mirrored_side.ts
import { ALL_LAYERS, TabletDocument, add_patch, add_stroke, add_vertex, bezier_point, empty_document, smooth_strokes, stroke_by_id, stroke_control_points, stroke_single_handle_point, vertex_position } from "../src/document";
import { EditState, begin_edit_state, camera_of_side, camera_plane_drag, edit_nudge_handle, edit_pen_down, edit_pen_move, nearest_t_on_stroke_screen, screen_of_side } from "../src/edit_mode";
import { drag_surface_pin, pin_vertex_to_surface } from "../src/patch";
import { OrbitCamera, camera_basis, camera_world_to_screen, camera_world_units_per_pixel } from "../src/camera";
import { V2, V3, v3, v3_add, v3_scale, v3_sub } from "../src/math";
import { strict as assert } from "node:assert";

// Oblique on purpose: yaw, pitch and pivot x all non-zero, so a wrong sign in the mirrored
// camera shows. (A camera on the midline looking down -z is its own mirror image.)
const camera: OrbitCamera = { pivot: v3(0.3, 0.2, 0.1), yaw: 0.4, pitch: 0.25, distance: 8 };
const canvas = { clientWidth: 800, clientHeight: 600 } as HTMLCanvasElement;
const screen_through = (through: OrbitCamera, world: V3): V2 => {
  const screen = camera_world_to_screen(through, world, canvas.clientWidth, canvas.clientHeight);
  assert.ok(screen !== null);
  return screen;
};
const screen_of = (world: V3): V2 => screen_through(camera, world);
// The pen-down of these checks grabs points only: with no line selected, a pen on a line's
// body grabs nothing (the move of the selected lines is checked in tmp/move_selected_lines/).
const pen_down_on_points = (
  state: EditState, doc: TabletDocument, through: OrbitCamera, screen: V2, on_canvas: HTMLCanvasElement, is_mirrored_side: boolean,
): boolean => edit_pen_down(state, doc, through, screen, on_canvas, is_mirrored_side, [], new Set(ALL_LAYERS), undefined);
// The projection goes through 32-bit float matrices: "under the pen" is to ~1e-6 pixel.
const SCREEN_TOLERANCE_PIXELS = 1e-4;
const mirrored = (point: V3): V3 => v3(-point.x, point.y, point.z);
const step = (screen: V2, dx: number, dy: number): V2 => ({ x: screen.x + dx, y: screen.y + dy });
const assert_near = (actual: number, expected: number, tolerance: number, what: string): void => {
  assert.ok(Math.abs(actual - expected) <= tolerance, `${what}: ${actual} vs ${expected}`);
};
const assert_screen_near = (actual: V2, expected: V2, tolerance: number, what: string): void => {
  assert_near(actual.x, expected.x, tolerance, `${what} x`);
  assert_near(actual.y, expected.y, tolerance, `${what} y`);
};
const assert_v3_near = (actual: V3, expected: V3, tolerance: number, what: string): void => {
  assert_near(actual.x, expected.x, tolerance, `${what} x`);
  assert_near(actual.y, expected.y, tolerance, `${what} y`);
  assert_near(actual.z, expected.z, tolerance, `${what} z`);
};

// The line a-b with both handles, a one-handle line, a vertex pinned on a-b at t = 0.4,
// and a flat square patch (z = 0) with a vertex pinned on its surface. All off the midline.
function make_doc() {
  const doc = empty_document();
  doc.is_mirrored_across_midline = true;
  const a = add_vertex(doc, v3(0.5, 1.2, 0.1), "skull");
  const b = add_vertex(doc, v3(1.5, 1.0, -0.2), "skull");
  const line = add_stroke(doc, a, b, v3(0.1, 0.3, 0.05), v3(-0.1, 0.2, 0.1), "skin");
  const c = add_vertex(doc, v3(0.6, -0.4, 0.2), "skull");
  const d = add_vertex(doc, v3(1.4, -0.2, 0), "skull");
  const one_handle_line = add_stroke(doc, c, d, v3(0.1, 0.3, 0.05), v3(-0.1, 0.2, 0.1), "skin");
  stroke_by_id(doc, one_handle_line).has_one_handle = true;
  const pinned = add_vertex(doc, bezier_point(stroke_control_points(stroke_by_id(doc, line), doc), 0.4), "skull");
  doc.vertex_pins.push({ vertex: pinned, host_stroke: line, t: 0.4 });
  return { doc, b, line, one_handle_line, pinned };
}

// 0. The mirrored camera: a stored point through it lands where its mirrored picture lands
// through the real camera, flipped left to right; and back.
const mirrored_camera = camera_of_side(camera, true);
for (const point of [v3(0.5, 1.2, 0.1), v3(-1.3, 0.4, 0.7), v3(2.0, -0.8, -1.1)]) {
  const through_mirrored = screen_through(mirrored_camera, point);
  const flipped = screen_of_side(screen_of(mirrored(point)), canvas, true);
  assert_screen_near(through_mirrored, flipped, 1e-9, "mirrored camera projection");
  assert_screen_near(screen_of_side(flipped, canvas, true), screen_of(mirrored(point)), 1e-9, "screen flip is its own inverse");
}
assert.equal(camera_of_side(camera, false), camera);
assert.deepEqual(screen_of_side({ x: 10, y: 20 }, canvas, false), { x: 10, y: 20 });
console.log("ok: a stored point through the mirrored camera = its mirrored picture, flipped left to right");

// 1. Stored side: the same drags as before the change, to the last bit (numbers recorded
// from the code before it, same camera and document).
const before = {
  vertex: v3(1.7839291152127075, 1.2140462217729646, -0.3793824512737858),
  handle_plane_p1: v3(0.6686990735717728, 1.26868611149722, 0.07499675948136186),
  handle_swing_p1: v3(0.6949520998912133, 1.2727986670036098, 0.1952903290434121),
  handle_swing_p2: v3(1.0790971194078725, 1.2001412027515, 0.08578515174746451),
  one_handle: v3(1.3370088635473472, -0.14283252966858706, 0.035633762598047625),
  pin_t: 0.8046875,
  pin_position: v3(1.2759556770324707, 1.1425707340240479, -0.09886105060577394),
  nudge_plane_p2: v3(1.0101723961341091, 1.2402063823568155, -0.017491503444324097),
  nudge_swing_p1: v3(0.926463125161513, 1.4387427632976213, 0.02349301945107423),
  nudge_swing_p2: v3(1.0071060179592828, 1.2542964687039406, -0.027415786971211026),
};
{
  const { doc, b, line } = make_doc();
  const state = begin_edit_state(line);
  assert.equal(pen_down_on_points(state, doc,camera, screen_of(vertex_position(doc, b)), canvas, false), true);
  edit_pen_move(state, doc, camera, step(screen_of(vertex_position(doc, b)), 30, -20), canvas, "plane", false);
  assert.deepEqual(vertex_position(doc, b), before.vertex);
}
for (const handle_mode of ["plane", "swing"] as const) {
  const { doc, line } = make_doc();
  const state = begin_edit_state(line);
  const p1 = stroke_control_points(stroke_by_id(doc, line), doc).p1;
  pen_down_on_points(state, doc,camera, screen_of(p1), canvas, false);
  edit_pen_move(state, doc, camera, step(screen_of(p1), -25, 15), canvas, handle_mode, false);
  const points = stroke_control_points(stroke_by_id(doc, line), doc);
  if (handle_mode === "plane") assert.deepEqual(points.p1, before.handle_plane_p1);
  if (handle_mode === "swing") assert.deepEqual([points.p1, points.p2], [before.handle_swing_p1, before.handle_swing_p2]);
}
{
  const { doc, one_handle_line } = make_doc();
  const state = begin_edit_state(one_handle_line);
  const handle = stroke_single_handle_point(stroke_by_id(doc, one_handle_line), doc);
  pen_down_on_points(state, doc,camera, screen_of(handle), canvas, false);
  edit_pen_move(state, doc, camera, step(screen_of(handle), 20, 25), canvas, "plane", false);
  assert.deepEqual(stroke_single_handle_point(stroke_by_id(doc, one_handle_line), doc), before.one_handle);
}
{
  const { doc, line, pinned } = make_doc();
  const state = begin_edit_state(line);
  const pinned_screen = screen_of(vertex_position(doc, pinned));
  pen_down_on_points(state, doc,camera, pinned_screen, canvas, false);
  edit_pen_move(state, doc, camera, step(pinned_screen, 40, 10), canvas, "plane", false);
  assert.equal(doc.vertex_pins[0].t, before.pin_t);
  assert.deepEqual(vertex_position(doc, pinned), before.pin_position);
}
for (const handle_mode of ["plane", "swing"] as const) {
  const { doc, line } = make_doc();
  const state = begin_edit_state(line);
  edit_nudge_handle(state, doc, camera, canvas, "p2", { x: -4, y: 0 }, 0.05, handle_mode, false);
  const points = stroke_control_points(stroke_by_id(doc, line), doc);
  if (handle_mode === "plane") assert.deepEqual(points.p2, before.nudge_plane_p2);
  if (handle_mode === "swing") assert.deepEqual([points.p1, points.p2], [before.nudge_swing_p1, before.nudge_swing_p2]);
}
console.log("ok: stored-side vertex, handle (plane, swing, one handle), pin drags and handle nudges unchanged");

// 2. Vertex drag on the mirrored side: grabbed on the mirrored picture (not on the stored
// one), and the picture lands under the pen. The pivot is put at the picture so the
// camera-plane drag is 1:1 with the pen there.
{
  const { doc, b, line } = make_doc();
  const at_picture: OrbitCamera = { ...camera, pivot: mirrored(vertex_position(doc, b)) };
  const state = begin_edit_state(line);
  const stored_screen = screen_through(at_picture, vertex_position(doc, b));
  assert.equal(pen_down_on_points(state, doc,at_picture, stored_screen, canvas, true), false, "the stored picture is not grabbed on the mirrored side");
  const picture_screen = screen_through(at_picture, mirrored(vertex_position(doc, b)));
  assert.equal(pen_down_on_points(state, doc,at_picture, picture_screen, canvas, true), true);
  assert.equal(state.dragging, "p3");
  const middle = step(picture_screen, 15, -10);
  const target = step(picture_screen, 30, -20);
  edit_pen_move(state, doc, at_picture, middle, canvas, "plane", true);
  edit_pen_move(state, doc, at_picture, target, canvas, "plane", true);
  assert_screen_near(screen_through(at_picture, mirrored(vertex_position(doc, b))), target, SCREEN_TOLERANCE_PIXELS, "mirrored vertex under the pen");
}
// Off pivot depth too: the picture moves by the real camera's plane drag, mirrored back.
{
  const { doc, b, line } = make_doc();
  const state = begin_edit_state(line);
  const picture_before = mirrored(vertex_position(doc, b));
  const picture_screen = screen_of(picture_before);
  pen_down_on_points(state, doc,camera, picture_screen, canvas, true);
  edit_pen_move(state, doc, camera, step(picture_screen, 30, -20), canvas, "plane", true);
  const expected = v3_add(picture_before, camera_plane_drag(camera, picture_screen, step(picture_screen, 30, -20), canvas));
  assert_v3_near(mirrored(vertex_position(doc, b)), expected, 1e-12, "mirrored vertex moved by the real plane drag");
}
console.log("ok: vertex drag on the mirrored side keeps the mirrored picture under the pen");

// 3. Handle drags on the mirrored side: plane mode (ray ∩ plane, exact under the pen),
// the one-handle line, and swing mode (the picture moves by the real plane drag).
{
  const { doc, line } = make_doc();
  const state = begin_edit_state(line);
  const points_before = stroke_control_points(stroke_by_id(doc, line), doc);
  const picture_screen = screen_of(mirrored(points_before.p1));
  assert.equal(pen_down_on_points(state, doc,camera, picture_screen, canvas, true), true);
  assert.equal(state.dragging, "p1");
  const target = step(picture_screen, -25, 15);
  edit_pen_move(state, doc, camera, target, canvas, "plane", true);
  const points_after = stroke_control_points(stroke_by_id(doc, line), doc);
  assert_screen_near(screen_of(mirrored(points_after.p1)), target, SCREEN_TOLERANCE_PIXELS, "mirrored p1 under the pen");
  assert.deepEqual(points_after.p2, points_before.p2, "plane mode leaves the other handle");
}
{
  const { doc, one_handle_line } = make_doc();
  const state = begin_edit_state(one_handle_line);
  const picture_screen = screen_of(mirrored(stroke_single_handle_point(stroke_by_id(doc, one_handle_line), doc)));
  assert.equal(pen_down_on_points(state, doc,camera, picture_screen, canvas, true), true);
  assert.equal(state.dragging, "p1");
  const target = step(picture_screen, 20, 25);
  edit_pen_move(state, doc, camera, target, canvas, "plane", true);
  const handle_after = stroke_single_handle_point(stroke_by_id(doc, one_handle_line), doc);
  assert_screen_near(screen_of(mirrored(handle_after)), target, SCREEN_TOLERANCE_PIXELS, "mirrored single handle under the pen");
}
{
  const { doc, line } = make_doc();
  const state = begin_edit_state(line);
  const p1_before = stroke_control_points(stroke_by_id(doc, line), doc).p1;
  const picture_screen = screen_of(mirrored(p1_before));
  pen_down_on_points(state, doc,camera, picture_screen, canvas, true);
  edit_pen_move(state, doc, camera, step(picture_screen, -25, 15), canvas, "swing", true);
  const expected = v3_add(mirrored(p1_before), camera_plane_drag(camera, picture_screen, step(picture_screen, -25, 15), canvas));
  assert_v3_near(mirrored(stroke_control_points(stroke_by_id(doc, line), doc).p1), expected, 1e-12, "swing: mirrored p1 moved by the real plane drag");
}
console.log("ok: handle drags (plane, one handle, swing) on the mirrored side follow the pen");

// 4. A pinned vertex slides along its line on the mirrored side: the pen over the mirrored
// line at t = 0.7 puts the pin there.
{
  const { doc, line, pinned } = make_doc();
  const state = begin_edit_state(line);
  const picture_screen = screen_of(mirrored(vertex_position(doc, pinned)));
  assert.equal(pen_down_on_points(state, doc,camera, picture_screen, canvas, true), true);
  assert.equal(state.dragging_pin, pinned);
  const target = screen_of(mirrored(bezier_point(stroke_control_points(stroke_by_id(doc, line), doc), 0.7)));
  edit_pen_move(state, doc, camera, target, canvas, "plane", true);
  assert_near(doc.vertex_pins[0].t, 0.7, 1 / 128, "pin t");
  assert_screen_near(screen_of(mirrored(vertex_position(doc, pinned))), target, 2, "mirrored pin under the pen");
  // The sketchpad's selected-vertex drag of a pinned vertex reads the same way.
  const side_camera = camera_of_side(camera, true);
  const back = screen_of(mirrored(bezier_point(stroke_control_points(stroke_by_id(doc, line), doc), 0.25)));
  assert_near(nearest_t_on_stroke_screen(doc, line, side_camera, screen_of_side(back, canvas, true), canvas).t, 0.25, 1 / 128, "selected pinned vertex t");
}
console.log("ok: pinned vertex slides along its line on the mirrored side");

// 5. A vertex pinned on a surface slides over it on the mirrored side (the call the
// sketchpad's selected-vertex drag and edit_pen_move make).
{
  const doc = empty_document();
  doc.is_mirrored_across_midline = true;
  const corners = [v3(0.5, -1.5, 0), v3(1.5, -1.5, 0), v3(1.5, -0.5, 0), v3(0.5, -0.5, 0)].map((corner) => add_vertex(doc, corner, "skull"));
  const zero = v3(0, 0, 0);
  const square = add_patch(doc, [0, 1, 2, 3].map((i) => add_stroke(doc, corners[i], corners[(i + 1) % 4], zero, zero, "skin")));
  const on_surface = add_vertex(doc, v3(1.0, -1.0, 0), "skull");
  pin_vertex_to_surface(doc, on_surface, doc.patches[square], 0.5, 0.5);
  const target_world = v3(1.2, -0.8, 0);
  const target = screen_of(mirrored(target_world));
  drag_surface_pin(doc, on_surface, camera_of_side(camera, true), screen_of_side(target, canvas, true), canvas);
  assert_v3_near(vertex_position(doc, on_surface), target_world, 0.02, "surface pin");
  assert_screen_near(screen_of(mirrored(vertex_position(doc, on_surface))), target, 1, "mirrored surface pin under the pen");
}
console.log("ok: surface-pinned vertex slides over its surface on the mirrored side");

// 6. Keyboard nudges on the mirrored side: the left arrow moves the mirrored picture left
// on screen; "o" (forward) moves it away along the real camera's forward.
{
  const { doc, line } = make_doc();
  const state = begin_edit_state(line);
  const p2_before = stroke_control_points(stroke_by_id(doc, line), doc).p2;
  const picture_before = screen_of(mirrored(p2_before));
  edit_nudge_handle(state, doc, camera, canvas, "p2", { x: -4, y: 0 }, 0, "plane", true);
  const p2_after = stroke_control_points(stroke_by_id(doc, line), doc).p2;
  assert_screen_near(screen_of(mirrored(p2_after)), step(picture_before, -4, 0), SCREEN_TOLERANCE_PIXELS, "left nudge, plane mode");
}
{
  const { doc, line } = make_doc();
  const state = begin_edit_state(line);
  const p2_before = stroke_control_points(stroke_by_id(doc, line), doc).p2;
  const picture_before = screen_of(mirrored(p2_before));
  edit_nudge_handle(state, doc, camera, canvas, "p2", { x: -4, y: 0 }, 0, "swing", true);
  const picture_after = screen_of(mirrored(stroke_control_points(stroke_by_id(doc, line), doc).p2));
  assert.ok(picture_after.x < picture_before.x - 3, `left nudge, swing mode: ${picture_after.x} vs ${picture_before.x}`);
  assert_near(picture_after.y, picture_before.y, 0.5, "left nudge, swing mode y");
}
{
  const { doc, line } = make_doc();
  const state = begin_edit_state(line);
  const p2_before = stroke_control_points(stroke_by_id(doc, line), doc).p2;
  edit_nudge_handle(state, doc, camera, canvas, "p2", { x: 0, y: 0 }, 0.05, "swing", true);
  const p2_after = stroke_control_points(stroke_by_id(doc, line), doc).p2;
  assert_v3_near(v3_sub(mirrored(p2_after), mirrored(p2_before)), v3_scale(camera_basis(camera).forward, 0.05), 1e-12, "forward nudge");
}
// The selected-vertex nudge (sketchpad nudge_selected_vertex): the step is built on the
// real camera basis and mirrored onto the stored vertex. A left step moves the picture left.
{
  const { doc, b } = make_doc();
  const picture_before = screen_of(mirrored(vertex_position(doc, b)));
  const seen_delta = v3_scale(camera_basis(camera).right, -4 * camera_world_units_per_pixel(camera, canvas.clientHeight));
  const stored_after = v3_add(vertex_position(doc, b), mirrored(seen_delta));
  const picture_after = screen_of(mirrored(stored_after));
  assert.ok(picture_after.x < picture_before.x - 3, `left vertex nudge: ${picture_after.x} vs ${picture_before.x}`);
  assert_near(picture_after.y, picture_before.y, 0.5, "left vertex nudge y");
}
console.log("ok: left nudge moves the mirrored picture left; forward nudge moves it along the real forward");

// 7. Mirror equivalence of whole lines: an edit on the mirrored side of a document gives
// the mirror image of the same edit (same real pen path) on the stored side of the mirror
// image of that document. Covers what moves besides the dragged point: the swung other
// handle, a smooth neighbour, and a straight line's plane (camera-forward fallback).
function make_knot_doc(place: (point: V3) => V3) {
  const doc = empty_document();
  doc.is_mirrored_across_midline = true;
  const a = add_vertex(doc, place(v3(0.5, 1.2, 0.1)), "skull");
  const b = add_vertex(doc, place(v3(1.5, 1.0, -0.2)), "skull");
  const e = add_vertex(doc, place(v3(2.3, 1.3, -0.1)), "skull");
  const line = add_stroke(doc, a, b, place(v3(0.1, 0.3, 0.05)), place(v3(-0.1, 0.2, 0.1)), "skin");
  const neighbour = add_stroke(doc, b, e, place(v3(0.2, -0.1, 0.05)), place(v3(-0.1, -0.2, 0)), "skin");
  smooth_strokes(doc, line, neighbour);
  const f = add_vertex(doc, place(v3(0.7, -0.6, 0.3)), "skull");
  const g = add_vertex(doc, place(v3(1.6, -0.3, -0.1)), "skull");
  const straight = add_stroke(doc, f, g, v3(0, 0, 0), v3(0, 0, 0), "skin");
  return { doc, line, straight };
}
const same_place = (point: V3): V3 => point;
const all_points = (doc: ReturnType<typeof make_knot_doc>["doc"]) => doc.strokes.map((stroke) => stroke_control_points(stroke, doc));
const assert_mirror_images = (mirrored_side_doc: ReturnType<typeof make_knot_doc>["doc"], mirror_doc: ReturnType<typeof make_knot_doc>["doc"], what: string): void => {
  const expected = all_points(mirror_doc);
  all_points(mirrored_side_doc).forEach((points, index) => {
    for (const key of ["p0", "p1", "p2", "p3"] as const) {
      assert_v3_near(mirrored(points[key]), expected[index][key], 1e-6, `${what}: stroke ${index} ${key}`);
    }
  });
};
type EditOnSide = (made: ReturnType<typeof make_knot_doc>, is_mirrored_side: boolean) => void;
const drag_handle_of = (stroke_of: (made: ReturnType<typeof make_knot_doc>) => number, key: "p1" | "p2", handle_mode: "plane" | "swing", dx: number, dy: number): EditOnSide => {
  return (made, is_mirrored_side) => {
    const stroke_id = stroke_of(made);
    const state = begin_edit_state(stroke_id);
    const handle = stroke_control_points(stroke_by_id(made.doc, stroke_id), made.doc)[key];
    const handle_screen = screen_of(is_mirrored_side ? mirrored(handle) : handle);
    assert.equal(pen_down_on_points(state, made.doc, camera, handle_screen, canvas, is_mirrored_side), true);
    assert.equal(state.dragging, key);
    edit_pen_move(state, made.doc, camera, step(handle_screen, dx / 2, dy / 2), canvas, handle_mode, is_mirrored_side);
    edit_pen_move(state, made.doc, camera, step(handle_screen, dx, dy), canvas, handle_mode, is_mirrored_side);
  };
};
const edits: [string, EditOnSide][] = [
  ["swing drag of p1, smooth neighbour", drag_handle_of((made) => made.line, "p1", "swing", -25, 15)],
  ["plane drag of p2 at the smooth knot", drag_handle_of((made) => made.line, "p2", "plane", 20, -30)],
  ["plane drag of a straight line's p1", drag_handle_of((made) => made.straight, "p1", "plane", 15, 20)],
  ["swing drag of a straight line's p2", drag_handle_of((made) => made.straight, "p2", "swing", -20, -10)],
  ["swing nudge of p2", (made, is_mirrored_side) => {
    edit_nudge_handle(begin_edit_state(made.line), made.doc, camera, canvas, "p2", { x: -4, y: 4 }, 0.05, "swing", is_mirrored_side);
  }],
  ["plane nudge of p2, forward too", (made, is_mirrored_side) => {
    edit_nudge_handle(begin_edit_state(made.line), made.doc, camera, canvas, "p2", { x: 4, y: 0 }, 0.05, "plane", is_mirrored_side);
  }],
  ["plane nudge of a straight line's p1", (made, is_mirrored_side) => {
    edit_nudge_handle(begin_edit_state(made.straight), made.doc, camera, canvas, "p1", { x: -4, y: 0 }, 0.05, "plane", is_mirrored_side);
  }],
];
for (const [what, edit] of edits) {
  const original = make_knot_doc(same_place);
  const mirror_image = make_knot_doc(mirrored);
  edit(original, true);
  edit(mirror_image, false);
  assert_mirror_images(original.doc, mirror_image.doc, what);
  const untouched = make_knot_doc(same_place);
  assert.notDeepEqual(all_points(original.doc), all_points(untouched.doc), `${what} moved something`);
}
console.log("ok: mirrored-side edits are the mirror images of stored-side edits (swing, smooth knot, straight line, nudges)");
