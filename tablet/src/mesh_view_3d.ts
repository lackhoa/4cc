// The 3D view of one bone on a plain 2D canvas, shared by the pages test-first-block-on-mesh and
// test-sections-on-mesh: the bone's mesh from the body skeleton, its triangles as picture items
// sorted in among other things (painter's algorithm, no depth buffer), and turning the view by a
// drag. Moved here from test_first_block_on_mesh_page.ts (2026-12-08) when the sections page
// needed the same view; the first-block page draws exactly as before.
import { load_body_skeleton_obj_world } from "./drawing_page_meshes";
import { MOUSE_BUTTON_LEFT } from "./gestures";
import { V2 } from "./math";
import { MeshPictureTriangle } from "./mesh_picture";
import { MeshTriangles } from "./outline_of_mesh";

export const MESH_EDGE_COLOR = "rgba(230, 230, 239, 0.22)";

// One object of the body skeleton as a mesh in world units, or a text saying why there is none.
// As test_shape_mesh on test-outline-curves: the whole skeleton's positions with the object's
// triangles only.
export async function body_skeleton_object_mesh(page_name: string, object_name: string): Promise<MeshTriangles | string> {
  const obj_world = await load_body_skeleton_obj_world(page_name);
  if (obj_world === null) return "the body skeleton did not load (see the console)";
  const triangle_indices: number[] = [];
  obj_world.triangle_object_names.forEach((triangle_object_name, triangle) => {
    if (triangle_object_name !== object_name) return;
    triangle_indices.push(obj_world.triangle_indices[3 * triangle], obj_world.triangle_indices[3 * triangle + 1], obj_world.triangle_indices[3 * triangle + 2]);
  });
  if (triangle_indices.length === 0) return `the body skeleton has no object named "${object_name}"`;
  return { positions: obj_world.positions, triangle_indices };
}

// One thing to draw in the painter's order: `depth` along the view direction in world units
// (larger = further, as MeshPictureTriangle's depth), drawn far to near.
export type PictureItem = { depth: number; draw_item: (context: CanvasRenderingContext2D) => void };

// A mesh triangle as draw_mesh_picture_triangles (mesh_picture.ts) draws it, but one at a time so
// the block can go in between: fill, a stroke in its own colour over the seams, its faint edges.
export function mesh_triangle_item(triangle: MeshPictureTriangle, canvas_point: (point_mm: V2) => V2): PictureItem {
  return {
    depth: triangle.depth,
    draw_item: (context) => {
      const [a, b, c] = triangle.corners_mm.map(canvas_point);
      context.beginPath();
      context.moveTo(a.x, a.y);
      context.lineTo(b.x, b.y);
      context.lineTo(c.x, c.y);
      context.closePath();
      const color = `rgb(${triangle.grey}, ${triangle.grey}, ${triangle.grey})`;
      context.fillStyle = color;
      context.fill();
      context.strokeStyle = color;
      context.lineWidth = 0.75;
      context.stroke();
      context.strokeStyle = MESH_EDGE_COLOR;
      context.lineWidth = 0.5;
      context.stroke();
    },
  };
}

// Turning by dragging on the canvas, as on test-outline-curves: a trackball (each turn about
// the picture's own axes), half a turn per canvas width. `can_turn`: false while nothing is
// shown yet; `turn` gets the turn across and up/down in radians. Only the left button turns
// (the right one pans: attach_right_drag_pan, gestures.ts).
export function turn_view_by_drag(canvas: HTMLCanvasElement, can_turn: () => boolean, turn: (across_radians: number, up_down_radians: number) => void): void {
  let drag_last: V2 | null = null;
  canvas.addEventListener("pointerdown", (event) => {
    if (event.button !== MOUSE_BUTTON_LEFT || !can_turn()) return;
    canvas.setPointerCapture(event.pointerId);
    drag_last = { x: event.clientX, y: event.clientY };
  });
  canvas.addEventListener("pointermove", (event) => {
    if (drag_last === null) return;
    const across = event.clientX - drag_last.x, up_down = event.clientY - drag_last.y;
    if (across === 0 && up_down === 0) return;
    drag_last = { x: event.clientX, y: event.clientY };
    const radians_per_pixel = Math.PI / Math.max(1, canvas.clientWidth);
    turn(across * radians_per_pixel, up_down * radians_per_pixel);
  });
  const end_drag = (): void => {
    drag_last = null;
  };
  canvas.addEventListener("pointerup", end_drag);
  canvas.addEventListener("pointercancel", end_drag);
}
