// Checks of the body matching page's model pane math, without a browser:
// dragged_model_point_position (pages/fit-body-to-figure-drawing/model_point_drag.ts) and
// triangles_hide_points (src/triangles_hide_points.ts). Prints one "ok"/"FAIL" line per
// check; exits 1 on a failure.
// Usage (from tablet/):
//   npx --no-install tsx tmp/check_model_point_drag.ts
import { OrbitCamera, camera_distance_for_world_units_per_pixel, camera_drawn_view_projection } from "../src/camera";
import { Mat4, V3, v3 } from "../src/math";
import { triangles_hide_points } from "../src/triangles_hide_points";
import { dragged_model_point_position } from "../pages/fit-body-to-figure-drawing/model_point_drag";

let failures = 0;
function check(is_true: boolean, message: string): void {
  console.log(`${is_true ? "ok  " : "FAIL"} ${message}`);
  if (!is_true) failures += 1;
}

// The pane's straight views, as its Front and Side buttons set them: 1.9 m over the pane's height.
const PANE_WIDTH = 270;
const PANE_HEIGHT = 600;
const FITTED_CENTRE = v3(0, -0.72, 0.11);
function straight_view(yaw: number): OrbitCamera {
  return { pivot: FITTED_CENTRE, yaw, pitch: 0, distance: camera_distance_for_world_units_per_pixel(1.9, 1), is_orthographic: true };
}
const UNITS_PER_PIXEL = 1.9 / PANE_HEIGHT;

// CSS pixels of a world point in the pane, through the matrix the pane draws with.
function pane_pixel_of(m: Mat4, p: V3): { x: number; y: number } {
  const clip_w = m[3] * p.x + m[7] * p.y + m[11] * p.z + m[15];
  const clip_x = (m[0] * p.x + m[4] * p.y + m[8] * p.z + m[12]) / clip_w;
  const clip_y = (m[1] * p.x + m[5] * p.y + m[9] * p.z + m[13]) / clip_w;
  return { x: (clip_x * 0.5 + 0.5) * PANE_WIDTH, y: (0.5 - clip_y * 0.5) * PANE_HEIGHT };
}
function close(a: number, b: number, tolerance: number): boolean {
  return Math.abs(a - b) <= tolerance;
}

const knee = v3(0.09, -0.95, 0.13);

// 1. Front view: a drag changes x and y only; z is exactly as it was.
{
  const camera = straight_view(0);
  const moved = dragged_model_point_position({ position_at_press: knee, pointer_at_press: { x: 150, y: 400 }, is_on_midline: false }, { x: 162, y: 391 }, camera, PANE_HEIGHT);
  check(moved.z === knee.z, `front drag keeps z exactly: ${knee.z} -> ${moved.z}`);
  check(close(moved.x - knee.x, 12 * UNITS_PER_PIXEL, 1e-12), `front drag 12 px right moves x by 12 pixels' worth: ${moved.x - knee.x} (expected ${12 * UNITS_PER_PIXEL})`);
  check(close(moved.y - knee.y, 9 * UNITS_PER_PIXEL, 1e-12), `front drag 9 px up moves y by 9 pixels' worth: ${moved.y - knee.y}`);
}

// 2. Side view (from the figure's left, screen right = -z): a drag changes z and y only.
{
  const camera = straight_view(Math.PI / 2);
  const moved = dragged_model_point_position({ position_at_press: knee, pointer_at_press: { x: 150, y: 400 }, is_on_midline: false }, { x: 160, y: 404 }, camera, PANE_HEIGHT);
  check(moved.x === knee.x, `side drag keeps x exactly: ${knee.x} -> ${moved.x}`);
  check(close(moved.z - knee.z, -10 * UNITS_PER_PIXEL, 1e-12), `side drag 10 px right moves z back by 10 pixels' worth: ${moved.z - knee.z}`);
  check(close(moved.y - knee.y, -4 * UNITS_PER_PIXEL, 1e-12), `side drag 4 px down moves y down by 4 pixels' worth: ${moved.y - knee.y}`);
}

// 3. A turned view: the point stays under the pointer (it moves in the screen plane) and keeps
// its depth along the line of sight.
{
  const camera: OrbitCamera = { ...straight_view(0.7), pitch: 0.4 };
  const m = camera_drawn_view_projection(camera, PANE_WIDTH / PANE_HEIGHT);
  const pointer_at_press = pane_pixel_of(m, knee);
  const pointer_now = { x: pointer_at_press.x + 17, y: pointer_at_press.y - 23 };
  const moved = dragged_model_point_position({ position_at_press: knee, pointer_at_press, is_on_midline: false }, pointer_now, camera, PANE_HEIGHT);
  const moved_pixel = pane_pixel_of(m, moved);
  // NOTE: the matrix is a Float32Array (about 7 digits), so "under the pointer" is to 1e-4 px.
  check(close(moved_pixel.x, pointer_now.x, 1e-4) && close(moved_pixel.y, pointer_now.y, 1e-4), `turned view: the moved point is under the pointer: (${moved_pixel.x}, ${moved_pixel.y}) vs (${pointer_now.x}, ${pointer_now.y})`);
  const depth_before = m[2] * knee.x + m[6] * knee.y + m[10] * knee.z + m[14];
  const depth_after = m[2] * moved.x + m[6] * moved.y + m[10] * moved.z + m[14];
  check(close(depth_before, depth_after, 1e-6), `turned view: the point keeps its depth: ${depth_before} -> ${depth_after}`);
}

// 4. The midline and the pair clamps.
{
  const camera = straight_view(0);
  const navel = v3(0, -0.62, 0.15);
  const moved_navel = dragged_model_point_position({ position_at_press: navel, pointer_at_press: { x: 135, y: 300 }, is_on_midline: true }, { x: 160, y: 296 }, camera, PANE_HEIGHT);
  check(moved_navel.x === 0, `a midline point dragged sideways keeps x = 0: ${moved_navel.x}`);
  check(close(moved_navel.y - navel.y, 4 * UNITS_PER_PIXEL, 1e-12), `a midline point still moves up and down: y ${navel.y} -> ${moved_navel.y}`);
  const moved_knee = dragged_model_point_position({ position_at_press: knee, pointer_at_press: { x: 160, y: 400 }, is_on_midline: false }, { x: 60, y: 400 }, camera, PANE_HEIGHT);
  check(moved_knee.x === 0, `a paired point dragged past the midline stops at x = 0: ${moved_knee.x}`);
}

// 5. triangles_hide_points: a square in front of one point hides it from the front camera,
// not from the back one; a point on the square, or beside it, is not hidden.
{
  const square_z = 0.3;
  const a = v3(-0.1, -0.8, square_z), b = v3(0.1, -0.8, square_z), c = v3(0.1, -0.6, square_z), d = v3(-0.1, -0.6, square_z);
  const corners = [a, b, c, a, c, d];
  const behind = v3(0.02, -0.7, 0.1);
  const on_square = v3(-0.03, -0.72, square_z);
  const beside = v3(0.3, -0.7, 0.1);
  const points = [behind, on_square, beside];
  const front = straight_view(0);
  const from_front = triangles_hide_points(corners, points, front, camera_drawn_view_projection(front, PANE_WIDTH / PANE_HEIGHT), 0.01);
  check(JSON.stringify(from_front) === JSON.stringify([true, false, false]), `from the front, hidden flags (behind, on the square, beside): ${JSON.stringify(from_front)}`);
  const back = straight_view(Math.PI);
  const from_back = triangles_hide_points(corners, points, back, camera_drawn_view_projection(back, PANE_WIDTH / PANE_HEIGHT), 0.01);
  check(JSON.stringify(from_back) === JSON.stringify([false, false, false]), `from the back, hidden flags: ${JSON.stringify(from_back)}`);
  const perspective: OrbitCamera = { pivot: v3(0, -0.7, 0), yaw: 0, pitch: 0, distance: 1.5 };
  const from_perspective = triangles_hide_points(corners, points, perspective, camera_drawn_view_projection(perspective, PANE_WIDTH / PANE_HEIGHT), 0.01);
  check(JSON.stringify(from_perspective) === JSON.stringify([true, false, false]), `perspective camera in front, hidden flags: ${JSON.stringify(from_perspective)}`);
}

console.log(failures === 0 ? "all checks passed" : `${failures} check(s) failed`);
if (failures > 0) process.exit(1);
