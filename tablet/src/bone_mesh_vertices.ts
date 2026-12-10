// The man's bones as translucent-mesh vertices (render.ts FLOATS_PER_TRANSLUCENT_VERTEX per
// corner), lit by one fixed light, and the screen point of a world point through a camera's
// view-projection matrix. Shared by try-body-fit (the warped bones) and the model pane of
// fit-body-to-figure-drawing (the unwarped bones).
import { Mat4, V2, V3, v3, v3_cross, v3_dot, v3_normalize, v3_sub } from "./math";
import { FLOATS_PER_TRANSLUCENT_VERTEX } from "./render";

const LIGHT_DIRECTION = v3_normalize(v3(0.35, 0.5, 0.8));

// Triangles lit by a fixed light (both faces lit alike), FLOATS_PER_TRANSLUCENT_VERTEX per corner.
export function lit_triangle_vertices(corner_positions: readonly V3[], color: V3, alpha: number, out: Float32Array, start_float: number): number {
  let at = start_float;
  for (let corner = 0; corner < corner_positions.length; corner += 3) {
    const a = corner_positions[corner];
    const b = corner_positions[corner + 1];
    const c = corner_positions[corner + 2];
    const normal = v3_normalize(v3_cross(v3_sub(b, a), v3_sub(c, a)));
    const brightness = 0.3 + 0.7 * Math.abs(v3_dot(normal, LIGHT_DIRECTION));
    for (const p of [a, b, c]) {
      out[at++] = p.x; out[at++] = p.y; out[at++] = p.z;
      out[at++] = color.x * brightness; out[at++] = color.y * brightness; out[at++] = color.z * brightness; out[at++] = alpha;
    }
  }
  return at;
}

// Several triangle lists (corner positions, three per triangle) in one vertex array.
export function mesh_vertices_of(bone_sets: readonly (readonly V3[])[], color: V3, alpha: number): Float32Array {
  const corner_count = bone_sets.reduce((sum, corners) => sum + corners.length, 0);
  const out = new Float32Array(corner_count * FLOATS_PER_TRANSLUCENT_VERTEX);
  let at = 0;
  for (const corners of bone_sets) at = lit_triangle_vertices(corners, color, alpha, out, at);
  return out;
}

// The CSS pixel of a world point on a canvas `width` x `height`, through the column-major
// view-projection matrix the meshes are drawn with.
export function screen_pixel_of_world(view_projection: Mat4, width: number, height: number, p: V3): V2 {
  const m = view_projection;
  const clip_x = m[0] * p.x + m[4] * p.y + m[8] * p.z + m[12];
  const clip_y = m[1] * p.x + m[5] * p.y + m[9] * p.z + m[13];
  const clip_w = m[3] * p.x + m[7] * p.y + m[11] * p.z + m[15];
  return { x: (clip_x / clip_w * 0.5 + 0.5) * width, y: (0.5 - clip_y / clip_w * 0.5) * height };
}
