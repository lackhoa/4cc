// Where a drag puts a model point in the model pane (model_points_pane.ts): the point moves
// in the screen plane, through its own depth, by as much world as the pointer moved on the
// screen; a point on the midline keeps x = 0, a paired point stays at x >= 0 (its mirror
// image is the other side). The pane's camera is orthographic, so a pixel is the same world
// length at every depth and the move under the pointer is exact.
import { OrbitCamera, camera_basis, camera_world_units_per_pixel } from "../../src/camera";
import { V2, V3, v3, v3_add, v3_scale } from "../../src/math";

export type ModelPointDrag = {
  position_at_press: V3;
  pointer_at_press: V2; // CSS pixels in the pane
  is_on_midline: boolean;
};

export function dragged_model_point_position(drag: ModelPointDrag, pointer_now: V2, camera: OrbitCamera, pane_height_pixels: number): V3 {
  const units_per_pixel = camera_world_units_per_pixel(camera, pane_height_pixels);
  const basis = camera_basis(camera);
  const offset = v3_add(
    v3_scale(basis.right, (pointer_now.x - drag.pointer_at_press.x) * units_per_pixel),
    v3_scale(basis.up, -(pointer_now.y - drag.pointer_at_press.y) * units_per_pixel),
  );
  // NOTE: the camera's axes come from sines and cosines, so the side view's right axis
  // (yaw pi/2) has an x of about 6e-17, not 0. A component that small next to the move is
  // that rounding, not a move: zeroed, the coordinate the view does not show stays exactly
  // as it was.
  const negligible = 1e-12 * Math.hypot(offset.x, offset.y, offset.z);
  const without_rounding = v3(
    Math.abs(offset.x) < negligible ? 0 : offset.x,
    Math.abs(offset.y) < negligible ? 0 : offset.y,
    Math.abs(offset.z) < negligible ? 0 : offset.z,
  );
  const moved = v3_add(drag.position_at_press, without_rounding);
  let x = Math.max(0, moved.x);
  if (drag.is_on_midline) x = 0;
  return v3(x, moved.y, moved.z);
}
