// Page `test-outline-curves` (pages/test-outline-curves/): the outline (outline_of_mesh.ts) of
// one test mesh seen from the side where it is thinnest, drawn on a plain 2D canvas with a
// scale bar in mm (plan-simple-patches-for-any-shape step 1). Under the outline, the mesh
// itself in the same projection (its triangles facing the eye, flat shaded, with their edges),
// so the outline can be judged against it. Over it (step 2, curves_for_outline.ts), the first
// curves (one between each two neighbouring corners, step 2b): their start points, smooth join
// or corner, and the outline point furthest off. Step 4: a slider sets the allowed distance in
// mm, the one steering number; the curves are recomputed with curves_within_allowed_distance
// (split at the furthest-off point until within it, then joins dropped, see below). Dropped
// joins stay visible: hollow squares (corners) and hollow circles (smooth joins).
// Step 5: a choice of four test shapes, very different, to see whether the same method and
// slider position suit all of them; the holes of the outline get curves too, each line on its
// own.
// Then the drop by loss (Khoa's choice after the area measurement, 2026-12-06): the price of one
// curve, as a factor times the allowed distance squared; a join goes when one curve across it
// stays within the allowed distance and adds less area than that price.
// Then the turn limit (Khoa, 2026-12-06: a curve that turns about 90° or more is no good): a join
// goes only if the curve across turns no more than the largest turn. It does not split curves
// that already turn more. Holes use the same limit.
// Step 6c: price and turn had sliders; Khoa found their start values (2 and 60°) suit all four
// shapes, so they are fixed in curves_for_outline.ts and the allowed distance is the one slider.
// Step 7: a drag on the canvas turns the mesh (side_view_turned); when the pointer is let go the
// outline and curves are made for the new side. "reset view" and a new shape go back to the
// first side.
// Step 9 (in place of step 8's "split by area" checkbox): a choice of the limit each curve keeps,
// to compare (LimitRule in curves_for_outline.ts): the furthest distance (as before), the area per
// curve or the average distance. With the two area rules the distance is not limited.
import {
  CORNER_ANGLE_DEGREES,
  CURVE_PRICE_FACTOR,
  CurvesWithinAllowedDistance,
  LARGEST_TURN_DEGREES,
  LimitRule,
  curves_within_allowed_distance,
  first_curves_for_outline,
} from "./curves_for_outline";
import { load_body_skeleton_obj_world } from "./drawing_page_meshes";
import { V2, v3_add, v3_cross, v3_dot, v3_normalize, v3_scale, v3_sub } from "./math";
import { MeshTriangles, Outline, SideView, outline_of_mesh_seen_along, picture_point_mm, side_view_turned, side_view_where_mesh_is_thinnest } from "./outline_of_mesh";
import { WORLD_PER_MM, load_mandible, load_skull } from "./reference_skull_view";

const PAGE_NAME = "test-outline-curves";
// The test cases, the only place a mesh is named; the outline and curve code read triangles and
// points only. `object_name`: an object of the body skeleton, by its exact name (the left one of
// a pair); null: the mandible, which is not in the body skeleton but a mesh of its own. The body
// skeleton has no single pelvis object ("Hip bone.l", "Hip bone.r" and "Sacrum" are separate):
// the left hip bone stands for it, with the hole that matters (the obturator foramen). `key` is
// what the URL hash keeps, so a reload shows the same shape.
const TEST_SHAPES: { key: string; label: string; object_name: string | null }[] = [
  { key: "phalanx", label: "proximal phalanx (finger)", object_name: "Proximal phalanx of second finger of hand.l" },
  { key: "mandible", label: "mandible", object_name: null },
  { key: "scapula", label: "scapula", object_name: "Scapula.l" },
  { key: "pelvis", label: "pelvis (left hip bone)", object_name: "Hip bone.l" },
];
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
// TOUR mesh-outline-to-curves/the-page
// The allowed-distance slider, in mask cells and shares of the outline's larger size (width or
// height). Lowest: 3 cells; below that the curves would follow the outline's staircase (steps
// of one cell). Highest: 5 % of the larger size, where the phalanx is down to its first curves.
// Start: 1.5 %, 0.62 mm on the phalanx, where Khoa stopped splitting by hand in step 3.
//
// - The range was chosen by Claude; the start comes from Khoa's own splitting.
// - The range and start are set from the first side and stay while the mesh is turned, so the
//   allowed distance is one number for the shape.
const SLIDER_LOWEST_CELLS = 3;
// TOUR mesh-outline-to-curves/the-page
const SLIDER_HIGHEST_SHARE = 0.05;
// TOUR mesh-outline-to-curves/the-page
const SLIDER_START_SHARE = 0.015;
// Steps across the slider's range: fine enough that one step moves the distance by well under
// the staircase cell on the phalanx (about 0.004 mm).
const SLIDER_STEP_COUNT = 500;

const canvas = document.getElementById("outline_canvas") as HTMLCanvasElement;
const status_line = document.getElementById("outline_status") as HTMLParagraphElement;
const show_mesh_checkbox = document.getElementById("show_mesh_checkbox") as HTMLInputElement;
const show_curves_checkbox = document.getElementById("show_curves_checkbox") as HTMLInputElement;
// Its option values are the LimitRule names.
const limit_rule_select = document.getElementById("limit_rule_select") as HTMLSelectElement;
const allowed_distance_slider = document.getElementById("allowed_distance_slider") as HTMLInputElement;
const allowed_distance_value = document.getElementById("allowed_distance_value") as HTMLSpanElement;
const shape_select = document.getElementById("shape_select") as HTMLSelectElement;
const reset_view_button = document.getElementById("reset_view_button") as HTMLButtonElement;

// One triangle of the mesh as drawn: its corners in picture mm and its grey (0..255).
type MeshPictureTriangle = { corners_mm: V2[]; grey: number };

// One closed line of the outline (the outer one first, then each hole) and its curves.
type ShownLine = {
  points_mm: V2[];
  // The start points of the curves before any split, so the ones added by a split can be told
  // apart (with fewer than two corners these are not corners).
  first_start_indices: number[];
  // The larger of the line's own width and height, in mm: a hole smaller than the allowed
  // distance gets no curves.
  larger_size_mm: number;
  // null while the line is smaller than the allowed distance.
  curves: CurvesWithinAllowedDistance | null;
};

let shown_lines: ShownLine[] = [];
// The outer line's larger size (width or height) in mm, seen from the first side, for the
// slider's share; it stays while the mesh is turned.
let larger_size_mm = 0;
// The shape shown, with the side it is first seen from (where it is thinnest); null until the
// first one has loaded.
let shown_shape: { label: string; mesh: MeshTriangles; first_view: SideView } | null = null;
// The side it is seen from now: the first side, or turned from it by dragging (step 7).
let shown_view: SideView | null = null;
// Counts the shape choices, so a computation that a later choice overtook does not show.
let shape_choice_count = 0;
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
// point, smaller yellow: added by a split), the dropped joins (small hollow white squares for
// corners, circles for smooth joins), then the outline point furthest off with a line to the
// nearest place on its curve and its distance.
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
  // Dropped joins: outline only, white with a dark edge on each side so it reads on the mesh.
  for (const join of curves.dropped_joins) {
    const point = canvas_point(outline_points_mm[join.outline_index]);
    context.beginPath();
    if (join.is_corner) context.rect(point.x - 4, point.y - 4, 8, 8);
    else context.arc(point.x, point.y, 4.5, 0, 2 * Math.PI);
    context.strokeStyle = "#000000";
    context.lineWidth = 3;
    context.stroke();
    context.strokeStyle = START_POINT_COLOR;
    context.lineWidth = 1.5;
    context.stroke();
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
  if (shown_lines.length === 0 && shown_mesh_triangles.length === 0) return;

  // The outer line holds every other, so its bounds are the picture's. While the mesh is being
  // turned there are no lines: the triangles facing the eye have the same bounds (their
  // silhouette is the mesh's), so the picture does not jump when the lines come back.
  const bounds =
    shown_lines.length > 0 ? bounds_of_points(shown_lines[0].points_mm) : bounds_of_points(shown_mesh_triangles.flatMap((triangle) => triangle.corners_mm));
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
  // While turning, the mesh is all there is to see, so it is drawn even with "show mesh" off.
  if (show_mesh_checkbox.checked || shown_lines.length === 0) draw_mesh_triangles(context, canvas_point);

  context.beginPath();
  for (const line of shown_lines) {
    const points = line.points_mm;
    context.moveTo(canvas_x(points[0].x), canvas_y(points[0].y));
    for (const point of points) context.lineTo(canvas_x(point.x), canvas_y(point.y));
    context.closePath();
  }
  context.strokeStyle = OUTLINE_COLOR;
  context.lineWidth = 1;
  context.lineJoin = "round";
  context.stroke();

  if (show_curves_checkbox.checked) {
    for (const line of shown_lines) {
      if (line.curves !== null) draw_curves(context, line.curves, line.first_start_indices, line.points_mm, canvas_point);
    }
  }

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

// The mandible in world units (the mesh in the skull's frame, as the other loaders give theirs),
// fetched once; the skull is loaded for its frame only.
let mandible_mesh_promise: Promise<MeshTriangles | null> | null = null;

function load_mandible_mesh(): Promise<MeshTriangles | null> {
  if (mandible_mesh_promise === null) {
    mandible_mesh_promise = (async () => {
      const skull = await load_skull(PAGE_NAME);
      if (skull === null) return null;
      const mandible = await load_mandible(PAGE_NAME, skull.frame);
      if (mandible === null) return null;
      return { positions: mandible.positions.map((position) => v3_scale(position, WORLD_PER_MM)), triangle_indices: mandible.triangle_indices };
    })();
  }
  return mandible_mesh_promise;
}

// The mesh of one test shape in world units, or a text saying why there is none.
async function test_shape_mesh(shape: (typeof TEST_SHAPES)[number]): Promise<MeshTriangles | string> {
  if (shape.object_name === null) return (await load_mandible_mesh()) ?? "the mandible did not load (see the console)";
  const obj_world = await load_body_skeleton_obj_world(PAGE_NAME);
  if (obj_world === null) return "the body skeleton did not load (see the console)";
  const triangle_indices: number[] = [];
  obj_world.triangle_object_names.forEach((object_name, triangle) => {
    if (object_name !== shape.object_name) return;
    triangle_indices.push(obj_world.triangle_indices[3 * triangle], obj_world.triangle_indices[3 * triangle + 1], obj_world.triangle_indices[3 * triangle + 2]);
  });
  if (triangle_indices.length === 0) return `the body skeleton has no object named "${shape.object_name}"`;
  return { positions: obj_world.positions, triangle_indices };
}

function larger_size_of_points(points: V2[]): number {
  const bounds = bounds_of_points(points);
  return Math.max(bounds.max_x - bounds.min_x, bounds.max_y - bounds.min_y);
}

// The test shape named by the URL hash (the first one when the hash names none): its outline,
// the slider set for it, then the curves.
async function show_shape_of_hash(): Promise<void> {
  const shape = TEST_SHAPES.find((each) => each.key === location.hash.slice(1)) ?? TEST_SHAPES[0];
  shape_select.value = shape.key;
  shape_choice_count += 1;
  const this_choice = shape_choice_count;
  allowed_distance_slider.disabled = true;
  show_status(`loading ${shape.label} ...`, false);
  const mesh = await test_shape_mesh(shape);
  if (this_choice !== shape_choice_count) return;
  if (typeof mesh === "string") {
    console.error(`${PAGE_NAME}: ${mesh}`);
    show_status(mesh, true);
    return;
  }

  show_status(`computing the outline of ${shape.label} ...`, false);
  await after_next_paint();
  if (this_choice !== shape_choice_count) return;
  shown_shape = { label: shape.label, mesh, first_view: side_view_where_mesh_is_thinnest(mesh) };
  shown_view = shown_shape.first_view;
  const outline = outline_for_shown_view();
  // The slider is set for the first side only and stays while the mesh is turned (step 7): the
  // allowed distance is one number for the shape, and a slider whose range and value moved with
  // every turn would make the curves of two sides hard to compare.
  const first_bounds = bounds_of_points(outline.points_mm);
  larger_size_mm = Math.max(first_bounds.max_x - first_bounds.min_x, first_bounds.max_y - first_bounds.min_y);
  allowed_distance_slider.min = String(SLIDER_LOWEST_CELLS * outline.cell_size_mm);
  allowed_distance_slider.max = String(SLIDER_HIGHEST_SHARE * larger_size_mm);
  allowed_distance_slider.step = String((SLIDER_HIGHEST_SHARE * larger_size_mm - SLIDER_LOWEST_CELLS * outline.cell_size_mm) / SLIDER_STEP_COUNT);
  allowed_distance_slider.value = String(SLIDER_START_SHARE * larger_size_mm);
  allowed_distance_slider.disabled = false;
  show_outline_and_curves(outline);
}

// The outline of the shown shape seen along `shown_view`, logged with its time.
function outline_for_shown_view(): Outline {
  const { label, mesh } = shown_shape!;
  const started_ms = performance.now();
  // The loaders give world units; the outline is in mm.
  const outline = outline_of_mesh_seen_along(mesh, shown_view!, 1 / WORLD_PER_MM);
  const compute_ms = performance.now() - started_ms;
  const bounds = bounds_of_points(outline.points_mm);
  console.log(
    `${PAGE_NAME}: ${label}: ${mesh.triangle_indices.length / 3} triangles, outline of ${outline.points_mm.length} points, ` +
      `${(bounds.max_x - bounds.min_x).toFixed(1)} x ${(bounds.max_y - bounds.min_y).toFixed(1)} mm, cell ${outline.cell_size_mm.toFixed(3)} mm, ` +
      `${outline.hole_lines_mm.length} holes of ${outline.hole_lines_mm.map((hole) => hole.length).join(", ")} points, ` +
      `${outline.left_out_line_count} other closed lines left out, ${compute_ms.toFixed(0)} ms`,
  );
  return outline;
}

// `outline` (of the shown shape along `shown_view`) as the shown lines, the mesh drawn from the
// same side, then the curves for the slider's allowed distance.
function show_outline_and_curves(outline: Outline): void {
  const { label, mesh } = shown_shape!;
  const bounds = bounds_of_points(outline.points_mm);
  const width_mm = bounds.max_x - bounds.min_x;
  const height_mm = bounds.max_y - bounds.min_y;
  // The first curves of each line (before any split or drop), for the console and to tell the
  // start points added by a split apart.
  shown_lines = [outline.points_mm, ...outline.hole_lines_mm].map((points_mm, line) => {
    const curves = first_curves_for_outline(points_mm);
    const join_texts = curves.joins.map((join) => `${join.outline_index} ${join.is_corner ? "corner" : "smooth"} (turn ${join.turn_degrees.toFixed(0)}°)`);
    console.log(`${PAGE_NAME}: line ${line}: first curves: ${curves.corner_indices.length} corners, ${curves.curves.length} curves, start points ${join_texts.join(", ")}`);
    return { points_mm, first_start_indices: curves.start_indices, larger_size_mm: larger_size_of_points(points_mm), curves: null };
  });

  outline_status_text =
    `${label}${shown_view === shown_shape!.first_view ? "" : " (turned)"}: ${width_mm.toFixed(1)} x ${height_mm.toFixed(1)} mm, ${shown_lines.length} lines ` +
    `(the outer one of ${outline.points_mm.length} points + ${outline.hole_lines_mm.length} ${outline.hole_lines_mm.length === 1 ? "hole" : "holes"})`;
  if (outline.left_out_line_count > 0) outline_status_text += ` (${outline.left_out_line_count} separate or tiny lines left out)`;
  shown_mesh_triangles = mesh_picture_triangles(mesh, shown_view!, 1 / WORLD_PER_MM);
  console.log(`${PAGE_NAME}: ${shown_mesh_triangles.length} of ${mesh.triangle_indices.length / 3} triangles face the eye`);
  recompute_curves();
}

// Turning the mesh by dragging on the canvas (step 7). While the pointer is down only the mesh
// follows: the outline and curves together take 100 to 350 ms on the test shapes (the mandible
// is the slow one, 2026-12-06), too slow to feel direct, while the mesh picture takes under
// 10 ms. They are computed for the new side when the pointer is let go.
// A drag across the whole canvas width turns the mesh by half a turn.
let drag_last: V2 | null = null;
// Counts the turns, so the outline of a side that a later turn overtook does not show.
let turn_count = 0;

// TOUR mesh-outline-to-curves/the-page
// Turning (step 7), chosen by Claude: a trackball (each turn about the picture's own axes),
// half a turn per canvas width. Only the mesh moves while dragging; the outline and curves are
// made when the pointer is let go, because together they take 100 to 350 ms.
function turn_shown_view(across_pixels: number, up_down_pixels: number): void {
  const radians_per_pixel = Math.PI / Math.max(1, canvas.clientWidth);
  shown_view = side_view_turned(shown_view!, across_pixels * radians_per_pixel, up_down_pixels * radians_per_pixel);
  turn_count += 1;
  // The old side's lines and curves would be drawn over the new side's mesh: gone until the
  // pointer is let go.
  shown_lines = [];
  shown_mesh_triangles = mesh_picture_triangles(shown_shape!.mesh, shown_view, 1 / WORLD_PER_MM);
  draw();
}

// The outline and curves for `shown_view`, after a paint so the "computing" line shows first.
async function show_outline_and_curves_of_shown_view(): Promise<void> {
  const this_turn = turn_count;
  const this_choice = shape_choice_count;
  show_status(`computing the outline and curves of ${shown_shape!.label} from this side ...`, false);
  await after_next_paint();
  if (this_turn !== turn_count || this_choice !== shape_choice_count) return;
  show_outline_and_curves(outline_for_shown_view());
}

function reset_view(): void {
  if (shown_shape === null || drag_last !== null) return;
  shown_view = shown_shape.first_view;
  turn_count += 1;
  shown_lines = [];
  shown_mesh_triangles = mesh_picture_triangles(shown_shape.mesh, shown_view, 1 / WORLD_PER_MM);
  draw();
  show_outline_and_curves_of_shown_view_reporting_failure();
}

function show_outline_and_curves_of_shown_view_reporting_failure(): void {
  show_outline_and_curves_of_shown_view().catch((error) => {
    console.error(`${PAGE_NAME}: failed`, error);
    show_status(`failed: ${error instanceof Error ? error.message : String(error)}`, true);
  });
}

canvas.addEventListener("pointerdown", (event) => {
  // Not before the shape and its first outline are there (the slider is enabled with them).
  if (shown_shape === null || allowed_distance_slider.disabled) return;
  canvas.setPointerCapture(event.pointerId);
  drag_last = { x: event.clientX, y: event.clientY };
});
canvas.addEventListener("pointermove", (event) => {
  if (drag_last === null) return;
  const across = event.clientX - drag_last.x, up_down = event.clientY - drag_last.y;
  if (across === 0 && up_down === 0) return;
  drag_last = { x: event.clientX, y: event.clientY };
  if (shown_lines.length > 0) show_status(`turning ${shown_shape!.label}: let go to compute the outline and curves from the new side`, false);
  turn_shown_view(across, up_down);
});
function end_drag(): void {
  if (drag_last === null) return;
  drag_last = null;
  // A click without a move turned nothing: the lines are still there.
  if (shown_lines.length === 0) show_outline_and_curves_of_shown_view_reporting_failure();
}
canvas.addEventListener("pointerup", end_drag);
canvas.addEventListener("pointercancel", end_drag);
reset_view_button.addEventListener("click", reset_view);

function fill_shape_select(): void {
  for (const shape of TEST_SHAPES) {
    const option = document.createElement("option");
    option.value = shape.key;
    option.textContent = shape.label;
    shape_select.appendChild(option);
  }
}

// The curves for the slider's allowed distance (price and largest turn fixed), then the status
// line and the picture. Every line on its own (Khoa's plan: one at a time), all with the same allowed
// distance, price and largest turn. A hole
// smaller than the allowed distance gets no curves: a curve straight across it would already be
// within the distance of all its points, so it cannot change the curves that matter.
function recompute_curves(): void {
  if (shown_lines.length === 0) return;
  const allowed_distance_mm = Number(allowed_distance_slider.value);
  // The price (furthest distance rule) and the area limit (area per curve) are the same number, a
  // fixed factor of the allowed distance squared, so their mm² follow the slider: shown beside
  // it, with what the slider means under the chosen rule and the fixed largest turn.
  const price_mm2 = CURVE_PRICE_FACTOR * allowed_distance_mm * allowed_distance_mm;
  const limit_rule = limit_rule_select.value as LimitRule;
  const share_text = `${((100 * allowed_distance_mm) / larger_size_mm).toFixed(1)} % of ${larger_size_mm.toFixed(1)} mm, the larger of the outline's width and height seen from the first side`;
  const limit_texts: Record<LimitRule, string> = {
    furthest_distance: `every outline point within ${allowed_distance_mm.toFixed(2)} mm of its curve (${share_text}); price of one curve ${CURVE_PRICE_FACTOR} × ${allowed_distance_mm.toFixed(2)}² = ${price_mm2.toFixed(2)} mm²`,
    area_per_curve: `area between each curve and the outline ≤ ${CURVE_PRICE_FACTOR} × ${allowed_distance_mm.toFixed(2)}² = ${price_mm2.toFixed(2)} mm² (${share_text})`,
    average_distance: `average distance of each curve's outline points ≤ ${allowed_distance_mm.toFixed(2)} mm (${share_text})`,
  };
  allowed_distance_value.textContent = `${limit_texts[limit_rule]}; largest turn of one curve ${LARGEST_TURN_DEGREES}°`;
  const started_ms = performance.now();
  // TOUR mesh-outline-to-curves/the-page
  // Each line on its own: the outer line and every hole get their own curves, all with the
  // same allowed distance and limit rule (Khoa's plan). A hole smaller than the allowed distance
  // gets none, because a curve straight across it is already within the distance (chosen by
  // Claude; kept for the area rules too, so every rule sees the same lines).
  shown_lines.forEach((line, position) => {
    const is_too_small_hole = position > 0 && line.larger_size_mm < allowed_distance_mm;
    line.curves = is_too_small_hole ? null : curves_within_allowed_distance(line.points_mm, allowed_distance_mm, limit_rule);
  });
  const compute_ms = performance.now() - started_ms;
  const all_curves = shown_lines.flatMap((line) => (line.curves === null ? [] : [line.curves]));
  const total = (count_of: (curves: CurvesWithinAllowedDistance) => number): number => all_curves.reduce((sum, curves) => sum + count_of(curves), 0);
  const furthest_offs = all_curves.flatMap((curves) => (curves.furthest_off === null ? [] : [curves.furthest_off.distance_mm]));
  const furthest_off_text = furthest_offs.length === 0 ? "no point between the ends" : `${Math.max(...furthest_offs).toFixed(2)} mm`;
  shown_lines.forEach((line, position) => {
    const curves = line.curves;
    if (curves === null) {
      console.log(`${PAGE_NAME}: allowed ${allowed_distance_mm.toFixed(3)} mm: line ${position}: smaller than the allowed distance, no curves`);
      return;
    }
    console.log(
      `${PAGE_NAME}: allowed ${allowed_distance_mm.toFixed(3)} mm, price ${price_mm2.toFixed(3)} mm²: line ${position}: ${curves.split_count} splits, ` +
        `dropped joins [${curves.dropped_joins.map((join) => `${join.outline_index} ${join.is_corner ? "corner" : "smooth"}`).join(", ")}], ` +
        `${curves.curves.length} curves, area ${curves.area_mm2.toFixed(2)} mm², furthest off ${curves.furthest_off === null ? "-" : curves.furthest_off.distance_mm.toFixed(2)} mm`,
    );
  });
  console.log(
    `${PAGE_NAME}: rule ${limit_rule}, allowed ${allowed_distance_mm.toFixed(3)} mm, price ${price_mm2.toFixed(3)} mm², largest turn ${LARGEST_TURN_DEGREES}°: all lines ${compute_ms.toFixed(0)} ms`,
  );
  // Only counts here, summed over the lines: with many corners a list of every turn would not
  // fit (it is in the console).
  let status_text =
    `${outline_status_text}; ${total((curves) => curves.corner_indices.length)} corners found, ${total((curves) => curves.dropped_joins.length)} joins dropped, ` +
    `${total((curves) => curves.split_count)} splits, ${total((curves) => curves.curves.length)} curves, ` +
    `area ${total((curves) => curves.area_mm2).toFixed(1)} mm², furthest off ${furthest_off_text}`;
  // Under the area rules the distance is no limit, so the furthest off may be over the allowed distance.
  if (limit_rule !== "furthest_distance") status_text += ` (${limit_rule_select.selectedOptions[0].text}: the distance is not limited)`;
  const without_curves_count = shown_lines.length - all_curves.length;
  if (without_curves_count > 0) status_text += ` (${without_curves_count} holes smaller than the allowed distance, without curves)`;
  if (all_curves.some((curves) => curves.is_split_cap_hit)) status_text += ` (the splits stopped at their cap with a curve still over its limit)`;
  const uncut_count = total((curves) => curves.uncut_over_limit_count);
  if (uncut_count > 0) status_text += ` (${uncut_count} curves over their limit that cannot be cut: no outline point between their ends)`;
  const few_corner_count = all_curves.filter((curves) => curves.corner_indices.length < 2).length;
  if (few_corner_count > 0) status_text += ` (${few_corner_count} lines with fewer than two corners: their first curves start from the two points furthest apart)`;
  status_text +=
    ` (square: corner, where the outline turns by more than ${CORNER_ANGLE_DEGREES}°; round dot: smooth join; ` +
    `yellow: added by a split; hollow square or circle: a dropped corner or smooth join)`;
  show_status(status_text, false);
  draw();
}

window.addEventListener("resize", draw);
show_mesh_checkbox.addEventListener("change", draw);
show_curves_checkbox.addEventListener("change", draw);
limit_rule_select.addEventListener("change", recompute_curves);
allowed_distance_slider.addEventListener("input", recompute_curves);

function show_shape_of_hash_reporting_failure(): void {
  show_shape_of_hash().catch((error) => {
    console.error(`${PAGE_NAME}: failed`, error);
    const error_text = error instanceof Error ? error.message : String(error);
    show_status(`failed: ${error_text}`, true);
  });
}

// The choice goes into the hash (replacing, not adding a history entry); the hash change shows
// the shape, so typing a hash by hand works too.
shape_select.addEventListener("change", () => {
  history.replaceState(null, "", `#${shape_select.value}`);
  show_shape_of_hash_reporting_failure();
});
window.addEventListener("hashchange", show_shape_of_hash_reporting_failure);
fill_shape_select();
show_shape_of_hash_reporting_failure();
