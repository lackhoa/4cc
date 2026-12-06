// Page `test-outline-curves` (pages/test-outline-curves/): the outline (outline_of_mesh.ts) of
// one test mesh seen from the side where it is thinnest, drawn on a plain 2D canvas with a
// scale bar in mm (plan-simple-patches-for-any-shape step 1). No curves yet.
import { load_body_skeleton_obj_world } from "./drawing_page_meshes";
import { V2 } from "./math";
import { Outline, outline_of_mesh_seen_along, side_view_where_mesh_is_thinnest } from "./outline_of_mesh";
import { WORLD_PER_MM } from "./reference_skull_view";

const PAGE_NAME = "test-outline-curves";
// The test case: one object of the body skeleton, picked by its exact name. The only place a
// mesh is named; the outline code reads triangles only.
const TEST_MESH_NAME = "Proximal phalanx of second finger of hand.l";
// Free space round the outline, in CSS pixels.
const MARGIN_PIXELS = 40;
const OUTLINE_COLOR = "#e6e6ef";
const SCALE_BAR_COLOR = "#9aa0b4";

const canvas = document.getElementById("outline_canvas") as HTMLCanvasElement;
const status_line = document.getElementById("outline_status") as HTMLParagraphElement;

let shown_outline: Outline | null = null;

function show_status(text: string, is_error: boolean): void {
  status_line.textContent = text;
  status_line.classList.toggle("is_error", is_error);
}

// Resolves once the browser has painted what is on the page now, so a "computing" line shows
// before the synchronous work that follows: the first frame paints it, the second starts
// after that paint.
function after_next_paint(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
}

type Bounds = { min_x: number; max_x: number; min_y: number; max_y: number };

function bounds_of_points(points: V2[]): Bounds {
  let min_x = Infinity, max_x = -Infinity, min_y = Infinity, max_y = -Infinity;
  for (const point of points) {
    min_x = Math.min(min_x, point.x);
    max_x = Math.max(max_x, point.x);
    min_y = Math.min(min_y, point.y);
    max_y = Math.max(max_y, point.y);
  }
  return { min_x, max_x, min_y, max_y };
}

// The largest 1, 2 or 5 times a power of ten that is at most `longest_mm`.
function round_scale_bar_length_mm(longest_mm: number): number {
  const power_of_ten = Math.pow(10, Math.floor(Math.log10(longest_mm)));
  let length_mm = power_of_ten;
  for (const factor of [2, 5]) {
    if (factor * power_of_ten <= longest_mm) length_mm = factor * power_of_ten;
  }
  return length_mm;
}

function draw(): void {
  const device_pixel_ratio = window.devicePixelRatio || 1;
  canvas.width = Math.round(canvas.clientWidth * device_pixel_ratio);
  canvas.height = Math.round(canvas.clientHeight * device_pixel_ratio);
  const context = canvas.getContext("2d")!;
  // Drawn in CSS pixels; the canvas has device pixels, so lines stay crisp on high-dpi screens.
  context.setTransform(device_pixel_ratio, 0, 0, device_pixel_ratio, 0, 0);
  context.clearRect(0, 0, canvas.clientWidth, canvas.clientHeight);
  if (shown_outline === null) return;

  const points = shown_outline.points_mm;
  const bounds = bounds_of_points(points);
  const width_mm = bounds.max_x - bounds.min_x;
  const height_mm = bounds.max_y - bounds.min_y;
  const room_width = canvas.clientWidth - 2 * MARGIN_PIXELS;
  const room_height = canvas.clientHeight - 2 * MARGIN_PIXELS;
  if (room_width <= 0 || room_height <= 0) return;
  const pixels_per_mm = Math.min(room_width / width_mm, room_height / height_mm);
  // Centred in the canvas; y up in the outline, down on the canvas.
  const left = (canvas.clientWidth - width_mm * pixels_per_mm) / 2;
  const top = (canvas.clientHeight - height_mm * pixels_per_mm) / 2;
  const canvas_x = (x_mm: number): number => left + (x_mm - bounds.min_x) * pixels_per_mm;
  const canvas_y = (y_mm: number): number => top + (bounds.max_y - y_mm) * pixels_per_mm;

  context.beginPath();
  context.moveTo(canvas_x(points[0].x), canvas_y(points[0].y));
  for (const point of points) context.lineTo(canvas_x(point.x), canvas_y(point.y));
  context.closePath();
  context.strokeStyle = OUTLINE_COLOR;
  context.lineWidth = 1.5;
  context.lineJoin = "round";
  context.stroke();

  // Scale bar at the bottom left, at most a quarter of the canvas wide.
  const scale_bar_mm = round_scale_bar_length_mm(canvas.clientWidth / 4 / pixels_per_mm);
  const scale_bar_pixels = scale_bar_mm * pixels_per_mm;
  const bar_left = 16;
  const bar_y = canvas.clientHeight - 16;
  context.beginPath();
  context.moveTo(bar_left, bar_y - 5);
  context.lineTo(bar_left, bar_y);
  context.lineTo(bar_left + scale_bar_pixels, bar_y);
  context.lineTo(bar_left + scale_bar_pixels, bar_y - 5);
  context.strokeStyle = SCALE_BAR_COLOR;
  context.lineWidth = 1.5;
  context.stroke();
  context.fillStyle = SCALE_BAR_COLOR;
  context.font = "13px system-ui, sans-serif";
  context.fillText(`${scale_bar_mm} mm`, bar_left + scale_bar_pixels + 8, bar_y);
}

async function start_page(): Promise<void> {
  const obj_world = await load_body_skeleton_obj_world(PAGE_NAME);
  if (obj_world === null) {
    show_status("the body skeleton did not load (see the console)", true);
    return;
  }
  const mesh_triangle_indices: number[] = [];
  obj_world.triangle_object_names.forEach((object_name, triangle) => {
    if (object_name !== TEST_MESH_NAME) return;
    mesh_triangle_indices.push(obj_world.triangle_indices[3 * triangle], obj_world.triangle_indices[3 * triangle + 1], obj_world.triangle_indices[3 * triangle + 2]);
  });
  if (mesh_triangle_indices.length === 0) {
    console.error(`${PAGE_NAME}: the body skeleton has no object named "${TEST_MESH_NAME}"`);
    show_status(`the body skeleton has no object named "${TEST_MESH_NAME}"`, true);
    return;
  }

  show_status(`computing the outline of ${TEST_MESH_NAME} ...`, false);
  await after_next_paint();
  const started_ms = performance.now();
  const mesh = { positions: obj_world.positions, triangle_indices: mesh_triangle_indices };
  const view = side_view_where_mesh_is_thinnest(mesh);
  // The loaders give world units; the outline is in mm.
  const outline = outline_of_mesh_seen_along(mesh, view, 1 / WORLD_PER_MM);
  const compute_ms = performance.now() - started_ms;

  const bounds = bounds_of_points(outline.points_mm);
  const width_mm = bounds.max_x - bounds.min_x;
  const height_mm = bounds.max_y - bounds.min_y;
  console.log(
    `${PAGE_NAME}: ${TEST_MESH_NAME}: ${mesh_triangle_indices.length / 3} triangles, outline of ${outline.points_mm.length} points, ` +
      `${width_mm.toFixed(1)} x ${height_mm.toFixed(1)} mm, cell ${outline.cell_size_mm.toFixed(3)} mm, ` +
      `${outline.left_out_line_count} other closed lines left out, ${compute_ms.toFixed(0)} ms`,
  );
  let status_text = `${TEST_MESH_NAME}: outline of ${outline.points_mm.length} points, ${width_mm.toFixed(1)} x ${height_mm.toFixed(1)} mm`;
  if (outline.left_out_line_count > 0) status_text += ` (${outline.left_out_line_count} inner or separate lines left out)`;
  show_status(status_text, false);
  shown_outline = outline;
  draw();
}

window.addEventListener("resize", draw);
start_page().catch((error) => {
  console.error(`${PAGE_NAME}: failed`, error);
  const error_text = error instanceof Error ? error.message : String(error);
  show_status(`failed: ${error_text}`, true);
});
