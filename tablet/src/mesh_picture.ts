// A mesh drawn on a plain 2D canvas as seen along a SideView (outline_of_mesh.ts): the triangles
// facing the eye, flat shaded, far to near. Moved here unchanged from test_outline_curves_page.ts
// (2026-12-07) so the page test-first-block-on-mesh draws its mesh the same way.
import { V2, v3_add, v3_cross, v3_dot, v3_normalize, v3_scale, v3_sub } from "./math";
import { MeshTriangles, SideView, picture_point_mm } from "./outline_of_mesh";

// One triangle of the mesh as drawn: its corners in picture mm and its grey (0..255).
// `depth`: its centroid along the view direction, in the mesh's units (larger = further from the
// eye), so a page can sort other things in among the triangles (test-first-block-on-mesh).
export type MeshPictureTriangle = { corners_mm: V2[]; grey: number; depth: number };

// The triangles of `mesh` that face the eye of `view`, flat shaded, far to near.
// NOTE: facing the eye = running counterclockwise in the picture (x right, y up). That holds
// because the body skeleton's triangles run counterclockwise seen from outside, so
// cross(b - a, c - a) points out: checked 2026-12-06 on the test mesh, closed (every edge used
// by two triangles) with a positive signed volume of 2847 mm³; the turn
// into the skull frame is a rotation and the scale to world units positive, so the loader
// keeps the winding. A projected triangle's signed area is its normal along x × y = -view
// direction, which points at the eye.
export function mesh_picture_triangles(mesh: MeshTriangles, view: SideView, millimetres_per_mesh_unit: number): MeshPictureTriangle[] {
  // A light a little above and to the right of the eye, so faces turned to it read lighter.
  const toward_light = v3_normalize(v3_add(v3_scale(view.view_direction, -1), v3_add(v3_scale(view.picture_x, 0.35), v3_scale(view.picture_y, 0.5))));
  const triangles_with_depth: { triangle: MeshPictureTriangle; depth: number }[] = [];
  for (let corner = 0; corner < mesh.triangle_indices.length; corner += 3) {
    const corners = [0, 1, 2].map((k) => mesh.positions[mesh.triangle_indices[corner + k]]);
    const corners_mm = corners.map((position) => picture_point_mm(view, position, millimetres_per_mesh_unit));
    const [a, b, c] = corners_mm;
    const twice_picture_area = (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
    const is_facing_eye = twice_picture_area > 0;
    if (!is_facing_eye) continue;
    const normal = v3_normalize(v3_cross(v3_sub(corners[1], corners[0]), v3_sub(corners[2], corners[0])));
    // Ambient 0.35, the rest from the light; greys from 40 to 130, below the outline's brightness.
    const brightness = 0.35 + 0.65 * Math.max(0, v3_dot(normal, toward_light));
    const grey = Math.round(40 + 90 * brightness);
    const centre = v3_scale(v3_add(corners[0], v3_add(corners[1], corners[2])), 1 / 3);
    const depth = v3_dot(centre, view.view_direction);
    triangles_with_depth.push({ triangle: { corners_mm, grey, depth }, depth });
  }
  triangles_with_depth.sort((first, second) => second.depth - first.depth);
  return triangles_with_depth.map((entry) => entry.triangle);
}

// `triangles` (far to near, as mesh_picture_triangles gives them) filled in their grey, then
// their edges in `edge_color`; `canvas_point` takes a point in picture mm to the canvas.
export function draw_mesh_picture_triangles(
  context: CanvasRenderingContext2D,
  triangles: MeshPictureTriangle[],
  canvas_point: (point_mm: V2) => V2,
  edge_color: string,
): void {
  for (const triangle of triangles) {
    const [a, b, c] = triangle.corners_mm.map(canvas_point);
    context.beginPath();
    context.moveTo(a.x, a.y);
    context.lineTo(b.x, b.y);
    context.lineTo(c.x, c.y);
    context.closePath();
    const color = `rgb(${triangle.grey}, ${triangle.grey}, ${triangle.grey})`;
    context.fillStyle = color;
    context.fill();
    // In its own colour, so the background does not show through the seams between triangles.
    context.strokeStyle = color;
    context.lineWidth = 0.75;
    context.stroke();
  }
  // The edges, thin and faint, over all fills. An edge of a front triangle that a nearer one
  // covers would show through; on the test mesh, seen broadside, that is rare.
  context.beginPath();
  for (const triangle of triangles) {
    const [a, b, c] = triangle.corners_mm.map(canvas_point);
    context.moveTo(a.x, a.y);
    context.lineTo(b.x, b.y);
    context.lineTo(c.x, c.y);
    context.closePath();
  }
  context.strokeStyle = edge_color;
  context.lineWidth = 0.5;
  context.stroke();
}
