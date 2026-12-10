// Which of a few points a big triangle list hides from a camera: some triangle lies on the
// way from the point toward the camera, further from the point than `tolerance` (a point ON
// a surface is not hidden by it). For a mesh too big to cast every point against every
// triangle each frame (the man's bones, about 110k triangles): a triangle can only hide a
// point whose picture falls inside the triangle's picture, so each triangle is projected
// once and only the points inside its screen bounding box are cast against it.
import { OrbitCamera, camera_direction_toward_eye } from "./camera";
import { Mat4, V3 } from "./math";
import { ray_triangle_distance } from "./reference_skull_view";

// `corner_positions`: three per triangle. `view_projection`: the matrix the camera is drawn
// with (camera_drawn_view_projection). Returns one flag per point, true = hidden.
export function triangles_hide_points(corner_positions: readonly V3[], points: readonly V3[], camera: OrbitCamera, view_projection: Mat4, tolerance: number): boolean[] {
  const m = view_projection;
  const is_hidden = points.map(() => false);
  if (points.length === 0) return is_hidden;
  // NOTE: normalized device coordinates. A corner behind a perspective eye (clip w <= 0)
  // has no meaningful picture; its triangle is then cast against every point.
  const point_screen_x = new Float64Array(points.length);
  const point_screen_y = new Float64Array(points.length);
  points.forEach((p, index) => {
    const clip_w = m[3] * p.x + m[7] * p.y + m[11] * p.z + m[15];
    point_screen_x[index] = (m[0] * p.x + m[4] * p.y + m[8] * p.z + m[12]) / clip_w;
    point_screen_y[index] = (m[1] * p.x + m[5] * p.y + m[9] * p.z + m[13]) / clip_w;
  });
  const rays = points.map((p) => camera_direction_toward_eye(camera, p));
  for (let corner = 0; corner < corner_positions.length; corner += 3) {
    let min_x = Infinity, max_x = -Infinity, min_y = Infinity, max_y = -Infinity;
    for (let k = 0; k < 3; k++) {
      const c = corner_positions[corner + k];
      const clip_w = m[3] * c.x + m[7] * c.y + m[11] * c.z + m[15];
      if (clip_w <= 0) {
        min_x = -Infinity; max_x = Infinity; min_y = -Infinity; max_y = Infinity;
        break;
      }
      const x = (m[0] * c.x + m[4] * c.y + m[8] * c.z + m[12]) / clip_w;
      const y = (m[1] * c.x + m[5] * c.y + m[9] * c.z + m[13]) / clip_w;
      if (x < min_x) min_x = x;
      if (x > max_x) max_x = x;
      if (y < min_y) min_y = y;
      if (y > max_y) max_y = y;
    }
    for (let index = 0; index < points.length; index++) {
      if (is_hidden[index]) continue;
      const x = point_screen_x[index];
      const y = point_screen_y[index];
      if (x < min_x || x > max_x || y < min_y || y > max_y) continue;
      const t = ray_triangle_distance(points[index], rays[index].direction, corner_positions[corner], corner_positions[corner + 1], corner_positions[corner + 2]);
      if (t !== null && t > tolerance && t < rays[index].distance) is_hidden[index] = true;
    }
  }
  return is_hidden;
}
