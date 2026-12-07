// Page `test-first-block-on-mesh` (pages/test-first-block-on-mesh/): the first block on a mesh
// (plan-first-block-on-a-mesh, in ~/notes/tasks/autodraw_draw_as_data/). This file only draws and
// handles input; the geometry is in first_block_on_mesh.ts.
//
// Step 1: the phalanx in 3D, shaded (mesh_picture.ts, as on test-outline-curves), with its start
// box round it: the 12 edges and the 8 corners of the box. A drag on the canvas turns the camera
// (side_view_turned, a trackball as on test-outline-curves). The line above the canvas gives the
// box's three side lengths in mm.
//
// Drawn on a plain 2D canvas, far to near (no depth buffer): the box's edges and corners behind
// its centre are drawn before the mesh, so the mesh covers them where it is in front, and the
// others after it.
import { load_body_skeleton_obj_world } from "./drawing_page_meshes";
import { StartBox, start_box_half_diagonal, start_box_of_mesh } from "./first_block_on_mesh";
import { V2, V3, v3_dot, v3_lerp, v3_sub } from "./math";
import { MeshPictureTriangle, draw_mesh_picture_triangles, mesh_picture_triangles } from "./mesh_picture";
import { MeshTriangles, SideView, picture_point_mm, side_view_turned, side_view_where_mesh_is_thinnest } from "./outline_of_mesh";
import { WORLD_PER_MM } from "./reference_skull_view";

const PAGE_NAME = "test-first-block-on-mesh";
// The one test shape of step 1, named here only; the block code reads triangles only. Step 5
// adds the other three test shapes of test-outline-curves (TEST_SHAPES there).
const TEST_SHAPE = { label: "proximal phalanx (finger)", object_name: "Proximal phalanx of second finger of hand.l" };
// Free space round the start box, in CSS pixels.
const MARGIN_PIXELS = 30;
const MESH_EDGE_COLOR = "rgba(230, 230, 239, 0.22)";
// Warm, so the box stands apart from the grey mesh.
const START_BOX_COLOR = "#ffa94d";
// The edges and corners behind the box's centre: the same colour, fainter.
const START_BOX_BEHIND_ALPHA = 0.45;
// The first view: the side where the mesh is thinnest looks straight along one own direction
// of the box, so the box would show as a flat rectangle. Turned from it by these angles (as by
// a drag) so the box reads in 3D from the start. Chosen by Claude.
const FIRST_VIEW_ACROSS_DEGREES = 35;
const FIRST_VIEW_UP_DOWN_DEGREES = 25;

const canvas = document.getElementById("block_canvas") as HTMLCanvasElement;
const status_line = document.getElementById("block_status") as HTMLParagraphElement;

// The shape shown and its start box; null until it has loaded.
let shown_shape: { label: string; mesh: MeshTriangles; start_box: StartBox } | null = null;
// Where it is seen from; its centre is the start box's centre, so turning keeps the box in place.
let shown_view: SideView | null = null;
// Far to near, so drawn in this order the nearer ones cover the farther ones.
let shown_mesh_triangles: MeshPictureTriangle[] = [];

function show_status(text: string, is_error: boolean): void {
  status_line.textContent = text;
  status_line.classList.toggle("is_error", is_error);
}

// The test shape's mesh in world units, or a text saying why there is none. As test_shape_mesh
// on test-outline-curves: the whole skeleton's positions with the shape's triangles only.
async function test_shape_mesh(): Promise<MeshTriangles | string> {
  const obj_world = await load_body_skeleton_obj_world(PAGE_NAME);
  if (obj_world === null) return "the body skeleton did not load (see the console)";
  const triangle_indices: number[] = [];
  obj_world.triangle_object_names.forEach((object_name, triangle) => {
    if (object_name !== TEST_SHAPE.object_name) return;
    triangle_indices.push(obj_world.triangle_indices[3 * triangle], obj_world.triangle_indices[3 * triangle + 1], obj_world.triangle_indices[3 * triangle + 2]);
  });
  if (triangle_indices.length === 0) return `the body skeleton has no object named "${TEST_SHAPE.object_name}"`;
  return { positions: obj_world.positions, triangle_indices };
}

// How far `position` is behind the box's centre, seen along `view` (positive = further from
// the eye), in world units.
function depth_behind_start_box_centre(view: SideView, position: V3): number {
  return v3_dot(v3_sub(position, view.centre), view.view_direction);
}

// The start box's edges and corners, those behind its centre (`is_behind`) or the others.
function draw_start_box_part(context: CanvasRenderingContext2D, start_box: StartBox, is_behind: boolean, canvas_point_of_world: (position: V3) => V2): void {
  const view = shown_view!;
  context.globalAlpha = is_behind ? START_BOX_BEHIND_ALPHA : 1;
  context.beginPath();
  for (const edge of start_box.start_box_edges) {
    const edge_middle = v3_lerp(start_box.start_box_corners[edge.from], start_box.start_box_corners[edge.to], 0.5);
    if (depth_behind_start_box_centre(view, edge_middle) > 0 !== is_behind) continue;
    const from = canvas_point_of_world(start_box.start_box_corners[edge.from]);
    const to = canvas_point_of_world(start_box.start_box_corners[edge.to]);
    context.moveTo(from.x, from.y);
    context.lineTo(to.x, to.y);
  }
  context.strokeStyle = START_BOX_COLOR;
  context.lineWidth = 2;
  context.lineCap = "round";
  context.stroke();
  for (const start_box_corner of start_box.start_box_corners) {
    if (depth_behind_start_box_centre(view, start_box_corner) > 0 !== is_behind) continue;
    const point = canvas_point_of_world(start_box_corner);
    context.beginPath();
    context.arc(point.x, point.y, 5, 0, 2 * Math.PI);
    context.fillStyle = START_BOX_COLOR;
    context.fill();
    context.strokeStyle = "#000000";
    context.lineWidth = 1;
    context.stroke();
  }
  context.globalAlpha = 1;
}

function draw(): void {
  const device_pixel_ratio = window.devicePixelRatio || 1;
  canvas.width = Math.round(canvas.clientWidth * device_pixel_ratio);
  canvas.height = Math.round(canvas.clientHeight * device_pixel_ratio);
  const context = canvas.getContext("2d")!;
  // Drawn in CSS pixels; the canvas has device pixels, so lines stay crisp on high-dpi screens.
  context.setTransform(device_pixel_ratio, 0, 0, device_pixel_ratio, 0, 0);
  context.clearRect(0, 0, canvas.clientWidth, canvas.clientHeight);
  if (shown_shape === null || shown_view === null) return;
  const { start_box } = shown_shape;

  // One scale for every side: the box fits in a circle of its half diagonal round its centre,
  // so it stays inside the canvas and the picture does not grow and shrink while turning.
  const room = Math.min(canvas.clientWidth, canvas.clientHeight) - 2 * MARGIN_PIXELS;
  if (room <= 0) return;
  const half_diagonal_mm = start_box_half_diagonal(start_box) / WORLD_PER_MM;
  const pixels_per_mm = room / (2 * half_diagonal_mm);
  // The box's centre in the canvas's middle; y up in the picture, down on the canvas.
  const canvas_point = (point_mm: V2): V2 => ({ x: canvas.clientWidth / 2 + point_mm.x * pixels_per_mm, y: canvas.clientHeight / 2 - point_mm.y * pixels_per_mm });
  const view = shown_view;
  const canvas_point_of_world = (position: V3): V2 => canvas_point(picture_point_mm(view, position, 1 / WORLD_PER_MM));

  draw_start_box_part(context, start_box, true, canvas_point_of_world);
  draw_mesh_picture_triangles(context, shown_mesh_triangles, canvas_point, MESH_EDGE_COLOR);
  draw_start_box_part(context, start_box, false, canvas_point_of_world);
}

// Turning by dragging on the canvas, as on test-outline-curves: a trackball (each turn about
// the picture's own axes), half a turn per canvas width.
let drag_last: V2 | null = null;

function turn_shown_view(across_pixels: number, up_down_pixels: number): void {
  const radians_per_pixel = Math.PI / Math.max(1, canvas.clientWidth);
  shown_view = side_view_turned(shown_view!, across_pixels * radians_per_pixel, up_down_pixels * radians_per_pixel);
  shown_mesh_triangles = mesh_picture_triangles(shown_shape!.mesh, shown_view, 1 / WORLD_PER_MM);
  draw();
}

canvas.addEventListener("pointerdown", (event) => {
  if (shown_shape === null) return;
  canvas.setPointerCapture(event.pointerId);
  drag_last = { x: event.clientX, y: event.clientY };
});
canvas.addEventListener("pointermove", (event) => {
  if (drag_last === null) return;
  const across = event.clientX - drag_last.x, up_down = event.clientY - drag_last.y;
  if (across === 0 && up_down === 0) return;
  drag_last = { x: event.clientX, y: event.clientY };
  turn_shown_view(across, up_down);
});
function end_drag(): void {
  drag_last = null;
}
canvas.addEventListener("pointerup", end_drag);
canvas.addEventListener("pointercancel", end_drag);
window.addEventListener("resize", draw);

async function show_test_shape(): Promise<void> {
  show_status(`loading ${TEST_SHAPE.label} ...`, false);
  const mesh = await test_shape_mesh();
  if (typeof mesh === "string") {
    console.error(`${PAGE_NAME}: ${mesh}`);
    show_status(mesh, true);
    return;
  }
  const start_box = start_box_of_mesh(mesh);
  shown_shape = { label: TEST_SHAPE.label, mesh, start_box };
  const degrees = Math.PI / 180;
  shown_view = side_view_turned({ ...side_view_where_mesh_is_thinnest(mesh), centre: start_box.centre }, FIRST_VIEW_ACROSS_DEGREES * degrees, FIRST_VIEW_UP_DOWN_DEGREES * degrees);
  shown_mesh_triangles = mesh_picture_triangles(mesh, shown_view, 1 / WORLD_PER_MM);
  const side_lengths_mm = start_box.half_sizes.map((half_size) => (2 * half_size) / WORLD_PER_MM);
  console.log(`${PAGE_NAME}: ${TEST_SHAPE.label}: ${mesh.triangle_indices.length / 3} triangles, start box ${side_lengths_mm.map((length) => length.toFixed(2)).join(" x ")} mm`);
  show_status(
    `${TEST_SHAPE.label}: start box ${side_lengths_mm.map((length) => length.toFixed(1)).join(" x ")} mm ` +
      `(along the mesh's own three directions, longest first); ${mesh.triangle_indices.length / 3} triangles. Drag on the picture to turn it.`,
    false,
  );
  draw();
}

show_test_shape().catch((error) => {
  console.error(`${PAGE_NAME}: failed`, error);
  show_status(`failed: ${error instanceof Error ? error.message : String(error)}`, true);
});
