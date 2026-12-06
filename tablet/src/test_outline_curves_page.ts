// Page `test-outline-curves` (pages/test-outline-curves/): the outline (outline_of_mesh.ts) of
// one test mesh seen from the side where it is thinnest, drawn on a plain 2D canvas with a
// scale bar in mm (plan-simple-patches-for-any-shape step 1). Under the outline, the mesh
// itself in the same projection (its triangles facing the eye, flat shaded, with their edges),
// so the outline can be judged against it. Over it (step 2, curves_for_outline.ts), the first
// curves (one between each two neighbouring corners, step 2b): their start points, smooth join
// or corner, and the outline point furthest off. Step 4: a slider sets the allowed distance in
// mm, the one steering number; the curves are recomputed with curves_within_allowed_distance
// (split at the furthest-off point until within it, then a corner dropped when another corner is
// closer than the allowed distance and one curve across it stays within it). Dropped corners stay visible as hollow squares.
import { CORNER_ANGLE_DEGREES, CurvesWithinAllowedDistance, curves_within_allowed_distance, first_curves_for_outline } from "./curves_for_outline";
import { load_body_skeleton_obj_world } from "./drawing_page_meshes";
import { V2, v3_add, v3_cross, v3_dot, v3_normalize, v3_scale, v3_sub } from "./math";
import { MeshTriangles, Outline, SideView, outline_of_mesh_seen_along, picture_point_mm, side_view_where_mesh_is_thinnest } from "./outline_of_mesh";
import { WORLD_PER_MM } from "./reference_skull_view";

const PAGE_NAME = "test-outline-curves";
// The test case: one object of the body skeleton, picked by its exact name. The only place a
// mesh is named; the outline code reads triangles only.
const TEST_MESH_NAME = "Proximal phalanx of second finger of hand.l";
// Free space round the outline, in CSS pixels.
const MARGIN_PIXELS = 40;
// Warm, so it stands apart from the grey mesh under it. Dimmed (and thin) since step 2: the
// curves over it are what is being judged, the outline is what they are judged against.
const OUTLINE_COLOR = "rgba(255, 169, 77, 0.85)";
const SCALE_BAR_COLOR = "#9aa0b4";
const MESH_EDGE_COLOR = "rgba(230, 230, 239, 0.22)";
// Cold and bright, the brightest thing on the canvas, apart from the orange outline and the
// grey mesh.
const CURVE_COLOR = "#4dd8ff";
const START_POINT_COLOR = "#ffffff";
// Points added by a split: same shapes (round smooth, square corner), smaller and yellow, so the
// first start points stay the ones that stand out.
const SPLIT_POINT_COLOR = "#ffd84d";
const FURTHEST_OFF_COLOR = "#ff5c8a";
// The allowed-distance slider, in mask cells and shares of the outline's larger size (width or
// height). Lowest: 3 cells; below that the curves would follow the outline's staircase (steps
// of one cell). Highest: 5 % of the larger size, where the phalanx is down to its first curves.
// Start: 1.5 %, 0.62 mm on the phalanx, where Khoa stopped splitting by hand in step 3.
const SLIDER_LOWEST_CELLS = 3;
const SLIDER_HIGHEST_SHARE = 0.05;
const SLIDER_START_SHARE = 0.015;
// Steps across the slider's range: fine enough that one step moves the distance by well under
// the staircase cell on the phalanx (about 0.004 mm).
const SLIDER_STEP_COUNT = 500;

const canvas = document.getElementById("outline_canvas") as HTMLCanvasElement;
const status_line = document.getElementById("outline_status") as HTMLParagraphElement;
const show_mesh_checkbox = document.getElementById("show_mesh_checkbox") as HTMLInputElement;
const show_curves_checkbox = document.getElementById("show_curves_checkbox") as HTMLInputElement;
const allowed_distance_slider = document.getElementById("allowed_distance_slider") as HTMLInputElement;
const allowed_distance_value = document.getElementById("allowed_distance_value") as HTMLSpanElement;

// One triangle of the mesh as drawn: its corners in picture mm and its grey (0..255).
type MeshPictureTriangle = { corners_mm: V2[]; grey: number };

let shown_outline: Outline | null = null;
let shown_curves: CurvesWithinAllowedDistance | null = null;
// The start points of the curves before any split, so the ones added by a split can be told
// apart (with fewer than two corners these are not corners).
let first_start_indices: number[] = [];
// The outline's larger size (width or height) in mm, for the slider's share.
let larger_size_mm = 0;
// The status line's first part, about the mesh and its outline; the part about the curves
// changes with the slider.
let outline_status_text = "";
// Far to near, so drawn in this order the nearer ones cover the farther ones.
let shown_mesh_triangles: MeshPictureTriangle[] = [];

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

// The triangles of `mesh` that face the eye of `view`, flat shaded, far to near.
// NOTE: facing the eye = running counterclockwise in the picture (x right, y up). That holds
// because the body skeleton's triangles run counterclockwise seen from outside, so
// cross(b - a, c - a) points out: checked 2026-12-06 on the test mesh, closed (every edge used
// by two triangles) with a positive signed volume of 2847 mm³; the turn
// into the skull frame is a rotation and the scale to world units positive, so the loader
// keeps the winding. A projected triangle's signed area is its normal along x × y = -view
// direction, which points at the eye.
function mesh_picture_triangles(mesh: MeshTriangles, view: SideView, millimetres_per_mesh_unit: number): MeshPictureTriangle[] {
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
    triangles_with_depth.push({ triangle: { corners_mm, grey }, depth });
  }
  triangles_with_depth.sort((first, second) => second.depth - first.depth);
  return triangles_with_depth.map((entry) => entry.triangle);
}

function draw_mesh_triangles(context: CanvasRenderingContext2D, canvas_point: (point_mm: V2) => V2): void {
  for (const triangle of shown_mesh_triangles) {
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
  for (const triangle of shown_mesh_triangles) {
    const [a, b, c] = triangle.corners_mm.map(canvas_point);
    context.moveTo(a.x, a.y);
    context.lineTo(b.x, b.y);
    context.lineTo(c.x, c.y);
    context.closePath();
  }
  context.strokeStyle = MESH_EDGE_COLOR;
  context.lineWidth = 0.5;
  context.stroke();
}

// The curves, then the start points (round: smooth join, square: corner; white: a first start
// point, smaller yellow: added by a split), the dropped corners (small hollow white squares),
// then the outline point furthest off with a line to the nearest place on its curve and its
// distance.
function draw_curves(
  context: CanvasRenderingContext2D,
  curves: CurvesWithinAllowedDistance,
  first_start_indices: number[],
  outline_points_mm: V2[],
  canvas_point: (point_mm: V2) => V2,
): void {
  context.beginPath();
  for (const curve of curves.curves) {
    const [start, handle_1, handle_2, end] = curve.control_points_mm.map(canvas_point);
    context.moveTo(start.x, start.y);
    context.bezierCurveTo(handle_1.x, handle_1.y, handle_2.x, handle_2.y, end.x, end.y);
  }
  context.strokeStyle = CURVE_COLOR;
  context.lineWidth = 2.5;
  context.lineCap = "round";
  context.stroke();

  context.strokeStyle = "#000000";
  context.lineWidth = 1;
  for (const join of curves.joins) {
    const point = canvas_point(outline_points_mm[join.outline_index]);
    const is_added_by_split = !first_start_indices.includes(join.outline_index);
    const half_size = is_added_by_split ? 3.5 : 5;
    context.fillStyle = is_added_by_split ? SPLIT_POINT_COLOR : START_POINT_COLOR;
    context.beginPath();
    if (join.is_corner) context.rect(point.x - half_size, point.y - half_size, 2 * half_size, 2 * half_size);
    else context.arc(point.x, point.y, half_size + 0.5, 0, 2 * Math.PI);
    context.fill();
    context.stroke();
  }
  // Dropped corners: outline only, white with a dark edge on each side so it reads on the mesh.
  for (const index of curves.dropped_corner_indices) {
    const point = canvas_point(outline_points_mm[index]);
    context.strokeStyle = "#000000";
    context.lineWidth = 3;
    context.strokeRect(point.x - 4, point.y - 4, 8, 8);
    context.strokeStyle = START_POINT_COLOR;
    context.lineWidth = 1.5;
    context.strokeRect(point.x - 4, point.y - 4, 8, 8);
  }

  const furthest_off = curves.furthest_off;
  if (furthest_off === null) return;
  const point = canvas_point(outline_points_mm[furthest_off.outline_index]);
  const nearest = canvas_point(furthest_off.nearest_on_curve_mm);
  context.beginPath();
  context.moveTo(point.x, point.y);
  context.lineTo(nearest.x, nearest.y);
  context.strokeStyle = FURTHEST_OFF_COLOR;
  context.lineWidth = 2;
  context.stroke();
  context.beginPath();
  context.arc(point.x, point.y, 7, 0, 2 * Math.PI);
  context.lineWidth = 2.5;
  context.stroke();
  // The label on the far side of the outline point from the curve, so the line does not cross it.
  const away_x = point.x - nearest.x, away_y = point.y - nearest.y;
  const away_length = Math.hypot(away_x, away_y) || 1;
  context.font = "bold 13px system-ui, sans-serif";
  const label = `${furthest_off.distance_mm.toFixed(2)} mm`;
  const label_width = context.measureText(label).width;
  // Its left edge, kept inside the canvas so a point near the border does not cut the label.
  const wanted_left = point.x + (14 * away_x) / away_length - (away_x >= 0 ? 0 : label_width);
  const label_left = Math.max(4, Math.min(canvas.clientWidth - label_width - 4, wanted_left));
  const label_y = point.y + (14 * away_y) / away_length;
  context.fillStyle = FURTHEST_OFF_COLOR;
  context.textAlign = "left";
  context.textBaseline = away_y >= 0 ? "top" : "bottom";
  context.fillText(label, label_left, label_y);
  context.textAlign = "left";
  context.textBaseline = "alphabetic";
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

  const canvas_point = (point_mm: V2): V2 => ({ x: canvas_x(point_mm.x), y: canvas_y(point_mm.y) });
  if (show_mesh_checkbox.checked) draw_mesh_triangles(context, canvas_point);

  context.beginPath();
  context.moveTo(canvas_x(points[0].x), canvas_y(points[0].y));
  for (const point of points) context.lineTo(canvas_x(point.x), canvas_y(point.y));
  context.closePath();
  context.strokeStyle = OUTLINE_COLOR;
  context.lineWidth = 1;
  context.lineJoin = "round";
  context.stroke();

  if (show_curves_checkbox.checked && shown_curves !== null) draw_curves(context, shown_curves, first_start_indices, points, canvas_point);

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
  const curves_started_ms = performance.now();
  const curves = first_curves_for_outline(outline.points_mm);
  const curves_ms = performance.now() - curves_started_ms;
  // The first curves (before any split or drop), for the console and to tell the start points
  // added by a split apart.
  const join_texts = curves.joins.map((join) => `${join.outline_index} ${join.is_corner ? "corner" : "smooth"} (turn ${join.turn_degrees.toFixed(0)}°)`);
  const furthest_off_text = curves.furthest_off === null ? "no point between the ends" : `${curves.furthest_off.distance_mm.toFixed(2)} mm`;
  console.log(
    `${PAGE_NAME}: ${curves.corner_indices.length} corners, ${curves.curves.length} curves, start points ${join_texts.join(", ")}, ` +
      `furthest off ${furthest_off_text}${curves.furthest_off === null ? "" : ` on curve ${curves.furthest_off.curve_index}`}, ${curves_ms.toFixed(0)} ms`,
  );

  outline_status_text = `${TEST_MESH_NAME}: outline of ${outline.points_mm.length} points, ${width_mm.toFixed(1)} x ${height_mm.toFixed(1)} mm`;
  if (outline.left_out_line_count > 0) outline_status_text += ` (${outline.left_out_line_count} inner or separate lines left out)`;
  shown_outline = outline;
  first_start_indices = curves.start_indices;
  larger_size_mm = Math.max(width_mm, height_mm);
  allowed_distance_slider.min = String(SLIDER_LOWEST_CELLS * outline.cell_size_mm);
  allowed_distance_slider.max = String(SLIDER_HIGHEST_SHARE * larger_size_mm);
  allowed_distance_slider.step = String((SLIDER_HIGHEST_SHARE * larger_size_mm - SLIDER_LOWEST_CELLS * outline.cell_size_mm) / SLIDER_STEP_COUNT);
  allowed_distance_slider.value = String(SLIDER_START_SHARE * larger_size_mm);
  allowed_distance_slider.disabled = false;
  shown_mesh_triangles = mesh_picture_triangles(mesh, view, 1 / WORLD_PER_MM);
  console.log(`${PAGE_NAME}: ${shown_mesh_triangles.length} of ${mesh_triangle_indices.length / 3} triangles face the eye`);
  recompute_curves();
}

// The curves for the slider's allowed distance, then the status line and the picture.
function recompute_curves(): void {
  if (shown_outline === null) return;
  const allowed_distance_mm = Number(allowed_distance_slider.value);
  allowed_distance_value.textContent = `${allowed_distance_mm.toFixed(2)} mm (${((100 * allowed_distance_mm) / larger_size_mm).toFixed(1)} % of ${larger_size_mm.toFixed(1)} mm, the larger of the outline's width and height)`;
  const started_ms = performance.now();
  const curves = curves_within_allowed_distance(shown_outline.points_mm, allowed_distance_mm);
  const compute_ms = performance.now() - started_ms;
  shown_curves = curves;
  const furthest_off_text = curves.furthest_off === null ? "no point between the ends" : `${curves.furthest_off.distance_mm.toFixed(2)} mm`;
  console.log(
    `${PAGE_NAME}: allowed ${allowed_distance_mm.toFixed(3)} mm: ${curves.split_count} splits, dropped corners [${curves.dropped_corner_indices.join(", ")}], ` +
      `${curves.curves.length} curves, furthest off ${furthest_off_text}, ${compute_ms.toFixed(0)} ms`,
  );
  // Only counts here: with many corners a list of every turn would not fit (it is in the console).
  let status_text =
    `${outline_status_text}; ${curves.corner_indices.length} corners found, ${curves.dropped_corner_indices.length} dropped, ` +
    `${curves.split_count} splits, ${curves.curves.length} curves, furthest off ${furthest_off_text}`;
  if (curves.is_split_cap_hit) status_text += ` (the splits stopped at their cap before reaching the allowed distance)`;
  if (curves.corner_indices.length < 2) status_text += ` (fewer than two corners: the first curves start from the two points furthest apart)`;
  status_text +=
    ` (square: corner, where the outline turns by more than ${CORNER_ANGLE_DEGREES}°; round dot: smooth join; ` +
    `yellow: added by a split; hollow square: a dropped corner)`;
  show_status(status_text, false);
  draw();
}

window.addEventListener("resize", draw);
show_mesh_checkbox.addEventListener("change", draw);
show_curves_checkbox.addEventListener("change", draw);
allowed_distance_slider.addEventListener("input", recompute_curves);
start_page().catch((error) => {
  console.error(`${PAGE_NAME}: failed`, error);
  const error_text = error instanceof Error ? error.message : String(error);
  show_status(`failed: ${error_text}`, true);
});
